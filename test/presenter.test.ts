import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCheckpoints } from '../src/checkpoints/checkpoints';
import { createHandout } from '../src/presentation/handout';
import { PreviewState, renderPreviewHtml } from '../src/presentation/preview';
import { lineToNotes, notesToLine, renderPresenterHtml } from '../src/presentation/presenter';
import { presentation } from './helpers';

const demo = presentation([
  {
    id: 'c',
    title: 'Chapter',
    steps: ['One', 'Two', 'Three'].map((title, index) => ({
      id: title,
      title,
      ...(index < 2 ? { notes: `Say <${title}>\nthen more of ${title}` } : {}),
      operations: [{ type: 'createFile' as const, file: `${title}.ts`, text: 'x\n' }]
    }))
  }
]);
const checkpoints = buildCheckpoints(demo, {}, {});
const state = (completedSteps: number, more: Partial<PreviewState> = {}): PreviewState => ({
  presentation: demo, steps: checkpoints.steps, completedSteps, active: true, running: false, paused: false, checkpointLabel: '', timing: { speed: 1, step: 1000, remaining: 5000 }, ...more
});
const render = (value: PreviewState | undefined) => renderPresenterHtml(value, 'n', 'c');

test('the presenter sees the notes of the last and the next step', () => {
  const html = render(state(1));
  assert.match(html, /Step 2 of 3 · About 5 s/);
  assert.ok(html.indexOf('Say &lt;One&gt;') < html.indexOf('Say &lt;Two&gt;'), 'the last step comes first');
  assert.match(html, /<li>then more of Two<\/li>/);
  assert.match(html, /Afterwards<\/h2><p>Three</);
  assert.doesNotMatch(render(state(1, { running: true })), /of One/, 'only the running step is shown');
  assert.match(render(state(2)), /No speaker notes/);
  assert.match(render(state(3)), /All steps are complete/);
  assert.match(render(undefined), /No presentation loaded/);
});

test('notes stay out of the side panel, the handout and practice mode', () => {
  for (const html of [renderPreviewHtml(state(1), 'n', 'c'), createHandout(demo, checkpoints), render(state(1, { practice: { hint: 0, files: [] } }))]) assert.doesNotMatch(html, /then more/);
});

test('notes are edited in a single line', () => {
  assert.equal(notesToLine('a\r\n\n b '), 'a / b');
  assert.equal(lineToNotes(' a / b and/or c /  / d'), 'a\nb and/or c\nd');
  assert.equal(notesToLine(undefined), '');
});
