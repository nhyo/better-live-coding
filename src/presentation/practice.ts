/**
 * Practice mode: compares what a learner wrote with the state a step should
 * reach. Layout never fails a step: blank lines, trailing spaces and, where the
 * language allows it, indentation, spacing and quote style are ignored.
 */

import { FileSet } from '../engine/operations';
import { t } from '../utilities/l10n';
import { diffLines } from './candidates';

/** One place that still differs. Lines are one-based positions in the learner's file. */
export interface PracticeSpot {
  kind: 'add' | 'change' | 'remove';
  /** For `add` the line to continue after (0 = at the top), otherwise the first and last line concerned. */
  from: number;
  to: number;
  /** Lines of the solution that belong here. */
  solution: string[];
}

export interface PracticeFile {
  file: string;
  kind: 'create' | 'delete' | 'edit';
  /** For `create` the whole content, for `delete` nothing. */
  spots: PracticeSpot[];
}

const extensions = (list: string) => new Set(list.split(' '));
/** Whitespace next to punctuation has no meaning. */
const FREE_SPACING = extensions('js jsx mjs cjs ts tsx mts cts java kt c h cc cpp hpp cs go rs swift php dart scala py pyi json jsonc');
const FREE_QUOTES = extensions('js jsx mjs cjs ts tsx mts cts vue svelte py pyi html htm css scss less');
const INDENTATION_MATTERS = extensions('py pyi yml yaml md pug sass haml slim styl coffee fs fsx nim makefile');

interface Line {
  /** Zero-based line in the original text. */
  index: number;
  original: string;
  key: string;
}

function comparableLines(file: string, text: string): Line[] {
  const name = file.slice(file.lastIndexOf('/') + 1).toLowerCase();
  const extension = name.slice(name.lastIndexOf('.') + 1);
  const levels: number[] = [];
  const result: Line[] = [];
  text.split('\n').forEach((original, index) => {
    let key = original.trim().replace(/\s+/g, ' ');
    if (key === '') return;
    if (FREE_SPACING.has(extension)) key = key.replace(/ ?([!-/:-@[-^`{-~]) ?/g, '$1');
    if (FREE_QUOTES.has(extension)) key = key.replace(/'/g, '"');
    if (INDENTATION_MATTERS.has(extension)) {
      // Compares nesting, not width, so 2 and 4 spaces are the same.
      const width = original.replace(/\t/g, '    ').search(/\S/);
      while (levels.length > 0 && levels[levels.length - 1] > width) levels.pop();
      if (width > (levels[levels.length - 1] ?? 0)) levels.push(width);
      key = '\t'.repeat(levels.length) + key;
    }
    result.push({ index, original: original.trimEnd(), key });
  });
  return result;
}

/** What separates a file from its solution; undefined when it is right. */
export function checkFile(file: string, actual: string | null, solution: string | null): PracticeFile | undefined {
  if (actual === solution) return undefined;
  if (solution === null) return { file, kind: 'delete', spots: [] };
  if (actual === null) {
    const content = solution.trimEnd();
    return { file, kind: 'create', spots: content === '' ? [] : [{ kind: 'add', from: 0, to: 0, solution: content.split('\n') }] };
  }
  const mine = comparableLines(file, actual);
  const wanted = comparableLines(file, solution);
  const keys = (lines: Line[]) => lines.map((line) => line.key).join('\n');
  if (keys(mine) === keys(wanted)) return undefined;
  const hunks =
    mine.length === 0 || wanted.length === 0
      ? [{ oldStart: 0, oldEnd: mine.length, count: wanted.length }]
      : diffLines(keys(mine), keys(wanted)).map((hunk) => ({ oldStart: hunk.oldStart, oldEnd: hunk.oldEnd, count: hunk.newLines.length }));
  let shift = 0;
  const spots = hunks.map(({ oldStart, oldEnd, count }): PracticeSpot => {
    const lines = wanted.slice(oldStart + shift, oldStart + shift + count).map((line) => line.original);
    shift += count - (oldEnd - oldStart);
    if (oldStart === oldEnd) {
      const after = oldStart > 0 ? mine[oldStart - 1].index + 1 : 0;
      return { kind: 'add', from: after, to: after, solution: lines };
    }
    return { kind: count === 0 ? 'remove' : 'change', from: mine[oldStart].index + 1, to: mine[oldEnd - 1].index + 1, solution: lines };
  });
  return { file, kind: 'edit', spots };
}

/** Files that do not have the content of `solution` yet. */
export function checkFiles(files: string[], actual: FileSet, solution: FileSet): PracticeFile[] {
  return files.flatMap((file) => checkFile(file, actual[file] ?? null, solution[file] ?? null) ?? []);
}

/** The first hint: where to work, without giving the code away. */
export function describeSpot(spot: PracticeSpot): string {
  if (spot.kind === 'add') return spot.from === 0 ? t('Add {0} line(s) at the top', spot.solution.length) : t('Add {0} line(s) after line {1}', spot.solution.length, spot.from);
  const lines = spot.from === spot.to ? String(spot.from) : `${spot.from}–${spot.to}`;
  return spot.kind === 'remove' ? t('Remove line {0}', lines) : t('Change line {0}', lines);
}
