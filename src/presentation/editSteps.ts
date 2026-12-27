/**
 * Changes how a presentation is divided and described. These edits never change
 * what it types; only `correctStepFile` does, for a place the author corrected.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { CheckpointSet } from '../checkpoints/checkpoints';
import { exists } from '../checkpoints/fileStore';
import { generateCheckpointFiles } from '../checkpoints/generate';
import { CONFIG_FILE, parsePresentation, validatePresentationObject } from '../config/load';
import { Presentation, Step } from '../config/types';
import { FileSet, applyStep } from '../engine/operations';
import { isInside } from '../utilities/paths';
import { t } from '../utilities/l10n';
import { normalizeEol } from '../utilities/text';
import { Resolution } from './improvise';
import { MANIFEST, loadProject } from './project';
import { Revision, reviseStep } from './reviseStep';
import { canSplit, splitStep } from './splitStep';

/** `step` counts through all chapters, from 0. */
export type StepEdit =
  | { kind: 'title'; step: number; title: string }
  /** An empty text removes the objective. */
  | { kind: 'objective'; step: number; objective: string }
  /** Joins the step with the one after it in the same chapter. */
  | { kind: 'merge'; step: number }
  /** The chosen entries of `stepParts` stay in the step, in their order; the others become the next step. */
  | { kind: 'split'; step: number; first: number[]; title: string }
  | { kind: 'chapterTitle'; step: number; title: string }
  /** The step becomes the first one of a new chapter. */
  | { kind: 'splitChapter'; step: number; title: string }
  /** Joins the chapter that starts with this step with the chapter before it. */
  | { kind: 'joinChapter'; step: number };

/** Text of the presentation file around an edit. */
export interface FileChange {
  before: string;
  after: string;
}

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
    ...(last ? [] : (['merge'] as const)),
    ...(canSplit(steps[at.step]) ? (['split'] as const) : []),
    ...(at.step === 0 ? (['chapterTitle'] as const) : (['splitChapter'] as const)),
    ...(at.step === 0 && at.chapter > 0 ? (['joinChapter'] as const) : [])
  ];
}

/** Splitting a step needs the files before it (`start`). */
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
    case 'merge':
      chapter.steps.splice(at.step, 2, mergeSteps(step, chapter.steps[at.step + 1]));
      break;
    case 'split': {
      if (!start) throw new Error('The files before the step are missing.');
      const used = new Set(result.chapters.flatMap((item) => item.steps.map(({ id }) => id)));
      let number = 2;
      while (used.has(`${step.id}-${number}`)) number += 1;
      const [first, second] = splitStep(step, edit.first, start);
      const { objective: _objective, thinking: _thinking, ...rest } = step;
      step.operations = first;
      chapter.steps.splice(at.step + 1, 0, { ...rest, id: `${step.id}-${number}`, title: edit.title.trim(), operations: second });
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
  return { ...rest, ...(objective ? { objective } : {}), operations };
}

/** Applies an edit to the presentation file and refreshes its checkpoint manifest. */
export async function editPresentationFile(root: string, edit: StepEdit, configFile = CONFIG_FILE): Promise<FileChange> {
  const target = path.resolve(root, configFile);
  if (!isInside(path.resolve(root), target)) throw new Error(t('{0} is outside the workspace folder.', configFile));
  const source = await fs.readFile(target, 'utf8');
  const { presentation, diagnostics } = parsePresentation(source);
  if (!presentation) throw new Error(diagnostics.find((item) => item.severity === 'error')?.message ?? t('unknown error'));
  const { project } = await loadProject(root, { configFile });
  const edited = editPresentation(presentation, edit, project?.checkpoints?.states[edit.step]);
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

/** Where a series of corrections to the same file of a step began. */
export interface CorrectionBase {
  change: FileChange;
  presentation: Presentation;
  checkpoints: CheckpointSet;
  /** Old names that later steps write with their new name. */
  rename?: string[];
}

export type CorrectionResult =
  | { status: 'conflict'; conflicts: Revision['conflicts'] }
  | { status: 'saved'; base: CorrectionBase; step: number; leftovers: Revision['leftovers'] };

/**
 * Saves the corrected code of a step. With the `base` of the save before it, both count as one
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
  let base = options.base;
  if (base?.change.after !== source) {
    if (options.rename) throw new Error(t('The presentation was changed in the meantime. Correct the remaining steps yourself.'));
    const { project, diagnostics } = await loadProject(root, { configFile });
    if (!project?.checkpoints) throw new Error(diagnostics.find((item) => item.severity === 'error')?.message ?? t('unknown error'));
    base = { change: { before: source, after: source }, presentation: project.presentation, checkpoints: project.checkpoints };
  }
  const { presentation, checkpoints } = base;
  const rename = [...(base.rename ?? []), ...(options.rename ?? [])];
  const step = checkpoints.steps.findIndex((flat) => flat.step.id === correction.stepId);
  if (step < 0) throw new Error(t('This step no longer exists.'));
  let text = base.change.before;
  let leftovers: Revision['leftovers'] = [];
  if (normalizeEol(correction.text) !== checkpoints.states[step + 1][correction.file]) {
    const revision = reviseStep(presentation, checkpoints, { step, file: correction.file, text: correction.text }, options.resolution, rename);
    if (revision.conflicts.length > 0 && !options.resolution) return { status: 'conflict', conflicts: revision.conflicts };
    const failure = validatePresentationObject(revision.presentation).diagnostics.find((item) => item.severity === 'error');
    if (failure) throw new Error(failure.message);
    text = serialize(text, revision.presentation);
    leftovers = revision.leftovers;
  }
  if (text !== source) await write(root, target, text, configFile);
  return { status: 'saved', base: { ...base, rename, change: { before: base.change.before, after: text } }, step, leftovers };
}

function serialize(source: string, presentation: Presentation): string {
  const indent = /^[ \t]+(?=")/m.exec(source)?.[0] ?? '  ';
  const json = `${source.startsWith('\uFEFF') ? '\uFEFF' : ''}${JSON.stringify(presentation, null, indent)}\n`;
  return source.includes('\r\n') ? json.replace(/\n/g, '\r\n') : json;
}

/** Takes back an edit, unless the file was changed since. */
export async function undoPresentationEdit(root: string, change: FileChange, configFile = CONFIG_FILE): Promise<void> {
  const target = path.resolve(root, configFile);
  if ((await fs.readFile(target, 'utf8')) !== change.after) throw new Error(t('{0} was changed in the meantime, so the last edit cannot be undone.', configFile));
  await write(root, target, change.before, configFile);
}

async function write(root: string, target: string, text: string, configFile: string): Promise<void> {
  await fs.writeFile(`${target}.tmp`, text, 'utf8');
  await fs.rename(`${target}.tmp`, target);
  if (await exists(path.join(root, MANIFEST))) await generateCheckpointFiles(root, { configFile });
}
