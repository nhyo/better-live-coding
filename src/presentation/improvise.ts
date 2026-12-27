/**
 * Improvisation: carries a scripted step over to files the presenter changed by
 * hand. Every operation is located in the script's own version of the file, and
 * its position is then mapped to the presenter's version. Text the presenter
 * wrote is never removed without an explicit decision: where both changed the
 * same place, a conflict is reported.
 */

import { Operation, Step, operationLabel } from '../config/types';
import { FileSet, OperationPlan, applyOperation, applyPlan, planOperation } from '../engine/operations';
import { offsetToPosition, positionToOffset } from '../utilities/text';
import { Hunk, candidateOperationsForFile, diffLines } from './candidates';

export type Resolution = 'mine' | 'script';

/** A place that both the presenter and the step changed. `null` = the file does not exist on that side. */
export interface Conflict {
  file: string;
  mine: string | null;
  script: string | null;
}

export interface AdaptedStep {
  step: Step;
  /** Declared files after the adapted step. */
  end: FileSet;
  conflicts: Conflict[];
}

/** Adapts a step from its scripted start state to the actual files. Unresolved conflicts keep the presenter's text. */
export function adaptStep(step: Step, scripted: FileSet, actual: FileSet, resolution?: Resolution): AdaptedStep {
  const conflicts: Conflict[] = [];
  const operations: Operation[] = [];
  let script = scripted;
  let mine = actual;
  step.operations.forEach((operation, index) => {
    const plan = planOperation(script, operation, index);
    const adapted = adaptOperation(operation, index, plan, mine[operation.file] ?? null, (conflict) => {
      conflicts.push(conflict);
      return resolution === 'script';
    });
    for (const item of adapted) {
      mine = applyOperation(mine, item, operations.length);
      operations.push(item);
    }
    script = applyPlan(script, plan);
  });
  return { step: { ...step, operations }, end: mine, conflicts };
}

/** Reports a conflict and returns true when the script's version wins. */
type Decide = (conflict: Conflict) => boolean;

function adaptOperation(operation: Operation, index: number, plan: OperationPlan, mine: string | null, decide: Decide): Operation[] {
  const { file } = operation;
  const { anchor: _anchor, text: _text, expectBefore: _before, expectAfter: _after, transient: _transient, cursor: _cursor, type: _type, ...rest } = operation;
  const common = { ...rest, label: operationLabel(operation, index) };

  if (plan.kind === 'createFile') {
    if (mine === null) return [operation];
    if (mine === plan.after || !decide({ file, mine, script: plan.after })) return [];
    return rewrite(common, file, mine, plan.after);
  }
  if (mine === plan.before) return [operation];
  if (plan.kind === 'deleteFile') return mine === null || !decide({ file, mine, script: null }) ? [] : [operation];
  if (plan.kind === 'open' || plan.kind === 'cursor') {
    if (mine === null) return [];
    if (plan.start === undefined || plan.end === undefined) return [operation];
    const at = locate(plan.before, mine, plan.start, plan.end, operation);
    if (at !== undefined) return [{ ...common, type: operation.type, anchor: range(mine, at, at + plan.end - plan.start) }];
    return plan.kind === 'open' ? [{ ...common, type: 'openFile' }] : [];
  }
  if (mine === null) return decide({ file, mine, script: plan.after }) ? [{ ...common, type: 'createFile', text: plan.after }] : [];
  if (plan.kind === 'replaceFile') {
    // An instant change stays instant, but only its real differences are applied.
    let script = plan.before;
    let result = mine;
    for (const { operation: part } of candidateOperationsForFile(file, plan.before, plan.after, { exactRanges: true })) {
      const partPlan = planOperation({ [file]: script }, part);
      if (partPlan.kind !== 'edit') return decide({ file, mine, script: plan.after }) ? [operation] : [];
      for (const item of adaptOperation(part, index, partPlan, result, decide)) result = applyOperation({ [file]: result }, item)[file] as string;
      script = partPlan.after;
    }
    return result === mine ? [] : [{ ...common, type: 'replaceFile', transient: true, text: result }];
  }

  const area = changedArea(plan.before, plan.after, mine, plan.deleteStart, plan.deleteEnd);
  if (area.mine === area.script) return []; // The presenter already typed this.
  const at = locate(plan.before, mine, plan.deleteStart, plan.deleteEnd, operation, plan.insertText);
  if (at !== undefined) {
    if (plan.deleteStart === plan.deleteEnd && alreadyThere(plan.before, plan.deleteStart, mine, at, plan.insertText)) return [];
    const anchor = range(mine, at, at + plan.deleteEnd - plan.deleteStart);
    if (plan.deleteStart === plan.deleteEnd) return plan.insertText === '' ? [] : [{ ...common, type: 'insertBefore', anchor, text: plan.insertText }];
    return [plan.insertText === '' ? { ...common, type: 'delete', anchor } : { ...common, type: 'replace', anchor, text: plan.insertText }];
  }
  return decide({ file, mine: area.mine, script: area.script }) ? rewrite(common, file, mine, area.merged) : [];
}

/** Operations that change only what differs between two versions of a file. */
function rewrite(common: Partial<Operation>, file: string, from: string, to: string): Operation[] {
  return candidateOperationsForFile(file, from, to, { exactRanges: true }).map(({ operation }) => ({ ...operation, ...common }) as Operation);
}

function range(text: string, start: number, end: number): Operation['anchor'] {
  const from = offsetToPosition(text, start);
  const anchor = { line: from.line + 1, column: from.character + 1 };
  if (start === end) return anchor;
  const to = offsetToPosition(text, end);
  return { ...anchor, endLine: to.line + 1, endColumn: to.character + 1 };
}

/** Offset in `mine` of the scripted range, or undefined when the presenter changed that place. */
function locate(before: string, mine: string, start: number, end: number, operation: Operation, inserted?: string): number | undefined {
  const removed = before.slice(start, end);
  const mapped = mapOffset(before, mine, start, inserted?.startsWith('\n') ?? false);
  if (mapped !== undefined && mine.slice(mapped, mapped + removed.length) === removed && fits(before, start, end, mine, mapped, inserted)) return mapped;
  // The line changed or moved: accept the anchor text itself if its direct surroundings are the same.
  if (operation.anchor?.line !== undefined) return undefined;
  const { expectBefore: _before, expectAfter: _after, ...plain } = operation;
  try {
    const plan = planOperation({ [operation.file]: mine }, plain);
    const at = plan.kind === 'edit' ? plan.deleteStart : plan.kind === 'cursor' || plan.kind === 'open' ? plan.start : undefined;
    if (at === undefined || mine.slice(at, at + removed.length) !== removed) return undefined;
    return mine[at - 1] === before[start - 1] && mine[at + removed.length] === before[end] ? at : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the new text meets the same line boundaries as in the script, so it never joins a line of the presenter. */
function fits(before: string, start: number, end: number, mine: string, at: number, inserted: string | undefined): boolean {
  if (inserted === undefined) return true;
  const left = before[start - 1] ?? '\n';
  const right = before[end] ?? '\n';
  return (inserted.startsWith('\n') || (mine[at - 1] ?? '\n') === left) && (inserted.endsWith('\n') || (mine[at + end - start] ?? '\n') === right);
}

/** Whether the text next to the insertion point is the inserted text, typed by the presenter. */
function alreadyThere(before: string, start: number, mine: string, at: number, inserted: string): boolean {
  const next = (text: string, offset: number) => text.slice(offset, offset + inserted.length) === inserted;
  const previous = (text: string, offset: number) => offset >= inserted.length && next(text, offset - inserted.length);
  return (next(mine, at) && !next(before, start)) || (previous(mine, at) && !previous(before, start));
}

/** Follows a position through the presenter's line changes. Positions between two lines survive a change of one of them. */
function mapOffset(before: string, mine: string, offset: number, afterLine: boolean): number | undefined {
  const { line, character } = offsetToPosition(before, offset);
  const lineEnd = character === before.split('\n')[line].length;
  const mineLines = mine.split('\n');
  let delta = 0;
  for (const hunk of diffLines(before, mine)) {
    if (hunk.oldStart > line) break;
    if (hunk.oldEnd > line) {
      const first = hunk.oldStart + delta;
      if (character === 0 && hunk.oldStart === line && !(lineEnd && afterLine)) {
        return first < mineLines.length ? positionToOffset(mine, { line: first, character: 0 }) : undefined;
      }
      const last = first + hunk.newLines.length - 1;
      if (lineEnd && hunk.oldEnd === line + 1 && last >= 0) return positionToOffset(mine, { line: last, character: mineLines[last].length });
      return undefined;
    }
    delta += hunk.newLines.length - (hunk.oldEnd - hunk.oldStart);
  }
  return positionToOffset(mine, { line: line + delta, character });
}

/** The lines around a scripted edit, widened over every adjoining change of the presenter, in both versions. */
function changedArea(before: string, after: string, mine: string, start: number, end: number): { mine: string; script: string; merged: string } {
  let from = offsetToPosition(before, start).line;
  let to = offsetToPosition(before, end).line + 1;
  const hunks = diffLines(before, mine);
  let touching: Hunk[] = [];
  for (;;) {
    const next = hunks.filter((hunk) => hunk.oldStart <= to && hunk.oldEnd >= from);
    if (next.length === touching.length) break;
    touching = next;
    from = Math.min(from, next[0].oldStart);
    to = Math.max(to, next[next.length - 1].oldEnd);
  }
  const growth = (items: Hunk[]) => items.reduce((total, hunk) => total + hunk.newLines.length - (hunk.oldEnd - hunk.oldStart), 0);
  const shift = growth(hunks.filter((hunk) => hunk.oldEnd < from || (hunk.oldEnd === from && !touching.includes(hunk))));
  const beforeLines = before.split('\n');
  const afterLines = after.split('\n');
  const mineLines = mine.split('\n');
  const mineEnd = to + shift + growth(touching);
  const script = afterLines.slice(from, to + afterLines.length - beforeLines.length);
  return {
    mine: mineLines.slice(from + shift, mineEnd).join('\n'),
    script: script.join('\n'),
    merged: [...mineLines.slice(0, from + shift), ...script, ...mineLines.slice(mineEnd)].join('\n')
  };
}
