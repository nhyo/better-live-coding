import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { copyTree } from '../src/checkpoints/fileStore';
import { Presentation } from '../src/config/types';
import { StepEdit, availableEdits, editPresentation, editPresentationFile, locateStep, undoPresentationEdit } from '../src/presentation/editSteps';
import { loadProject, validateProject } from '../src/presentation/project';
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
  assert.deepEqual([0, 1, 2].map((step) => availableEdits(presentation, step).slice(2)), [['merge', 'chapterTitle'], ['splitChapter'], ['chapterTitle', 'joinChapter']]);
  assert.throws(() => editPresentation(presentation, { kind: 'merge', step: 1 }), /not possible/);
  for (const step of [-1, 3]) assert.throws(() => locateStep(presentation, step), /does not exist/);
});

test('joined steps keep their rhythm and descriptions', () => {
  const presentation = demo();
  const [first, second] = presentation.chapters[0].steps;
  Object.assign(first, { pace: 'slow', objective: 'One.' });
  Object.assign(second, { thinking: 'Hm', objective: 'Two.' });
  const [merged, ...rest] = editPresentation(presentation, { kind: 'merge', step: 0 }).chapters[0].steps;
  assert.equal(rest.length, 0);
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
