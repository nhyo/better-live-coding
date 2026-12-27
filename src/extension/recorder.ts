/**
 * Recording commands, status bar item and dialogs on top of
 * `presentation/recording.ts`. Recording never edits the recorded files; it
 * only saves unsaved editors of the recorded folder so their content counts.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { exists } from '../checkpoints/fileStore';
import { insertionPoint } from '../presentation/editSteps';
import {
  Capture,
  DEFAULT_RECORDING_EXCLUDE,
  Recording,
  RecordedStep,
  captureFile,
  captureRecording,
  discardRecording,
  finishRecording,
  isRecordable,
  loadRecording,
  pendingChanges,
  recordStep,
  recordedFile,
  renameStep,
  startRecording,
  undoStep
} from '../presentation/recording';
import { isInside } from '../utilities/paths';
import type { Controller } from './controller';
import { t } from '../utilities/l10n';

const CONTEXT_RECORDING = 'betterLiveCoding.recording';
/** Delay between an edit and its appearance in the recording panel. */
const LIVE_DELAY_MS = 300;

export function recordingExclude(): string[] {
  const value = vscode.workspace.getConfiguration('betterLiveCoding').get<unknown>('recordingExclude');
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : DEFAULT_RECORDING_EXCLUDE;
}

/** Adds a finished recording to its presentation. False when the user wants to go on recording. */
export type InsertRecording = (root: string, recording: Recording) => Promise<boolean>;

export class Recorder implements vscode.Disposable {
  insertRecording: InsertRecording | undefined;
  private recording: Recording | undefined;
  private root: string | undefined;
  private busy = false;
  /** Current content of the recorded folder including unsaved editors, for display only. */
  private live: Capture | undefined;
  private readonly touched = new Set<string>();
  private rescan = false;
  private timer: NodeJS.Timeout | undefined;
  private updating: Promise<void> | undefined;
  private watchers: vscode.Disposable[] = [];
  private readonly changed = new vscode.EventEmitter<void>();
  /** Fires when the recording, its steps or the unrecorded changes may differ. */
  readonly onDidChange = this.changed.event;
  private readonly statusItem: vscode.StatusBarItem;

  constructor(private readonly controller: Controller) {
    this.statusItem = vscode.window.createStatusBarItem('betterLiveCoding.recording', vscode.StatusBarAlignment.Left, 101);
    this.statusItem.name = t('Better Live Coding Recording');
    this.statusItem.command = 'betterLiveCoding.recordStep';
    this.statusItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
  }

  dispose(): void {
    this.unwatch();
    this.changed.dispose();
    this.statusItem.dispose();
  }

  get isRecording(): boolean {
    return this.recording !== undefined;
  }

  get stepCount(): number {
    return this.recording?.steps.length ?? 0;
  }

  get current(): { recording: Recording; root: string } | undefined {
    return this.recording && this.root ? { recording: this.recording, root: this.root } : undefined;
  }

  /** Changes since the last mark as they are right now, including unsaved text. */
  get liveChanges(): RecordedStep['changes'] {
    return this.recording && this.live ? pendingChanges(this.recording, this.live) : {};
  }

  /** Files of the recorded folder that cannot be recorded. */
  get skipped(): string[] {
    return this.live?.skipped ?? [];
  }

  /** Picks up a recording left by a previous window. */
  async resume(): Promise<void> {
    if (this.recording) return;
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      try {
        const recording = await loadRecording(folder.uri.fsPath);
        if (!recording || this.recording) continue;
        this.recording = recording;
        this.root = folder.uri.fsPath;
        this.watch();
        this.controller.output.appendLine(`Resumed recording with ${recording.steps.length} step(s) in ${folder.name}.`);
      } catch (error) {
        this.controller.output.appendLine(`Could not resume the recording in ${folder.name}: ${(error as Error).message}`);
      }
    }
    await this.refresh();
  }

  /** `options` skips the folder prompt (used by tests and other extensions). */
  start(options: { workingDirectory?: string } = {}): Promise<void> {
    return this.exclusive(async () => {
      if (this.controller.presenting) {
        vscode.window.showWarningMessage(t('Exit presentation mode before recording.'));
        return;
      }
      await this.resume();
      if (this.recording) {
        vscode.window.showInformationMessage(t('A recording is already in progress. Use "Record Step" after each finished step.'));
        return;
      }
      const folder = await this.controller.pickFolder(false);
      if (!folder) {
        vscode.window.showErrorMessage(t('Open a project folder before recording.'));
        return;
      }
      const root = folder.uri.fsPath;
      const workingDirectory = options.workingDirectory ?? (await this.pickWorkingDirectory(folder));
      if (workingDirectory === undefined) return;
      const configFile = this.controller.configFile();
      if (await exists(path.join(root, configFile))) {
        const choice = await vscode.window.showWarningMessage(
          t('This folder already has a presentation. Record a new one?'),
          { modal: true, detail: t('{0} stays as it is until you finish the recording. It is then renamed to a backup, never overwritten.', configFile) },
          t('Start Recording')
        );
        if (choice !== t('Start Recording')) return;
      }
      await this.saveEditors(path.resolve(root, workingDirectory));
      await this.begin(root, await startRecording(root, { workingDirectory, exclude: recordingExclude(), configFile }));
      vscode.window.showInformationMessage(t('Recording. Write code as usual and run "Record Step" whenever a step is finished.'));
    });
  }

  /** Records steps that are added to the presentation after step `after` (`START`: before the first one). `confirmed` skips the question. */
  startInsertion(root: string, after: number, confirmed = false): Promise<void> {
    return this.exclusive(async () => {
      if (this.controller.presenting) {
        vscode.window.showWarningMessage(t('Exit presentation mode before recording.'));
        return;
      }
      await this.resume();
      if (this.recording) {
        vscode.window.showInformationMessage(t('A recording is already in progress. Use "Record Step" after each finished step.'));
        return;
      }
      const project = await this.controller.goTo(root, after + 1, confirmed);
      if (!project) return;
      await this.saveEditors(project.workingDirectory);
      const insert = insertionPoint(project, after);
      const { workingDirectory } = project.presentation.workspace ?? {};
      await this.begin(root, await startRecording(root, { workingDirectory, exclude: recordingExclude(), configFile: this.controller.configFile(), insert }));
      const place = insert.after ? t('Recording new steps after "{0}".', insert.title) : t('Recording new steps before the first one.');
      vscode.window.showInformationMessage(`${place} ${t('Write code as usual and run "Record Step" whenever a step is finished. "Finish Recording" adds the steps to the presentation.')}`);
    });
  }

  private async begin(root: string, { recording, skipped }: { recording: Recording; skipped: string[] }): Promise<void> {
    this.recording = recording;
    this.root = root;
    this.live = { files: recording.initial, skipped };
    this.watch();
    await this.refresh();
    this.controller.output.appendLine(`Recording started: ${Object.keys(recording.initial).length} text files in ${recording.workingDirectory}.`);
    if (skipped.length > 0) this.controller.output.appendLine(`  Not recorded (binary, not UTF-8 or too large): ${skipped.join(', ')}`);
  }

  /** `title` skips the input box (used by tests and other extensions). */
  record(title?: string): Promise<void> {
    return this.exclusive(async () => {
      if (!(await this.requireRecording())) return;
      const { changes } = await this.pending();
      if (Object.keys(changes).length === 0) {
        vscode.window.showInformationMessage(t('Nothing changed since the last recorded step.'));
        return;
      }
      await this.recordChanges(changes, typeof title === 'string' ? title : undefined);
    });
  }

  undo(): Promise<void> {
    return this.exclusive(async () => {
      if (!(await this.requireRecording())) return;
      const last = this.recording!.steps.at(-1);
      if (!last) {
        vscode.window.showInformationMessage(t('There is no recorded step to undo.'));
        return;
      }
      this.recording = await undoStep(this.root!, this.recording!);
      await this.refresh();
      vscode.window.showInformationMessage(t('Removed the mark "{0}". Your files are unchanged; its changes belong to the next step you record.', last.title));
    });
  }

  rename(index: number, title: string): Promise<void> {
    return this.exclusive(async () => {
      if (!this.recording || !title.trim()) return;
      this.recording = await renameStep(this.root!, this.recording, index, title.trim());
      await this.refresh();
    });
  }

  finish(title?: string): Promise<void> {
    return this.exclusive(async () => {
      if (!(await this.requireRecording())) return;
      const { changes } = await this.pending();
      const files = Object.keys(changes);
      if (files.length > 0) {
        const choice = await vscode.window.showWarningMessage(
          t('There are changes that do not belong to a step yet.'),
          { modal: true, detail: listFiles(files) },
          t('Record as Last Step'),
          ...(this.stepCount > 0 ? [t('Finish Without Them')] : [])
        );
        if (!choice) return;
        if (choice === t('Record as Last Step') && !(await this.recordChanges(changes))) return;
      }
      if (this.stepCount === 0) {
        vscode.window.showInformationMessage(t('Nothing has been recorded yet.'));
        return;
      }
      if (this.recording!.insert) {
        if (!(await this.insertRecording?.(this.root!, this.recording!))) return;
        await discardRecording(this.root!);
        this.clear();
        await this.refresh();
        return;
      }
      const name =
        typeof title === 'string'
          ? title
          : await vscode.window.showInputBox({ title: t('Finish Recording'), prompt: t('Title of the presentation'), value: path.basename(this.root!), validateInput: required });
      if (!name) return;
      await this.publish(this.root!, this.recording!, name.trim());
    });
  }

  /** Writes the presentation of a finished recording and offers to play it. `note` is added to the message. */
  async publish(root: string, recording: Recording, title: string, note = ''): Promise<void> {
    const steps = recording.steps.length;
    const configFile = this.controller.configFile();
    const result = await finishRecording(root, recording, title, configFile);
    this.clear();
    await this.refresh();
    await this.controller.refreshAvailability();
    this.controller.output.appendLine(`Presentation "${title}" created: ${steps} step(s), wrote ${result.written.join(', ')}.`);
    if (result.backups.length > 0) this.controller.output.appendLine(`  Previous files kept as ${result.backups.join(', ')}.`);
    const message = t('Created a presentation with {0} step(s).{1}', steps, (result.backups.length > 0 ? t(' The previous one was kept as {0}.', result.backups[0]) : '') + note);
    // Not awaited: the command is done, the buttons are optional follow-ups.
    void vscode.window.showInformationMessage(message, t('Play from the Beginning'), t('Edit Steps'), t('Open presentation.json')).then(async (choice) => {
      if (choice === t('Play from the Beginning')) await vscode.commands.executeCommand('betterLiveCoding.restartAll');
      if (choice === t('Edit Steps')) await vscode.commands.executeCommand('betterLiveCoding.editSteps');
      if (choice === t('Open presentation.json')) await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(root, configFile)));
    });
  }

  discard(): Promise<void> {
    return this.exclusive(async () => {
      if (!(await this.requireRecording())) return;
      const choice = await vscode.window.showWarningMessage(
        t('Discard the recording with {0} step(s)?', this.stepCount),
        { modal: true, detail: t('The recorded steps are deleted and cannot be recovered. Your project files are not changed.') },
        t('Discard Recording')
      );
      if (choice !== t('Discard Recording')) return;
      await discardRecording(this.root!);
      this.clear();
      await this.refresh();
    });
  }

  // ----------------------------------------------------------------- helpers

  /** Commands wait for input; a second one meanwhile would work on stale changes. */
  private async exclusive(action: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await action();
    } finally {
      this.busy = false;
    }
  }

  private async requireRecording(): Promise<boolean> {
    await this.resume();
    if (!this.recording) vscode.window.showInformationMessage(t('No recording is in progress. Run "Better Live Coding: Start Recording" first.'));
    return this.isRecording;
  }

  private async recordChanges(changes: RecordedStep['changes'], given?: string): Promise<boolean> {
    const files = Object.keys(changes);
    const title =
      given ??
      (await vscode.window.showInputBox({
        title: t('Record Step {0}', this.stepCount + 1),
        prompt: t('What did you just add? ({0}{1})', files.slice(0, 3).join(', '), files.length > 3 ? t(' and {0} more', files.length - 3) : ''),
        placeHolder: t('Add the upload button'),
        ignoreFocusOut: true,
        validateInput: required
      }));
    if (!title?.trim()) return false;
    this.recording = await recordStep(this.root!, this.recording!, title.trim(), changes);
    await this.refresh();
    this.controller.output.appendLine(`Recorded step ${this.stepCount} "${title.trim()}": ${files.join(', ')}`);
    vscode.window.setStatusBarMessage(t('✓ Recorded step {0}: {1}', this.stepCount, title.trim()), 4000);
    return true;
  }

  private async pending(): Promise<{ changes: RecordedStep['changes'] }> {
    const recording = this.recording!;
    await this.saveEditors(path.resolve(this.root!, recording.workingDirectory));
    this.live = await captureRecording(this.root!, recording, this.controller.configFile());
    return { changes: pendingChanges(recording, this.live) };
  }

  private async saveEditors(base: string): Promise<void> {
    for (const document of vscode.workspace.textDocuments) {
      if (!document.isDirty || document.uri.scheme !== 'file' || !isInside(base, document.uri.fsPath)) continue;
      if (this.recording && !this.isRecorded(document.uri)) continue;
      if (!(await document.save())) throw new Error(t('Could not save {0}; nothing was recorded.', path.basename(document.uri.fsPath)));
    }
  }

  private async pickWorkingDirectory(folder: vscode.WorkspaceFolder): Promise<string | undefined> {
    const picked = await vscode.window.showQuickPick(
      [
        { label: t('Whole workspace folder'), description: folder.name, whole: true },
        { label: t('Choose a subfolder…'), description: t('For large projects or a single package'), whole: false }
      ],
      { title: t('Start Recording'), placeHolder: t('Which files do you want to record?') }
    );
    if (!picked) return undefined;
    if (picked.whole) return '.';
    const target = (
      await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, defaultUri: folder.uri, title: t('Folder to record'), openLabel: t('Record This Folder') })
    )?.[0];
    if (!target) return undefined;
    if (!isInside(folder.uri.fsPath, target.fsPath)) throw new Error(t('The folder must be inside the workspace folder.'));
    return path.relative(folder.uri.fsPath, target.fsPath).replace(/\\/g, '/') || '.';
  }

  // ----------------------------------------------------------- live changes

  private get base(): string {
    return path.resolve(this.root!, this.recording!.workingDirectory);
  }

  private relative(uri: vscode.Uri): string | undefined {
    if (!this.recording || uri.scheme !== 'file' || !isInside(this.base, uri.fsPath)) return undefined;
    return path.relative(this.base, uri.fsPath).replace(/\\/g, '/');
  }

  private isRecorded(uri: vscode.Uri): boolean {
    const file = this.relative(uri);
    return file !== undefined && isRecordable(this.root!, this.recording!, file, this.controller.configFile());
  }

  private watch(): void {
    this.unwatch();
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(this.base), '**/*'));
    const touch = (uri: vscode.Uri) => this.touch(uri);
    this.watchers = [
      watcher,
      watcher.onDidChange(touch),
      watcher.onDidCreate(touch),
      watcher.onDidDelete(touch),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.contentChanges.length > 0) touch(event.document.uri);
      }),
      // Closing without saving brings back the content on disk.
      vscode.workspace.onDidCloseTextDocument((document) => touch(document.uri))
    ];
    if (!this.live) {
      this.rescan = true;
      this.schedule();
    }
  }

  private unwatch(): void {
    for (const item of this.watchers) item.dispose();
    this.watchers = [];
    clearTimeout(this.timer);
    this.timer = undefined;
    this.touched.clear();
    this.rescan = false;
  }

  private touch(uri: vscode.Uri): void {
    if (!this.isRecorded(uri)) return;
    this.touched.add(this.relative(uri)!);
    this.schedule();
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      // One update at a time; events that arrive meanwhile schedule the next one.
      this.updating = (this.updating ?? Promise.resolve())
        .then(() => this.updateLive())
        .catch((error: Error) => this.controller.output.appendLine(`Could not update the recording panel: ${error.message}`));
    }, LIVE_DELAY_MS);
  }

  private async updateLive(): Promise<void> {
    const recording = this.recording;
    if (!recording || !this.root) return;
    const base = this.base;
    const files = [...this.touched];
    this.touched.clear();
    let live = this.live;
    // A folder that was created, renamed or deleted may be reported as one event.
    for (const file of files) {
      if (this.rescan) break;
      const stat = await fs.stat(path.join(base, file)).catch(() => undefined);
      if (stat?.isDirectory() || (!stat && Object.keys(live?.files ?? {}).some((name) => name.startsWith(`${file}/`)))) this.rescan = true;
    }
    if (!live || this.rescan) {
      this.rescan = false;
      live = await captureRecording(this.root, recording, this.controller.configFile());
      for (const document of vscode.workspace.textDocuments) if (document.isDirty && this.isRecorded(document.uri)) files.push(this.relative(document.uri)!);
    }
    const next: Capture = { files: { ...live.files }, skipped: live.skipped.filter((file) => !files.includes(file)) };
    for (const file of new Set(files)) {
      const uri = vscode.Uri.file(path.join(base, file));
      const dirty = vscode.workspace.textDocuments.find((document) => document.isDirty && !document.isClosed && document.uri.toString() === uri.toString());
      const content = dirty ? recordedFile(dirty.getText()) : await captureFile(base, file);
      if (content) next.files[file] = content;
      else {
        delete next.files[file];
        if (await exists(uri.fsPath)) next.skipped.push(file);
      }
    }
    next.skipped.sort();
    // Finished or discarded in the meantime.
    if (this.root === undefined || this.recording?.workingDirectory !== recording.workingDirectory) return;
    this.live = next;
    this.showStatus();
    this.changed.fire();
  }

  private clear(): void {
    this.unwatch();
    this.live = undefined;
    this.recording = undefined;
    this.root = undefined;
  }

  private async refresh(): Promise<void> {
    await vscode.commands.executeCommand('setContext', CONTEXT_RECORDING, this.isRecording);
    this.showStatus();
    this.changed.fire();
  }

  private showStatus(): void {
    if (!this.isRecording) {
      this.statusItem.hide();
      return;
    }
    const files = Object.keys(this.liveChanges).length;
    const waiting = files > 0 ? t(' · {0} changed file{1}', files, files === 1 ? '' : 's') : '';
    this.statusItem.text = t('$(circle-large-filled) Recording · {0} step{1}{2}', this.stepCount, this.stepCount === 1 ? '' : 's', waiting);
    this.statusItem.tooltip = t('Click after finishing a step to record it. Run "Finish Recording" when you are done.');
    this.statusItem.show();
  }
}

function required(value: string): string | undefined {
  return value.trim() === '' ? t('Enter a title.') : undefined;
}

function listFiles(files: string[]): string {
  const shown = files.slice(0, 15).map((file) => `• ${file}`);
  if (files.length > 15) shown.push(t('… and {0} more', files.length - 15));
  return shown.join('\n');
}
