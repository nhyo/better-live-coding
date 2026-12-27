/**
 * Changes how a presentation is divided and described. These edits never change
 * the finished code; only `correctStepFile` does, for a place the author corrected in
 * a step or in a starting file, `removeStepFromFile` and `insertRecording`.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { CheckpointSet, InitialSnapshot, hashFiles, hashPresentation } from '../checkpoints/checkpoints';
import { exists, readDeclared, resolveInside } from '../checkpoints/fileStore';
import { generateCheckpointFiles } from '../checkpoints/generate';
import { CONFIG_FILE, parsePresentation, validatePresentationObject } from '../config/load';
import { Presentation, Step } from '../config/types';
import { FileSet, applyStep } from '../engine/operations';
import { replaceFile } from '../utilities/replaceFile';
import { isInside } from '../utilities/paths';
import { t } from '../utilities/l10n';
import { BOM, applyEol, normalizeEol } from '../utilities/text';
import { Insertion, Removal, insertSteps, removeStep, swapSteps } from './arrangeSteps';
import { Resolution } from './improvise';
import { INITIAL_SNAPSHOT, MANIFEST, Project, loadProject } from './project';
import { InsertionPoint, Recording } from './recording';
import { Revision, START, correctableFiles, reviseStep } from './reviseStep';
import { canSplit, splitStep } from './splitStep';

/** `step` counts through all chapters, from 0. */
export type StepEdit =
  | { kind: 'title'; step: number; title: string }
  /** An empty text removes the objective. */
  | { kind: 'objective'; step: number; objective: string }
  /** One point per line. An empty text removes the notes. */
  | { kind: 'notes'; step: number; notes: string }
  /** Joins the step with the one after it in the same chapter. */
  | { kind: 'merge'; step: number }
  /** The chosen entries of `stepParts` stay in the step, in their order; the others become the next step. */
  | { kind: 'split'; step: number; first: number[]; title: string }
  /** The step changes places with the one before or after it in the same chapter. */
  | { kind: 'moveUp'; step: number }
  | { kind: 'moveDown'; step: number }
  | { kind: 'chapterTitle'; step: number; title: string }
  /** The step becomes the first one of a new chapter. */
  | { kind: 'splitChapter'; step: number; title: string }
  /** Joins the chapter that starts with this step with the chapter before it. */
  | { kind: 'joinChapter'; step: number };

/** Text of the presentation file around an edit. */
export interface FileChange {
  before: string;
  after: string;
  /** The file that holds a corrected starting file, relative to the workspace folder. */
  start?: { file: string; before: string; after: string };
}

/** Whether two changes began with the same files, so that the later one replaces the earlier one. */
export function sameBeginning(a: FileChange, b: FileChange): boolean {
  return a.before === b.before && a.start?.file === b.start?.file && a.start?.before === b.start?.before;
}

/** Used in place of a step id for the starting files. Real ids are never empty. */
export const START_ID = '';

export interface StepPosition {
  chapter: number;
  step: number;
}

export function locateStep(presentation: Presentation, index: number): StepPosition {
  let rest = index;
  for (const [chapter, { steps }] of presentation.chapters.entries()) {
    if (rest >= 0 && rest < steps.length) return { chapter, step: rest };
    rest -= steps.length;
  }
  throw new Error(t('Step {0} does not exist.', index + 1));
}

/** Edits that make sense for a step. */
export function availableEdits(presentation: Presentation, index: number): StepEdit['kind'][] {
  const at = locateStep(presentation, index);
  const { steps } = presentation.chapters[at.chapter];
  const last = at.step === steps.length - 1;
  return [
    'title',
    'objective',
    'notes',
    ...(last ? [] : (['merge'] as const)),
    ...(canSplit(steps[at.step]) ? (['split'] as const) : []),
    ...(at.step === 0 ? [] : (['moveUp'] as const)),
    ...(last ? [] : (['moveDown'] as const)),
    ...(at.step === 0 ? (['chapterTitle'] as const) : (['splitChapter'] as const)),
    ...(at.step === 0 && at.chapter > 0 ? (['joinChapter'] as const) : [])
  ];
}

/** The first step that an edit changes. */
export function firstStep(edit: StepEdit): number {
  return edit.kind === 'moveUp' ? edit.step - 1 : edit.step;
}

/** Splitting and moving need the files before the first step they change (`start`). */
export function editPresentation(presentation: Presentation, edit: StepEdit, start?: FileSet): Presentation {
  const result = structuredClone(presentation);
  const at = locateStep(result, edit.step);
  if (!availableEdits(result, edit.step).includes(edit.kind)) throw new Error(t('This change is not possible for step {0}.', edit.step + 1));
  const chapter = result.chapters[at.chapter];
  const step = chapter.steps[at.step];
  switch (edit.kind) {
    case 'title':
      step.title = edit.title.trim();
      break;
    case 'objective':
      if (edit.objective.trim()) step.objective = edit.objective.trim();
      else delete step.objective;
      break;
    case 'notes':
      if (edit.notes.trim()) step.notes = edit.notes.trim();
      else delete step.notes;
      break;
    case 'merge':
      chapter.steps.splice(at.step, 2, mergeSteps(step, chapter.steps[at.step + 1]));
      break;
    case 'split': {
      if (!start) throw new Error('The files before the step are missing.');
      const used = new Set(result.chapters.flatMap((item) => item.steps.map(({ id }) => id)));
      let number = 2;
      while (used.has(`${step.id}-${number}`)) number += 1;
      const [first, second] = splitStep(step, edit.first, start);
      const { objective: _objective, notes: _notes, thinking: _thinking, ...rest } = step;
      step.operations = first;
      chapter.steps.splice(at.step + 1, 0, { ...rest, id: `${step.id}-${number}`, title: edit.title.trim(), operations: second });
      break;
    }
    case 'moveUp':
    case 'moveDown': {
      if (!start) throw new Error('The files before the step are missing.');
      const position = edit.kind === 'moveUp' ? at.step - 1 : at.step;
      chapter.steps.splice(position, 2, ...swapSteps(chapter.steps[position], chapter.steps[position + 1], start));
      break;
    }
    case 'chapterTitle':
      chapter.title = edit.title.trim();
      break;
    case 'splitChapter': {
      const used = new Set(result.chapters.map((item) => item.id));
      let number = result.chapters.length + 1;
      while (used.has(`chapter-${number}`)) number += 1;
      result.chapters.splice(at.chapter + 1, 0, { id: `chapter-${number}`, title: edit.title.trim(), steps: chapter.steps.splice(at.step) });
      break;
    }
    case 'joinChapter':
      result.chapters[at.chapter - 1].steps.push(...chapter.steps);
      result.chapters.splice(at.chapter, 1);
      break;
  }
  return result;
}

function mergeSteps(first: Step, second: Step): Step {
  // Settings of a whole step move to its operations, so that both halves keep their rhythm.
  const operations = [first, second].flatMap((step) => step.operations.map((operation) => (step.pace && !operation.pace ? { ...operation, pace: step.pace } : { ...operation })));
  const next = operations[first.operations.length];
  if (second.thinking && next && !next.thinking) next.thinking = second.thinking;
  const { pace: _pace, ...rest } = first;
  const objective = [first.objective, second.objective].filter(Boolean).join(' ');
  const notes = [first.notes, second.notes].filter(Boolean).join('\n');
  return { ...rest, ...(objective ? { objective } : {}), ...(notes ? { notes } : {}), operations };
}

/** Applies an edit to the presentation file and refreshes its checkpoint manifest. */
export async function editPresentationFile(root: string, edit: StepEdit, configFile = CONFIG_FILE): Promise<FileChange> {
  const target = path.resolve(root, configFile);
  if (!isInside(path.resolve(root), target)) throw new Error(t('{0} is outside the workspace folder.', configFile));
  const source = await fs.readFile(target, 'utf8');
  const { presentation, diagnostics } = parsePresentation(source);
  if (!presentation) throw new Error(diagnostics.find((item) => item.severity === 'error')?.message ?? t('unknown error'));
  const { project } = await loadProject(root, { configFile });
  const edited = editPresentation(presentation, edit, project?.checkpoints?.states[firstStep(edit)]);
  const failure = validatePresentationObject(edited).diagnostics.find((item) => item.severity === 'error');
  if (failure) throw new Error(failure.message);

  if (project?.checkpoints) {
    const { files, states } = project.checkpoints;
    let state: FileSet = states[0];
    for (const step of edited.chapters.flatMap((chapter) => chapter.steps)) state = applyStep(state, step);
    if (files.some((file) => (state[file] ?? null) !== (states[states.length - 1][file] ?? null))) throw new Error(t('The change was not saved because it would alter the presented code.'));
  }

  const text = serialize(source, edited);
  await write(root, target, text, configFile);
  return { before: source, after: text };
}

export type RemovalResult = { status: 'conflict'; conflicts: Removal['conflicts'] } | { status: 'removed'; change: FileChange; emptied: string[]; missing: Removal['missing'] };

/** Removes a step from the presentation file. The code it wrote is missing in all later steps. */
export async function removeStepFromFile(root: string, step: number, options: { configFile?: string; resolution?: Resolution } = {}): Promise<RemovalResult> {
  const configFile = options.configFile ?? CONFIG_FILE;
  const target = path.resolve(root, configFile);
  if (!isInside(path.resolve(root), target)) throw new Error(t('{0} is outside the workspace folder.', configFile));
  const source = await fs.readFile(target, 'utf8');
  const { project, diagnostics } = await loadProject(root, { configFile });
  if (!project?.checkpoints) throw new Error(diagnostics.find((item) => item.severity === 'error')?.message ?? t('unknown error'));
  const { presentation, conflicts, emptied, missing } = removeStep(project.presentation, project.checkpoints, step, options.resolution);
  if (conflicts.length > 0 && !options.resolution) return { status: 'conflict', conflicts };
  const failure = validatePresentationObject(presentation).diagnostics.find((item) => item.severity === 'error');
  if (failure) throw new Error(failure.message);
  const text = serialize(source, presentation);
  await write(root, target, text, configFile);
  return { status: 'removed', change: { before: source, after: text }, emptied, missing };
}

/** Where new steps go: after step `after`, or before the first one with `START`. */
export function insertionPoint({ presentation, checkpoints }: Project, after: number): InsertionPoint {
  const step = after === START ? undefined : checkpoints!.steps[after].step;
  return { after: step?.id ?? START_ID, title: step?.title ?? '', presentationHash: hashPresentation(presentation), startHash: hashFiles(checkpoints!.states[0]) };
}

/** `first` is the position of the first new step. */
export type InsertionResult = { status: 'conflict'; conflicts: Insertion['conflicts'] } | { status: 'inserted'; change: FileChange; first: number; emptied: string[] };

/** Adds the steps of a recording with an `insert` point to the presentation file. */
export async function insertRecording(root: string, recording: Recording, options: { configFile?: string; resolution?: Resolution } = {}): Promise<InsertionResult> {
  const configFile = options.configFile ?? CONFIG_FILE;
  const target = path.resolve(root, configFile);
  if (!isInside(path.resolve(root), target)) throw new Error(t('{0} is outside the workspace folder.', configFile));
  const source = await fs.readFile(target, 'utf8');
  const { project, diagnostics } = await loadProject(root, { configFile });
  if (!project?.checkpoints) throw new Error(diagnostics.find((item) => item.severity === 'error')?.message ?? t('unknown error'));
  const { insert } = recording;
  const { checkpoints } = project;
  const after = insert?.after === START_ID ? START : checkpoints.steps.findIndex((flat) => flat.step.id === insert?.after);
  if (!insert || insert.presentationHash !== hashPresentation(project.presentation) || insert.startHash !== hashFiles(checkpoints.states[0])) {
    throw new Error(t('The presentation was changed since you started to add steps. Take that change back, or discard the recording.'));
  }
  const { presentation, conflicts, emptied, added } = insertSteps(project.presentation, checkpoints, recording, after, options.resolution);
  if (conflicts.length > 0 && !options.resolution) return { status: 'conflict', conflicts };
  const failure = validatePresentationObject(presentation).diagnostics.find((item) => item.severity === 'error');
  if (failure) throw new Error(failure.message);

  const change: FileChange = { before: source, after: serialize(source, presentation) };
  if (Object.keys(added).length > 0) {
    if (project.initial.source === 'snapshot') {
      const before = await fs.readFile(path.join(root, INITIAL_SNAPSHOT), 'utf8');
      const snapshot = JSON.parse(before) as InitialSnapshot;
      Object.assign(snapshot.files, added);
      change.start = { file: INITIAL_SNAPSHOT, before, after: `${JSON.stringify(snapshot, null, 2)}\n` };
    } else {
      // The folder belongs to the author, so it is not filled up behind their back.
      const directory = presentation.workspace!.initialDirectory!;
      const stored = await readDeclared(path.resolve(root, directory), Object.keys(added));
      const wrong = Object.keys(added).find((file) => (stored[file] === undefined ? null : normalizeEol(stored[file])) !== (added[file]?.text ?? null));
      if (wrong) throw new Error(t('{0} is new to the presentation, and "{1}" does not contain it as it was before your steps. Update that folder, then finish again.', wrong, directory));
    }
  }
  await writeChange(root, change, target, configFile);
  return { status: 'inserted', change, first: after + 1, emptied };
}

/** Where a series of corrections to the same file of a step began. */
export interface CorrectionBase {
  change: FileChange;
  presentation: Presentation;
  checkpoints: CheckpointSet;
  /** The starting files as this correction left them. */
  start: FileSet;
  /** Old names that later steps write with their new name. */
  rename?: string[];
}

export type CorrectionResult =
  | { status: 'conflict'; conflicts: Revision['conflicts'] }
  | { status: 'saved'; base: CorrectionBase; step: number; leftovers: Revision['leftovers'] };

/** Whether the starting files are stored apart from the working files, which a starting state that was never recorded is not. */
export function hasStoredStart({ root, initial, presentation, workingDirectory }: Project): boolean {
  if (initial.source === 'initialDirectory') return path.resolve(root, presentation.workspace!.initialDirectory!) !== path.resolve(workingDirectory);
  return initial.source === 'snapshot';
}

/** Starting files that can be corrected. */
export function correctableStart(project: Project): string[] {
  return project.checkpoints && hasStoredStart(project) ? correctableFiles(project.checkpoints, START) : [];
}

/** Where a starting file is stored, relative to the workspace folder. */
export async function startLocation({ root, initial, presentation }: Project, file: string): Promise<string> {
  if (initial.source === 'snapshot') return INITIAL_SNAPSHOT;
  const absolute = await resolveInside(path.resolve(root, presentation.workspace!.initialDirectory!), file);
  return path.relative(root, absolute).replace(/\\/g, '/');
}

/** Saves the corrected starting file `text` in `source`, the text of the file at `startLocation`. */
function storeStart({ initial }: Project, source: string, file: string, text: string): string {
  if (initial.source !== 'snapshot') return `${source.startsWith(BOM) ? BOM : ''}${applyEol(text, initial.eol[file] ?? 'lf')}`;
  const snapshot = JSON.parse(source) as InitialSnapshot;
  snapshot.files[file]!.text = text;
  return `${JSON.stringify(snapshot, null, 2)}\n`;
}

/**
 * Saves the corrected code of a step, or of a starting file (`START_ID`). With the `base` of the save before it, both count as one
 * correction of the original presentation, so half-finished versions leave no traces in later steps.
 */
export async function correctStepFile(
  root: string,
  correction: { stepId: string; file: string; text: string },
  options: { configFile?: string; base?: CorrectionBase; resolution?: Resolution; rename?: string[] } = {}
): Promise<CorrectionResult> {
  const configFile = options.configFile ?? CONFIG_FILE;
  const target = path.resolve(root, configFile);
  if (!isInside(path.resolve(root), target)) throw new Error(t('{0} is outside the workspace folder.', configFile));
  const source = await fs.readFile(target, 'utf8');
  const { project, diagnostics } = await loadProject(root, { configFile });
  if (!project?.checkpoints) throw new Error(diagnostics.find((item) => item.severity === 'error')?.message ?? t('unknown error'));
  const current = project.initial.files;
  let base = options.base;
  if (!base || base.change.after !== source || Object.keys(current).some((file) => (current[file] ?? null) !== (base!.start[file] ?? null))) {
    if (options.rename) throw new Error(t('The presentation was changed in the meantime. Correct the remaining steps yourself.'));
    base = { change: { before: source, after: source }, presentation: project.presentation, checkpoints: project.checkpoints, start: current };
  }
  const { presentation, checkpoints } = base;
  const rename = [...(base.rename ?? []), ...(options.rename ?? [])];
  const atStart = correction.stepId === START_ID;
  const step = atStart ? START : checkpoints.steps.findIndex((flat) => flat.step.id === correction.stepId);
  if (step < 0 && !atStart) throw new Error(t('This step no longer exists.'));
  if (atStart && !correctableStart(project).includes(correction.file)) throw new Error(t('{0} is not one of the starting files.', correction.file));
  let start = base.change.start;
  if (atStart) {
    const file = start?.file ?? (await startLocation(project, correction.file));
    const before = start?.before ?? (await fs.readFile(path.join(root, file), 'utf8'));
    start = { file, before, after: before };
  }
  let text = base.change.before;
  let leftovers: Revision['leftovers'] = [];
  if (normalizeEol(correction.text) !== checkpoints.states[step + 1][correction.file]) {
    const revision = reviseStep(presentation, checkpoints, { step, file: correction.file, text: correction.text }, options.resolution, rename);
    if (revision.conflicts.length > 0 && !options.resolution) return { status: 'conflict', conflicts: revision.conflicts };
    const failure = validatePresentationObject(revision.presentation).diagnostics.find((item) => item.severity === 'error');
    if (failure) throw new Error(failure.message);
    text = serialize(text, revision.presentation);
    leftovers = revision.leftovers;
    if (start) start.after = storeStart(project, start.before, correction.file, normalizeEol(correction.text));
  }
  const change: FileChange = { before: base.change.before, after: text, ...(start ? { start } : {}) };
  await writeChange(root, { before: source, after: text, ...(start ? { start: { ...start, before: base.change.start?.after ?? start.before } } : {}) }, target, configFile);
  return { status: 'saved', base: { ...base, rename, change, ...(atStart ? { start: { ...base.start, [correction.file]: normalizeEol(correction.text) } } : {}) }, step, leftovers };
}

function serialize(source: string, presentation: Presentation): string {
  const indent = /^[ \t]+(?=")/m.exec(source)?.[0] ?? '  ';
  // Formatting that nobody edited stays as it is.
  if (JSON.stringify(JSON.parse(source.replace(/^\uFEFF/, ''))) === JSON.stringify(presentation)) return source;
  const json = `${source.startsWith('\uFEFF') ? '\uFEFF' : ''}${JSON.stringify(presentation, null, indent)}\n`;
  return source.includes('\r\n') ? json.replace(/\n/g, '\r\n') : json;
}

/** Takes back an edit, unless the file was changed since. */
export async function undoPresentationEdit(root: string, change: FileChange, configFile = CONFIG_FILE): Promise<void> {
  const target = path.resolve(root, configFile);
  const { start } = change;
  for (const [file, expected] of [[configFile, change.after], ...(start ? [[start.file, start.after]] : [])]) {
    const now = await fs.readFile(path.resolve(root, file), 'utf8').catch(() => undefined);
    if (now !== expected) throw new Error(t('{0} was changed in the meantime, so the last edit cannot be undone.', file));
  }
  await writeChange(root, { before: change.after, after: change.before, ...(start ? { start: { file: start.file, before: start.after, after: start.before } } : {}) }, target, configFile);
}

/** The starting files and the steps only fit together, so either both are written or none. */
async function writeChange(root: string, { before, after, start }: FileChange, target: string, configFile: string): Promise<void> {
  if (!start || start.before === start.after) {
    if (before !== after) await write(root, target, after, configFile);
    return;
  }
  const stored = path.join(root, start.file);
  try {
    await fs.writeFile(stored, start.after, 'utf8');
    await write(root, target, after, configFile);
  } catch (error) {
    await fs.writeFile(stored, start.before, 'utf8').catch(() => undefined);
    throw error;
  }
}

async function write(root: string, target: string, text: string, configFile: string): Promise<void> {
  await replaceFile(target, text);
  if (await exists(path.join(root, MANIFEST))) await generateCheckpointFiles(root, { configFile });
}
