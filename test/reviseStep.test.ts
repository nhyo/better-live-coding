import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { buildCheckpoints } from '../src/checkpoints/checkpoints';
import { copyTree } from '../src/checkpoints/fileStore';
import { Presentation } from '../src/config/types';
import { correctStepFile, undoPresentationEdit } from '../src/presentation/editSteps';
import { validateProject } from '../src/presentation/project';
import { buildRecording, recordedFile } from '../src/presentation/recording';
import { correctableFiles, mergeWords, reviseStep } from '../src/presentation/reviseStep';
import { PAGE_START, ROOT, SERVER_START, nonLinearPresentation, tempDir } from './helpers';

/** A recording of `a.ts` going through these versions. `null` = the file does not exist. */
function recorded(...versions: (string | null)[]) {
  const [first, ...rest] = versions;
  const { presentation } = buildRecording(
    {
      version: 1,
      workingDirectory: '.',
      exclude: [],
      initial: first === null ? {} : { 'a.ts': recordedFile(first) },
      steps: rest.map((text, index) => ({ title: `S${index + 1}`, changes: { 'a.ts': text === null ? null : recordedFile(text) } }))
    },
    'T'
  );
  return { presentation, set: buildCheckpoints(presentation, { 'a.ts': first }, {}) };
}

const versions = (presentation: Presentation, first: string | null) => buildCheckpoints(presentation, { 'a.ts': first }, {}).states.map((state) => state['a.ts']);

test('a correction reaches every later step', () => {
  const texts = ['', 'let cuont = 0;\n', 'let cuont = 0;\nrun();\n', 'let cuont = 0 + 1;\nrun();\n', 'let cuont = 0 + 1;\nrun();\nend();\n'];
  const { presentation, set } = recorded(...texts);
  const { presentation: result, conflicts, leftovers } = reviseStep(presentation, set, { step: 0, file: 'a.ts', text: 'let count = 0;\r\n' });
  assert.deepEqual([conflicts, leftovers], [[], []]);
  assert.deepEqual(versions(result, ''), texts.map((text) => text.replace('cuont', 'count')));
  assert.deepEqual(versions(presentation, ''), texts, 'the original is untouched');
});

test('steps that are not affected keep their operations', () => {
  const presentation = nonLinearPresentation();
  const set = buildCheckpoints(presentation, { 'page.html': PAGE_START, 'server.ts': SERVER_START }, {});
  const text = (set.states[1]['page.html'] as string).replace('file = null', 'file = undefined');
  const result = reviseStep(presentation, set, { step: 0, file: 'page.html', text }).presentation;
  const [first, ...others] = result.chapters[0].steps;
  assert.deepEqual(others, presentation.chapters[0].steps.slice(1));
  assert.deepEqual(first.operations, [{ ...presentation.chapters[0].steps[0].operations[0], text: ['', '  let file = undefined;', "  let error = '';"] }]);
});

test('one of several operations is corrected without losing how the step is played', () => {
  const presentation = nonLinearPresentation();
  const backend = presentation.chapters[0].steps[3];
  backend.operations[1].pace = 'slow';
  const set = buildCheckpoints(presentation, { 'page.html': PAGE_START, 'server.ts': SERVER_START }, {});
  const text = (set.states[4]['server.ts'] as string).replace('return json(', 'return text(');
  const { presentation: result } = reviseStep(presentation, set, { step: 3, file: 'server.ts', text });
  const { operations } = result.chapters[0].steps[3];
  assert.deepEqual(operations.map((operation) => operation.pace), [undefined, 'slow']);
  assert.equal(buildCheckpoints(result, set.states[0], {}).states.at(-1)!['server.ts'], text);
});

test('a later change of the same words needs a decision', () => {
  const texts = ['', 'say("helo");\n', 'say("bye");\nend();\n'];
  const { presentation, set } = recorded(...texts);
  const revise = (resolution?: 'mine' | 'script') => reviseStep(presentation, set, { step: 0, file: 'a.ts', text: 'say("hello");\n' }, resolution);
  assert.deepEqual(revise().conflicts.map((item) => item.step), [1]);
  assert.equal(versions(revise('script').presentation, '')[2], 'say("bye");\nend();\n');
  assert.match(versions(revise('mine').presentation, '')[2] as string, /hello/);
});

test('names that later steps still use are reported', () => {
  const { presentation, set } = recorded(null, 'const usr = 1;\n', 'const usr = 1;\nconst x = 2;\n', 'const usr = 1;\nconst x = 2;\nlog(usr);\n');
  const { leftovers } = reviseStep(presentation, set, { step: 0, file: 'a.ts', text: 'const user = 1;\n' });
  assert.deepEqual(leftovers, [{ name: 'usr', steps: [2], renamedTo: 'user' }]);
});

test('files can be deleted later, and later steps may become empty', () => {
  const deleted = recorded(null, 'a\n', 'a\nb\n', null);
  assert.deepEqual(versions(reviseStep(deleted.presentation, deleted.set, { step: 0, file: 'a.ts', text: 'z\n' }).presentation, null), [null, 'z\n', 'z\nb\n', null]);
  const early = recorded('', 'one();\n', 'one();\ntwo();\n');
  const { presentation, conflicts } = reviseStep(early.presentation, early.set, { step: 0, file: 'a.ts', text: 'one();\ntwo();\n' }, 'mine');
  assert.ok(presentation.chapters[0].steps[1].operations.length > 0);
  assert.ok(conflicts.length <= 1);
  assert.throws(() => reviseStep(early.presentation, early.set, { step: 0, file: 'a.ts', text: '' }), /not change anything/);
  assert.throws(() => reviseStep(early.presentation, early.set, { step: 0, file: 'b.ts', text: '' }), /does not write/);
});

test('words are combined unless both sides changed them', () => {
  assert.equal(mergeWords('let cuont = 0;', 'let count = 0;', 'let cuont = 1;\n// x'), 'let count = 1;\n// x');
  assert.equal(mergeWords('f(a)', 'f(b)', 'f(a, c)'), 'f(b, c)');
  assert.equal(mergeWords('f(a)', 'f(b)', 'f(b)'), 'f(b)');
  assert.equal(mergeWords('f(a)', 'f(b)', 'f(c)'), undefined);
  assert.equal(mergeWords('f()', 'f(a)', 'f(b)'), undefined);
});

test('random corrections always play, and an untouched place keeps the later text', () => {
  let seed = 7;
  const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
  const line = () => `${['let', 'use', 'run'][random(3)]} ${['ab', 'cd', 'ef', 'gh'][random(4)]};`;
  const change = (text: string) => {
    const lines = text.split('\n');
    const at = random(lines.length);
    lines.splice(at, random(3), ...Array.from({ length: random(3) }, line));
    return lines.join('\n');
  };
  let checked = 0;
  for (let round = 0; round < 1500; round += 1) {
    const texts = [Array.from({ length: 6 }, line).join('\n')];
    while (texts.length < 5) {
      const next = change(texts[texts.length - 1]);
      if (next !== texts[texts.length - 1]) texts.push(next);
    }
    const { presentation, set } = recorded(...texts);
    const step = random(3);
    const text = change(texts[step + 1]);
    if (text === texts[step] || !correctableFiles(set, step).includes('a.ts')) continue;
    for (const resolution of [undefined, 'mine', 'script'] as const) {
      const result = versions(reviseStep(presentation, set, { step, file: 'a.ts', text }, resolution).presentation, texts[0]);
      assert.equal(result[step + 1], text);
      assert.deepEqual(result.slice(0, step + 1), texts.slice(0, step + 1));
      if (text === texts[step + 1]) assert.deepEqual(result, texts);
    }
    checked += 1;
  }
  assert.ok(checked > 1000);
});

test('saves of one correction count together and are undone together', async () => {
  const root = tempDir();
  await copyTree(path.join(ROOT, 'examples', 'basic-typescript'), root);
  const config = path.join(root, '.better-live-coding', 'presentation.json');
  const source = fs.readFileSync(config, 'utf8');
  const { loadProject } = await import('../src/presentation/project');
  const { checkpoints } = (await loadProject(root)).project!;
  const file = correctableFiles(checkpoints!, 0)[0];
  const text = checkpoints!.states[1][file] as string;
  const correction = (value: string) => ({ stepId: checkpoints!.steps[0].step.id, file, text: value });

  const half = await correctStepFile(root, correction(`${text}// ha`));
  assert.ok(half.status === 'saved');
  const full = await correctStepFile(root, correction(`${text}// half\n`), { base: half.base });
  assert.ok(full.status === 'saved');
  assert.equal(full.base.change.before, source);
  const after = (await loadProject(root)).project!.checkpoints!;
  assert.equal(after.states[1][file], `${text}// half\n`);
  assert.ok(!(await validateProject(root)).diagnostics.some((item) => /manifest/.test(item.message)));

  const back = await correctStepFile(root, correction(text), { base: full.base });
  assert.ok(back.status === 'saved');
  assert.equal(fs.readFileSync(config, 'utf8'), source, 'the original code gives the original file');
  const again = await correctStepFile(root, correction(`${text}//\n`), { base: back.base });
  assert.ok(again.status === 'saved');
  await undoPresentationEdit(root, again.base.change);
  assert.equal(fs.readFileSync(config, 'utf8'), source);
  await assert.rejects(correctStepFile(root, { ...correction(text), stepId: 'gone' }), /no longer exists/);
});

test('a new name is used by all later steps on request', () => {
  const texts = [null, 'const usr = 1;\n', 'const usr = 1;\nlog(usr, usrs);\n', 'const usr = 1;\nlog(usr, usrs, 2);\n', 'const usr = 1;\nlog(usr, usrs, 2); usr;\nend(usr);\n'];
  const { presentation, set } = recorded(...texts);
  const { presentation: result, leftovers } = reviseStep(presentation, set, { step: 0, file: 'a.ts', text: 'const account = 1;\n' }, undefined, ['usr']);
  assert.deepEqual(leftovers, []);
  assert.deepEqual(versions(result, null), texts.map((text) => text && text.replace(/\busr\b/g, 'account')));
});

test('renaming follows anchors, columns and other files', () => {
  const presentation = nonLinearPresentation();
  const steps = presentation.chapters[0].steps;
  steps[2].operations.push({ type: 'insertAfter', file: 'page.html', anchor: { text: 'async function upload() {' }, text: '\n    file = 1; go();' });
  steps[3].operations.push({ type: 'insertBefore', file: 'page.html', anchor: { text: 'go();' }, text: 'file; ' });
  steps[4].operations.push({ type: 'insertAfter', file: 'page.html', anchor: { regex: 'file; ' }, text: 'x; ' });
  const start = { 'page.html': PAGE_START, 'server.ts': SERVER_START };
  const set = buildCheckpoints(presentation, start, {});
  const text = (set.states[1]['page.html'] as string).replace('file', 'picture');
  const { presentation: result } = reviseStep(presentation, set, { step: 0, file: 'page.html', text }, undefined, ['file']);
  const states = buildCheckpoints(result, start, {}).states;
  states.slice(1).forEach((state, index) => assert.equal(state['page.html'], (set.states[index + 1]['page.html'] as string).replace(/\bfile\b/g, 'picture')));
  assert.deepEqual(result.chapters[0].steps[1], steps[1]);
});

test('an unclear new name is not offered', () => {
  const offer = (texts: string[], text: string) => {
    const { presentation, set } = recorded('', ...texts);
    return reviseStep(presentation, set, { step: 0, file: 'a.ts', text }).leftovers.map((item) => item.renamedTo);
  };
  assert.deepEqual(offer(['let usr;\n', 'let usr;\nf(usr);\n'], 'let user;\n'), ['user']);
  assert.deepEqual(offer(['let usr;\n', 'let usr;\nf(usr);\n'], '\n'), [undefined]);
  assert.deepEqual(offer(['let usr;\n', 'let usr;\nf(usr, user);\n'], 'let user;\n'), [undefined]);
  assert.deepEqual(offer(['let usr; usr();\n', 'let usr; usr();\nf(usr);\n'], 'let one; two();\n'), [undefined]);
});

test('random renames change nothing but the name', () => {
  let seed = 5;
  const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
  const line = () => ['usr();', 'let a = usr;', 'x(usr, usr)', 'end', '  usr', ''][random(6)];
  for (let round = 0; round < 1000; round += 1) {
    const texts = ['', 'let usr = 0;\n'];
    while (texts.length < 6) {
      const lines = texts[texts.length - 1].split('\n');
      lines.splice(1 + random(lines.length), random(2), ...Array.from({ length: 1 + random(3) }, line));
      if (lines.join('\n') !== texts[texts.length - 1]) texts.push(lines.join('\n'));
    }
    const { presentation, set } = recorded(...texts);
    const revised = reviseStep(presentation, set, { step: 0, file: 'a.ts', text: 'let user = 0;\n' }, undefined, ['usr']);
    if (texts[5].match(/usr/g)!.length > 1) assert.deepEqual(versions(revised.presentation, ''), texts.map((text) => text.replace(/usr/g, 'user')));
  }
});
