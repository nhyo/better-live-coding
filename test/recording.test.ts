import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadProject, validateProject } from '../src/presentation/project';
import {
  DEFAULT_RECORDING_EXCLUDE,
  RECORDING_FILE,
  RecordedFiles,
  Recording,
  buildRecording,
  captureRecording,
  discardRecording,
  finishRecording,
  isRecordable,
  loadRecording,
  operationsForChanges,
  pendingChanges,
  recordStep,
  renameStep,
  startRecording,
  summarizeChanges,
  undoStep
} from '../src/presentation/recording';
import { PresentationSession } from '../src/presentation/session';
import { FileSet, applyOperation } from '../src/engine/operations';
import { DEFAULT_PACING } from '../src/engine/pacing';
import { DiskHost, VirtualClock } from '../src/testing/hosts';
import { ROOT, readTree, tempDir, writeTree } from './helpers';

const START = { 'src/app.ts': 'const a = 1;\n\nfunction one() {\n}\n', 'src/old.ts': 'old\n', 'notes.md': '# untouched\n' };

/** Captures the folder and records the difference as one step. */
async function mark(root: string, recording: Recording, title: string): Promise<Recording> {
  return recordStep(root, recording, title, pendingChanges(recording, await captureRecording(root, recording)));
}

async function recordDemo(root: string): Promise<Recording> {
  let { recording } = await startRecording(root);
  writeTree(root, { 'src/app.ts': 'const a = 1;\nconst b = 2;\n\nfunction one() {\n}\n' });
  recording = await mark(root, recording, 'Add state');
  writeTree(root, { 'src/util.ts': 'export const sum = (x: number, y: number) => x + y;\n', 'src/app.ts': "import { sum } from './util';\nconst a = 1;\nconst b = 2;\n\nfunction one() {\n  return sum(a, b);\n}\n" });
  fs.rmSync(path.join(root, 'src/old.ts'));
  return mark(root, recording, 'Use a helper');
}

test('a recording becomes a valid presentation that replays every recorded state', async () => {
  const root = tempDir();
  writeTree(root, START);
  const recording = await recordDemo(root);
  const recorded = readTree(root, 'src');
  const result = await finishRecording(root, recording, 'My demo');
  assert.deepEqual(result.backups, []);
  assert.ok(!fs.existsSync(path.join(root, RECORDING_FILE)));
  assert.deepEqual(result.presentation.chapters[0].steps.map((step) => [step.id, step.title]), [['step-1', 'Add state'], ['step-2', 'Use a helper']]);
  assert.deepEqual(result.presentation.chapters[0].steps[1].operations.map((operation) => operation.type), ['createFile', 'insertBefore', 'insertBefore', 'deleteFile']);

  const report = await validateProject(root);
  assert.deepEqual(report.diagnostics, []);
  assert.equal(report.currentCheckpoint, 2, 'the working directory is at the final checkpoint');

  const { project } = await loadProject(root);
  const session = new PresentationSession({ presentation: project!.presentation, checkpoints: project!.checkpoints!, host: new DiskHost(root), clock: new VirtualClock(), settings: DEFAULT_PACING });
  await session.restore(0);
  assert.equal(fs.readFileSync(path.join(root, 'src/app.ts'), 'utf8'), START['src/app.ts']);
  assert.equal((await session.next()).status, 'completed');
  assert.equal((await session.next()).status, 'completed');
  assert.deepEqual(readTree(root, 'src'), recorded);
  assert.equal(fs.readFileSync(path.join(root, 'notes.md'), 'utf8'), START['notes.md']);
});

test('insertions between repeated lines never retype existing code', () => {
  const before = 'a {\n}\n\nb {\n}\n\nc {\n}\n';
  const after = 'a {\n}\n\nb {\n}\nNEW\n\nc {\n}\n';
  const operations = operationsForChanges({ f: { eol: 'lf', text: before } }, { f: { eol: 'lf', text: after } });
  assert.equal(operations.length, 1);
  assert.match(operations[0].type, /^insert/);
  assert.deepEqual(operations[0].text, ['NEW', '']);
});

test('ambiguous replacements and deletions are addressed by position, without their neighbours', () => {
  const run = (text: string) => operationsForChanges({ f: { eol: 'lf', text: 'x\ny\nx\ny\nx\n' } }, { f: { eol: 'lf', text } });
  assert.deepEqual(run('x\ny\nZ\ny\nx\n'), [{ type: 'replace', file: 'f', anchor: { line: 3, column: 1, endLine: 4, endColumn: 1 }, text: ['Z', ''] }]);
  assert.deepEqual(run('x\ny\nx\nx\n').map((operation) => operation.type), ['delete']);
});

test('generated operations reproduce arbitrary edits', () => {
  // Small alphabet with many repeated lines and optional final newline; deterministic generator.
  let seed = 7;
  const random = (limit: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % limit;
  const text = () => Array.from({ length: random(9) }, () => ['a', '}', '', '  b'][random(4)]).join('\n') + (random(2) ? '\n' : '');
  for (let round = 0; round < 3000; round += 1) {
    const before = text();
    const after = text();
    let files: FileSet = { f: before };
    const operations = before === after ? [] : operationsForChanges({ f: { eol: 'lf', text: before } }, { f: { eol: 'lf', text: after } });
    for (const operation of operations) files = applyOperation(files, operation);
    assert.equal(files.f, after, JSON.stringify({ before, after, operations }));
    assert.ok(!operations.some((operation) => operation.type === 'replaceFile'), JSON.stringify({ before, after }));
  }
});

test('undo keeps the files and moves the changes to the next step', async () => {
  const root = tempDir();
  writeTree(root, START);
  let recording = await recordDemo(root);
  const files = readTree(root, 'src');
  recording = await undoStep(root, recording);
  assert.deepEqual(readTree(root, 'src'), files);
  assert.deepEqual((await loadRecording(root))!.steps.map((step) => step.title), ['Add state']);
  assert.deepEqual(Object.keys(pendingChanges(recording, await captureRecording(root, recording))), ['src/app.ts', 'src/old.ts', 'src/util.ts']);
  recording = await undoStep(root, recording);
  await assert.rejects(undoStep(root, recording), /no recorded step/);
  assert.throws(() => buildRecording(recording, 'x'), /Nothing has been recorded/);
});

test('a recording survives a reload; only one can run at a time', async () => {
  const root = tempDir();
  writeTree(root, START);
  const recording = await recordDemo(root);
  assert.deepEqual(await loadRecording(root), recording);
  await assert.rejects(startRecording(root), /already in progress/);
  await assert.rejects(mark(root, recording, 'Nothing'), /Nothing changed/);
  await discardRecording(root);
  assert.equal(await loadRecording(root), undefined);
});

test('a tampered recording cannot point outside the workspace', async () => {
  const root = tempDir();
  const write = (workingDirectory: string) =>
    writeTree(root, { [RECORDING_FILE]: JSON.stringify({ version: 1, workingDirectory, exclude: [], initial: {}, steps: [] }) });
  write('../elsewhere');
  await assert.rejects(loadRecording(root), /escapes/);
  writeTree(root, { [RECORDING_FILE]: '{ broken' });
  await assert.rejects(loadRecording(root), /not valid JSON/);
});

test('secrets, generated files, binaries and the extension folder are not recorded', async () => {
  const root = tempDir();
  writeTree(root, {
    ...START,
    '.env.local': 'TOKEN=never',
    'node_modules/x/index.js': 'x',
    'dist/app.js': 'x',
    'package-lock.json': '{}',
    'big.txt': 'x'.repeat(600 * 1024),
    '.better-live-coding/README.md': 'x'
  });
  fs.copyFileSync(path.join(ROOT, 'media', 'icon.png'), path.join(root, 'icon.png'));
  const { recording, skipped } = await startRecording(root);
  assert.deepEqual(Object.keys(recording.initial).sort(), Object.keys(START).sort());
  assert.deepEqual(skipped, ['big.txt', 'icon.png']);
  assert.ok(!fs.readFileSync(path.join(root, RECORDING_FILE), 'utf8').includes('never'));
  // A text file that becomes unreadable as text is not mistaken for a deleted one.
  fs.writeFileSync(path.join(root, 'notes.md'), Buffer.from([0, 1, 2]));
  assert.deepEqual(pendingChanges(recording, await captureRecording(root, recording)), {});
});

test('an existing presentation is renamed, never overwritten', async () => {
  const root = tempDir();
  const old = '{"mine": true}';
  writeTree(root, { ...START, '.better-live-coding/presentation.json': old, '.better-live-coding/presentation.backup-1.json': 'older' });
  const result = await finishRecording(root, await recordDemo(root), 'New');
  assert.deepEqual(result.backups, ['.better-live-coding/presentation.backup-2.json']);
  assert.equal(fs.readFileSync(path.join(root, result.backups[0]), 'utf8'), old);
  assert.equal(fs.readFileSync(path.join(root, '.better-live-coding/presentation.backup-1.json'), 'utf8'), 'older');
});

test('a subfolder can be recorded and CRLF is kept', async () => {
  const root = tempDir();
  writeTree(root, { 'app/a.txt': 'one\r\n', 'other.txt': 'x' });
  let { recording } = await startRecording(root, { workingDirectory: 'app' });
  writeTree(root, { 'app/a.txt': 'one\r\ntwo\r\n', 'app/b.txt': 'new\r\n', 'other.txt': 'ignored change' });
  recording = await mark(root, recording, 'Edit');
  const { presentation } = await finishRecording(root, recording, 'Sub');
  assert.equal(presentation.workspace?.workingDirectory, 'app');
  assert.equal(presentation.workspace?.newFileEol, 'crlf');
  const { project } = await loadProject(root);
  assert.deepEqual(project!.checkpoints!.eol, { 'a.txt': 'crlf', 'b.txt': 'crlf' });
});

test('the documented exclude setting matches the built-in default', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(manifest.contributes.configuration.properties['betterLiveCoding.recordingExclude'].default, DEFAULT_RECORDING_EXCLUDE);
});

test('unchanged content yields no operations', () => {
  const files: RecordedFiles = { f: { eol: 'lf', text: 'same\n' } };
  assert.deepEqual(operationsForChanges(files, { f: { eol: 'crlf', text: 'same\n' } }), []);
});

test('change summaries count lines per file', () => {
  const file = (text: string) => ({ eol: 'lf' as const, text });
  const before: RecordedFiles = { edit: file('a\nb\nc\n'), grow: file('a\n'), gone: file('x\ny\n') };
  assert.deepEqual(summarizeChanges(before, { edit: file('a\nB\nc\n'), grow: file('a\nb\n'), gone: null, made: file('1\n2\n3') }), [
    { file: 'edit', kind: 'edited', added: 1, removed: 1 },
    { file: 'grow', kind: 'edited', added: 1, removed: 0 },
    { file: 'gone', kind: 'deleted', added: 0, removed: 2 },
    { file: 'made', kind: 'created', added: 3, removed: 0 }
  ]);
});

test('live tracking follows the same rules as a full capture', async () => {
  const root = tempDir();
  const files = ['src/app.ts', 'dist/app.js', 'src/build/x.ts', '.env.local', 'node_modules/x/index.js', '.better-live-coding/README.md', 'demo.json'];
  writeTree(root, Object.fromEntries(files.map((file) => [file, 'x'])));
  const recording = { workingDirectory: '.', exclude: DEFAULT_RECORDING_EXCLUDE };
  const captured = Object.keys((await captureRecording(root, recording, 'demo.json')).files);
  assert.deepEqual(captured, ['src/app.ts']);
  assert.deepEqual(files.filter((file) => isRecordable(root, recording, file, 'demo.json')), captured);
});

test('renaming a step keeps its content', async () => {
  const root = tempDir();
  writeTree(root, START);
  const recording = await recordDemo(root);
  const renamed = await renameStep(root, recording, 0, 'Better title');
  assert.deepEqual(renamed.steps.map((step) => step.title), ['Better title', 'Use a helper']);
  assert.deepEqual(renamed.steps[0].changes, recording.steps[0].changes);
  assert.deepEqual(await loadRecording(root), renamed);
  await assert.rejects(renameStep(root, recording, 5, 'x'), /does not exist/);
});
