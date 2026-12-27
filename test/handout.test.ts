import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { buildCheckpoints } from '../src/checkpoints/checkpoints';
import { Operation } from '../src/config/types';
import { FileSet } from '../src/engine/operations';
import { createHandout, renderDiff } from '../src/presentation/handout';
import { loadProject } from '../src/presentation/project';
import { ROOT, presentation } from './helpers';

function handout(operations: Operation[], initial: FileSet = {}, texts: { title?: string; objective?: string } = {}): string {
  const demo = presentation([{ id: 'c', title: 'Chapter', steps: [{ id: 's', title: 'Step', ...texts, operations }] }]);
  return createHandout(demo, buildCheckpoints(demo, initial, {}));
}

test('a handout shows the start, every change and the result', () => {
  const text = handout(
    [
      { type: 'createFile', file: 'new.ts', text: 'export {};\n' },
      { type: 'insertAfter', file: 'a.ts', anchor: { text: 'one' }, text: '\ntwo' }
    ],
    { 'a.ts': 'one\n' },
    { objective: 'Do it' }
  );
  assert.equal(
    text,
    [
      '# Test', '## Starting files', '<details>\n<summary>a.ts</summary>', '```ts\none\n```', '</details>',
      '## Chapter', '### 1. Step', 'Do it', 'Change `a.ts`:', '```diff\n one\n+two\n```', 'Create `new.ts`:', '```ts\nexport {};\n```',
      '## Finished files', '<details>\n<summary>a.ts</summary>', '```ts\none\ntwo\n```', '</details>', '<details>\n<summary>new.ts</summary>', '```ts\nexport {};\n```', '</details>'
    ].join('\n\n') + '\n'
  );
});

test('text and code cannot break the Markdown', () => {
  const text = handout([{ type: 'createFile', file: 'a.md', text: '````js\n1\n````\n' }], {}, { title: 'Add <Button> & __init__', objective: '# no heading\n- no list\n1. no number\n&lt;' });
  assert.ok(text.includes('### 1. Add \\<Button\\> & \\_\\_init\\_\\_\n'));
  assert.ok(text.includes('\\# no heading\n\\- no list\n1\\. no number\n\\&lt;\n'));
  assert.ok(text.includes('`````md\n````js\n1\n````\n`````\n'));
});

test('distant changes are shown apart with their line numbers', () => {
  const lines = Array.from({ length: 30 }, (_, index) => `l${index + 1}`);
  const changed = [...lines];
  changed.splice(20, 1, 'x');
  changed.splice(5, 0, 'new');
  assert.equal(
    renderDiff(lines.join('\n'), changed.join('\n')),
    ['@@ line 3 @@', ' l3', ' l4', ' l5', '+new', ' l6', ' l7', ' l8', '@@ line 19 @@', ' l18', ' l19', ' l20', '-l21', '+x', ' l22', ' l23', ' l24'].join('\n')
  );
});

test('a diff always holds exactly the old and the new lines', () => {
  let seed = 7;
  const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
  const file = () => Array.from({ length: random(14) + 1 }, () => 'abc'[random(3)]).join('\n') + '\n';
  for (let round = 0; round < 2000; round += 1) {
    const before = file();
    const after = file();
    if (before === after) continue;
    const lines = renderDiff(before, after, 99).split('\n');
    const side = (mark: string) => lines.filter((line) => line[0] === ' ' || line[0] === mark).map((line) => `${line.slice(1)}\n`).join('');
    assert.equal(side('-'), before);
    assert.equal(side('+'), after);
    // With little context, no line may be shown twice or lost.
    const count = (list: string[], mark: string) => list.filter((line) => line[0] === mark).length;
    const short = renderDiff(before, after, 1).split('\n');
    assert.deepEqual([count(short, '+'), count(short, '-')], [count(lines, '+'), count(lines, '-')]);
    assert.ok(count(short, ' ') <= count(lines, ' '));
  }
});

test('the example has a section for every step', async () => {
  const { project } = await loadProject(path.join(ROOT, 'examples', 'basic-typescript'));
  const text = createHandout(project!.presentation, project!.checkpoints!);
  assert.equal(text.match(/^### \d+\. /gm)!.length, project!.checkpoints!.steps.length);
  assert.ok(!text.includes(ROOT));
});
