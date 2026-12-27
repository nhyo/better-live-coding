/**
 * "Create Presentation from Git Commits": the commit picker and the connection
 * to the Git extension that ships with VS Code. Only its reading calls are
 * used; the repository, its index and the working tree are never changed.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CommitInfo, GitChange, GitSource, commitTitle, importCommits, presentableCommits } from '../presentation/gitImport';
import { MAX_FILE_BYTES, Recording, captureFile } from '../presentation/recording';
import { isInside } from '../utilities/paths';
import { detectEol } from '../utilities/text';
import { t } from '../utilities/l10n';
import type { Controller } from './controller';
import { Recorder, recordingExclude } from './recorder';

const MAX_COMMITS = 200;
const STARTUP_TIMEOUT_MS = 15_000;

/** The parts of the Git extension's API (version 1, VS Code 1.90 and newer) that are used here. */
interface Commit extends CommitInfo {
  authorName?: string;
  authorDate?: Date;
  shortStat?: { files: number; insertions: number; deletions: number };
}
interface Change {
  uri: vscode.Uri;
  originalUri: vscode.Uri;
  status: number;
}
interface Repository {
  rootUri: vscode.Uri;
  state: { mergeChanges: Change[]; indexChanges: Change[]; workingTreeChanges: Change[]; untrackedChanges?: Change[] };
  status(): Promise<void>;
  log(options: { maxEntries: number; shortStats: boolean }): Promise<Commit[]>;
  diffBetween(from: string, to: string): Promise<Change[]>;
  getObjectDetails(treeish: string, file: string): Promise<{ mode: string; size: number }>;
  buffer(ref: string, file: string): Promise<Uint8Array>;
  getConfig(key: string): Promise<string>;
}
interface GitApi {
  state: 'uninitialized' | 'initialized';
  onDidChangeState: vscode.Event<string>;
  repositories: Repository[];
  getRepository(uri: vscode.Uri): Repository | null;
  openRepository(uri: vscode.Uri): Promise<Repository | null>;
}
const STATUS_ADDED = 1;
const STATUS_RENAMED = 3;
const STATUS_DELETED = 6;

/** Maps the repository's paths to paths below the presented folder. */
interface Location {
  /** As the Git extension spells it. */
  repositoryRoot: string;
  /** Presented folder relative to the repository. */
  prefix: string;
  workingDirectory: string;
}

export class GitImporter {
  private busy = false;

  constructor(
    private readonly controller: Controller,
    private readonly recorder: Recorder
  ) {}

  /** `options` skips the prompts (used by tests and other extensions). */
  async run(options: { commits?: string[]; title?: string } = {}): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.import(options);
    } finally {
      this.busy = false;
    }
  }

  private async import(options: { commits?: string[]; title?: string }): Promise<void> {
    if (this.controller.presenting) {
      vscode.window.showWarningMessage(t('Exit presentation mode before creating a presentation.'));
      return;
    }
    await this.recorder.resume();
    if (this.recorder.isRecording) {
      vscode.window.showWarningMessage(t('A recording is in progress. Finish or discard it first.'));
      return;
    }
    const folder = await this.controller.pickFolder(false);
    if (!folder) {
      vscode.window.showErrorMessage(t('Open a project folder with a Git repository first.'));
      return;
    }
    const root = folder.uri.fsPath;
    const repository = await this.findRepository(folder);
    if (!repository) return;
    const location = locate(root, repository.rootUri.fsPath);

    const commits = presentableCommits(await repository.log({ maxEntries: MAX_COMMITS, shortStats: true }));
    if (commits.length === 0) {
      vscode.window.showInformationMessage(t('This repository needs at least two commits: the first one is only a starting point.'));
      return;
    }
    const chosen = options.commits ? commits.filter((commit) => options.commits!.includes(commit.hash)) : await pickCommits(commits);
    if (!chosen?.length) return;
    chosen.reverse();

    const title =
      options.title ??
      (await vscode.window.showInputBox({
        title: t('Create Presentation from Git Commits'),
        prompt: t('Title of the presentation'),
        value: chosen.length === 1 ? commitTitle(chosen[0]) : path.basename(root),
        ignoreFocusOut: true,
        validateInput: (value) => (value.trim() ? undefined : t('Enter a title.'))
      }));
    if (!title?.trim()) return;

    const configFile = this.controller.configFile();
    const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: t('Reading commits'), cancellable: true }, (progress, token) =>
      importCommits(new RepositorySource(root, repository, location), chosen, {
        root,
        workingDirectory: location.workingDirectory,
        exclude: recordingExclude(),
        configFile,
        onCommit: (index) => {
          progress.report({ message: `${index + 1}/${chosen.length}`, increment: 100 / chosen.length });
          return !token.isCancellationRequested;
        }
      })
    );
    if (!result) return;
    const { output } = this.controller;
    if (result.skipped.length > 0) output.appendLine(`Not imported (binary, not UTF-8, too large, a link or an unsuitable name): ${result.skipped.join(', ')}`);
    if (result.empty.length > 0) output.appendLine(`Commits without a change to present: ${result.empty.join(' · ')}`);
    if (result.recording.steps.length === 0) {
      vscode.window.showInformationMessage(t('The chosen commits contain no text changes that can be presented.'));
      return;
    }

    const unsaved = await uncommitted(repository, location, result.recording);
    if (unsaved.length > 0) {
      const choice = await vscode.window.showWarningMessage(
        t('Some of these files have changes that are not committed.'),
        { modal: true, detail: t('Playing the presentation overwrites them. Commit or stash them first:\n{0}', unsaved.map((file) => `• ${file}`).join('\n')) },
        t('Create Anyway')
      );
      if (choice !== t('Create Anyway')) return;
    }
    // Another command may have started meanwhile.
    if (this.controller.presenting || this.recorder.isRecording) return;
    await this.recorder.publish(root, result.recording, title.trim(), result.skipped.length > 0 ? t(' {0} file(s) were left out, see Output › Better Live Coding.', result.skipped.length) : '');
  }

  private async findRepository(folder: vscode.WorkspaceFolder): Promise<Repository | undefined> {
    const extension = vscode.extensions.getExtension<{ enabled: boolean; getAPI(version: 1): GitApi }>('vscode.git');
    const git = extension && (extension.isActive ? extension.exports : await extension.activate());
    if (!git?.enabled) {
      vscode.window.showErrorMessage(t('Git is not available in VS Code. Install Git and check the setting "git.enabled".'));
      return undefined;
    }
    const api = git.getAPI(1);
    await initialized(api);
    const found = api.getRepository(folder.uri) ?? (await api.openRepository(folder.uri).catch(() => null));
    if (found) return found;
    const nested = api.repositories.filter((repository) => isInside(folder.uri.fsPath, repository.rootUri.fsPath));
    if (nested.length > 1) {
      const picked = await vscode.window.showQuickPick(
        nested.map((repository) => ({ label: path.relative(folder.uri.fsPath, repository.rootUri.fsPath).replace(/\\/g, '/'), repository })),
        { title: t('Create Presentation from Git Commits'), placeHolder: t('Choose the repository') }
      );
      return picked?.repository;
    }
    if (nested.length === 0) vscode.window.showErrorMessage(t('No Git repository found in {0}. If the Source Control view offers to open one, do that first.', folder.name));
    return nested[0];
  }
}

function initialized(api: GitApi): Promise<void> {
  if (api.state === 'initialized') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      listener.dispose();
      resolve();
    };
    const timer = setTimeout(done, STARTUP_TIMEOUT_MS);
    const listener = api.onDidChangeState((state) => state === 'initialized' && done());
  });
}

async function pickCommits(commits: Commit[]): Promise<Commit[] | undefined> {
  const picked = await vscode.window.showQuickPick(
    commits.map((commit) => ({
      label: commitTitle(commit),
      description: [commit.hash.slice(0, 7), commit.authorDate?.toLocaleDateString(vscode.env.language)].filter(Boolean).join(' · '),
      detail: commit.shortStat && t('{0} file(s) · +{1} −{2} lines', commit.shortStat.files, commit.shortStat.insertions, commit.shortStat.deletions),
      commit
    })),
    {
      title: t('Create Presentation from Git Commits'),
      placeHolder: t('Check the commits to present, each becomes a step. Commits in between join the next checked one.'),
      canPickMany: true,
      matchOnDescription: true,
      ignoreFocusOut: true
    }
  );
  // Filtering must not change the order.
  return picked && commits.filter((commit) => picked.some((item) => item.commit === commit));
}

/** The folder may be the repository, lie inside it or contain it, and either path may be a link or a short name. */
function locate(root: string, repositoryRoot: string): Location {
  const realRoot = fs.realpathSync.native(root);
  const realRepository = fs.realpathSync.native(repositoryRoot);
  const base = isInside(realRepository, realRoot) ? realRoot : realRepository;
  if (!isInside(realRoot, base)) throw new Error(t('The folder must be inside the workspace folder.'));
  return { repositoryRoot, prefix: path.relative(realRepository, base), workingDirectory: path.relative(realRoot, base).replace(/\\/g, '/') || '.' };
}

/** Path below the presented folder; undefined for files outside of it. */
function relativeTo(location: Location, uri: vscode.Uri): string | undefined {
  const relative = path.relative(path.join(location.repositoryRoot, location.prefix), uri.fsPath);
  return relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ? undefined : relative.replace(/\\/g, '/');
}

class RepositorySource implements GitSource {
  private readonly eols = new Map<string, Promise<'lf' | 'crlf' | undefined>>();
  private readonly autocrlf: Promise<boolean>;

  constructor(
    private readonly root: string,
    private readonly repository: Repository,
    private readonly location: Location
  ) {
    this.autocrlf = repository.getConfig('core.autocrlf').then(
      (value) => value.trim().toLowerCase() === 'true',
      () => false
    );
  }

  async changes(from: string, to: string): Promise<GitChange[]> {
    const result: GitChange[] = [];
    const add = (uri: vscode.Uri, kind: GitChange['kind']) => {
      const file = relativeTo(this.location, uri);
      if (file !== undefined) result.push({ file, kind });
    };
    for (const change of await this.repository.diffBetween(from, to)) {
      if (change.status === STATUS_RENAMED) {
        add(change.originalUri, 'deleted');
        add(change.uri, 'added');
      } else add(change.uri, change.status === STATUS_ADDED ? 'added' : change.status === STATUS_DELETED ? 'deleted' : 'modified');
    }
    return result;
  }

  async read(commit: string, file: string): Promise<Uint8Array | undefined> {
    const absolute = path.join(this.location.repositoryRoot, this.location.prefix, file);
    const { mode, size } = await this.repository.getObjectDetails(commit, absolute);
    // 120000 is a symbolic link, 160000 a submodule.
    if (!mode.startsWith('100') || size > MAX_FILE_BYTES) return undefined;
    return this.repository.buffer(commit, absolute);
  }

  async eol(file: string, committed: string): Promise<'lf' | 'crlf'> {
    let existing = this.eols.get(file);
    if (!existing) {
      existing = captureFile(path.resolve(this.root, this.location.workingDirectory), file).then((found) => found?.eol);
      this.eols.set(file, existing);
    }
    return (await existing) ?? ((await this.autocrlf) ? 'crlf' : detectEol(committed));
  }
}

/** Files of the presentation whose current content exists nowhere else. */
async function uncommitted(repository: Repository, location: Location, recording: Recording): Promise<string[]> {
  await repository.status();
  const { mergeChanges, indexChanges, workingTreeChanges, untrackedChanges } = repository.state;
  const uris = [...mergeChanges, ...indexChanges, ...workingTreeChanges, ...(untrackedChanges ?? [])].flatMap((change) => [change.uri, change.originalUri]);
  const documents = vscode.workspace.textDocuments.filter((document) => document.isDirty && document.uri.scheme === 'file').map((document) => document.uri);
  const changed = new Set([...uris, ...documents].map((uri) => relativeTo(location, uri)));
  const files = new Set([...Object.keys(recording.initial), ...recording.steps.flatMap((step) => Object.keys(step.changes))]);
  return [...files].filter((file) => changed.has(file)).sort();
}
