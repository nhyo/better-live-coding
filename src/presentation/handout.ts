/** Turns a presentation into a Markdown handout: every step with its description and the code it changes. */

import { CheckpointSet } from '../checkpoints/checkpoints';
import { Presentation } from '../config/types';
import { t } from '../utilities/l10n';
import { diffLines } from './candidates';

export function createHandout(presentation: Presentation, checkpoints: CheckpointSet): string {
  const { states, steps, files } = checkpoints;
  const blocks: string[] = [`# ${inline(presentation.title)}`];
  if (presentation.description) blocks.push(paragraph(presentation.description));

  const code = (title: string, state: (typeof states)[number]) => {
    const present = files.filter((file) => state[file] !== null && state[file] !== undefined);
    if (present.length === 0) return;
    blocks.push(`## ${title}`);
    for (const file of present) blocks.push(`<details>\n<summary>${html(file)}</summary>`, fence(language(file), state[file] as string), '</details>');
  };

  code(t('Starting files'), states[0]);
  steps.forEach(({ chapter, stepIndexInChapter, step }, index) => {
    if (stepIndexInChapter === 0) {
      blocks.push(`## ${inline(chapter.title)}`);
      if (chapter.objective) blocks.push(paragraph(chapter.objective));
    }
    blocks.push(`### ${index + 1}. ${inline(step.title)}`);
    if (step.objective) blocks.push(paragraph(step.objective));
    const changed = files.filter((file) => (states[index][file] ?? null) !== (states[index + 1][file] ?? null));
    if (changed.length === 0) blocks.push(t('This step does not change any code.'));
    for (const file of changed) {
      const before = states[index][file] ?? null;
      const after = states[index + 1][file] ?? null;
      if (after === null) blocks.push(t('Delete {0}.', codeSpan(file)));
      else if (before === null) blocks.push(t('Create {0}:', codeSpan(file)), fence(language(file), after));
      else blocks.push(t('Change {0}:', codeSpan(file)), fence('diff', renderDiff(before, after)));
    }
  });
  code(t('Finished files'), states[states.length - 1]);
  return `${blocks.join('\n\n')}\n`;
}

/** Changed lines with their surroundings, marked with `+`, `-` or a space. */
export function renderDiff(before: string, after: string, context = 3): string {
  const old = before.split('\n');
  // The empty text after a final line break is not a line.
  const end = old[old.length - 1] === '' ? old.length - 1 : old.length;
  const result: string[] = [];
  let shown = 0;
  let added = 0;
  const keep = (from: number, to: number) => {
    for (const line of old.slice(from, Math.min(to, end))) result.push(` ${line}`);
  };
  const hunks = diffLines(before, after);
  hunks.forEach((hunk, index) => {
    const from = Math.max(shown, hunk.oldStart - context);
    if (from > shown || (index === 0 && from > 0)) result.push(`@@ ${t('line {0}', from + added + 1)} @@`);
    keep(from, hunk.oldStart);
    for (const line of old.slice(hunk.oldStart, hunk.oldEnd)) result.push(`-${line}`);
    for (const line of hunk.newLines) result.push(`+${line}`);
    added += hunk.newLines.length - (hunk.oldEnd - hunk.oldStart);
    shown = Math.min(old.length, hunk.oldEnd + context, hunks[index + 1]?.oldStart ?? Infinity);
    keep(hunk.oldEnd, shown);
  });
  return result.join('\n');
}

function fence(info: string, text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const marks = '`'.repeat(longest + 1);
  return `${marks}${info}\n${text.replace(/\n$/, '')}\n${marks}`;
}

/** Titles and descriptions are plain text, so nothing in them may turn into markup. */
function inline(text: string): string {
  return text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[\\`*_[\]<>~]/g, '\\$&')
    .replace(/&(?=#?\w+;)/g, '\\&');
}

function paragraph(text: string): string {
  return text
    .trim()
    .split('\n')
    .map((line) => inline(line).replace(/^(?:[-+#=]|\d+(?=[.)]))/, (start) => (/^\d/.test(start) ? `${start}\\` : `\\${start}`)))
    .join('\n');
}

const html = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const codeSpan = (file: string) => (file.includes('`') ? inline(file) : `\`${file}\``);

function language(file: string): string {
  const name = file.slice(file.lastIndexOf('/') + 1);
  return /\.(\w+)$/.exec(name)?.[1].toLowerCase() ?? '';
}
