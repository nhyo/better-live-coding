/**
 * Corrects the code that one step writes, or a starting file. The steps after it are carried over to
 * the corrected files, so that a typo is fixed once and stays fixed until the end.
 */

import { CheckpointSet, buildCheckpoints } from '../checkpoints/checkpoints';
import { Operation, Presentation, Step, flattenSteps } from '../config/types';
import { FileSet, applyOperation, applyStep, planOperation } from '../engine/operations';
import { normalizeEol } from '../utilities/text';
import { t } from '../utilities/l10n';
import { candidateOperationsForFile, diffLines } from './candidates';
import { Conflict, Resolution, adaptStep } from './improvise';

/** Stands for the starting files, which come before step 0. */
export const START = -1;

export interface Correction {
  /** Counts through all chapters, from 0. `START` corrects a starting file. */
  step: number;
  file: string;
  /** The whole file after the step. */
  text: string;
}

export interface Revision {
  presentation: Presentation;
  /** Later steps that change the corrected place in their own way. With a resolution they are already settled. */
  conflicts: (Conflict & { step: number })[];
  /** Names the correction removed but later steps still write, with the steps that do. */
  leftovers: Leftover[];
}

export interface Leftover {
  name: string;
  steps: number[];
  /** The new name, if the correction clearly renamed it and the presentation did not use that name before. */
  renamedTo?: string;
}

/** Files whose content after the step (or at the start) can be corrected. */
export function correctableFiles(set: CheckpointSet, step: number): string[] {
  if (step === START) return set.files.filter((file) => typeof set.states[0][file] === 'string');
  return set.files.filter((file) => typeof set.states[step + 1]?.[file] === 'string' && set.states[step][file] !== set.states[step + 1][file]);
}

/** `rename` lists leftovers that later steps should write with their new name. */
export function reviseStep(presentation: Presentation, set: CheckpointSet, correction: Correction, resolution?: Resolution, rename: string[] = []): Revision {
  const { step: index, file } = correction;
  if (!correctableFiles(set, index).includes(file)) {
    throw new Error(index === START ? t('{0} is not one of the starting files.', file) : t('Step {0} does not write {1}.', index + 1, file));
  }
  const text = normalizeEol(correction.text);
  const result = structuredClone(presentation);
  const steps = flattenSteps(result).map((flat) => flat.step);
  const conflicts: Revision['conflicts'] = [];

  if (index !== START) {
    steps[index].operations = correctOperations(steps[index].operations, file, set.states[index][file] ?? null, text);
    if (steps[index].operations.length === 0) throw new Error(t('Step {0} would not change anything any more. Join it with another step instead.', index + 1));
  }
  const states: FileSet[] = [...set.states.slice(0, index + 1), { ...set.states[index + 1], [file]: text }];
  for (let next = index + 1; next < steps.length; next += 1) {
    const carried = carryOver(steps[next], set.states[next], set.states[next + 1], states[next], resolution);
    steps[next].operations = carried.operations;
    conflicts.push(...carried.conflicts.map((conflict) => ({ ...conflict, step: next })));
    states.push(carried.end);
  }

  const leftovers = findLeftovers(set, text, states, correction);
  const names = new Map(leftovers.flatMap(({ name, renamedTo }) => (renamedTo && rename.includes(name) ? [[name, renamedTo] as const] : [])));
  if (names.size > 0) renameLater(steps, states, index + 1, names);

  // Playing the result must lead to exactly these files.
  const built = buildCheckpoints(result, states[0], set.eol);
  built.states.forEach((state, position) => {
    const wrong = built.files.find((name) => (state[name] ?? null) !== (states[position][name] ?? null));
    if (wrong) throw new Error(t('Step {0} cannot be adapted to the correction in {1}.', position, wrong));
  });
  return { presentation: result, conflicts, leftovers: leftovers.filter(({ name }) => !names.has(name)) };
}

/** A later step on top of the corrected files. `oldStart` and `oldEnd` are the files around it before the correction.
 * `mayBeEmpty` returns no operations for a step that has nothing left to do. */
export function carryOver(step: Step, oldStart: FileSet, oldEnd: FileSet, start: FileSet, resolution?: Resolution, mayBeEmpty = false): { operations: Operation[]; end: FileSet; conflicts: Conflict[] } {
  const adapted = adaptStep(step, oldStart, start, resolution);
  let operations = adapted.step.operations;
  const end = { ...adapted.end };
  const conflicts: Conflict[] = [];
  const settled = new Map<string, string | null | undefined>();
  for (const conflict of adapted.conflicts) {
    const { file } = conflict;
    if (!settled.has(file)) {
      const [base, mine, theirs] = [oldStart[file] ?? null, start[file] ?? null, oldEnd[file] ?? null];
      const merged = theirs === null ? null : base === null || mine === null ? undefined : mergeWords(base, mine, theirs);
      settled.set(file, merged);
      if (merged !== undefined) {
        operations = replaceOperations(step.operations, operations, file, operationsBetween(file, mine, merged));
        end[file] = merged;
      }
    }
    if (settled.get(file) === undefined) conflicts.push(conflict);
  }
  return { operations: tidy(step, operations, start, end, mayBeEmpty), end, conflicts };
}

/** Prefers the operations as they were written, and leaves a step without any only if that is allowed. */
function tidy(step: Step, operations: Operation[], start: FileSet, end: FileSet, mayBeEmpty: boolean): Operation[] {
  const reaches = (candidate: Operation[]) => {
    const state = play(candidate, step, start);
    return state !== undefined && Object.keys(end).every((file) => (state[file] ?? null) === (end[file] ?? null));
  };
  if (reaches(step.operations)) return step.operations;
  const labels = new Set(step.operations.map((operation) => operation.label));
  const result = operations.map((operation) => {
    const { label, ...rest } = operation;
    return { ...rest, ...(labels.has(label) && label !== undefined ? { label } : {}), ...(typeof rest.text === 'string' ? { text: toLines(rest.text) } : {}) } as Operation;
  });
  if (operations.length === step.operations.length) {
    // One by one, so that only the operations at the corrected place are rewritten.
    step.operations.forEach((original, index) => {
      const candidate = result.map((operation, position) => (position === index ? original : operation));
      if (reaches(candidate)) result[index] = original;
    });
  }
  if (result.length > 0 || mayBeEmpty) return result;
  const file = [...step.operations.map((operation) => operation.file), ...Object.keys(end)].find((name) => typeof end[name] === 'string');
  if (!file) throw new Error(t('Step "{0}" would not change anything any more. Join it with another step instead.', step.title));
  return [{ type: 'openFile', file }];
}

/** The operations of a step with a different result for one file. */
function correctOperations(operations: Operation[], file: string, before: string | null, after: string): Operation[] {
  const edits = operations.filter((operation) => operation.file === file && !['moveCursor', 'selectRange', 'openFile'].includes(operation.type));
  if (edits.length === 1 && before !== after) {
    // The usual case: the same edit with another text.
    const text = correctedText(edits[0], before, after);
    if (text !== undefined) {
      const { expectAfter, ...rest } = edits[0];
      const edit: Operation = { ...rest, text: toLines(text), ...(expectAfter !== undefined && after.includes(normalizeEol(expectAfter)) ? { expectAfter } : {}) };
      const candidate = operations.map((operation) => (operation === edits[0] ? edit : operation));
      try {
        let state: FileSet = { [file]: before };
        for (const operation of candidate) if (operation.file === file) state = applyOperation(state, operation);
        if (state[file] === after) return candidate;
      } catch {
        // A cursor position in this step depends on the old text.
      }
    }
  }
  const created = operationsBetween(file, before, after);
  if (created.length === edits.length) {
    created.forEach((operation, index) => {
      const { pace, thinking, effects, scroll } = edits[index];
      Object.assign(operation, JSON.parse(JSON.stringify({ pace, thinking, effects, scroll })));
    });
  }
  return replaceOperations(operations, operations, file, created);
}

export function rewriteFile(operations: Operation[], file: string, before: string | null, after: string | null): Operation[] {
  if (after !== null) return correctOperations(operations, file, before, after);
  return replaceOperations(operations, operations, file, operationsBetween(file, before, after));
}

function correctedText(edit: Operation, before: string | null, after: string): string | undefined {
  let plan;
  try {
    plan = planOperation({ [edit.file]: before }, { ...edit, expectAfter: undefined });
  } catch {
    return undefined;
  }
  if (plan.kind === 'createFile' || plan.kind === 'replaceFile') return after;
  if (plan.kind !== 'edit' || edit.type === 'delete') return undefined;
  const head = plan.before.slice(0, plan.deleteStart);
  const tail = plan.before.slice(plan.deleteEnd);
  if (after.length <= head.length + tail.length || !after.startsWith(head) || !after.endsWith(tail)) return undefined;
  return after.slice(head.length, after.length - tail.length);
}

function operationsBetween(file: string, before: string | null, after: string | null): Operation[] {
  if (before === after) return [];
  if (after === null) return [{ type: 'deleteFile', file }];
  if (before === null) return [{ type: 'createFile', file, text: toLines(after) }];
  return candidateOperationsForFile(file, before, after, { exactRanges: true }).map(({ operation: { label: _label, ...rest } }) =>
    rest.text === undefined ? rest : { ...rest, text: toLines(rest.text as string) }
  );
}

/** Puts new operations for a file where the step first used that file. */
function replaceOperations(original: Operation[], operations: Operation[], file: string, created: Operation[]): Operation[] {
  const earlier = new Set(original.slice(0, original.findIndex((operation) => operation.file === file)).map((operation) => operation.file));
  const others = operations.filter((operation) => operation.file !== file);
  const position = others.reduce((last, operation, index) => (earlier.has(operation.file) && index === last ? index + 1 : last), 0);
  return [...others.slice(0, position), ...created, ...others.slice(position)];
}

function toLines(text: string): string | string[] {
  return text.includes('\n') ? text.split('\n') : text;
}

const WORDS = /[\p{L}\p{N}_$]+|\s|[^\p{L}\p{N}_$\s]/gu;

/** Combines two changes of the same text word by word. Undefined when they change the same words. */
export function mergeWords(base: string, mine: string, theirs: string): string | undefined {
  // The line diff works on any list of items; a line break needs a stand-in.
  const split = (text: string) => (text.match(WORDS) ?? []).map((word) => (word === '\n' ? '\u0000' : word));
  const words = split(base);
  const diff = (text: string) => diffLines(words.join('\n'), split(text).join('\n'));
  const own = diff(mine);
  const all = [...own];
  for (const hunk of diff(theirs)) {
    const same = own.find((item) => item.oldStart === hunk.oldStart && item.oldEnd === hunk.oldEnd && item.newLines.join('\n') === hunk.newLines.join('\n'));
    if (same) continue;
    const overlaps = (item: typeof hunk) =>
      (item.oldStart < hunk.oldEnd && hunk.oldStart < item.oldEnd) || (item.oldStart === hunk.oldStart && item.oldEnd === item.oldStart && hunk.oldEnd === hunk.oldStart);
    if (own.some(overlaps)) return undefined;
    all.push(hunk);
  }
  const result = [...words];
  for (const hunk of all.sort((a, b) => b.oldStart - a.oldStart || b.oldEnd - a.oldEnd)) result.splice(hunk.oldStart, hunk.oldEnd - hunk.oldStart, ...hunk.newLines);
  return result.map((word) => (word === '\u0000' ? '\n' : word)).join('');
}

const NAMES = /[\p{L}_$][\p{L}\p{N}_$]*/gu;

/** A renamed variable is often used again by later steps, which a textual correction cannot know. */
function findLeftovers(set: CheckpointSet, corrected: string, states: FileSet[], { step, file }: Correction): Leftover[] {
  const from = step + 1;
  const old = set.states[from][file] as string;
  const names = (text: string) => (text.match(NAMES) ?? []).filter((name) => name.length > 2);
  const count = (state: FileSet, name: string) => Object.values(state).reduce((total, text) => total + names(text ?? '').filter((item) => item === name).length, 0);
  const kept = new Set(names(corrected));
  return [...new Set(names(old))]
    .filter((name) => !kept.has(name) && count(states[from], name) === 0)
    .map((name) => {
      const steps = states.flatMap((state, index) => (index > from && count(state, name) > count(states[index - 1], name) ? [index - 1] : []));
      const target = newName(old, corrected, name);
      // Two different things must not end up with the same name.
      const free = target !== undefined && !set.states.some((state) => Object.values(state).some((text) => new Set<string>(text?.match(NAMES)).has(target)));
      return { name, steps, ...(free ? { renamedTo: target } : {}) };
    })
    .filter((item) => item.steps.length > 0);
}

/** What the correction wrote in place of a name, if it is the same everywhere. */
function newName(old: string, corrected: string, name: string): string | undefined {
  const split = (text: string) => (text.match(WORDS) ?? []).map((word) => (word === '\n' ? '\u0000' : word));
  const words = split(old);
  const targets = new Set<string | undefined>();
  for (const hunk of diffLines(words.join('\n'), split(corrected).join('\n'))) {
    const removed = words.slice(hunk.oldStart, hunk.oldEnd);
    if (!removed.includes(name)) continue;
    const added = hunk.newLines[removed.indexOf(name)];
    targets.add(removed.length === hunk.newLines.length && new RegExp(`^${NAMES.source}$`, 'u').test(added) ? added : undefined);
  }
  return targets.size === 1 ? [...targets][0] : undefined;
}

/** Writes names differently in every step from `first` on. The files before that step do not contain them. */
function renameLater(steps: Step[], states: FileSet[], first: number, names: Map<string, string>): void {
  const change = (text: string) => text.replace(NAMES, (name) => names.get(name) ?? name);
  for (let index = first; index < steps.length; index += 1) {
    const step = steps[index];
    const [start, scripted] = [states[index], states[index + 1]];
    const end = Object.fromEntries(Object.entries(scripted).map(([file, text]) => [file, text === null ? null : change(text)]));
    states[index + 1] = end;
    // Descriptions of the author stay as they are; everything that is code follows.
    let operations = step.operations.map((operation) => {
      const { text, anchor, expectBefore, expectAfter } = operation;
      return {
        ...operation,
        ...(text === undefined ? {} : { text: Array.isArray(text) ? text.map(change) : change(text) }),
        ...(anchor?.text === undefined ? {} : { anchor: { ...anchor, text: change(anchor.text) } }),
        ...(expectBefore === undefined ? {} : { expectBefore: change(expectBefore) }),
        ...(expectAfter === undefined ? {} : { expectAfter: change(expectAfter) })
      };
    });
    const reached = play(operations, step, start);
    // A column or an expression can point to the wrong place now.
    for (const file of Object.keys(end)) {
      if (!reached || reached[file] !== end[file]) operations = rewriteFile(operations, file, start[file] ?? null, end[file]);
    }
    if (operations.length > 0) step.operations = operations;
  }
}

function play(operations: Operation[], step: Step, start: FileSet): FileSet | undefined {
  try {
    return applyStep(start, { ...step, operations });
  } catch {
    return undefined;
  }
}
