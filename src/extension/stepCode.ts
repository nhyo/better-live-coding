/** The files of a step as editable documents: saving one corrects the presentation, not the working files. */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { START_ID } from '../presentation/editSteps';
import { Project, loadProject } from '../presentation/project';
import { START } from '../presentation/reviseStep';
import { t } from '../utilities/l10n';
import type { Controller } from './controller';

export const STEP_SCHEME = 'better-live-coding-step';

export interface StepFile {
  root: string;
  /** `START_ID` for a starting file. */
  stepId: string;
  file: string;
}

/** `manual` is false when VS Code saves on its own, for example after a delay. */
export type SaveStepFile = (target: StepFile, text: string, manual: boolean) => Promise<void>;

export class StepCodeFiles implements vscode.FileSystemProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.changed.event;
  /** What VS Code was last told about each document. */
  private readonly known = new Map<string, { uri: vscode.Uri; text: string; mtime: number }>();
  private manual = true;
  private readonly disposable: vscode.Disposable;

  constructor(
    private readonly controller: Controller,
    private readonly save: SaveStepFile
  ) {
    this.disposable = vscode.Disposable.from(
      this.changed,
      vscode.workspace.registerFileSystemProvider(STEP_SCHEME, this, { isCaseSensitive: true }),
      vscode.workspace.onWillSaveTextDocument((event) => {
        if (event.document.uri.scheme === STEP_SCHEME) this.manual = event.reason === vscode.TextDocumentSaveReason.Manual;
      })
    );
  }

  dispose(): void {
    this.disposable.dispose();
  }

  /** Shows a file before and after a step; the right side can be edited. A starting file has nothing before it. */
  async open(target: StepFile, step: number): Promise<void> {
    if (target.stepId === START_ID) {
      const label = t('Starting file · {0} (edit and save)', path.posix.basename(target.file));
      await vscode.commands.executeCommand('vscode.open', this.uri(target, 'after'), { preview: false }, label);
      return;
    }
    const title = t('Step {0} · {1} (edit the right side and save)', step + 1, path.posix.basename(target.file));
    await vscode.commands.executeCommand('vscode.diff', this.uri(target, 'before'), this.uri(target, 'after'), title, { preview: false });
  }

  uri(target: StepFile, side: 'before' | 'after'): vscode.Uri {
    return vscode.Uri.from({ scheme: STEP_SCHEME, path: `/${target.file}`, query: JSON.stringify([target.root, target.stepId, side]) });
  }

  /** Tells VS Code which open documents show something else since the presentation changed. */
  async refresh(): Promise<void> {
    for (const { uri, text } of [...this.known.values()]) {
      const now = await this.read(uri).catch(() => undefined);
      if (now === text) continue;
      this.changed.fire([{ type: now === undefined ? vscode.FileChangeType.Deleted : vscode.FileChangeType.Changed, uri }]);
    }
  }

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const text = await this.read(uri);
    const { side } = parse(uri);
    return {
      type: vscode.FileType.File,
      ctime: 0,
      mtime: this.remember(uri, text),
      size: Buffer.byteLength(text),
      ...(side === 'before' ? { permissions: vscode.FilePermission.Readonly } : {})
    };
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const text = await this.read(uri);
    this.remember(uri, text);
    return Buffer.from(text);
  }

  async writeFile(uri: vscode.Uri, content: Uint8Array): Promise<void> {
    const { side, ...target } = parse(uri);
    if (side === 'before') throw vscode.FileSystemError.NoPermissions(uri);
    const manual = this.manual;
    this.manual = true;
    await this.save(target, Buffer.from(content).toString('utf8'), manual);
    this.remember(uri, await this.read(uri));
    await this.refresh();
  }

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => undefined);
  }
  readDirectory(): [string, vscode.FileType][] {
    return [];
  }
  createDirectory(uri: vscode.Uri): void {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
  delete(uri: vscode.Uri): void {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
  rename(uri: vscode.Uri): void {
    throw vscode.FileSystemError.NoPermissions(uri);
  }

  private remember(uri: vscode.Uri, text: string): number {
    const key = uri.toString();
    const last = this.known.get(key);
    if (last?.text === text) return last.mtime;
    const mtime = Math.max(Date.now(), (last?.mtime ?? 0) + 1);
    this.known.set(key, { uri, text, mtime });
    return mtime;
  }

  private async read(uri: vscode.Uri): Promise<string> {
    const { root, stepId, file, side } = parse(uri);
    // The address can come from anywhere, so only folders of this window are read.
    if (!vscode.workspace.workspaceFolders?.some((folder) => folder.uri.fsPath === root)) throw vscode.FileSystemError.FileNotFound(uri);
    const project: Project | undefined = (await loadProject(root, { configFile: this.controller.configFile() })).project;
    if (stepId === START_ID && side === 'before') throw vscode.FileSystemError.FileNotFound(uri);
    const step = stepId === START_ID ? START : project?.checkpoints?.steps.findIndex((flat) => flat.step.id === stepId);
    const text = step === undefined || (step < 0 && stepId !== START_ID) ? undefined : project?.checkpoints?.states[side === 'before' ? step : step + 1][file];
    if (text === null && side === 'before') return '';
    if (typeof text !== 'string') throw vscode.FileSystemError.FileNotFound(uri);
    return text;
  }
}

function parse(uri: vscode.Uri): StepFile & { side: 'before' | 'after' } {
  try {
    const [root, stepId, side] = JSON.parse(uri.query) as unknown[];
    if (typeof root === 'string' && typeof stepId === 'string' && (side === 'before' || side === 'after')) return { root, stepId, side, file: uri.path.slice(1) };
  } catch {
    // Handled below.
  }
  throw vscode.FileSystemError.FileNotFound(uri);
}
