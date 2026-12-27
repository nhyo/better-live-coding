/**
 * Turns commits into recorded steps: every chosen commit becomes one step that
 * leads from the previously chosen commit to this one. The result is a normal
 * recording, so it is built and verified exactly like one.
 *
 * Git itself is reached through `GitSource`; nothing here runs a process.
 * Contents are only requested for files that a recording may contain, so
 * environment files and credentials are not read from the history either.
 */

import { CONFIG_FILE } from '../config/load';
import { normalizeRelativePath } from '../utilities/paths';
import { Eol, decodeText, normalizeEol } from '../utilities/text';
import { t } from '../utilities/l10n';
import { MAX_FILE_BYTES, RecordedFile, RecordedStep, Recording, RecordingError, isRecordable } from './recording';

export interface GitChange {
  /** Relative to the working directory, with forward slashes. */
  file: string;
  kind: 'added' | 'modified' | 'deleted';
}

export interface GitSource {
  /** Files that differ between two commits. A rename is a deletion and an addition. */
  changes(from: string, to: string): Promise<GitChange[]>;
  /** Content of a file in a commit; undefined when it is not an ordinary file (link, submodule) or too large. */
  read(commit: string, file: string): Promise<Uint8Array | undefined>;
  /** Line ending the file has, or would get, in the working directory. */
  eol(file: string, committed: string): Promise<Eol>;
}

export interface CommitInfo {
  hash: string;
  message: string;
  parents: string[];
}

export interface ImportOptions {
  root: string;
  workingDirectory: string;
  exclude: string[];
  configFile?: string;
  /** Called before each commit; return false to stop. */
  onCommit?(index: number): boolean;
}

export interface GitImport {
  recording: Recording;
  /** Files left out of every step because one of their versions cannot be presented. */
  skipped: string[];
  /** Titles of commits without any change that can be presented. */
  empty: string[];
}

/** File versions read for one import; more would neither be quick to read nor sensible to present. */
export const MAX_FILE_VERSIONS = 2000;
const PARALLEL_READS = 8;
const LFS_POINTER = 'version https://git-lfs.github.com/spec/';

/**
 * Commits that can become steps, newest first: the first-parent line from
 * `log[0]`, without the root commit, which has no earlier state to start from.
 */
export function presentableCommits<T extends CommitInfo>(log: T[]): T[] {
  const byHash = new Map(log.map((commit) => [commit.hash, commit]));
  const line: T[] = [];
  for (let commit: T | undefined = log[0]; commit && commit.parents.length > 0; commit = byHash.get(commit.parents[0])) line.push(commit);
  return line;
}

export function commitTitle(commit: CommitInfo): string {
  return commit.message.trim().split(/\r?\n/, 1)[0].trim() || commit.hash.slice(0, 7);
}

/** `commits` are ordered from oldest to newest. Resolves to undefined when stopped. */
export async function importCommits(source: GitSource, commits: CommitInfo[], options: ImportOptions): Promise<GitImport | undefined> {
  const scope = { workingDirectory: options.workingDirectory, exclude: options.exclude };
  const recording: Recording = { version: 1, ...scope, initial: {}, steps: [] };
  const skipped = new Set<string>();
  const seen = new Set<string>();
  let versions = 0;

  const load = async (commit: string, file: string): Promise<RecordedFile | undefined> => {
    const bytes = await source.read(commit, file);
    const text = bytes && bytes.length <= MAX_FILE_BYTES ? decodeText(bytes) : undefined;
    if (text === undefined || text.startsWith(LFS_POINTER)) {
      skipped.add(file);
      return undefined;
    }
    return { text: normalizeEol(text), eol: await source.eol(file, text) };
  };

  let previous = commits[0].parents[0];
  for (const [index, commit] of commits.entries()) {
    if (options.onCommit?.(index) === false) return undefined;
    const changes: RecordedStep['changes'] = {};
    const jobs: (() => Promise<void>)[] = [];
    for (const { file, kind } of await source.changes(previous, commit.hash)) {
      if (!isRecordable(options.root, scope, file, options.configFile ?? CONFIG_FILE)) continue;
      if (!isPortable(file)) {
        skipped.add(file);
        continue;
      }
      if (kind !== 'added' && !seen.has(file)) {
        // First change of the file: until here it is as it was at the start.
        const from = previous;
        jobs.push(async () => {
          const content = await load(from, file);
          if (content) recording.initial[file] = content;
        });
      }
      seen.add(file);
      if (kind === 'deleted') changes[file] = null;
      else {
        jobs.push(async () => {
          const content = await load(commit.hash, file);
          if (content) changes[file] = content;
        });
      }
    }
    versions += jobs.length;
    if (versions > MAX_FILE_VERSIONS) throw new RecordingError(t('These commits change too many files to present. Choose fewer commits.'));
    for (let start = 0; start < jobs.length; start += PARALLEL_READS) await Promise.all(jobs.slice(start, start + PARALLEL_READS).map((job) => job()));
    recording.steps.push({ title: commitTitle(commit), changes });
    previous = commit.hash;
  }

  // Paths that differ only in case are one file on Windows and macOS.
  const spelling = new Map<string, string>();
  for (const file of seen) {
    const other = spelling.get(file.toLowerCase());
    if (other === undefined) spelling.set(file.toLowerCase(), file);
    else skipped.add(file).add(other);
  }

  // Leave a file out completely when one version is missing: a gap would make later steps wrong.
  const empty: string[] = [];
  const current: Record<string, RecordedFile | null> = {};
  for (const file of skipped) delete recording.initial[file];
  Object.assign(current, recording.initial);
  recording.steps = recording.steps.filter((step) => {
    for (const [file, content] of Object.entries(step.changes).sort(([a], [b]) => (a < b ? -1 : 1))) {
      delete step.changes[file];
      if (skipped.has(file) || (current[file]?.text ?? null) === (content?.text ?? null)) continue;
      step.changes[file] = content;
      current[file] = content;
    }
    if (Object.keys(step.changes).length > 0) return true;
    empty.push(step.title);
    return false;
  });
  return { recording, skipped: [...skipped].sort(), empty };
}

function isPortable(file: string): boolean {
  try {
    return normalizeRelativePath(file) === file;
  } catch {
    return false;
  }
}
