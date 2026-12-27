/** "Edit Steps": a list of all steps and the prompts to describe, join, group and correct them. */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { parsePresentation } from '../config/load';
import { Presentation, Step } from '../config/types';
import {
  CorrectionBase,
  FileChange,
  START_ID,
  StepEdit,
  availableEdits,
  correctStepFile,
  correctableStart,
  editPresentationFile,
  hasStoredStart,
  insertRecording,
  locateStep,
  removeStepFromFile,
  sameBeginning,
  startLocation,
  undoPresentationEdit
} from '../presentation/editSteps';
import { Resolution } from '../presentation/improvise';
import { Recording } from '../presentation/recording';
import { FileSet } from '../engine/operations';
import { loadProject } from '../presentation/project';
import { lineToNotes, notesToLine } from '../presentation/presenter';
import { Revision, START, correctableFiles } from '../presentation/reviseStep';
import { stepParts } from '../presentation/splitStep';
import { t } from '../utilities/l10n';
import { Controller, excerpt } from './controller';
import type { Recorder } from './recorder';
import { StepCodeFiles, StepFile } from './stepCode';

export class StepEditor {
  /** Edits of this window that can be undone, per folder. */
  private readonly changes = new Map<string, FileChange[]>();

  /** The correction saved last, per document. */
  private readonly corrections = new Map<string, CorrectionBase>();
  readonly code: StepCodeFiles;

  constructor(
    private readonly controller: Controller,
    private readonly recorder: Recorder
  ) {
    this.code = new StepCodeFiles(controller, (target, text, manual) => this.correct(target, text, manual));
  }

  dispose(): void {
    this.code.dispose();
  }

  async run(): Promise<void> {
    if (this.controller.presenting) {
      vscode.window.showWarningMessage(t('Exit presentation or practice mode before editing the steps.'));
      return;
    }
    const folder = await this.controller.pickFolder(true);
    if (!folder) {
      vscode.window.showErrorMessage(t('No {0} found in this workspace.', this.controller.configFile()));
      return;
    }
    const root = folder.uri.fsPath;
    this.requireNoInsertion(root);
    let current = 0;
    for (;;) {
      const presentation = await this.read(root);
      const { project } = await loadProject(root, { configFile: this.controller.configFile() });
      const startFiles = project ? correctableStart(project) : [];
      const step = await pickStep(presentation, current, this.changes.get(root)?.length ?? 0, startFiles);
      if (step === undefined) return;
      if (step === 'undo') {
        await this.undo(root);
        continue;
      }
      if (step === START) {
        const file = await pickFile(startFiles);
        if (!file) continue;
        await this.openCode(root, step, file);
        return;
      }
      current = step;
      const files = project?.checkpoints ? correctableFiles(project.checkpoints, step) : [];
      const edit = await promptEdit(presentation, step, files.length > 0, project !== undefined && project.workingDirectoryExists && hasStoredStart(project), project?.checkpoints?.states[step]);
      if (edit === 'recordAfter' || edit === 'recordBefore') {
        await this.recorder.startInsertion(root, edit === 'recordAfter' ? step : START);
        return;
      }
      if (edit === 'remove') {
        await this.remove(root, step);
        continue;
      }
      if (edit === 'code') {
        const file = await pickFile(files);
        if (!file) continue;
        await this.openCode(root, step, file);
        return;
      }
      if (!edit) continue;
      await this.apply(root, edit);
      // The list opens at the step that was moved.
      if (edit.kind === 'moveUp') current -= 1;
      if (edit.kind === 'moveDown') current += 1;
    }
  }

  /** Also used by tests and other extensions. */
  async apply(root: string, edit: StepEdit): Promise<void> {
    this.requireEditable(root);
    const change = await editPresentationFile(root, edit, this.controller.configFile());
    this.changes.set(root, [...(this.changes.get(root) ?? []), change]);
    await this.controller.reloadPreview(root);
    await this.code.refresh();
  }

  /** Removes a step. If later steps change its code, `resolution` says whether they keep it; without one the user is asked. */
  async remove(root: string, step: number, resolution?: Resolution): Promise<void> {
    this.requireEditable(root);
    const configFile = this.controller.configFile();
    let result = await removeStepFromFile(root, step, { configFile, resolution });
    if (result.status === 'conflict') {
      const choice = await decide(
        result.conflicts,
        (steps) => t('Step {0} changes code that the removed step wrote. Which version should it end with?', steps),
        (item) => t('Step {0}, {1}\nWithout the removed step:\n{2}\n\nThis step so far:\n{3}', item.step + 1, item.file, excerpt(item.mine), excerpt(item.script)),
        t('Leave the Code Out')
      );
      if (!choice) return;
      this.requireEditable(root);
      result = await removeStepFromFile(root, step, { configFile, resolution: choice });
      if (result.status === 'conflict') return;
    }
    const { change, emptied, missing } = result;
    this.changes.set(root, [...(this.changes.get(root) ?? []), change]);
    await this.controller.reloadPreview(root);
    await this.code.refresh();
    vscode.window.setStatusBarMessage(t('Step {0} removed. Later steps were adapted.', step + 1), 5000);
    const notes = [
      ...(emptied.length > 0 ? [t('These steps had nothing left to do and were removed too: {0}.', emptied.join(', '))] : []),
      ...(missing.length > 0
        ? [t('Later steps still use names that the removed step declared: {0}.', missing.slice(0, 5).map((item) => t('"{0}" in step {1}', item.name, item.steps.map((index) => index + 1).join(', '))).join('; '))]
        : [])
    ];
    if (notes.length > 0) void vscode.window.showWarningMessage(notes.join(' '));
  }

  /** Adds the steps of a finished recording. False when the user wants to decide later and go on recording. */
  async insert(root: string, recording: Recording, resolution?: Resolution): Promise<boolean> {
    this.requireConfigSaved(root);
    const configFile = this.controller.configFile();
    let result = await insertRecording(root, recording, { configFile, resolution });
    if (result.status === 'conflict') {
      const choice = await decide(
        result.conflicts,
        (steps) => t('Step {0} changes the same place as your new steps. Which version should it end with?', steps),
        (item) => t('Step {0}, {1}\nYour new steps:\n{2}\n\nThis step so far:\n{3}', item.step + 1, item.file, excerpt(item.mine), excerpt(item.script)),
        t('Keep My New Code')
      );
      if (!choice) return false;
      this.requireConfigSaved(root);
      result = await insertRecording(root, recording, { configFile, resolution: choice });
      if (result.status === 'conflict') return false;
    }
    const { change, first, emptied } = result;
    this.changes.set(root, [...(this.changes.get(root) ?? []), change]);
    await this.controller.reloadPreview(root);
    await this.code.refresh();
    const count = recording.steps.length;
    const message = [
      count === 1 ? t('Added step {0} to the presentation.', first + 1) : t('Added steps {0} to {1} to the presentation.', first + 1, first + count),
      ...(emptied.length > 0 ? [t('These steps had nothing left to do and were removed: {0}.', emptied.join(', '))] : [])
    ].join(' ');
    // Not awaited: the steps are added, the buttons are optional follow-ups.
    void vscode.window.showInformationMessage(message, t('Continue from Here'), t('Edit Steps')).then(async (choice) => {
      if (choice === t('Continue from Here')) await vscode.commands.executeCommand('betterLiveCoding.start');
      if (choice === t('Edit Steps')) await vscode.commands.executeCommand('betterLiveCoding.editSteps');
    });
    return true;
  }

  /** `START` opens a starting file. */
  async openCode(root: string, step: number, file: string): Promise<void> {
    if (step === START) {
      await this.code.open({ root, stepId: START_ID, file }, step);
      return;
    }
    const presentation = await this.read(root);
    const at = locateStep(presentation, step);
    const stepId = presentation.chapters[at.chapter].steps[at.step].id;
    await this.code.open({ root, stepId, file }, step);
  }

  /** Saves the corrected code of a step or a starting file. A place that a later step changes too needs a decision. */
  async correct(target: StepFile, text: string, manual = true, resolution?: Resolution, rename?: string[]): Promise<void> {
    const { root } = target;
    this.requireEditable(root);
    if (target.stepId === START_ID) {
      const { project } = await loadProject(root, { configFile: this.controller.configFile() });
      if (project) this.requireSaved(root, await startLocation(project, target.file));
    }
    const key = JSON.stringify(target);
    const options = { configFile: this.controller.configFile(), base: this.corrections.get(key) };
    let result = await correctStepFile(root, { ...target, text }, { ...options, resolution, rename });
    if (result.status === 'conflict') {
      // Automatic saving must not interrupt typing with a dialog.
      if (!manual) throw new Error(t('Not saved yet: a later step changes the same place. Save the file yourself to decide.'));
      const choice = await decide(
        result.conflicts,
        (steps) => t('Step {0} changes the place you corrected. Which version should it end with?', steps),
        (item) => t('Step {0}, {1}\nYour correction:\n{2}\n\nThis step so far:\n{3}', item.step + 1, item.file, excerpt(item.mine), excerpt(item.script)),
        t('Keep My Correction')
      );
      if (!choice) throw new Error(t('Not saved, because a later step changes the same place.'));
      this.requireEditable(root);
      result = await correctStepFile(root, { ...target, text }, { ...options, resolution: choice, rename });
      if (result.status === 'conflict') return;
    }
    const { base, step, leftovers } = result;
    this.corrections.set(key, base);
    const changes = (this.changes.get(root) ?? []).slice();
    // Several saves of one correction are undone together.
    const { change } = base;
    if (changes.length > 0 && sameBeginning(changes[changes.length - 1], change)) changes.pop();
    if (change.before !== change.after || change.start?.before !== change.start?.after) changes.push(change);
    this.changes.set(root, changes);
    await this.controller.reloadPreview(root);
    vscode.window.setStatusBarMessage(step === START ? t('Starting file corrected. The steps were adapted.') : t('Step {0} corrected. Later steps were adapted.', step + 1), 5000);
    if (manual && leftovers.length > 0) {
      const names = leftovers.slice(0, 5).map((item) => t('"{0}" in step {1}', item.name, item.steps.map((index) => index + 1).join(', ')));
      const renamed = leftovers.filter((item) => item.renamedTo);
      const action = renamed.length === 1 ? t('Rename to "{0}" There Too', renamed[0].renamedTo) : t('Rename There Too');
      const message =
        step === START
          ? t('The starting file was corrected, but some steps still write a name you removed: {0}. Correct those steps too if needed.', names.join('; '))
          : t('Step {0} was corrected, but later steps still write a name you removed: {1}. Correct those steps too if needed.', step + 1, names.join('; '));
      void vscode.window
        .showWarningMessage(message, ...(renamed.length > 0 ? [action] : []))
        .then(async (choice) => {
          if (choice !== action) return;
          try {
            await this.renameLater(target, text, renamed.map((item) => item.name));
          } catch (error) {
            vscode.window.showErrorMessage(`Better Live Coding: ${(error as Error).message}`);
          }
        });
    }
  }

  /** Repeats a correction so that later steps use the new names as well. */
  async renameLater(target: StepFile, text: string, names: string[]): Promise<void> {
    await this.correct(target, text, true, undefined, names);
    await this.code.refresh();
  }

  async undo(root: string): Promise<void> {
    this.requireEditable(root);
    const change = this.changes.get(root)?.at(-1);
    if (!change) return;
    if (change.start) this.requireSaved(root, change.start.file);
    this.changes.get(root)!.pop();
    try {
      await undoPresentationEdit(root, change, this.controller.configFile());
    } catch (error) {
      // Earlier edits build on this one.
      this.changes.delete(root);
      throw error;
    }
    await this.controller.reloadPreview(root);
    await this.code.refresh();
  }

  private requireEditable(root: string): void {
    if (this.controller.presenting) throw new Error(t('Exit presentation or practice mode before editing the steps.'));
    this.requireNoInsertion(root);
    this.requireConfigSaved(root);
  }

  /** The new steps are recorded on top of the presentation as it is now. */
  private requireNoInsertion(root: string): void {
    const current = this.recorder.current;
    if (current?.root === root && current.recording.insert) throw new Error(t('You are recording new steps for this presentation. Finish or discard the recording first.'));
  }

  private requireConfigSaved(root: string): void {
    this.requireSaved(root, this.controller.configFile());
  }

  private requireSaved(root: string, file: string): void {
    const uri = vscode.Uri.file(path.resolve(root, file)).toString();
    if (vscode.workspace.textDocuments.some((document) => document.isDirty && document.uri.toString() === uri)) throw new Error(t('Save {0} first; it has unsaved changes.', file));
  }

  private async read(root: string): Promise<Presentation> {
    const uri = vscode.Uri.file(path.resolve(root, this.controller.configFile()));
    const { presentation, diagnostics } = parsePresentation(Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8'));
    if (!presentation) throw new Error(diagnostics.find((item) => item.severity === 'error')?.message ?? t('unknown error'));
    return presentation;
  }
}

type StepItem = vscode.QuickPickItem & { step?: number | 'undo' };

async function pickFile(files: string[]): Promise<string | undefined> {
  return files.length === 1 ? files[0] : vscode.window.showQuickPick(files, { placeHolder: t('Which file do you want to correct?') });
}

function pickStep(presentation: Presentation, active: number, undoable: number, startFiles: string[]): Promise<number | 'undo' | undefined> {
  const items: StepItem[] = undoable > 0 ? [{ label: t('$(discard) Undo the last edit'), step: 'undo' }] : [];
  if (startFiles.length > 0) items.push({ label: t('$(code) Correct the starting files'), description: startFiles.join(', '), step: START });
  let index = 0;
  for (const chapter of presentation.chapters) {
    items.push({ label: chapter.title, kind: vscode.QuickPickItemKind.Separator });
    for (const step of chapter.steps) {
      items.push({ label: `${index + 1}. ${step.title}`, description: step.notes ? '$(comment)' : undefined, detail: step.objective ?? t('$(info) No objective yet: learners in practice mode only see the title.'), step: index });
      index += 1;
    }
  }
  // Not showQuickPick: after an edit the list opens again at the same step.
  const picker = vscode.window.createQuickPick<StepItem>();
  picker.title = t('Edit Steps · {0}', presentation.title);
  picker.placeholder = t('Choose a step to change, or press Escape when you are done');
  picker.matchOnDetail = true;
  picker.items = items;
  picker.activeItems = items.filter((item) => item.step === Math.min(active, index - 1));
  return new Promise((resolve) => {
    picker.onDidAccept(() => {
      resolve(picker.selectedItems[0]?.step);
      picker.hide();
    });
    picker.onDidHide(() => {
      resolve(undefined);
      picker.dispose();
    });
    picker.show();
  });
}

type LaterConflict = Revision['conflicts'][number];

/** Asks which version the later steps should end with. */
async function decide(conflicts: LaterConflict[], question: (steps: string) => string, describe: (item: LaterConflict) => string, keepMine: string): Promise<Resolution | undefined> {
  const steps = [...new Set(conflicts.map((item) => item.step + 1))].join(', ');
  const choice = await vscode.window.showWarningMessage(question(steps), { modal: true, detail: conflicts.slice(0, 3).map(describe).join('\n\n') }, keepMine, t('Keep the Later Step'));
  return choice === keepMine ? 'mine' : choice === t('Keep the Later Step') ? 'script' : undefined;
}

async function promptEdit(presentation: Presentation, index: number, correctable: boolean, recordable: boolean, start?: FileSet): Promise<StepEdit | 'code' | 'remove' | 'recordAfter' | 'recordBefore' | undefined> {
  const at = locateStep(presentation, index);
  const chapter = presentation.chapters[at.chapter];
  const step = chapter.steps[at.step];
  const labels: Record<StepEdit['kind'] | 'code' | 'remove' | 'recordAfter' | 'recordBefore', [string, string | undefined]> = {
    code: [t('$(code) Correct the code'), t('later steps are adapted')],
    title: [t('$(edit) Change the title'), step.title],
    objective: [t('$(note) Describe the objective'), step.objective],
    notes: [t('$(comment) Write speaker notes'), notesToLine(step.notes) || t('only you see them')],
    merge: [t('$(fold-down) Join with the next step'), chapter.steps[at.step + 1]?.title],
    split: [t('$(split-horizontal) Split the step'), start && t('{0} parts', stepParts(step, start).length)],
    moveUp: [t('$(arrow-up) Move up'), at.step > 0 ? t('before "{0}"', chapter.steps[at.step - 1].title) : undefined],
    moveDown: [t('$(arrow-down) Move down'), at.step + 1 < chapter.steps.length ? t('after "{0}"', chapter.steps[at.step + 1].title) : undefined],
    recordAfter: [t('$(record) Record new steps after this one'), undefined],
    recordBefore: [t('$(record) Record new steps before this one'), undefined],
    remove: [t('$(trash) Remove the step'), t('later steps are adapted')],
    chapterTitle: [t('$(book) Rename the chapter'), chapter.title],
    splitChapter: [t('$(split-vertical) Start a new chapter here'), undefined],
    joinChapter: [t('$(fold-up) Join with the previous chapter'), presentation.chapters[at.chapter - 1]?.title]
  };
  // Without checkpoints the steps cannot be adapted.
  const kinds = availableEdits(presentation, index).filter((kind) => start || !['split', 'moveUp', 'moveDown'].includes(kind));
  const removable = start !== undefined && presentation.chapters.some((item) => item !== chapter || item.steps.length > 1);
  const picked = await vscode.window.showQuickPick(
    [...kinds, ...(correctable ? (['code'] as const) : []), ...(start && recordable ? (['recordAfter', ...(index === 0 ? (['recordBefore'] as const) : [])] as const) : []), ...(removable ? (['remove'] as const) : [])].map((kind) => ({ label: labels[kind][0], description: labels[kind][1], kind_: kind })),
    { title: `${index + 1}. ${step.title}`, placeHolder: t('What do you want to change?') }
  );
  if (!picked) return undefined;
  const kind = picked.kind_;
  if (kind === 'code' || kind === 'remove' || kind === 'recordAfter' || kind === 'recordBefore') return kind;
  if (kind === 'moveUp' || kind === 'moveDown' || kind === 'merge' || kind === 'joinChapter') return { kind, step: index };
  if (kind === 'objective') {
    const objective = await vscode.window.showInputBox({
      title: `${index + 1}. ${step.title}`,
      prompt: t('What should be written in this step? Name the variables and functions to use. Leave empty to remove it.'),
      value: step.objective,
      ignoreFocusOut: true
    });
    return objective === undefined ? undefined : { kind, step: index, objective };
  }
  if (kind === 'notes') {
    const line = await vscode.window.showInputBox({
      title: `${index + 1}. ${step.title}`,
      prompt: t('What do you want to say about this step? Put " / " between the points. Leave empty to remove the notes.'),
      value: notesToLine(step.notes),
      ignoreFocusOut: true
    });
    return line === undefined || line === notesToLine(step.notes) ? undefined : { kind, step: index, notes: lineToNotes(line) };
  }
  if (kind === 'split') return promptSplit(step, index, start!);
  const title = await vscode.window.showInputBox({
    title: kind === 'title' ? `${index + 1}. ${step.title}` : t('Chapter'),
    prompt: kind === 'title' ? t('Title of the step') : t('Title of the chapter'),
    value: kind === 'title' ? step.title : kind === 'chapterTitle' ? chapter.title : '',
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim() ? undefined : t('Enter a title.'))
  });
  return title?.trim() ? { kind, step: index, title } : undefined;
}

async function promptSplit(step: Step, index: number, start: FileSet): Promise<StepEdit | undefined> {
  const icons = { create: 'new-file', delete: 'trash', add: 'diff-added', change: 'diff-modified', remove: 'diff-removed', show: 'eye' };
  const heading = `${index + 1}. ${step.title}`;
  const parts = stepParts(step, start);
  const picked = await vscode.window.showQuickPick(
    parts.map(({ file, kind, line, lines, depth }, position) => ({
      label: `${depth ? '\u2003\u2003' : ''}$(${icons[kind]}) ${line || file}`,
      description: [line ? file : '', lines > 1 ? t('{0} lines', lines) : ''].filter(Boolean).join(' · '),
      position
    })),
    { title: heading, placeHolder: t('Check the parts that come first. The others become the next step.'), canPickMany: true, matchOnDescription: true, ignoreFocusOut: true }
  );
  if (!picked) return undefined;
  if (picked.length === 0 || picked.length === parts.length) throw new Error(t('Leave at least one change in each of the two steps.'));
  const title = await vscode.window.showInputBox({
    title: heading,
    prompt: t('Title of the new step with the other changes'),
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim() ? undefined : t('Enter a title.'))
  });
  return title?.trim() ? { kind: 'split', step: index, first: picked.map((item) => item.position), title } : undefined;
}
