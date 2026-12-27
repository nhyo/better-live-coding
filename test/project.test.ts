import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadProject, validateProject } from '../src/presentation/project';
import { generateCandidates } from '../src/presentation/candidates';
import { generateCandidateFile, readDirectoryFileSet } from '../src/checkpoints/generate';
import { applyOperation, FileSet } from '../src/engine/operations';
import { renderPreviewHtml, statusText } from '../src/presentation/preview';
import { isInside } from '../src/utilities/paths';
import { flattenSteps } from '../src/config/types';
import { PAGE_START, ROOT, SERVER_START, nonLinearPresentation, tempDir, writeTree } from './helpers';

const examples = ['basic-typescript'];

for (const name of examples) {
  test(`example ${name} validates, simulates every step and matches its final directory`, async () => {
    const report = await validateProject(path.join(ROOT, 'examples', name));
    assert.equal(report.errors, 0, JSON.stringify(report.diagnostics, null, 2));
    assert.equal(report.finalVerified, true);
    assert.ok(report.steps > 5);
  });
}

function fixture(definition = nonLinearPresentation(), extra: Record<string, string> = {}) {
  const root = tempDir();
  definition.workspace = { workingDirectory: 'work', initialDirectory: 'start', finalDirectory: 'end', ...definition.workspace };
  writeTree(root, {
    '.better-live-coding/presentation.json': JSON.stringify(definition),
    'start/page.html': PAGE_START,
    'start/server.ts': SERVER_START,
    'work/page.html': PAGE_START,
    'work/server.ts': SERVER_START,
    ...extra
  });
  return root;
}

test('validation reports missing and ambiguous anchors with chapter, step and file', async () => {
  const definition = nonLinearPresentation();
  definition.chapters[0].steps[3].operations[0].anchor = { text: '// nope' };
  const report = await validateProject(fixture(definition));
  const error = report.diagnostics.find((item) => item.severity === 'error')!;
  assert.match(error.message, /Anchor not found/);
  assert.equal(error.chapterId, 'upload');
  assert.equal(error.stepId, 'backend');
  assert.equal(error.file, 'server.ts');
  assert.ok(error.hint);

  const ambiguous = nonLinearPresentation();
  ambiguous.chapters[0].steps[0].operations[0].anchor = { text: 'script>' };
  const second = await validateProject(fixture(ambiguous));
  assert.ok(second.diagnostics.some((item) => /not unique/.test(item.message) && item.stepId === 'state'));
});

test('validation compares the final state and reports the first difference', async () => {
  const root = fixture(nonLinearPresentation(), { 'end/page.html': 'different', 'end/server.ts': 'different' });
  const report = await validateProject(root);
  assert.equal(report.finalVerified, false);
  assert.ok(report.diagnostics.some((item) => /differs from end: first difference at line 1/.test(item.message)));
});

test('validation passes when the end directory matches', async () => {
  const definition = nonLinearPresentation();
  const root = fixture(definition);
  const { project } = await loadProject(root);
  const last = project!.checkpoints!.states.at(-1)!;
  writeTree(root, { 'end/page.html': last['page.html']!, 'end/server.ts': last['server.ts']! });
  const report = await validateProject(root);
  assert.equal(report.errors, 0);
  assert.equal(report.finalVerified, true);
  assert.equal(report.currentCheckpoint, 0);
});

test('presentation files may not live in the config folder', async () => {
  const definition = nonLinearPresentation();
  definition.workspace = { workingDirectory: '.' };
  definition.chapters[0].steps[0].operations[0].file = '.better-live-coding/presentation.json';
  const root = tempDir();
  writeTree(root, { '.better-live-coding/presentation.json': JSON.stringify(definition) });
  const { diagnostics } = await loadProject(root);
  assert.ok(diagnostics.some((item) => /may not live inside/.test(item.message)));
});

test('a config that references .env.local is rejected before anything is read', async () => {
  const definition = nonLinearPresentation();
  definition.chapters[0].steps[0].operations[0].file = '.env.local';
  const root = fixture(definition, { 'work/.env.local': 'TOKEN=secret' });
  const report = await validateProject(root);
  assert.ok(report.errors > 0);
  assert.ok(report.diagnostics.some((item) => /environment, credential/.test(item.message)));
});

for (const name of examples) {
  test(`candidate diff for ${name} reproduces the final files, grouped, never one step per line`, async () => {
    const base = path.join(ROOT, 'examples', name);
    const { files: start } = await readDirectoryFileSet(path.join(base, 'initial'));
    const { files: end } = await readDirectoryFileSet(path.join(base, 'final'));
    const report = generateCandidates(start, end, { start: 'initial', end: 'final' });
    assert.match(report.note, /DRAFT/);
    let files: FileSet = { ...start };
    // Groups are suggestions; within a file, candidate order must be preserved.
    const operations = report.groups.flatMap((group) => group.operations);
    const byFile = new Map<string, typeof operations>();
    for (const operation of operations) byFile.set(operation.file, [...(byFile.get(operation.file) ?? []), operation]);
    for (const list of byFile.values()) {
      const original = list.slice().sort((a, b) => operations.indexOf(a) - operations.indexOf(b));
      for (const operation of original) files = applyOperation(files, operation);
    }
    for (const file of Object.keys({ ...start, ...end })) assert.equal(files[file] ?? null, end[file] ?? null, file);
    const changedLines = Object.keys(end).reduce((total, file) => total + Math.abs((end[file] ?? '').split('\n').length - (start[file] ?? '').split('\n').length), 0);
    assert.ok(report.groups.length < changedLines, 'groups are coarser than changed lines');
    assert.ok(!operations.some((operation) => operation.type === 'replaceFile'), 'every change is anchored');
  });
}

test('preview shows Stage x · Step y/z and escapes HTML', () => {
  const definition = nonLinearPresentation();
  definition.title = '<Demo & "Test">';
  const steps = flattenSteps(definition);
  assert.equal(statusText(steps, 2), 'Stage 1 · Step 3/5');
  assert.equal(statusText(steps, 5), 'Complete');
  const html = renderPreviewHtml(
    { presentation: definition, steps, completedSteps: 3, active: true, running: false, paused: false, checkpointLabel: 'Checkpoint 3' },
    'nonce123',
    'vscode-resource:'
  );
  assert.ok(html.includes('&lt;Demo &amp; &quot;Test&quot;&gt;'));
  assert.ok(html.includes('Stage 1 · Step 4/5'));
  assert.ok(html.includes('Implement the endpoint'));
  assert.ok(html.includes('server.ts'));
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(!/<script/i.test(html), 'preview is static, without scripts');
});

test('candidate generation skips binary and non-UTF-8 files and lists them', async () => {
  const root = tempDir();
  writeTree(root, { 'a/app.ts': 'one\n', 'a/data.bin': 'text\n', 'b/app.ts': 'one\ntwo\n' });
  fs.copyFileSync(path.join(ROOT, 'media', 'icon.png'), path.join(root, 'b', 'logo.png'));
  fs.writeFileSync(path.join(root, 'b', 'data.bin'), Buffer.from([0xff, 0xfe, 0x41]));
  const report = await generateCandidateFile(root, 'a', 'b', 'candidates.json');
  assert.deepEqual(report.skipped, ['data.bin', 'logo.png']);
  assert.deepEqual([...new Set(report.groups.flatMap((group) => group.files))], ['app.ts']);
});

test('candidate generation refuses directories outside the workspace', async () => {
  const root = tempDir();
  const outside = tempDir();
  writeTree(root, { 'a/app.ts': 'one\n' });
  await assert.rejects(generateCandidateFile(root, 'a', path.relative(root, outside), 'candidates.json'), /outside the workspace/);
  await assert.rejects(generateCandidateFile(root, 'a', outside, 'candidates.json'), /outside the workspace/);
  // Another Windows drive: path.relative() returns an absolute path there, not one starting with "..".
  assert.equal(isInside('E:\\project', 'C:\\secret'), false);
  assert.ok(!fs.existsSync(path.join(root, 'candidates.json')));
});

test('different spellings of one path share one file state', async () => {
  const root = tempDir();
  const insert = (id: string, file: string, after: string, text: string) => ({
    id,
    title: id,
    operations: [{ type: 'insertAfter', file, anchor: { text: after }, text }]
  });
  const definition = {
    version: 1,
    title: 'Paths',
    workspace: { files: ['./src//a.ts'] },
    chapters: [
      {
        id: 'c',
        title: 'c',
        steps: [insert('s1', './src/a.ts', 'one\n', 'two\n'), insert('s2', 'src\\a.ts', 'two\n', 'three\n'), insert('s3', 'src/a.ts', 'three\n', 'four\n')]
      }
    ]
  };
  writeTree(root, { 'src/a.ts': 'one\n', '.better-live-coding/presentation.json': JSON.stringify(definition) });
  const { project, diagnostics } = await loadProject(root);
  assert.deepEqual(diagnostics.filter((item) => item.severity === 'error'), []);
  assert.deepEqual(project?.checkpoints?.files, ['src/a.ts']);
  assert.equal(project?.checkpoints?.states.at(-1)?.['src/a.ts'], 'one\ntwo\nthree\nfour\n');
});
