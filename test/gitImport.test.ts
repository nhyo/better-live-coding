import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CommitInfo, GitChange, GitSource, MAX_FILE_VERSIONS, commitTitle, importCommits, presentableCommits } from '../src/presentation/gitImport';
import { validateProject } from '../src/presentation/project';
import { DEFAULT_RECORDING_EXCLUDE, buildRecording, finishRecording, recordedState } from '../src/presentation/recording';
import { tempDir, writeTree } from './helpers';

const options = (root: string) => ({ root, workingDirectory: '.', exclude: DEFAULT_RECORDING_EXCLUDE });
const commit = (hash: string, parent: string | undefined, message = hash): CommitInfo => ({ hash, message, parents: parent ? [parent] : [] });

type Tree = Record<string, string | Buffer | undefined>;

/** Commits given as complete trees; an undefined content stands for a link or submodule. */
function fakeSource(trees: Record<string, Tree>): GitSource & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    changes: async (from, to) => {
      const files = [...new Set([...Object.keys(trees[from]), ...Object.keys(trees[to])])];
      return files.flatMap((file): GitChange[] => {
        if (!(file in trees[to])) return [{ file, kind: 'deleted' }];
        if (!(file in trees[from])) return [{ file, kind: 'added' }];
        return trees[from][file] === trees[to][file] ? [] : [{ file, kind: 'modified' }];
      });
    },
    read: async (hash, file) => {
      reads.push(file);
      assert.ok(file in trees[hash], `${file} is only read where it exists`);
      const content = trees[hash][file];
      return typeof content === 'string' ? Buffer.from(content) : content;
    },
    eol: async (_file, text) => (text.includes('\r\n') ? 'crlf' : 'lf')
  };
}

test('only the first-parent line is offered, without the root commit', () => {
  const merge: CommitInfo = { hash: 'm', message: 'Merge', parents: ['b', 'side'] };
  const log = [merge, commit('side', 'a'), commit('b', 'a'), commit('a', 'root'), commit('root', undefined)];
  assert.deepEqual(presentableCommits(log).map((item) => item.hash), ['m', 'b', 'a']);
  assert.deepEqual(presentableCommits(log.slice(0, 3)).map((item) => item.hash), ['m', 'b'], 'the log may be cut off');
  assert.deepEqual(presentableCommits([commit('root', undefined)]), []);
  assert.deepEqual(presentableCommits([]), []);
  assert.equal(commitTitle(commit('0123456789', undefined, '\nAdd upload \r\n\r\nDetails')), 'Add upload');
  assert.equal(commitTitle(commit('0123456789', undefined, ' ')), '0123456');
});

test('chosen commits become steps and commits in between join the next one', async () => {
  const trees = {
    base: { 'a.ts': 'one\n', 'old.ts': 'old\n', 'same.ts': 'same\n' },
    c1: { 'a.ts': 'one\ntwo\n', 'old.ts': 'old\n', 'same.ts': 'same\n' },
    c2: { 'a.ts': 'one\ntwo\nthree\n', 'new.ts': 'old\n', 'same.ts': 'same\n' },
    c3: { 'a.ts': 'one\ntwo\nthree\nfour\n', 'new.ts': 'new\n', 'same.ts': 'same\n' }
  };
  const result = await importCommits(fakeSource(trees), [commit('c1', 'base'), commit('c3', 'c2')], options('/w'));
  assert.ok(result);
  assert.deepEqual([result.skipped, result.empty], [[], []]);
  assert.deepEqual(Object.keys(result.recording.initial).sort(), ['a.ts', 'old.ts'], 'untouched files are not part of the presentation');
  const text = (count: number) => Object.fromEntries(Object.entries(recordedState(result.recording, count)).map(([file, content]) => [file, content.text]));
  assert.deepEqual(text(1), { 'a.ts': 'one\ntwo\n', 'old.ts': 'old\n' });
  assert.deepEqual(text(2), { 'a.ts': trees.c3['a.ts'], 'new.ts': 'new\n' });
  buildRecording(result.recording, 'Demo');
});

test('sensitive and excluded files are never read; unusable ones are left out of every step', async () => {
  const upper = { 'Case.ts': 'x\n' };
  const source = fakeSource({
    base: { 'a.ts': 'a\n', 'logo.png': 'text for now\n', 'link': 'x', '.env': 'A=1\n', 'package-lock.json': '{}\n', 'case.ts': 'x\n' },
    c1: { 'a.ts': 'a\n', 'logo.png': Buffer.from([1, 0, 2]), 'link': undefined, '.env': 'A=2\n', 'package-lock.json': '{ }\n', 'sub/id_rsa': 'key\n', ...upper },
    c2: { 'a.ts': 'b\n', 'logo.png': 'text again\n', 'link': undefined, '.env': 'A=3\n', 'sub/secrets.json': '{}\n', 'big.bin': 'version https://git-lfs.github.com/spec/v1\n', 'a"b.ts': '\n', '.better-live-coding/presentation.json': '{}', ...upper }
  });
  const result = await importCommits(source, [commit('c1', 'base', 'Only assets'), commit('c2', 'c1')], options('/w'));
  assert.ok(result);
  assert.deepEqual(result.skipped, ['Case.ts', 'a"b.ts', 'big.bin', 'case.ts', 'link', 'logo.png']);
  assert.deepEqual(result.empty, ['Only assets']);
  assert.deepEqual(result.recording.steps.map((step) => Object.keys(step.changes)), [['a.ts']]);
  assert.deepEqual(Object.keys(result.recording.initial), ['a.ts']);
  for (const file of ['.env', 'sub/id_rsa', 'sub/secrets.json', 'package-lock.json', '.better-live-coding/presentation.json']) assert.ok(!source.reads.includes(file), file);
});

test('line endings alone are no change, stopping gives no result and huge selections are refused', async () => {
  const source = fakeSource({ base: { a: 'x\r\ny\r\n' }, c1: { a: 'x\ny\n' }, c2: { a: 'x\nz\n' } });
  const commits = [commit('c1', 'base'), commit('c2', 'c1')];
  const result = await importCommits(source, commits, options('/w'));
  assert.deepEqual(result?.empty, ['c1']);
  assert.equal(result?.recording.initial.a.eol, 'crlf');
  assert.equal(await importCommits(source, commits, { ...options('/w'), onCommit: (index) => index === 0 }), undefined);
  const many = Object.fromEntries(Array.from({ length: MAX_FILE_VERSIONS + 1 }, (_, index) => [`f${index}`, '']));
  await assert.rejects(importCommits(fakeSource({ base: {}, c1: many }), [commit('c1', 'base')], options('/w')), /fewer commits/);
});

test('every state of a real repository is reproduced', async () => {
  const root = tempDir();
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: root });
  const save = (message: string) => {
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', message);
  };
  git('init', '-q');
  writeTree(root, { 'src/app.ts': 'const a = 1;\n\nrun();\n', 'src/old.ts': 'export const old = 1;\nexport const more = 2;\n' });
  save('Start');
  writeTree(root, { 'src/app.ts': 'const a = 1;\nconst b = 2;\n\nrun(b);\n' });
  save('Add state\n\nWith a body');
  fs.renameSync(path.join(root, 'src/old.ts'), path.join(root, 'src/new name.ts'));
  save('Rename');
  save('Nothing');
  writeTree(root, { 'src/app.ts': 'const b = 2;\nrun(b);\n', 'src/中文.ts': 'x' });
  save('Finish');

  const log = git('log', '--format=%H%x1f%P%x1f%B%x1e').toString().split('\x1e').map((item) => item.trim()).filter(Boolean);
  const commits = presentableCommits(log.map((item) => {
    const [hash, parents, message] = item.split('\x1f');
    return { hash, parents: parents.split(' ').filter(Boolean), message };
  })).reverse();
  const source: GitSource = {
    changes: async (from, to) => {
      const parts = git('diff', '--no-renames', '--name-status', '-z', from, to).toString().split('\0').filter(Boolean);
      return parts.flatMap((status, index): GitChange[] => (index % 2 ? [] : [{ file: parts[index + 1], kind: status === 'A' ? 'added' : status === 'D' ? 'deleted' : 'modified' }]));
    },
    read: async (hash, file) => git('show', `${hash}:${file}`),
    eol: async () => 'lf'
  };
  const result = await importCommits(source, commits, options(root));
  assert.ok(result);
  assert.deepEqual(result.empty, ['Nothing']);
  const finished = await finishRecording(root, result.recording, 'From Git');
  assert.deepEqual(finished.presentation.chapters[0].steps.map((step) => step.title), ['Add state', 'Rename', 'Finish']);
  const report = await validateProject(root);
  assert.deepEqual(report.diagnostics, []);
  assert.equal(report.currentCheckpoint, 3, 'the working tree is at the last commit');
});
