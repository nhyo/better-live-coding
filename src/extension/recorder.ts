/**
 * Recording commands, status bar item and dialogs on top of
 * `presentation/recording.ts`. Recording never edits the recorded files; it
 * only saves unsaved editors of the recorded folder so their content counts.
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { exists } from '../checkpoints/fileStore';
import { DEFAULT_RECORDING_EXCLUDE, Recording, RecordedStep, captureRecording, discardRecording, finishRecording, loadRecording, pendingChanges, recordStep, startRecording, undoStep } from '../presentation/recording';
import { isInside, isSensitivePath } from '../utilities/paths';
import type { Controller } from './controller';

const CONTEXT_RECORDING = 'betterLiveCoding.recording';

export class Recorder implements vscode.Disposable {
  private recording: Recording | undefined;
  private root: string | undefined;
  private busy = false;
  private readonly statusItem: vscode.StatusBarItem;

  constructor(private readonly controller: Controller) {
    this.statusItem = vscode.window.createStatusBarItem('betterLiveCoding.recording', vscode.StatusBarAlignment.Left, 101);
    this.statusItem.name = 'Better Live Coding Recording';
    this.statusItem.command = 'betterLiveCoding.recordStep';
  }

  dispose(): void {
    this.statusItem.dispose();
  }

  get isRecording(): boolean {
    return this.recording !== undefined;
  }

  get stepCount(): number {
    return this.recording?.steps.length ?? 0;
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
        vscode.window.showWarningMessage('Exit presentation mode before recording.');
        return;
      }
      await this.resume();
      if (this.recording) {
        vscode.window.showInformationMessage('A recording is already in progress. Use "Record Step" after each finished step.');
        return;
      }
      const folder = await this.controller.pickFolder(false);
      if (!folder) {
        vscode.window.showErrorMessage('Open a project folder before recording.');
        return;
      }
      const root = folder.uri.fsPath;
      const workingDirectory = options.workingDirectory ?? (await this.pickWorkingDirectory(folder));
      if (workingDirectory === undefined) return;
      const configFile = this.controller.configFile();
      if (await exists(path.join(root, configFile))) {
        const choice = await vscode.window.showWarningMessage(
          'This folder already has a presentation. Record a new one?',
          { modal: true, detail: `${configFile} stays as it is until you finish the recording. It is then renamed to a backup, never overwritten.` },
          'Start Recording'
        );
        if (choice !== 'Start Recording') return;
      }
      await this.saveEditors(path.resolve(root, workingDirectory));
      const { recording, skipped } = await startRecording(root, { workingDirectory, exclude: this.exclude(), configFile });
      this.recording = recording;
      this.root = root;
      await this.refresh();
      this.controller.output.appendLine(`Recording started: ${Object.keys(recording.initial).length} text files in ${workingDirectory}.`);
      if (skipped.length > 0) this.controller.output.appendLine(`  Not recorded (binary, not UTF-8 or too large): ${skipped.join(', ')}`);
      vscode.window.showInformationMessage('Recording. Write code as usual and run "Record Step" whenever a step is finished.');
    });
  }

  /** `title` skips the input box (used by tests and other extensions). */
  record(title?: string): Promise<void> {
    return this.exclusive(async () => {
      if (!(await this.requireRecording())) return;
      const { changes } = await this.pending();
      if (Object.keys(changes).length === 0) {
        vscode.window.showInformationMessage('Nothing changed since the last recorded step.');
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
        vscode.window.showInformationMessage('There is no recorded step to undo.');
        return;
      }
      this.recording = await undoStep(this.root!, this.recording!);
      await this.refresh();
      vscode.window.showInformationMessage(`Removed the mark "${last.title}". Your files are unchanged; its changes belong to the next step you record.`);
    });
  }

  finish(title?: string): Promise<void> {
    return this.exclusive(async () => {
      if (!(await this.requireRecording())) return;
      const { changes } = await this.pending();
      const files = Object.keys(changes);
      if (files.length > 0) {
        const choice = await vscode.window.showWarningMessage(
          'There are changes that do not belong to a step yet.',
          { modal: true, detail: listFiles(files) },
          'Record as Last Step',
          ...(this.stepCount > 0 ? ['Finish Without Them'] : [])
        );
        if (!choice) return;
        if (choice === 'Record as Last Step' && !(await this.recordChanges(changes))) return;
      }
      if (this.stepCount === 0) {
        vscode.window.showInformationMessage('Nothing has been recorded yet.');
        return;
      }
      const name =
        typeof title === 'string'
          ? title
          : await vscode.window.showInputBox({ title: 'Finish Recording', prompt: 'Title of the presentation', value: path.basename(this.root!), validateInput: required });
      if (!name) return;
      const steps = this.stepCount;
      const root = this.root!;
      const configFile = this.controller.configFile();
      const result = await finishRecording(root, this.recording!, name.trim(), configFile);
      this.clear();
      await this.refresh();
      this.controller.output.appendLine(`Recording finished: ${steps} step(s), wrote ${result.written.join(', ')}.`);
      if (result.backups.length > 0) this.controller.output.appendLine(`  Previous files kept as ${result.backups.join(', ')}.`);
      const message = `Created a presentation with ${steps} step(s).${result.backups.length > 0 ? ` The previous one was kept as ${result.backups[0]}.` : ''}`;
      // Not awaited: the command is done, the buttons are optional follow-ups.
      void vscode.window.showInformationMessage(message, 'Play from the Beginning', 'Open presentation.json').then(async (choice) => {
        if (choice === 'Play from the Beginning') await vscode.commands.executeCommand('betterLiveCoding.restartAll');
        if (choice === 'Open presentation.json') await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(root, configFile)));
      });
    });
  }

  discard(): Promise<void> {
    return this.exclusive(async () => {
      if (!(await this.requireRecording())) return;
      const choice = await vscode.window.showWarningMessage(
        `Discard the recording with ${this.stepCount} step(s)?`,
        { modal: true, detail: 'The recorded steps are deleted and cannot be recovered. Your project files are not changed.' },
        'Discard Recording'
      );
      if (choice !== 'Discard Recording') return;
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
    if (!this.recording) vscode.window.showInformationMessage('No recording is in progress. Run "Better Live Coding: Start Recording" first.');
    return this.isRecording;
  }

  private async recordChanges(changes: RecordedStep['changes'], given?: string): Promise<boolean> {
    const files = Object.keys(changes);
    const title =
      given ??
      (await vscode.window.showInputBox({
        title: `Record Step ${this.stepCount + 1}`,
        prompt: `What did you just add? (${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''})`,
        placeHolder: 'Add the upload button',
        ignoreFocusOut: true,
        validateInput: required
      }));
    if (!title?.trim()) return false;
    this.recording = await recordStep(this.root!, this.recording!, title.trim(), changes);
    await this.refresh();
    this.controller.output.appendLine(`Recorded step ${this.stepCount} "${title.trim()}": ${files.join(', ')}`);
    vscode.window.setStatusBarMessage(`✓ Recorded step ${this.stepCount}: ${title.trim()}`, 4000);
    return true;
  }

  private async pending(): Promise<{ changes: RecordedStep['changes'] }> {
    const recording = this.recording!;
    await this.saveEditors(path.resolve(this.root!, recording.workingDirectory));
    return { changes: pendingChanges(recording, await captureRecording(this.root!, recording, this.controller.configFile())) };
  }

  private async saveEditors(base: string): Promise<void> {
    for (const document of vscode.workspace.textDocuments) {
      if (!document.isDirty || document.uri.scheme !== 'file' || !isInside(base, document.uri.fsPath)) continue;
      if (isSensitivePath(path.relative(base, document.uri.fsPath).replace(/\\/g, '/'))) continue;
      if (!(await document.save())) throw new Error(`Could not save ${path.basename(document.uri.fsPath)}; nothing was recorded.`);
    }
  }

  private async pickWorkingDirectory(folder: vscode.WorkspaceFolder): Promise<string | undefined> {
    const picked = await vscode.window.showQuickPick(
      [
        { label: 'Whole workspace folder', description: folder.name, whole: true },
        { label: 'Choose a subfolder…', description: 'For large projects or a single package', whole: false }
      ],
      { title: 'Start Recording', placeHolder: 'Which files do you want to record?' }
    );
    if (!picked) return undefined;
    if (picked.whole) return '.';
    const target = (
      await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, defaultUri: folder.uri, title: 'Folder to record', openLabel: 'Record This Folder' })
    )?.[0];
    if (!target) return undefined;
    if (!isInside(folder.uri.fsPath, target.fsPath)) throw new Error('The folder must be inside the workspace folder.');
    return path.relative(folder.uri.fsPath, target.fsPath).replace(/\\/g, '/') || '.';
  }

  private exclude(): string[] {
    const value = vscode.workspace.getConfiguration('betterLiveCoding').get<unknown>('recordingExclude');
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : DEFAULT_RECORDING_EXCLUDE;
  }

  private clear(): void {
    this.recording = undefined;
    this.root = undefined;
  }

  private async refresh(): Promise<void> {
    await vscode.commands.executeCommand('setContext', CONTEXT_RECORDING, this.isRecording);
    if (!this.isRecording) {
      this.statusItem.hide();
      return;
    }
    this.statusItem.text = `$(circle-large-filled) Recording · ${this.stepCount} step${this.stepCount === 1 ? '' : 's'}`;
    this.statusItem.tooltip = 'Click after finishing a step to record it. Run "Finish Recording" when you are done.';
    this.statusItem.show();
  }
}

function required(value: string): string | undefined {
  return value.trim() === '' ? 'Enter a title.' : undefined;
}

function listFiles(files: string[]): string {
  const shown = files.slice(0, 15).map((file) => `• ${file}`);
  if (files.length > 15) shown.push(`… and ${files.length - 15} more`);
  return shown.join('\n');
}
