/**
 * Splits a step in two. A large piece of code is offered block by block (functions,
 * methods, sections between blank lines), so that a new file can be built up in steps.
 */

import { Operation, Step, operationText } from '../config/types';
import { FileSet, applyOperation, applyPlan, planOperation } from '../engine/operations';
import { normalizeEol } from '../utilities/text';
import { t } from '../utilities/l10n';
import { candidateOperationsForFile } from './candidates';
import { adaptStep } from './improvise';

/** One entry of the list from which the author chooses what comes first. */
export interface StepPart {
  file: string;
  kind: 'create' | 'delete' | 'add' | 'change' | 'remove' | 'show';
  /** First written (or removed) line that is not blank. */
  line: string;
  /** Written lines, blank ones not counted. */
  lines: number;
  /** 1 for a block inside another one, for example a method of a class. */
  depth: number;
}

interface Block {
  /** Line indexes. A block with others inside holds only the lines around them. */
  lines: number[];
  /** Lines of `lines` that close the block, for example a brace. */
  closing: number[];
  /** Index of the surrounding block. */
  parent?: number;
}

/** Blocks with fewer lines are not divided any further. */
const LARGE_BLOCK = 12;

export function canSplit(step: Step): boolean {
  return step.operations.length > 1 || step.operations.some((operation) => blocksOf(operation).length > 1);
}

/** What a step does, in the order of the presentation. `start` = the files before the step. */
export function stepParts(step: Step, start: FileSet): StepPart[] {
  let state = start;
  return step.operations.flatMap((operation, index): StepPart[] => {
    const plan = planOperation(state, operation, index);
    state = applyPlan(state, plan);
    const { file } = operation;
    const part = (kind: StepPart['kind'], text = ''): StepPart => {
      const written = text.split('\n').filter((line) => line.trim());
      return { file, kind, line: written[0]?.trim() ?? '', lines: written.length, depth: 0 };
    };
    if (plan.kind === 'deleteFile') return [part('delete')];
    if (plan.kind === 'replaceFile') return [part('change', plan.after)];
    if (plan.kind === 'cursor' || plan.kind === 'open') return [part('show')];
    if (plan.insertText === '' && plan.kind === 'edit') return [part('remove', plan.before.slice(plan.deleteStart, plan.deleteEnd))];
    const kind = plan.kind === 'createFile' ? 'create' : plan.deleteEnd > plan.deleteStart ? 'change' : 'add';
    const blocks = blocksOf(operation);
    if (blocks.length < 2) return [part(kind, plan.insertText)];
    const lines = plan.insertText.split('\n');
    return blocks.map((block) => ({ ...part(kind, block.lines.map((line) => lines[line]).join('\n')), depth: block.parent === undefined ? 0 : 1 }));
  });
}

/**
 * Divides the operations of a step: the chosen parts and the others. An operation that moves ahead
 * of others is placed anew, because its position was written for a file that already contained them.
 */
export function splitStep(step: Step, chosen: number[], start: FileSet): [Operation[], Operation[]] {
  const { operations, first } = divideBlocks(step, new Set(chosen), start);
  if (!first.includes(true) || !first.includes(false)) throw new Error(t('Leave at least one change in each of the two steps.'));
  const scripted: FileSet[] = [start];
  operations.forEach((operation, index) => scripted.push(applyOperation(scripted[index], operation, index)));
  let state = start;
  const place = (index: number): Operation[] => {
    const operation = operations[index];
    const depends = () => new Error(t('These changes cannot be separated: a change in {0} builds on another one.', operation.file));
    let adapted;
    try {
      adapted = adaptStep({ ...step, operations: [operation] }, scripted[index], state);
    } catch {
      throw depends();
    }
    // Nothing left to do means that the change only makes sense after the other one.
    if (adapted.conflicts.length > 0 || adapted.step.operations.length === 0) throw depends();
    state = adapted.end;
    return adapted.step.operations.map((item) => {
      if (item === operation) return item;
      const { label: _label, ...rest } = item;
      return { ...rest, ...(typeof rest.text === 'string' ? { text: toLines(rest.text) } : {}), ...(operation.label ? { label: operation.label } : {}) };
    });
  };
  const indexes = operations.map((_, index) => index);
  const result: [Operation[], Operation[]] = [indexes.filter((index) => first[index]).flatMap(place), indexes.filter((index) => !first[index]).flatMap(place)];
  const end = scripted[scripted.length - 1];
  const wrong = Object.keys(end).find((file) => (state[file] ?? null) !== (end[file] ?? null));
  if (wrong) throw new Error(t('These changes cannot be separated: the result in {0} would be different.', wrong));
  return result;
}

/** Replaces an operation of which only some blocks are chosen by one that writes these and others that add the rest. */
function divideBlocks(step: Step, chosen: Set<number>, start: FileSet): { operations: Operation[]; first: boolean[] } {
  const operations: Operation[] = [];
  const first: boolean[] = [];
  let state = start;
  let part = 0;
  for (const operation of step.operations) {
    const blocks = blocksOf(operation);
    const offset = part;
    part += Math.max(1, blocks.length);
    const next = applyOperation(state, operation);
    const wanted = new Set(blocks.map((_, index) => index).filter((index) => chosen.has(offset + index)));
    // A method cannot be written without its class.
    for (const index of [...wanted]) if (blocks[index].parent !== undefined) wanted.add(blocks[index].parent as number);
    if (blocks.length < 2 || wanted.size === 0 || wanted.size === blocks.length) {
      operations.push(operation);
      first.push(blocks.length < 2 ? chosen.has(offset) : wanted.size > 0);
    } else {
      const { expectAfter: _expectAfter, ...rest } = operation;
      const partial: Operation = { ...rest, text: toLines(textOf(normalizeEol(operationText(operation)), blocks, wanted)) };
      const between = applyOperation(state, partial)[operation.file] as string;
      operations.push(partial);
      first.push(true);
      const { pace, effects, scroll, label } = operation;
      const common = JSON.parse(JSON.stringify({ pace, effects, scroll, label })) as Partial<Operation>;
      for (const { operation: added } of candidateOperationsForFile(operation.file, between, next[operation.file] as string, { exactRanges: true })) {
        const { label: _label, ...change } = added;
        operations.push({ ...change, ...(typeof change.text === 'string' ? { text: toLines(change.text) } : {}), ...common });
        first.push(false);
      }
    }
    state = next;
  }
  return { operations, first };
}

/** The text with only the wanted blocks, without blank lines left over at the end of a block or the text. */
function textOf(text: string, blocks: Block[], wanted: Set<number>): string {
  const lines = text.split('\n');
  const owner = new Map<number, number>();
  blocks.forEach((block, index) => block.lines.forEach((line) => owner.set(line, index)));
  const closing = new Set(blocks.flatMap((block) => block.closing));
  const blank = (line: string | undefined) => line !== undefined && line.trim() === '';
  const result: string[] = [];
  const trim = () => {
    while (blank(result[result.length - 1])) result.pop();
  };
  lines.forEach((line, index) => {
    if (!wanted.has(owner.get(index) as number)) return;
    if (closing.has(index) && !blank(lines[index - 1])) trim();
    result.push(line);
  });
  // Line breaks around the text keep it apart from the code next to it.
  trim();
  while (blank(result[0])) result.shift();
  return /^\n*/.exec(text)![0] + result.join('\n') + /\n*$/.exec(text)![0];
}

/** Fewer than two blocks: the operation can only be moved as a whole. */
function blocksOf(operation: Operation): Block[] {
  if (!['createFile', 'insertBefore', 'insertAfter', 'replace'].includes(operation.type)) return [];
  const lines = normalizeEol(operationText(operation)).split('\n');
  const blocks: Block[] = [];
  for (const section of sections(lines, 0, lines.length)) {
    const parent = blocks.length;
    const inner = innerRange(lines, section);
    const children = inner && section.end - section.start >= LARGE_BLOCK ? sections(lines, inner.start, inner.end) : [];
    const range = (start: number, end: number) => Array.from({ length: end - start }, (_, index) => start + index);
    if (!inner || children.length < 2) {
      blocks.push({ lines: range(section.start, section.end), closing: [] });
      continue;
    }
    const closing = range(inner.end, section.end);
    blocks.push({ lines: [...range(section.start, inner.start), ...closing], closing });
    blocks.push(...children.map((child) => ({ lines: range(child.start, child.end), closing: [], parent })));
  }
  return blocks;
}

interface Range {
  start: number;
  end: number;
}

const indentation = (line: string) => /^[ \t]*/.exec(line)![0].length;

/** Groups of lines divided by blank lines, where the code returns to the outer indentation. */
function sections(lines: string[], start: number, end: number): Range[] {
  const filled = lines.slice(start, end).filter((line) => line.trim());
  const outer = Math.min(...filled.map(indentation));
  const result: Range[] = [];
  let from = start;
  let seen = false;
  for (let index = start; index < end; index += 1) {
    if (!lines[index].trim()) continue;
    const opens = indentation(lines[index]) === outer && !/^\s*(?:[)\]}]|<\/|end\b)/.test(lines[index]);
    if (seen && opens && !lines[index - 1].trim()) {
      result.push({ start: from, end: index });
      from = index;
    }
    seen = true;
  }
  if (seen) result.push({ start: from, end });
  return result;
}

/** The indented lines of a section that has nothing else in between, for example the body of a class. */
function innerRange(lines: string[], section: Range): Range | undefined {
  const filled = Array.from({ length: section.end - section.start }, (_, index) => section.start + index).filter((index) => lines[index].trim());
  const outer = indentation(lines[filled[0]]);
  const deeper = filled.filter((index) => indentation(lines[index]) > outer);
  if (deeper.length === 0) return undefined;
  const inner = { start: deeper[0], end: deeper[deeper.length - 1] + 1 };
  return filled.some((index) => index > inner.start && index < inner.end && indentation(lines[index]) <= outer) ? undefined : inner;
}

function toLines(text: string): string | string[] {
  return text.includes('\n') ? text.split('\n') : text;
}
