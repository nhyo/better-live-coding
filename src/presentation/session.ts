/**
 * Host-independent presentation session: state machine + runner + checkpoints.
 * The VS Code controller only adds dialogs, status bar and keybindings on top.
 */

import { FlatStep, Presentation, presentationSeed } from '../config/types';
import {
  CheckpointSet,
  changedFiles,
  hashFiles,
  hashPresentation,
  identifyCheckpoint,
  sameState
} from '../checkpoints/checkpoints';
import { Clock, EditorHost } from '../engine/host';
import { FileSet } from '../engine/operations';
import { PacingSettings } from '../engine/pacing';
import { RunOutcome, StepRunner } from '../engine/runner';
import { StepStateMachine } from '../engine/stateMachine';
import { applyEol, normalizeEol } from '../utilities/text';
import { t } from '../utilities/l10n';
import { Conflict, Resolution, adaptStep } from './improvise';

export interface SavedSession {
  presentationHash: string;
  /** Missing in sessions saved before 1.13. */
  startHash?: string;
  completedSteps: number;
  running: boolean;
  updatedAt: string;
}

export interface SessionStore {
  load(): Promise<SavedSession | undefined>;
  save(session: SavedSession): Promise<void>;
}

export type NextResult =
  | { status: 'ignored'; reason: 'running' | 'inactive' }
  | { status: 'finished' }
  /** The presenter's edits overlap the step. Nothing was changed; call `next` again with a resolution. */
  | { status: 'conflict'; step: FlatStep; checkpoint: number; conflicts: Conflict[] }
  | { status: RunOutcome; step: FlatStep; checkpoint: number }
  | { status: 'error'; step: FlatStep; checkpoint: number; message: string; files: string[] };

export interface SessionOptions {
  presentation: Presentation;
  checkpoints: CheckpointSet;
  host: EditorHost;
  clock: Clock;
  settings: PacingSettings;
  store?: SessionStore;
  completedSteps?: number;
}

export class PresentationSession {
  readonly machine: StepStateMachine;
  readonly presentationHash: string;
  readonly startHash: string;
  private currentRun: Promise<NextResult> | undefined;
  /** The step played last, with the real files around it; undefined after a restore, when the upcoming step is the current one. */
  private lastRun: { index: number; start: FileSet; end?: FileSet } | undefined;
  /** Files that carry edits of the presenter, as of the last step. */
  private improvisedFiles: string[] = [];
  private readonly externalChanges = new Set<string>();

  constructor(private readonly options: SessionOptions) {
    this.machine = new StepStateMachine(options.checkpoints.steps.length, options.completedSteps ?? 0);
    this.presentationHash = hashPresentation(options.presentation);
    this.startHash = hashFiles(options.checkpoints.states[0]);
  }

  get checkpoints(): CheckpointSet {
    return this.options.checkpoints;
  }
  get steps(): FlatStep[] {
    return this.options.checkpoints.steps;
  }
  get nextStep(): FlatStep | undefined {
    return this.steps[this.machine.completedSteps];
  }
  get running(): boolean {
    return this.machine.running;
  }
  /** Files whose content differs from the script because the presenter improvised. */
  get improvised(): string[] {
    return [...new Set([...this.improvisedFiles, ...this.externalChanges])].sort();
  }

  async readActual(): Promise<FileSet> {
    const result: FileSet = {};
    for (const file of this.checkpoints.files) {
      const raw = await this.options.host.readFile(file);
      result[file] = raw === undefined ? null : normalizeEol(raw);
    }
    return result;
  }

  /** Identifies the checkpoint that matches the current files (-1 = none). */
  async detectCheckpoint(): Promise<{ index: number; saved?: SavedSession }> {
    const saved = await this.options.store?.load();
    // Corrected starting files are a new version too, even if no step had to be adapted.
    const current = saved && saved.presentationHash === this.presentationHash && (saved.startHash ?? this.startHash) === this.startHash ? saved : undefined;
    const index = identifyCheckpoint(await this.readActual(), this.checkpoints, current?.completedSteps);
    return { index, saved: current };
  }

  /** Files that writing checkpoint `index` would change. */
  async filesChangedBy(index: number): Promise<string[]> {
    return changedFiles(await this.readActual(), this.checkpoints.states[index], this.checkpoints.files);
  }

  /**
   * Runs the next semantic step. A second call while a step runs is ignored
   * synchronously (double Enter protection). Edits the presenter made since the
   * last step are kept: the step is adapted to them.
   */
  next(resolution?: Resolution): Promise<NextResult> {
    if (!this.machine.beginNext()) {
      if (this.machine.running) return Promise.resolve({ status: 'ignored', reason: 'running' });
      return Promise.resolve({ status: 'finished' });
    }
    this.currentRun = this.runCurrent(resolution).finally(() => {
      this.currentRun = undefined;
    });
    return this.currentRun;
  }

  private async runCurrent(resolution?: Resolution): Promise<NextResult> {
    const index = this.machine.completedSteps;
    const flat = this.steps[index];
    const scripted = this.checkpoints.states[index];

    const runner = new StepRunner(this.options.host, this.options.clock, this.machine, this.options.settings, {
      seed: presentationSeed(this.options.presentation),
      newFileEol: this.options.presentation.workspace?.newFileEol ?? 'lf'
    });

    // Everything that can fail stays inside this block so the machine never remains "running".
    try {
      const start = await this.readActual();
      let playing = flat;
      let expectedEnd = this.checkpoints.states[index + 1];
      if (!sameState(start, scripted, this.checkpoints.files)) {
        const adapted = adaptStep(flat.step, scripted, start, resolution);
        if (adapted.conflicts.length > 0 && !resolution) {
          this.machine.cancel();
          return { status: 'conflict', step: flat, checkpoint: index, conflicts: adapted.conflicts };
        }
        playing = { ...flat, step: adapted.step };
        expectedEnd = adapted.end;
      }
      this.externalChanges.clear();
      this.improvisedFiles = changedFiles(start, scripted, this.checkpoints.files);
      await this.persist(true);
      this.lastRun = { index, start };

      const { outcome } = await runner.run(playing, start);
      if (outcome === 'aborted') {
        await this.writeState(start, `Start of step ${index + 1}`);
        this.machine.cancel();
        await this.persist(false);
        return { status: 'aborted', step: flat, checkpoint: index };
      }
      if (outcome === 'skipped') {
        await this.writeState(expectedEnd, `End of step ${index + 1}`);
      }
      const after = await this.readActual();
      if (!sameState(after, expectedEnd, this.checkpoints.files)) {
        const files = changedFiles(after, expectedEnd, this.checkpoints.files);
        this.machine.cancel();
        await this.persist(false);
        return {
          status: 'error',
          step: flat,
          checkpoint: index,
          message: t('Step "{0}" did not produce its expected checkpoint ({1}).', flat.step.id, files.join(', ')),
          files
        };
      }
      this.lastRun.end = expectedEnd;
      this.improvisedFiles = changedFiles(expectedEnd, this.checkpoints.states[index + 1], this.checkpoints.files);
      this.machine.complete();
      await this.persist(false);
      return { status: outcome, step: flat, checkpoint: this.machine.completedSteps };
    } catch (error) {
      this.machine.cancel();
      // Reporting must not hide the original error when files or storage are unavailable.
      await this.persist(false).catch(() => undefined);
      const files = await this.filesChangedBy(index).catch(() => []);
      return { status: 'error', step: flat, checkpoint: index, message: (error as Error).message, files };
    }
  }

  /** Practice mode: the learner wrote the next step, so it counts as done. */
  async advance(): Promise<void> {
    if (this.machine.running || !this.nextStep) return;
    this.machine.restore(this.machine.completedSteps + 1);
    this.lastRun = undefined;
    this.improvisedFiles = [];
    this.externalChanges.clear();
    await this.persist(false);
  }

  togglePause(): boolean | undefined {
    if (!this.machine.running) return undefined;
    return this.machine.togglePause();
  }

  skip(): boolean {
    return this.machine.requestSkip();
  }

  /** Stops a running step (rolling back to its start checkpoint) and waits for it. */
  async interrupt(reason: string): Promise<void> {
    if (!this.machine.running || !this.currentRun) return;
    this.machine.requestAbort(reason);
    await this.currentRun;
  }

  /** Files edited since the step played last (or since the restored checkpoint), i.e. edits a restart would discard. */
  async unexpectedFiles(): Promise<string[]> {
    if (this.machine.running) return [];
    const expected = this.lastRun ? (this.lastRun.end ?? this.lastRun.start) : this.checkpoints.states[this.machine.completedSteps];
    return changedFiles(await this.readActual(), expected, this.checkpoints.files);
  }

  /** Undoes a step that failed; does nothing when it failed before changing a file. Edits made before it are kept. */
  async rollBack(): Promise<void> {
    if (this.lastRun?.index === this.machine.completedSteps) await this.writeState(this.lastRun.start, `Start of step ${this.lastRun.index + 1}`);
  }

  /**
   * Restarts the current step: the running one, otherwise the one played last,
   * otherwise (nothing played since start or restore) the upcoming one.
   * Edits made before that step are kept.
   */
  async restartStep(): Promise<NextResult> {
    await this.interrupt('restart step');
    if (this.lastRun) {
      const { index, start } = this.lastRun;
      await this.writeState(start, `Start of step ${index + 1}`);
      this.machine.restore(index);
      this.externalChanges.clear();
    } else {
      await this.restore(Math.min(this.machine.completedSteps, this.steps.length - 1));
    }
    return this.next();
  }

  /** Writes checkpoint `index` (declared files only) and moves the state machine there. */
  async restore(index: number): Promise<string[]> {
    if (index < 0 || index >= this.checkpoints.states.length) throw new RangeError(t('Checkpoint {0} does not exist.', index));
    await this.interrupt('restore checkpoint');
    const changed = await this.writeState(this.checkpoints.states[index], `Checkpoint ${index}`);
    this.machine.restore(index);
    this.lastRun = undefined;
    this.improvisedFiles = [];
    this.externalChanges.clear();
    await this.persist(false);
    return changed;
  }

  async exit(): Promise<void> {
    await this.interrupt('exit');
    await this.persist(false);
  }

  noteExternalChange(file: string): void {
    if (this.checkpoints.files.includes(file)) this.externalChanges.add(file);
  }

  /** Writes only declared files whose content differs from the target state. */
  private async writeState(target: FileSet, label: string): Promise<string[]> {
    const host = this.options.host;
    const changed: string[] = [];
    for (const file of this.checkpoints.files) {
      const desired = target[file];
      const raw = await host.readFile(file);
      if (desired === null || desired === undefined) {
        if (raw !== undefined) {
          await host.deleteFile(file);
          changed.push(file);
        }
        continue;
      }
      if (raw !== undefined && normalizeEol(raw) === desired) continue;
      await host.writeFile(file, applyEol(desired, this.checkpoints.eol[file] ?? 'lf'));
      await host.saveWithoutFormatting(file);
      changed.push(file);
    }
    if (changed.length > 0) host.log(`${label} written: ${changed.join(', ')}`);
    return changed;
  }

  private async persist(running: boolean): Promise<void> {
    await this.options.store?.save({
      presentationHash: this.presentationHash,
      startHash: this.startHash,
      completedSteps: this.machine.completedSteps,
      running,
      updatedAt: new Date().toISOString()
    });
  }
}
