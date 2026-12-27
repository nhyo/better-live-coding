import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { buildCheckpoints } from '../src/checkpoints/checkpoints';
import { copyTree } from '../src/checkpoints/fileStore';
import { Presentation } from '../src/config/types';
import { StepEdit, availableEdits, editPresentation, editPresentationFile, locateStep, undoPresentationEdit } from '../src/presentation/editSteps';
import { loadProject, validateProject } from '../src/presentation/project';
import { buildRecording, recordedFile } from '../src/presentation/recording';
import { stepParts } from '../src/presentation/splitStep';
import { ROOT, nonLinearPresentation, tempDir } from './helpers';

const outline = (presentation: Presentation) => presentation.chapters.map((chapter) => [chapter.title, ...chapter.steps.map((step) => step.title)]);

function demo(): Presentation {
  const step = (id: string) => ({ id, title: id, operations: [{ type: 'createFile' as const, file: id, text: id }] });
  return { version: 1, title: 'T', chapters: [{ id: 'chapter-3', title: 'A', steps: [step('a'), step('b')] }, { id: 'x', title: 'B', steps: [step('c')] }] };
}

test('steps are described and grouped without touching the original', () => {
  const original = demo();
  const edit = (change: StepEdit) => editPresentation(original, change);
  assert.equal(edit({ kind: 'title', step: 2, title: ' New ' }).chapters[1].steps[0].title, 'New');
  assert.equal(edit({ kind: 'notes', step: 0, notes: ' a\nb ' }).chapters[0].steps[0].notes, 'a\nb');
  const described = edit({ kind: 'objective', step: 0, objective: 'Do it' });
  assert.equal(described.chapters[0].steps[0].objective, 'Do it');
  assert.ok(!('objective' in editPresentation(described, { kind: 'objective', step: 0, objective: ' ' }).chapters[0].steps[0]));
  const split = edit({ kind: 'splitChapter', step: 1, title: 'Middle' });
  assert.deepEqual(outline(split), [['A', 'a'], ['Middle', 'b'], ['B', 'c']]);
  assert.equal(new Set(split.chapters.map((chapter) => chapter.id)).size, 3);
  assert.deepEqual(outline(editPresentation(split, { kind: 'joinChapter', step: 1 })), outline(original));
  assert.deepEqual(outline(edit({ kind: 'chapterTitle', step: 2, title: 'Z' }))[1], ['Z', 'c']);
  assert.deepEqual(original, demo());
});

test('only sensible edits are offered', () => {
  const presentation = demo();
  assert.deepEqual([0, 1, 2].map((step) => availableEdits(presentation, step).slice(3)), [['merge', 'moveDown', 'chapterTitle'], ['moveUp', 'splitChapter'], ['chapterTitle', 'joinChapter']]);
  assert.throws(() => editPresentation(presentation, { kind: 'merge', step: 1 }), /not possible/);
  for (const step of [-1, 3]) assert.throws(() => locateStep(presentation, step), /does not exist/);
});

test('joined steps keep their rhythm and descriptions', () => {
  const presentation = demo();
  const [first, second] = presentation.chapters[0].steps;
  Object.assign(first, { pace: 'slow', objective: 'One.', notes: 'Say one' });
  Object.assign(second, { thinking: 'Hm', objective: 'Two.', notes: 'Say two' });
  const [merged, ...rest] = editPresentation(presentation, { kind: 'merge', step: 0 }).chapters[0].steps;
  assert.equal(rest.length, 0);
  assert.equal(merged.notes, 'Say one\nSay two');
  assert.deepEqual([merged.id, merged.title, merged.objective, merged.pace], ['a', 'a', 'One. Two.', undefined]);
  assert.deepEqual(merged.operations.map((operation) => [operation.file, operation.pace, operation.thinking]), [['a', 'slow', undefined], ['b', undefined, 'Hm']]);
});

test('every possible join in the example leads to the same files', async () => {
  const root = tempDir();
  await copyTree(path.join(ROOT, 'examples', 'basic-typescript'), root);
  const before = (await loadProject(root)).project!.checkpoints!;
  for (;;) {
    const { presentation } = (await loadProject(root)).project!;
    const count = presentation.chapters.flatMap((chapter) => chapter.steps).length;
    const step = Array.from({ length: count }, (_, index) => index).find((index) => availableEdits(presentation, index).includes('merge'));
    if (step === undefined) break;
    await editPresentationFile(root, { kind: 'merge', step });
  }
  const { project, diagnostics } = await loadProject(root);
  assert.deepEqual(diagnostics.filter((item) => item.severity === 'error'), []);
  assert.equal(project!.checkpoints!.steps.length, project!.presentation.chapters.length);
  assert.deepEqual(project!.checkpoints!.states.at(-1), before.states.at(-1));
  assert.ok(!(await validateProject(root)).diagnostics.some((item) => /manifest/.test(item.message)), 'the manifest was refreshed');
});

test('the file keeps its indentation and line endings, and a rejected edit writes nothing', async () => {
  const root = tempDir();
  const file = path.join(root, '.better-live-coding', 'presentation.json');
  fs.mkdirSync(path.dirname(file));
  const source = `${JSON.stringify(nonLinearPresentation(), null, '\t')}\n`.replace(/\n/g, '\r\n');
  fs.writeFileSync(file, source);
  await assert.rejects(editPresentationFile(root, { kind: 'title', step: 0, title: ' ' }));
  await assert.rejects(editPresentationFile(root, { kind: 'title', step: 0, title: 'x' }, '../outside.json'), /outside/);
  assert.equal(fs.readFileSync(file, 'utf8'), source);
  await editPresentationFile(root, { kind: 'title', step: 0, title: 'First' });
  const first = nonLinearPresentation().chapters[0].steps[0].title;
  assert.equal(fs.readFileSync(file, 'utf8'), source.replace(JSON.stringify(first), '"First"'));
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['presentation.json']);
});

test('an edit is undone byte for byte, but never over a later change', async () => {
  const root = tempDir();
  await copyTree(path.join(ROOT, 'examples', 'basic-typescript'), root);
  const file = path.join(root, '.better-live-coding', 'presentation.json');
  const source = fs.readFileSync(file, 'utf8');
  const change = await editPresentationFile(root, { kind: 'merge', step: 0 });
  assert.notEqual(fs.readFileSync(file, 'utf8'), source);
  await undoPresentationEdit(root, change);
  assert.equal(fs.readFileSync(file, 'utf8'), source);
  assert.ok(!(await validateProject(root)).diagnostics.some((item) => /manifest/.test(item.message)), 'the manifest was refreshed');
  await assert.rejects(undoPresentationEdit(root, change), /in the meantime/);
  assert.equal(fs.readFileSync(file, 'utf8'), source);
});

/** One recorded step that turns `a.ts` from one version into the other. */
function oneStep(before: string, after: string) {
  const recording = { version: 1 as const, workingDirectory: '.', exclude: [], initial: { 'a.ts': recordedFile(before) }, steps: [{ title: 'All', changes: { 'a.ts': recordedFile(after) } }] };
  const { presentation } = buildRecording(recording, 'T');
  return { presentation, states: (changed: Presentation) => buildCheckpoints(changed, { 'a.ts': before }, {}).states.map((state) => state['a.ts']) };
}

test('a step is split, also so that a later change comes first', () => {
  const { presentation, states } = oneStep('a\n\nb\n\nc\n', 'one\na\n\nb\ntwo\n\nthree\nc\n');
  assert.equal(presentation.chapters[0].steps[0].operations.length, 3);
  assert.deepEqual(stepParts(presentation.chapters[0].steps[0], { 'a.ts': 'a\n\nb\n\nc\n' }).map((item) => [item.kind, item.line]), [['add', 'one'], ['add', 'two'], ['add', 'three']]);
  Object.assign(presentation.chapters[0].steps[0], { objective: 'Everything', pace: 'slow' });
  const split = (first: number[]) => editPresentation(presentation, { kind: 'split', step: 0, first, title: ' Rest ' }, { 'a.ts': 'a\n\nb\n\nc\n' });
  const result = split([2]);
  assert.deepEqual(result.chapters[0].steps.map((step) => [step.title, step.objective, step.pace, step.operations.length]), [['All', 'Everything', 'slow', 1], ['Rest', undefined, 'slow', 2]]);
  assert.equal(new Set(result.chapters[0].steps.map((step) => step.id)).size, 2);
  assert.deepEqual(states(result).slice(1), ['a\n\nb\n\nthree\nc\n', 'one\na\n\nb\ntwo\n\nthree\nc\n']);
  assert.deepEqual(states(split([0, 2]))[1], 'one\na\n\nb\n\nthree\nc\n');
  for (const first of [[], [0, 1, 2], [9]]) assert.throws(() => split(first), /at least one/);
});

test('changes that build on each other are not separated', () => {
  const presentation = demo();
  presentation.chapters[0].steps[0].operations.push({ type: 'insertAfter', file: 'a', anchor: { text: 'a' }, text: '!' });
  const split = (first: number[]) => editPresentation(presentation, { kind: 'split', step: 0, first, title: 'x' }, { a: null });
  assert.throws(() => split([1]), /cannot be separated/);
  assert.deepEqual(split([0]).chapters[0].steps.map((step) => step.operations.length), [1, 1, 1]);
});

test('every split of random changes leads to the same files or is refused', () => {
  let seed = 11;
  const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
  const line = () => ['x', 'y', 'z', '', '}'][random(5)];
  let done = 0;
  let refused = 0;
  for (let round = 0; round < 1500; round += 1) {
    const before = Array.from({ length: 12 }, line);
    const after = before.flatMap((item) => (random(4) === 0 ? Array.from({ length: random(3) }, line) : [item]));
    if (before.join() === after.join()) continue;
    const { presentation, states } = oneStep(before.join('\n'), after.join('\n'));
    const count = stepParts(presentation.chapters[0].steps[0], { 'a.ts': before.join('\n') }).length;
    if (count < 2) continue;
    const first = Array.from({ length: count }, (_, index) => index).filter(() => random(2) === 0);
    if (first.length === 0 || first.length === count) continue;
    try {
      const result = states(editPresentation(presentation, { kind: 'split', step: 0, first, title: 'x' }, { 'a.ts': before.join('\n') }));
      assert.equal(result[2], after.join('\n'));
      done += 1;
    } catch (error) {
      assert.match((error as Error).message, /cannot be separated/);
      refused += 1;
    }
  }
  assert.ok(done > 500 && refused < 20, `${done} split, ${refused} refused`);
});

const CLASS_FILE = `import { a } from './a';

export class Shop {
  items = [];

  add(item) {
    this.items.push(item);
  }

  remove(item) {
    this.items = this.items.filter((other) => other !== item);
  }

  total() {
    return this.items.length;
  }
}

function helper() {
  return 1;

}
`;

function newFile(text: string) {
  const presentation = demo();
  presentation.chapters[0].steps[0].operations = [{ type: 'createFile', file: 'a', text }];
  const split = (first: number[]) => {
    const changed = editPresentation(presentation, { kind: 'split', step: 0, first, title: 'Rest' }, { a: null });
    return { changed, texts: buildCheckpoints(changed, {}, {}).states.map((state) => state.a).slice(1, 3) };
  };
  return { presentation, split, parts: stepParts(presentation.chapters[0].steps[0], { a: null }) };
}

test('a new file is built up block by block', () => {
  const { presentation, split, parts } = newFile(CLASS_FILE);
  assert.deepEqual(
    parts.map((part) => [part.depth, part.line, part.lines]),
    [[0, "import { a } from './a';", 1], [0, 'export class Shop {', 2], [1, 'items = [];', 1], [1, 'add(item) {', 3], [1, 'remove(item) {', 3], [1, 'total() {', 3], [0, 'function helper() {', 3]]
  );
  assert.ok(availableEdits(presentation, 0).includes('split'));
  const { changed, texts } = split([3]);
  assert.deepEqual(texts, ['export class Shop {\n  add(item) {\n    this.items.push(item);\n  }\n}\n', CLASS_FILE]);
  assert.equal(changed.chapters[0].steps[0].operations[0].type, 'createFile');
  assert.equal(split([1, 2, 3, 4, 5]).texts[0], CLASS_FILE.slice(CLASS_FILE.indexOf('export'), CLASS_FILE.indexOf('\nfunction')));
  assert.equal(split([0, 1, 2]).texts[0], "import { a } from './a';\n\nexport class Shop {\n  items = [];\n}\n");
});

test('other languages are divided at sensible places', () => {
  const python = newFile('import os\n\n\nclass A:\n    def one(self):\n        x = 1\n\n        return x\n\n    def two(self):\n        y = 1\n\n        return y\n\n    def three(self):\n        return 3\n\n\nprint(1)\n');
  assert.deepEqual(python.parts.map((part) => part.line), ['import os', 'class A:', 'def one(self):', 'def two(self):', 'def three(self):', 'print(1)']);
  assert.equal(python.split([3]).texts[0], 'class A:\n    def two(self):\n        y = 1\n\n        return y\n');
  const html = newFile('<ul>\n  <li>\n\n  </li>\n\n</ul>\n\n<p></p>\n');
  assert.deepEqual(html.parts.map((part) => part.line), ['<ul>', '<p></p>']);
  assert.equal(newFile('one\ntwo\n').parts.length, 1);
});

test('every choice of blocks ends with the same new file', () => {
  const { split, parts } = newFile(CLASS_FILE);
  for (let bits = 1; bits < 2 ** parts.length - 1; bits += 1) {
    const first = parts.map((_, index) => index).filter((index) => bits & (1 << index));
    // All methods with their class and everything else is the whole file.
    if (first.length === parts.length - 1 && !first.includes(1)) continue;
    const { texts } = split(first);
    assert.equal(texts[1], CLASS_FILE);
    for (const [index, part] of parts.entries()) if (index !== 1) assert.equal((texts[0] as string).includes(part.line), first.includes(index));
  }
});

test('inserted blocks stay apart from the code around them', () => {
  const presentation = demo();
  presentation.chapters[0].steps[0].operations = [{ type: 'insertAfter', file: 'a', anchor: { text: 'top' }, text: '\n\nfirst();\n\nsecond();' }];
  const changed = editPresentation(presentation, { kind: 'split', step: 0, first: [1], title: 'x' }, { a: 'top\nend\n' });
  const { states } = buildCheckpoints(changed, { a: 'top\nend\n' }, {});
  assert.deepEqual([states[1].a, states[2].a], ['top\n\nsecond();\nend\n', 'top\n\nfirst();\n\nsecond();\nend\n']);
});
