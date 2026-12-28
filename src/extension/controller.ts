/**
 * VS Code controller: commands, dialogs, status bar, context keys and the
 * preview panel on top of the host-independent PresentationSession.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CONFIG_DIRECTORY, CONFIG_FILE } from '../config/load';
import { identifyByManifest, CheckpointManifest } from '../checkpoints/checkpoints';
import { copyTree, exists } from '../checkpoints/fileStore';
import { generateCandidateFile, generateCheckpointFiles } from '../checkpoints/generate';
import { estimateSteps } from '../engine/estimate';
import { SPEEDS, playbackClock } from '../engine/host';
import { PacingSettings, resolvePacing } from '../engine/pacing';
import { hasStoredStart } from '../presentation/editSteps';
import { MANIFEST, Project, formatDiagnostic, loadProject, validateProject } from '../presentation/project';
import { PreviewState, formatDuration, statusText } from '../presentation/preview';
import { RehearsalClock, RunTiming, StepTimes } from '../presentation/rehearsal';
import { NextResult, PresentationSession, SavedSession, SessionStore } from '../presentation/session';
import { CONFIG_README, STARTER_PRESENTATION } from '../presentation/template';
import { isInside } from '../utilities/paths';
import { VscodeHost } from './vscodeHost';
import { Resolution } from '../presentation/improvise';
import { PracticeFile, checkFiles } from '../presentation/practice';
import { t } from '../utilities/l10n';

const CONTEXT_ACTIVE = 'betterLiveCoding.presentationMode';
const CONTEXT_PRACTICE = 'betterLiveCoding.practiceMode';
const CONTEXT_RUNNING = 'betterLiveCoding.running';
/** Shows the play buttons of the recording panel. */
const CONTEXT_AVAILABLE = 'betterLiveCoding.presentationAvailable';
/** Read-only documents with the solution of the current practice step. */
const SPEED_KEY = 'betterLiveCoding.speed';
const TIMES_KEY = 'betterLiveCoding.times:';
const SOLUTION_SCHEME = 'better-live-coding-solution';
/** Pause in typing before a practice step is checked. */
const PRACTICE_DELAY_MS = 300;
/** 0 = which files, 1 = which lines, 2 = the code. */
const MAX_HINT = 2;

export class Controller implements vscode.Disposable {
  private session: PresentationSession | undefined;
  private host: VscodeHost | undefined;
  private project: Project | undefined;
  private active = false;
  /** With `active`: the learner writes the steps and Enter keeps its normal meaning. */
  private practicing = false;
  private practice: { hint: number; files: PracticeFile[] } = { hint: 0, files: [] };
  private practiceTimer: NodeJS.Timeout | undefined;
  private practiceWatcher: vscode.Disposable | undefined;
  private practiceCheck: Promise<void> = Promise.resolve();
  private solutionRevision = 0;
  /** Typing time per step of the project it was computed for. */
  private estimates: { project: Project; steps: number[] } | undefined;
  private readonly clock = new RehearsalClock();
  presentationAvailable = false;
  /** Set on activation; a presentation must not rewrite files that are being recorded. */
  recorder: { readonly isRecording: boolean; resume(): Promise<void> } | undefined;
  readonly output: vscode.OutputChannel;
  private readonly statusItem: vscode.StatusBarItem;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly preview: { update(state: PreviewState | undefined): void }
  ) {
    this.output = vscode.window.createOutputChannel('Better Live Coding');
    this.statusItem = vscode.window.createStatusBarItem('betterLiveCoding.status', vscode.StatusBarAlignment.Left, 100);
    this.statusItem.name = 'Better Live Coding';
    this.statusItem.command = 'betterLiveCoding.nextStep';
    this.disposables.push(
      this.output,
      this.statusItem,
      vscode.workspace.onDidChangeTextDocument((event) => this.onDocumentChanged(event)),
      vscode.workspace.registerTextDocumentContentProvider(SOLUTION_SCHEME, { provideTextDocumentContent: (uri) => this.solutionText(uri) }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.watchPresentation()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('betterLiveCoding.presentationFile')) this.watchPresentation();
      })
    );
    this.watchPresentation();
  }

  private presentationWatchers: vscode.Disposable[] = [];

  /** Keeps the play buttons in step with the presentation file appearing or disappearing. */
  private watchPresentation(): void {
    for (const item of this.presentationWatchers) item.dispose();
    this.presentationWatchers = (vscode.workspace.workspaceFolders ?? []).flatMap((folder) => {
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, this.configFile()), false, true, false);
      return [watcher, watcher.onDidCreate(() => this.refreshAvailability()), watcher.onDidDelete(() => this.refreshAvailability())];
    });
    void this.refreshAvailability();
  }

  async refreshAvailability(): Promise<void> {
    const found = await Promise.all((vscode.workspace.workspaceFolders ?? []).map((folder) => exists(path.join(folder.uri.fsPath, this.configFile()))));
    this.presentationAvailable = found.includes(true);
    await vscode.commands.executeCommand('setContext', CONTEXT_AVAILABLE, this.presentationAvailable);
  }

  dispose(): void {
    this.stopWatchingPractice();
    for (const item of [...this.disposables, ...this.presentationWatchers]) item.dispose();
  }

  // ---------------------------------------------------------------- commands

  async initialize(): Promise<void> {
    const folder = await this.pickFolder(false);
    if (!folder) return;
    const root = folder.uri.fsPath;
    const configDirectory = path.join(root, CONFIG_DIRECTORY);
    const configFile = path.join(root, CONFIG_FILE);
    if (await exists(configFile)) {
      const choice = await vscode.window.showWarningMessage(
        t('{0} already exists. Initialization never overwrites an existing presentation.', CONFIG_FILE),
        t('Open Existing'),
        t('Add Missing Files Only')
      );
      if (choice === t('Open Existing')) {
        await vscode.window.showTextDocument(vscode.Uri.file(configFile));
        return;
      }
      if (choice !== t('Add Missing Files Only')) return;
    } else if (await exists(configDirectory)) {
      const choice = await vscode.window.showWarningMessage(
        t('{0}/ already exists without presentation.json. Create the missing files?', CONFIG_DIRECTORY),
        t('Create Missing Files'),
        t('Cancel')
      );
      if (choice !== t('Create Missing Files')) return;
    }
    await fs.mkdir(path.join(configDirectory, 'checkpoints'), { recursive: true });
    const schemaSource = path.join(this.context.extensionPath, 'schemas', 'presentation.schema.json');
    await writeIfMissing(configFile, `${JSON.stringify(STARTER_PRESENTATION, null, 2)}\n`);
    await writeIfMissing(path.join(configDirectory, 'presentation.schema.json'), await fs.readFile(schemaSource, 'utf8'));
    await writeIfMissing(path.join(configDirectory, 'README.md'), CONFIG_README);
    await writeIfMissing(path.join(configDirectory, 'checkpoints', '.gitkeep'), '');
    await vscode.window.showTextDocument(vscode.Uri.file(configFile), { preview: false });
    vscode.window.showInformationMessage(
      t('Presentation created. Set workspace.workingDirectory and the files you present, then run "Generate Checkpoints" and "Validate Presentation".')
    );
  }

  startPractice(): Promise<boolean> {
    return this.start(true);
  }

  async start(practice = false): Promise<boolean> {
    if (this.active && this.practicing !== practice) {
      vscode.window.showWarningMessage(practice ? t('Exit presentation mode before practicing.') : t('Exit practice mode before presenting.'));
      return false;
    }
    if (this.active) {
      vscode.window.showInformationMessage(t('Better Live Coding presentation mode is already active.'));
      return true;
    }
    await this.recorder?.resume();
    if (this.recorder?.isRecording) {
      vscode.window.showWarningMessage(t('A recording is in progress. Finish or discard it before presenting.'));
      return false;
    }
    const folder = await this.pickFolder(true);
    if (!folder) {
      vscode.window.showErrorMessage(t('No {0} found. Run "Better Live Coding: Initialize Presentation" first.', this.configFile()));
      return false;
    }
    const root = folder.uri.fsPath;
    let { project, diagnostics } = await loadProject(root, { configFile: this.configFile() });
    const workspaceConfig = project?.presentation.workspace;
    if (project && !project.workingDirectoryExists && workspaceConfig?.initialDirectory) {
      const choice = await vscode.window.showInformationMessage(
        t('Working directory "{0}" does not exist. Create it as a copy of "{1}"?', workspaceConfig.workingDirectory, workspaceConfig.initialDirectory),
        { modal: true, detail: t('Environment files, credentials, node_modules and VCS folders are never copied.') },
        t('Create Working Directory')
      );
      if (choice !== t('Create Working Directory')) return false;
      const copied = await copyTree(path.resolve(root, workspaceConfig.initialDirectory), project.workingDirectory);
      this.output.appendLine(`Created ${workspaceConfig.workingDirectory} with ${copied.length} files from ${workspaceConfig.initialDirectory}.`);
      ({ project, diagnostics } = await loadProject(root, { configFile: this.configFile() }));
    }
    this.logDiagnostics(t('Start Presentation Mode'), diagnostics);
    if (!project?.checkpoints || diagnostics.some((item) => item.severity === 'error')) {
      const errors = diagnostics.filter((item) => item.severity === 'error');
      const choice = await vscode.window.showErrorMessage(
        t('The presentation cannot start: {0}{1}', errors[0]?.message ?? t('unknown error'), errors.length > 1 ? t(' (+{0} more)', errors.length - 1) : ''),
        t('Show Details')
      );
      if (choice === t('Show Details')) this.output.show(true);
      return false;
    }
    this.project = project;
    this.clock.stop();
    this.host = new VscodeHost(project.workingDirectory, (text) => this.updateStatus(text), this.output);
    const store = this.sessionStore(root, practice);
    this.session = new PresentationSession({
      presentation: project.presentation,
      checkpoints: project.checkpoints,
      host: this.host,
      clock: playbackClock(() => this.speed),
      settings: this.pacing(),
      store
    });

    let { index, saved } = await this.session.detectCheckpoint();
    if (index === -1 && practice && saved && !saved.running) {
      // The learner was in the middle of a step, or formats the code differently.
      index = saved.completedSteps;
      this.session.machine.restore(index);
    } else if (index === -1) {
      const manifestIndex = await this.manifestCheckpoint(root);
      const fallback = manifestIndex >= 0 ? manifestIndex : saved ? Math.min(saved.completedSteps, project.checkpoints.steps.length) : 0;
      const files = await this.session.filesChangedBy(fallback);
      // Between two steps the difference can only be the presenter's own edits.
      const resumable = saved !== undefined && !saved.running;
      const label = this.checkpointLabel(fallback);
      const choice = await vscode.window.showWarningMessage(
        t('The presentation files do not match any checkpoint{0}. Restore {1}?', saved?.running ? t(' (a step was interrupted)') : '', label),
        { modal: true, detail: t('Only these declared files will be rewritten:\n{0}\n\nNo other file is touched.', files.map((file) => `• ${file}`).join('\n')) },
        t('Restore'),
        ...(resumable ? [t('Keep My Edits')] : [])
      );
      if (choice === t('Keep My Edits') && resumable) {
        index = saved!.completedSteps;
        this.session.machine.restore(index);
        for (const file of await this.session.filesChangedBy(index)) this.session.noteExternalChange(file);
      } else if (choice === t('Restore')) {
        await this.session.restore(fallback);
        index = fallback;
      } else {
        this.session = undefined;
        return false;
      }
    } else {
      this.session.machine.restore(index);
    }

    if (practice && !this.session.nextStep) {
      const files = await this.session.filesChangedBy(0);
      const choice = await vscode.window.showInformationMessage(
        t('The files already contain the finished code. Practice from the beginning?'),
        { modal: true, detail: t('Files that will be rewritten:\n{0}', files.map((file) => `• ${file}`).join('\n')) },
        t('Practice from the Beginning')
      );
      if (choice !== t('Practice from the Beginning')) {
        this.session = undefined;
        return false;
      }
      await this.session.restore(0);
      index = 0;
    }

    this.active = true;
    this.practicing = practice;
    await this.setContext();
    if (!vscode.window.activeTextEditor) {
      // Give Enter a focused editor to work with; later file switches happen only on Enter.
      const first = this.session.nextStep?.step.operations.find((operation) => operation.type !== 'createFile')?.file;
      if (first && (await this.host.readFile(first)) !== undefined) await this.host.openFile(first);
    }
    if (practice) {
      this.watchPractice(project.workingDirectory);
      await this.updatePractice(true);
      this.output.appendLine(`Practice of "${project.presentation.title}" started at ${this.checkpointLabel(index)}.`);
      await vscode.commands.executeCommand('betterLiveCoding.preview.focus');
      await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
      return true;
    }
    this.updateStatus();
    this.refreshPreview();
    this.output.appendLine(`Presentation "${project.presentation.title}" started at ${this.checkpointLabel(index)}.`);
    const next = this.session.nextStep;
    vscode.window.setStatusBarMessage(
      next ? t('Better Live Coding ready · press Enter for "{0}"', next.step.title) : t('Better Live Coding · all steps complete. Use Restart or Restore Checkpoint.'),
      6000
    );
    return true;
  }

  get presenting(): boolean {
    return this.active;
  }

  async nextStep(resolution?: Resolution): Promise<void> {
    if (!this.active || !this.session) {
      if (await this.start()) return;
      return;
    }
    // Reject a second Enter synchronously while a step runs.
    if (this.session.running) {
      vscode.window.setStatusBarMessage(t('Better Live Coding: a step is already running.'), 1500);
      return;
    }
    if (this.practicing) {
      vscode.window.setStatusBarMessage(t('Practice mode: write the step yourself, or let the extension show it.'), 4000);
      return;
    }
    if (!this.session.nextStep) {
      vscode.window.showInformationMessage(t('All presentation steps are complete.'));
      return;
    }
    this.clock.begin(this.session.machine.completedSteps, Date.now());
    const pending = this.session.next(resolution);
    await this.setContext();
    this.refreshPreview();
    const result = await pending;
    await this.setContext();
    await this.handleResult(result);
  }

  private async handleResult(result: NextResult): Promise<void> {
    const session = this.session;
    if (!session) return;
    switch (result.status) {
      case 'ignored':
        return;
      case 'finished':
        vscode.window.showInformationMessage(t('All presentation steps are complete.'));
        break;
      case 'conflict': {
        const choice = await vscode.window.showWarningMessage(
          t('Your edits overlap the step "{0}". Which version should stay there?', result.step.step.title),
          { modal: true, detail: result.conflicts.slice(0, 3).map((item) => t('{0}\nYour version:\n{1}\n\nScript:\n{2}', item.file, excerpt(item.mine), excerpt(item.script))).join('\n\n') },
          t('Keep Mine'),
          t('Use the Script')
        );
        if (choice && this.active) {
          await this.nextStep(choice === t('Keep Mine') ? 'mine' : 'script');
          return;
        }
        break;
      }
      case 'error': {
        this.output.appendLine(`ERROR in step "${result.step.step.id}": ${result.message}`);
        const choice = await vscode.window.showErrorMessage(
          t('Step "{0}" stopped: {1}', result.step.step.title, result.message),
          { modal: true, detail: result.files.length ? t('Changed files: {0}', result.files.join(', ')) : undefined },
          t('Undo This Step')
        );
        if (choice) await session.rollBack();
        break;
      }
      case 'aborted':
        this.output.appendLine(`Step "${result.step.step.id}" interrupted and undone.`);
        break;
      case 'skipped':
      case 'completed': {
        this.output.appendLine(`Step "${result.step.step.id}" ${result.status} · now at ${this.checkpointLabel(result.checkpoint)}.`);
        if (session.improvised.length > 0) this.output.appendLine(`Kept your edits in ${session.improvised.join(', ')}.`);
        if (this.practicing) break;
        const next = session.nextStep;
        if (!next) await this.saveTimes();
        if (next) vscode.window.setStatusBarMessage(t('✓ {0} · Enter for "{1}"', result.step.step.title, next.step.title), 5000);
        else if (session.improvised.length > 0) vscode.window.showInformationMessage(t('All live-coding steps are complete. Your own edits were kept.'));
        else vscode.window.showInformationMessage(t('All live-coding steps are complete and verified.'));
        break;
      }
    }
    if (this.practicing) await this.updatePractice(true);
    this.updateStatus();
    this.refreshPreview();
  }

  async pauseResume(): Promise<void> {
    const paused = this.session?.togglePause();
    if (paused === undefined) {
      vscode.window.setStatusBarMessage(t('Better Live Coding: no step is typing.'), 2000);
      return;
    }
    if (paused) {
      await this.host?.hideWidgets();
      this.updateStatus(t('Paused · {0} to resume', process.platform === 'darwin' ? 'Cmd+Alt+P' : 'Ctrl+Alt+P'));
    } else {
      this.updateStatus(t('Resumed'));
    }
    this.refreshPreview();
  }

  async skip(): Promise<void> {
    if (!this.session?.skip()) {
      vscode.window.setStatusBarMessage(t('Better Live Coding: no running step to skip.'), 2000);
      return;
    }
    this.updateStatus(t('Completing step from its checkpoint'));
  }

  async restartStep(): Promise<void> {
    if (!this.active || !this.session) return;
    if (this.practicing) return this.resetPracticeStep();
    const files = await this.session.unexpectedFiles();
    if (files.length > 0) {
      const choice = await vscode.window.showWarningMessage(
        t('Restart the current step and discard the edits made since its checkpoint?'),
        { modal: true, detail: t('Files that will be rewritten:\n{0}', files.map((file) => `• ${file}`).join('\n')) },
        t('Restart Step')
      );
      if (choice !== t('Restart Step') || !this.active || !this.session) return;
    }
    const pending = this.session.restartStep();
    await this.setContext();
    const result = await pending;
    await this.setContext();
    await this.handleResult(result);
  }

  async restartAll(): Promise<void> {
    if (!this.active || !this.session) {
      if (!(await this.start())) return;
    }
    const session = this.session!;
    const files = await session.filesChangedBy(0);
    const choice = await vscode.window.showWarningMessage(
      t('Restart from the initial checkpoint?'),
      {
        modal: true,
        detail: files.length ? t('Only declared files are rewritten:\n{0}', files.map((file) => `• ${file}`).join('\n')) : t('All declared files already match the initial checkpoint.')
      },
      t('Restart')
    );
    if (choice !== t('Restart')) return;
    await session.restore(0);
    await this.setContext();
    if (this.practicing) await this.updatePractice(true);
    this.updateStatus();
    this.refreshPreview();
  }

  async restoreCheckpoint(): Promise<void> {
    if (!this.active || !this.session) {
      if (!(await this.start())) return;
    }
    const session = this.session!;
    const items = session.checkpoints.states.map((_, index) => ({
      label: this.checkpointLabel(index),
      description: index === session.machine.completedSteps ? t('current') : index === session.steps.length ? t('final') : '',
      index
    }));
    const picked = await vscode.window.showQuickPick(items, { placeHolder: t('Restore a checkpoint (only declared files are written)') });
    if (!picked) return;
    await session.interrupt('restore checkpoint');
    const files = await session.filesChangedBy(picked.index);
    if (files.length > 0) {
      const confirm = await vscode.window.showWarningMessage(
        t('Restore {0}?', picked.label),
        { modal: true, detail: t('Files that will be rewritten:\n{0}', files.map((file) => `• ${file}`).join('\n')) },
        t('Restore')
      );
      if (confirm !== t('Restore')) return;
    }
    await session.restore(picked.index);
    await this.setContext();
    if (this.practicing) await this.updatePractice(true);
    this.updateStatus();
    this.refreshPreview();
  }

  /**
   * Brings the working files to a checkpoint without starting the presentation. `confirmed` skips the
   * question. Undefined when the user declined.
   */
  async goTo(root: string, index: number, confirmed = false): Promise<Project | undefined> {
    const { project, diagnostics } = await loadProject(root, { configFile: this.configFile() });
    if (!project?.checkpoints) throw new Error(diagnostics.find((item) => item.severity === 'error')?.message ?? t('unknown error'));
    if (!project.workingDirectoryExists) throw new Error(t('Working directory "{0}" does not exist.', project.presentation.workspace?.workingDirectory));
    if (!hasStoredStart(project)) throw new Error(t('Run "Better Live Coding: Generate Checkpoints" first, while the files are in their starting state.'));
    const host = new VscodeHost(project.workingDirectory, () => undefined, this.output);
    const session = new PresentationSession({ presentation: project.presentation, checkpoints: project.checkpoints, host, clock: playbackClock(() => this.speed), settings: this.pacing() });
    const files = await session.filesChangedBy(index);
    const unsaved = files.find((file) => vscode.workspace.textDocuments.some((document) => document.isDirty && host.relative(document.uri) === file));
    if (unsaved) throw new Error(t('Save {0} first; it has unsaved changes.', unsaved));
    if (files.length > 0 && !confirmed) {
      const unknown = (await session.detectCheckpoint()).index === -1;
      const choice = await vscode.window.showWarningMessage(
        t('Switch your files to the state at this point?'),
        {
          modal: true,
          detail: [
            ...(unknown ? [t('They contain code that is not part of the presentation. It will be lost unless you commit or copy it first.')] : []),
            t('Files that will be rewritten:\n{0}', files.map((file) => `• ${file}`).join('\n'))
          ].join('\n\n')
        },
        t('Switch Files')
      );
      if (choice !== t('Switch Files')) return undefined;
    }
    await session.restore(index);
    return project;
  }

  async exit(): Promise<void> {
    if (!this.active) return;
    await this.session?.exit();
    this.active = false;
    this.practicing = false;
    this.clock.stop();
    this.stopWatchingPractice();
    await this.setContext();
    this.statusItem.hide();
    this.refreshPreview();
    this.output.appendLine('Presentation or practice mode stopped. Enter behaves normally.');
  }

  // ---------------------------------------------------------------- practice

  /** Each call gives a stronger hint for the current step. */
  async practiceHint(): Promise<void> {
    if (!this.practicing || !this.session?.nextStep || this.session.running) return;
    await this.updatePractice();
    this.practice.hint = Math.min(this.practice.hint + 1, MAX_HINT);
    this.refreshPreview();
    await vscode.commands.executeCommand('betterLiveCoding.preview.focus');
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  }

  /** Compares the learner's file with the solution of the current step. */
  async practiceCompare(): Promise<void> {
    if (!this.practicing || !this.session?.nextStep || !this.project) return;
    await this.updatePractice();
    const [first] = this.practice.files;
    const next = this.session.nextStep;
    if (!first || !next) return;
    this.solutionRevision += 1;
    const solution = vscode.Uri.from({ scheme: SOLUTION_SCHEME, path: `/${first.file}`, query: `${next.index + 1}&${this.solutionRevision}` });
    const mine = first.kind === 'create' ? solution.with({ query: `-1&${this.solutionRevision}` }) : vscode.Uri.file(path.resolve(this.project.workingDirectory, first.file));
    await vscode.commands.executeCommand('vscode.diff', mine, solution, t('{0} (yours ↔ solution)', path.posix.basename(first.file)), { preview: true });
  }

  private solutionText(uri: vscode.Uri): string {
    return this.session?.checkpoints.states[Number(uri.query.split('&')[0])]?.[uri.path.slice(1)] ?? '';
  }

  /** Types the current step for the learner, starting from its scripted beginning. */
  async practiceSolution(): Promise<void> {
    const session = this.session;
    if (!this.practicing || !session?.nextStep || session.running) return;
    const index = session.machine.completedSteps;
    if (!(await this.confirmPracticeReset(t('Let the extension write the step "{0}"?', session.nextStep.step.title), t('Write This Step')))) return;
    if (!this.practicing || session.machine.completedSteps !== index || session.running) return;
    await session.restore(index);
    const pending = session.next();
    await this.setContext();
    this.updateStatus();
    this.refreshPreview();
    const result = await pending;
    await this.setContext();
    await this.handleResult(result);
  }

  private async resetPracticeStep(): Promise<void> {
    const session = this.session!;
    await session.interrupt('reset practice step');
    const index = session.machine.completedSteps;
    if (!(await this.confirmPracticeReset(t('Start this step again?'), t('Start Again')))) return;
    if (!this.practicing || session.machine.completedSteps !== index) return;
    await session.restore(index);
    await this.updatePractice(true);
  }

  private async confirmPracticeReset(question: string, action: string): Promise<boolean> {
    const files = await this.session!.filesChangedBy(this.session!.machine.completedSteps);
    if (files.length === 0) return true;
    const detail = t('Your code in these files is replaced by the script up to this step:\n{0}', files.map((file) => `• ${file}`).join('\n'));
    return (await vscode.window.showWarningMessage(question, { modal: true, detail }, action)) === action;
  }

  private watchPractice(workingDirectory: string): void {
    this.stopWatchingPractice();
    // Editors report typing; the watcher adds files that are created, deleted or renamed.
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(workingDirectory), '**/*'));
    const changed = (uri: vscode.Uri) => {
      const file = this.host?.relative(uri);
      if (file && this.session?.checkpoints.files.includes(file)) this.schedulePracticeCheck();
    };
    this.practiceWatcher = vscode.Disposable.from(watcher, watcher.onDidCreate(changed), watcher.onDidChange(changed), watcher.onDidDelete(changed));
  }

  private stopWatchingPractice(): void {
    clearTimeout(this.practiceTimer);
    this.practiceWatcher?.dispose();
    this.practiceWatcher = undefined;
  }

  private schedulePracticeCheck(): void {
    clearTimeout(this.practiceTimer);
    this.practiceTimer = setTimeout(() => {
      this.updatePractice().catch((error) => this.output.appendLine(`Practice check failed: ${(error as Error).message}`));
    }, PRACTICE_DELAY_MS);
  }

  /** Checks the current step and moves on for as long as steps are done. `restart` forgets the hints. */
  private updatePractice(restart = false): Promise<void> {
    // One check at a time: two at once could both count the same step.
    this.practiceCheck = this.practiceCheck.catch(() => undefined).then(async () => {
      const session = this.session;
      if (!this.practicing || !session || session.running) return;
      const shown = JSON.stringify(this.practice);
      if (restart) this.practice = { hint: 0, files: [] };
      let last: string | undefined;
      const saving: Promise<void>[] = [];
      const actual = await session.readActual();
      if (session.running || this.session !== session) return;
      for (;;) {
        const step = session.nextStep;
        this.practice.files = step ? checkFiles(session.checkpoints.files, actual, session.checkpoints.states[step.index + 1]) : [];
        if (!step || this.practice.files.length > 0) break;
        // Not awaited here: the step, its files and its hints must change together, however slow the storage is.
        saving.push(session.advance());
        this.practice.hint = 0;
        last = step.step.title;
        this.output.appendLine(`Practice step "${step.step.id}" done.`);
      }
      this.updateStatus();
      // Rendering resets the scroll position, so only when something is different.
      if (restart || last !== undefined || JSON.stringify(this.practice) !== shown) this.refreshPreview();
      await Promise.all(saving);
      if (last === undefined) return;
      const next = session.nextStep;
      if (next) vscode.window.setStatusBarMessage(t('✓ {0} · Next: {1}', last, next.step.title), 5000);
      else this.practiceComplete();
    });
    return this.practiceCheck;
  }

  private practiceComplete(): void {
    void vscode.window.showInformationMessage(t('Well done! You have written every step.'), t('Practice Again'), t('Exit')).then(async (choice) => {
      if (choice === t('Practice Again')) await vscode.commands.executeCommand('betterLiveCoding.restartAll');
      if (choice === t('Exit')) await vscode.commands.executeCommand('betterLiveCoding.exit');
    });
  }

  async validate(): Promise<void> {
    const folder = await this.pickFolder(true);
    if (!folder) {
      vscode.window.showErrorMessage(t('No {0} found in this workspace.', this.configFile()));
      return;
    }
    const report = await validateProject(folder.uri.fsPath, { configFile: this.configFile() });
    this.output.clear();
    this.output.appendLine(t('Validate Presentation · {0}', folder.name));
    this.output.appendLine(t('{0} chapters · {1} steps · {2} declared files', report.chapters, report.steps, report.files.length));
    this.output.appendLine(t('{0} error(s), {1} warning(s)', report.errors, report.warnings));
    if (report.finalVerified === true) this.output.appendLine(t('The final state matches the final directory.'));
    if (report.finalVerified === false) this.output.appendLine(t('The final state does NOT match the final directory.'));
    if (report.currentCheckpoint !== undefined && report.currentCheckpoint >= 0) {
      this.output.appendLine(t('The working directory is at checkpoint {0}.', report.currentCheckpoint));
    }
    for (const item of report.diagnostics) this.output.appendLine(formatDiagnostic(item));
    this.output.show(true);
    const summary = t('Validation: {0} error(s), {1} warning(s) · {2} steps simulated.', report.errors, report.warnings, report.steps);
    if (report.errors > 0) vscode.window.showErrorMessage(summary);
    else if (report.warnings > 0) vscode.window.showWarningMessage(summary);
    else vscode.window.showInformationMessage(summary);
  }

  async previewSteps(): Promise<void> {
    await this.preparePreview();
    await vscode.commands.executeCommand('betterLiveCoding.preview.focus');
  }

  /** Loads the presentation if none was used yet. */
  async preparePreview(): Promise<void> {
    if (!this.project) {
      const folder = await this.pickFolder(true);
      if (folder) {
        const { project } = await loadProject(folder.uri.fsPath, { configFile: this.configFile() });
        if (project?.checkpoints) this.project = project;
      }
    }
    this.refreshPreview();
  }

  /** Shows a presentation that was just changed. Its positions may differ, so nothing of the last session is kept. */
  async reloadPreview(root: string): Promise<void> {
    if (this.active) return;
    const { project } = await loadProject(root, { configFile: this.configFile() });
    this.session = undefined;
    this.project = project?.checkpoints ? project : undefined;
    this.refreshPreview();
  }

  /** Remembered per workspace; a change applies to the step that is being typed. */
  get speed(): number {
    const saved = this.context.workspaceState.get<number>(SPEED_KEY);
    return saved !== undefined && SPEEDS.includes(saved) ? saved : 1;
  }

  async changeSpeed(direction: 1 | -1): Promise<void> {
    const index = SPEEDS.indexOf(this.speed) + direction;
    await this.useSpeed(SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, index))]);
  }

  async setSpeed(): Promise<void> {
    if (!this.project && !this.active) {
      const folder = await this.pickFolder(true);
      if (folder) await this.reloadPreview(folder.uri.fsPath);
    }
    const total = this.typingTime(0);
    const picked = await vscode.window.showQuickPick(
      SPEEDS.map((speed) => ({
        label: `${speed === this.speed ? '$(check) ' : ''}${speed}×`,
        description: total === undefined ? undefined : t('about {0} of typing in total', formatDuration(total / speed)),
        speed
      })),
      { title: t('Playback Speed'), placeHolder: t('Your own pauses between the steps are not included') }
    );
    if (picked) await this.useSpeed(picked.speed);
  }

  private async useSpeed(speed: number): Promise<void> {
    await this.context.workspaceState.update(SPEED_KEY, speed);
    vscode.window.setStatusBarMessage(t('Playback speed {0}×', speed), 2500);
    this.refreshPreview();
  }

  /** The last run from the beginning to the end, compared with this one. */
  get run(): RunTiming {
    const project = this.project;
    if (!project?.checkpoints) return {};
    const last = this.context.workspaceState.get<StepTimes>(TIMES_KEY + project.root);
    return this.clock.compare(this.stepIds(), this.session?.machine.completedSteps ?? 0, last, Date.now());
  }

  private stepIds(): string[] {
    return this.project?.checkpoints?.steps.map((flat) => flat.step.id) ?? [];
  }

  private async saveTimes(): Promise<void> {
    const times = this.clock.finish(this.stepIds(), Date.now());
    if (times && this.project) await this.context.workspaceState.update(TIMES_KEY + this.project.root, times);
  }

  /** Milliseconds at normal speed from a step to the end, or for that step alone. */
  private typingTime(from: number, only = false): number | undefined {
    const project = this.project;
    if (!project?.checkpoints) return undefined;
    if (this.estimates?.project !== project) this.estimates = { project, steps: estimateSteps(project.presentation, project.checkpoints, this.pacing()) };
    return this.estimates.steps.slice(from, only ? from + 1 : undefined).reduce((sum, time) => sum + time, 0);
  }

  async generateCheckpoints(): Promise<void> {
    const folder = await this.pickFolder(true);
    if (!folder) {
      vscode.window.showErrorMessage(t('No {0} found in this workspace.', this.configFile()));
      return;
    }
    const root = folder.uri.fsPath;
    const { project, diagnostics } = await loadProject(root, { configFile: this.configFile() });
    let capture = false;
    if (project && project.initial.source !== 'initialDirectory') {
      const options = project.initial.source === 'snapshot' ? [t('Keep Recorded Initial State'), t('Re-capture from Working Directory')] : [t('Capture Working Directory')];
      const choice = await vscode.window.showInformationMessage(
        project.initial.source === 'snapshot'
          ? t('An initial checkpoint already exists. Keep it, or record the current working directory as the new starting state?')
          : t('Record the current content of the declared files as the initial checkpoint? Make sure they are in their starting state.'),
        { modal: true },
        ...options
      );
      if (!choice) return;
      capture = choice !== t('Keep Recorded Initial State');
    } else if (!project) {
      this.logDiagnostics(t('Generate Checkpoints'), diagnostics);
      vscode.window.showErrorMessage(t('Fix the presentation errors first (see Output › Better Live Coding).'));
      this.output.show(true);
      return;
    }
    const result = await generateCheckpointFiles(root, { capture, configFile: this.configFile() });
    this.logDiagnostics(t('Generate Checkpoints'), result.diagnostics);
    if (!result.ok) {
      vscode.window.showErrorMessage(t('Checkpoints could not be generated; see Output › Better Live Coding.'));
      this.output.show(true);
      return;
    }
    vscode.window.showInformationMessage(t('Generated {0} checkpoints ({1}).', result.checkpoints, result.written.join(', ')));
  }

  async generateCandidates(): Promise<void> {
    const folder = await this.pickFolder(false);
    if (!folder) return;
    const pick = async (title: string) =>
      (await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, defaultUri: folder.uri, title, openLabel: t('Select') }))?.[0];
    const start = await pick(t('Select the START directory'));
    if (!start) return;
    const end = await pick(t('Select the END directory'));
    if (!end) return;
    const root = folder.uri.fsPath;
    for (const target of [start, end]) {
      if (!isInside(root, target.fsPath)) {
        vscode.window.showErrorMessage(t('Both directories must be inside the workspace folder.'));
        return;
      }
    }
    const output = `${CONFIG_DIRECTORY}/candidates.json`;
    const report = await generateCandidateFile(root, path.relative(root, start.fsPath), path.relative(root, end.fsPath), output);
    await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, output)), { preview: false });
    vscode.window.showInformationMessage(
      t('{0} candidate groups written. They are a draft: decide the semantic steps and teaching order yourself.{1}', report.groups.length, report.skipped ? t(' Skipped {0} binary or non-UTF-8 file(s).', report.skipped.length) : '')
    );
  }

  // ----------------------------------------------------------------- helpers

  private onDocumentChanged(event: vscode.TextDocumentChangeEvent): void {
    if (!this.active || !this.host || !this.session || event.contentChanges.length === 0) return;
    const file = this.host.relative(event.document.uri);
    if (!file || !this.session.checkpoints.files.includes(file)) return;
    if (this.host.suppressor.isOwnChange(file, event.document.version)) return;
    if (this.practicing) return this.schedulePracticeCheck();
    if (this.session.running) return; // The runner checks the document before it continues.
    const known = this.session.improvised.includes(file);
    this.session.noteExternalChange(file);
    this.updateStatus(t('Your edit in {0} is kept · Enter continues', file));
    if (!known) {
      this.output.appendLine(`Edit by the presenter in ${file}.`);
      this.refreshPreview();
    }
  }

  private async setContext(): Promise<void> {
    await vscode.commands.executeCommand('setContext', CONTEXT_ACTIVE, this.active && !this.practicing);
    await vscode.commands.executeCommand('setContext', CONTEXT_PRACTICE, this.active && this.practicing);
    await vscode.commands.executeCommand('setContext', CONTEXT_RUNNING, this.active && !!this.session?.running);
  }

  private updateStatus(detail?: string): void {
    if (!this.active || !this.session) return;
    const steps = this.session.steps;
    const position = statusText(steps, this.session.machine.completedSteps);
    if (detail) this.statusItem.text = t('$(record) {0} · {1}', position, detail);
    else if (this.practicing) this.statusItem.text = this.session.nextStep ? t('$(mortar-board) Practice · {0}', position) : t('$(pass-filled) Practice · Complete');
    else if (!this.session.nextStep) this.statusItem.text = t('$(pass-filled) Live Coding · Complete');
    else this.statusItem.text = t('$(debug-step-over) {0} · Enter', position);
    const next = this.session.nextStep;
    this.statusItem.command = this.practicing ? 'betterLiveCoding.practiceHint' : 'betterLiveCoding.nextStep';
    if (this.practicing && next) this.statusItem.tooltip = t('Write: {0}\n{1}\nClick for a hint.', next.step.title, next.step.objective ?? '');
    else this.statusItem.tooltip = next
      ? t('Next: {0} › {1}\n{2}\nEnter runs the next step while an editor is focused.', next.chapter.title, next.step.title, next.step.objective ?? '')
      : t('All steps complete.');
    this.statusItem.show();
  }

  private refreshPreview(): void {
    const project = this.project;
    if (!project?.checkpoints) {
      this.preview.update(undefined);
      return;
    }
    const session = this.session;
    const completed = session?.machine.completedSteps ?? 0;
    const state: PreviewState = {
      presentation: project.presentation,
      steps: project.checkpoints.steps,
      completedSteps: completed,
      active: this.active,
      running: !!session?.running,
      paused: !!session?.machine.paused,
      checkpointLabel: this.checkpointLabel(completed),
      improvised: this.active ? (session?.improvised ?? []) : [],
      practice: this.active && this.practicing ? this.practice : undefined,
      timing: { speed: this.speed, step: (this.typingTime(completed, true) ?? 0) / this.speed, remaining: (this.typingTime(completed) ?? 0) / this.speed },
      run: () => this.run
    };
    this.preview.update(state);
  }

  private checkpointLabel(index: number): string {
    const steps = this.project?.checkpoints?.steps ?? [];
    if (index === 0) return t('Checkpoint 0 · initial state');
    const step = steps[index - 1];
    return step ? t('Checkpoint {0} · after "{1}"', index, step.step.title) : t('Checkpoint {0}', index);
  }

  private pacing(): PacingSettings {
    const config = vscode.workspace.getConfiguration('betterLiveCoding');
    const keys = [
      'humanMode',
      'fixedTypingDelayMs',
      'fastTypingDelayMinMs',
      'fastTypingDelayMaxMs',
      'slowTypingDelayMinMs',
      'slowTypingDelayMaxMs',
      'punctuationPauseMs',
      'linePauseMs',
      'blankLinePauseMs',
      'blockEndPauseMs',
      'fileSwitchPauseMs',
      'thinkingPauseMs',
      'suggestionVisibleMs',
      'editorEffects'
    ] as const;
    const partial: Partial<PacingSettings> = {};
    for (const key of keys) (partial as Record<string, unknown>)[key] = config.get(key);
    if (this.project?.presentation.humanMode?.enabled === false) partial.humanMode = false;
    return resolvePacing(partial);
  }

  configFile(): string {
    return vscode.workspace.getConfiguration('betterLiveCoding').get<string>('presentationFile') || CONFIG_FILE;
  }

  async pickFolder(requireConfig: boolean): Promise<vscode.WorkspaceFolder | undefined> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const candidates: vscode.WorkspaceFolder[] = [];
    for (const folder of folders) {
      if (!requireConfig || (await exists(path.join(folder.uri.fsPath, this.configFile())))) candidates.push(folder);
    }
    if (candidates.length <= 1) return candidates[0];
    return vscode.window.showWorkspaceFolderPick({ placeHolder: t('Choose the workspace folder of the presentation') });
  }

  private sessionStore(root: string, practice: boolean): SessionStore {
    const key = `betterLiveCoding.${practice ? 'practice' : 'session'}:${root}`;
    return {
      load: async () => this.context.workspaceState.get<SavedSession>(key),
      save: async (session) => {
        await this.context.workspaceState.update(key, session);
      }
    };
  }

  private async manifestCheckpoint(root: string): Promise<number> {
    if (!this.session) return -1;
    try {
      const manifest = JSON.parse(await fs.readFile(path.join(root, MANIFEST), 'utf8')) as CheckpointManifest;
      if (manifest.presentationHash !== this.session.presentationHash) return -1;
      return identifyByManifest(await this.session.readActual(), manifest);
    } catch {
      return -1;
    }
  }

  private logDiagnostics(title: string, diagnostics: { severity: string }[]): void {
    if (diagnostics.length === 0) return;
    this.output.appendLine(`${title}:`);
    for (const item of diagnostics) this.output.appendLine(`  ${formatDiagnostic(item as never)}`);
  }
}

/** The first lines of a text, for a dialog. */
export function excerpt(text: string | null): string {
  if (text === null) return t('(no file)');
  const lines = text.split('\n');
  return lines.length > 6 ? [...lines.slice(0, 6), '…'].join('\n') : text.trim() === '' ? t('(empty)') : text;
}

async function writeIfMissing(file: string, content: string): Promise<void> {
  if (await exists(file)) return;
  await fs.writeFile(file, content, 'utf8');
}
