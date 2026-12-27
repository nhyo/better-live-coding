/** Moves steps past each other, removes steps and inserts newly recorded ones. The steps after them are adapted, so nothing is recorded again. */

import { CheckpointSet, buildCheckpoints } from '../checkpoints/checkpoints';
import { Operation, Presentation, Step, flattenSteps } from '../config/types';
import { FileSet, applyStep } from '../engine/operations';
import { t } from '../utilities/l10n';
import { Resolution } from './improvise';
import { RecordedFile, Recording, operationsForChanges, recordedState } from './recording';
import { Revision, START, carryOver, rewriteFile } from './reviseStep';

/** Two steps in the opposite order. `start` holds the files before the first one; the files after both stay the same. */
export function swapSteps(first: Step, second: Step, start: FileSet): [Step, Step] {
  const between = applyStep(start, first);
  const end = applyStep(between, second);
  const dependent = () => new Error(t('"{0}" builds on "{1}", so they cannot change places.', second.title, first.title));

  const earlier = carryOver(second, between, end, start, undefined, true);
  if (earlier.conflicts.length > 0 || earlier.operations.length === 0 || (sameFiles(earlier.end, start) && !sameFiles(end, between))) throw dependent();
  const later = carryOver(first, start, between, earlier.end, undefined, true);
  let { operations } = later;
  for (const file of Object.keys({ ...later.end, ...end })) {
    if (later.conflicts.length > 0 || (later.end[file] ?? null) !== (end[file] ?? null)) operations = rewriteFile(operations, file, earlier.end[file] ?? null, end[file] ?? null);
  }
  if (operations.length === 0 || (sameFiles(earlier.end, end) && !sameFiles(start, between))) throw dependent();
  const result: [Step, Step] = [
    { ...second, operations: earlier.operations },
    { ...first, operations }
  ];
  if (!sameFiles(applyStep(applyStep(start, result[0]), result[1]), end)) throw dependent();
  return result;
}

export interface Removal {
  presentation: Presentation;
  /** Later steps that change code of the removed step. Without a resolution nothing is removed then. */
  conflicts: Revision['conflicts'];
  /** Titles of later steps that had nothing left to do, for example because they only took back the removed code. */
  emptied: string[];
  /** Names the removed step declared and later steps still write. `steps` counts without the removed steps. */
  missing: { name: string; steps: number[] }[];
}

export function removeStep(presentation: Presentation, set: CheckpointSet, index: number, resolution?: Resolution): Removal {
  const result = structuredClone(presentation);
  const steps = flattenSteps(result).map((flat) => flat.step);
  if (!steps[index]) throw new Error(t('Step {0} does not exist.', index + 1));
  const states: FileSet[] = set.states.slice(0, index + 1);
  const { conflicts, gone } = adaptFrom(steps, set.states, index + 1, states, resolution);
  gone.add(steps[index]);
  if (conflicts.length > 0 && !resolution) return { presentation, conflicts, emptied: [], missing: [] };
  if (gone.size === steps.length) throw new Error(t('A presentation needs at least one step.'));
  dropSteps(result, gone);
  verify(result, set, states);
  return { presentation: result, conflicts, emptied: steps.filter((step, position) => position !== index && gone.has(step)).map((step) => step.title), missing: findMissing(set, states, index) };
}

export interface Insertion {
  presentation: Presentation;
  /** Later steps that change the same place as the new steps. Without a resolution nothing is inserted then. */
  conflicts: Revision['conflicts'];
  /** Titles of later steps that had nothing left to do, for example because the new steps already wrote their code. */
  emptied: string[];
  /** Files the presentation did not use before, as they are at its start. `null` = absent. */
  added: Record<string, RecordedFile | null>;
}

/** Puts recorded steps behind step `after` (`START`: before the first one), in the same chapter. */
export function insertSteps(presentation: Presentation, set: CheckpointSet, recording: Recording, after: number, resolution?: Resolution): Insertion {
  const result = structuredClone(presentation);
  const steps = flattenSteps(result).map((flat) => flat.step);
  if (after !== START && !steps[after]) throw new Error(t('Step {0} does not exist.', after + 1));
  const used = new Set(steps.map((step) => step.id));
  let number = steps.length;
  const created = recording.steps.map((step, index): Step => {
    do number += 1;
    while (used.has(`step-${number}`));
    return { id: `step-${number}`, title: step.title, operations: operationsForChanges(recordedState(recording, index), step.changes) };
  });

  // No step before the new ones touched these files, so they start as the author found them.
  const files = new Set(created.flatMap((step) => step.operations.map((operation: Operation) => operation.file)));
  const added = Object.fromEntries([...files].filter((file) => !set.files.includes(file)).map((file) => [file, recording.initial[file] ?? null]));
  const texts: FileSet = Object.fromEntries(Object.entries(added).map(([file, content]) => [file, content?.text ?? null]));
  const old = set.states.map((state) => ({ ...texts, ...state }));

  const states = old.slice(0, after + 2);
  for (const step of created) states.push(applyStep(states[states.length - 1], step));
  const { conflicts, gone } = adaptFrom(steps, old, after + 1, states, resolution);
  if (conflicts.length > 0 && !resolution) return { presentation, conflicts, emptied: [], added };
  const chapter = after === START ? result.chapters[0] : result.chapters.find((item) => item.steps.includes(steps[after]))!;
  chapter.steps.splice(after === START ? 0 : chapter.steps.indexOf(steps[after]) + 1, 0, ...created);
  dropSteps(result, gone);
  verify(result, { ...set, states: old }, states);
  return { presentation: result, conflicts, emptied: [...gone].map((step) => step.title), added };
}

/** Adapts the steps from `first` on to the last of `states` and adds the states they lead to. `gone` are steps with nothing left to do. */
function adaptFrom(steps: Step[], old: FileSet[], first: number, states: FileSet[], resolution?: Resolution): { conflicts: Revision['conflicts']; gone: Set<Step> } {
  const conflicts: Revision['conflicts'] = [];
  const gone = new Set<Step>();
  for (let next = first; next < steps.length; next += 1) {
    const start = states[states.length - 1];
    const carried = carryOver(steps[next], old[next], old[next + 1], start, resolution, true);
    conflicts.push(...carried.conflicts.map((conflict) => ({ ...conflict, step: next })));
    if (carried.operations.length === 0 || (sameFiles(carried.end, start) && !sameFiles(old[next], old[next + 1]))) {
      gone.add(steps[next]);
      continue;
    }
    steps[next].operations = carried.operations;
    states.push(carried.end);
  }
  return { conflicts, gone };
}

function dropSteps(presentation: Presentation, gone: Set<Step>): void {
  for (const chapter of presentation.chapters) chapter.steps = chapter.steps.filter((step) => !gone.has(step));
  presentation.chapters = presentation.chapters.filter((chapter) => chapter.steps.length > 0);
}

/** Playing the result must lead to exactly these files. */
function verify(presentation: Presentation, set: CheckpointSet, states: FileSet[]): void {
  const built = buildCheckpoints(presentation, set.states[0], set.eol);
  built.states.forEach((state, position) => {
    const wrong = built.files.find((file) => (state[file] ?? null) !== (states[position][file] ?? null));
    if (wrong) throw new Error(t('Step {0} cannot be adapted to the change in {1}.', position, wrong));
  });
}

const DECLARATION = /(?<![\p{L}\p{N}_$])(?:const|let|var|function|class|interface|type|enum|def|func|fn|struct)\s+([\p{L}_$][\p{L}\p{N}_$]*)/gu;
const NAME = /[\p{L}_$][\p{L}\p{N}_$]*/gu;

function findMissing(set: CheckpointSet, states: FileSet[], index: number): Removal['missing'] {
  const texts = (state: FileSet) => Object.values(state).filter((text): text is string => typeof text === 'string');
  const declared = (state: FileSet) => new Set(texts(state).flatMap((text) => [...text.matchAll(DECLARATION)].map((match) => match[1])));
  const before = declared(states[index]);
  const count = (state: FileSet, name: string) => texts(state).reduce((total, text) => total + (text.match(NAME) ?? []).filter((item) => item === name).length, 0);
  return [...declared(set.states[index + 1])]
    .filter((name) => !before.has(name) && !states.some((state) => declared(state).has(name)))
    .map((name) => ({ name, steps: states.flatMap((state, position) => (position > index && count(state, name) > count(states[position - 1], name) ? [position - 1] : [])) }))
    .filter((item) => item.steps.length > 0);
}

function sameFiles(a: FileSet, b: FileSet): boolean {
  return Object.keys({ ...a, ...b }).every((file) => (a[file] ?? null) === (b[file] ?? null));
}
