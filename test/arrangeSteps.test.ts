import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { buildCheckpoints } from '../src/checkpoints/checkpoints';
import { copyTree } from '../src/checkpoints/fileStore';
import { Presentation } from '../src/config/types';
import { generateCheckpointFiles } from '../src/checkpoints/generate';
import { insertSteps, removeStep } from '../src/presentation/arrangeSteps';
import { editPresentation, editPresentationFile, firstStep, hasStoredStart, insertRecording, insertionPoint, removeStepFromFile, undoPresentationEdit } from '../src/presentation/editSteps';
import { INITIAL_SNAPSHOT, loadProject, validateProject } from '../src/presentation/project';
import { Recording, buildRecording, captureRecording, loadRecording, pendingChanges, recordStep, recordedFile, startRecording } from '../src/presentation/recording';
import { START } from '../src/presentation/reviseStep';
import { ROOT, tempDir } from './helpers';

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
  const states = (changed: Presentation) => buildCheckpoints(changed, { 'a.ts': first }, {}).states.map((state) => state['a.ts']);
  const move = (kind: 'moveUp' | 'moveDown', step: number) => {
    const edit = { kind, step };
    return editPresentation(presentation, edit, set.states[firstStep(edit)]);
  };
  const set = buildCheckpoints(presentation, { 'a.ts': first }, {});
  return { presentation, set, states, move, remove: (step: number, resolution?: 'mine' | 'script') => removeStep(presentation, set, step, resolution) };
}

const titles = (presentation: Presentation) => presentation.chapters.map((chapter) => chapter.steps.map((step) => step.title));

test('steps change places and end with the same code', () => {
  const { presentation, states, move } = recorded('a\n\nb\n', 'one\na\n\nb\n', 'one\na\n\nb\ntwo\n', 'one\na\n\nb\ntwo\nend\n');
  Object.assign(presentation.chapters[0].steps[0], { objective: 'First', pace: 'slow' });
  for (const moved of [move('moveDown', 0), move('moveUp', 1)]) {
    assert.deepEqual(titles(moved), [['S2', 'S1', 'S3']]);
    assert.deepEqual(states(moved), ['a\n\nb\n', 'a\n\nb\ntwo\n', 'one\na\n\nb\ntwo\n', 'one\na\n\nb\ntwo\nend\n']);
    assert.deepEqual([moved.chapters[0].steps[1].objective, moved.chapters[0].steps[1].pace], ['First', 'slow']);
  }
  assert.throws(() => move('moveUp', 0), /not possible/);
  assert.throws(() => move('moveDown', 2), /not possible/);
});

test('steps that build on each other keep their order', () => {
  assert.throws(() => recorded('', 'say("a");\n', 'say("b");\n').move('moveDown', 0), /"S2" builds on "S1"/);
  assert.throws(() => recorded(null, 'a\n', 'a\nb\n').move('moveUp', 1), /builds on/);
  assert.throws(() => recorded('x\n', 'x\na\n', 'x\n').move('moveUp', 1), /builds on/);
});

test('a removed step is missing in all later steps', () => {
  const { presentation, set, states, remove } = recorded('a\n', 'a\nlog(1);\n', 'a\nlog(1);\nb\n', 'a\nlog(1);\nb\nc\n');
  const original = structuredClone(presentation);
  const result = remove(0);
  assert.deepEqual([result.conflicts, result.emptied, result.missing], [[], [], []]);
  assert.deepEqual(titles(result.presentation), [['S2', 'S3']]);
  assert.deepEqual(states(result.presentation), ['a\n', 'a\nb\n', 'a\nb\nc\n']);
  assert.deepEqual(states(remove(2).presentation), ['a\n', 'a\nlog(1);\n', 'a\nlog(1);\nb\n']);
  assert.deepEqual(presentation, original);
  assert.throws(() => removeStep(presentation, set, 3), /does not exist/);
});

test('a detour disappears with the step that took it back', () => {
  const { states, remove } = recorded('a\n', 'a\ntry();\n', 'a\n', 'a\nb\n');
  const result = remove(0);
  assert.deepEqual([result.conflicts, result.emptied], [[], ['S2']]);
  assert.deepEqual(states(result.presentation), ['a\n', 'a\nb\n']);
});

test('a later change of the removed code needs a decision', () => {
  const { states, remove } = recorded('a\n', 'a\nsay("one");\n', 'a\nsay("two");\n', 'a\nsay("two");\nb\n');
  assert.deepEqual(remove(0).conflicts.map((item) => item.step), [1]);
  const without = remove(0, 'mine');
  assert.deepEqual([without.emptied, states(without.presentation)], [['S2'], ['a\n', 'a\nb\n']]);
  const kept = remove(0, 'script');
  assert.deepEqual([kept.emptied, states(kept.presentation)], [[], ['a\n', 'a\nsay("two");\n', 'a\nsay("two");\nb\n']]);
});

test('later steps can create the file of a removed step, but one step must remain', () => {
  const { states, remove } = recorded(null, 'a\n', 'a\nb\n');
  assert.deepEqual(remove(0).conflicts.map((item) => item.step), [1]);
  assert.deepEqual(states(remove(0, 'script').presentation), [null, 'a\nb\n']);
  assert.throws(() => remove(0, 'mine'), /at least one step/);
  assert.throws(() => recorded('', 'a\n').remove(0), /at least one step/);
});

test('names that the removed step declared are reported', () => {
  const { remove } = recorded('return 1;\n', 'const total = 1;\n\nreturn 1;\n', 'const total = 1;\n\nreturn 1;\nlog(total);\nreturn 2;\n');
  assert.deepEqual(remove(0).missing, [{ name: 'total', steps: [0] }]);
  const again = recorded('x\n', 'let n = 1;\nx\n', 'let n = 1;\nx\nlet n = 2; n;\n');
  assert.deepEqual(again.remove(0).missing, []);
});

test('empty chapters disappear with their last step', () => {
  const { presentation, set } = recorded('', 'a\n', 'a\nb\n');
  const split = editPresentation(presentation, { kind: 'splitChapter', step: 1, title: 'Two' });
  const result = removeStep(split, buildCheckpoints(split, set.states[0], {}), 1).presentation;
  assert.deepEqual(result.chapters.map((chapter) => chapter.steps.length), [1]);
});

test('random moves never change the finished code, and random removals always play', () => {
  let seed = 3;
  const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
  const line = () => `${['let', 'use', 'run'][random(3)]} ${['ab', 'cd', 'ef', 'gh'][random(4)]};`;
  let moved = 0;
  let refused = 0;
  for (let round = 0; round < 1500; round += 1) {
    const texts = [Array.from({ length: 10 }, line).join('\n')];
    while (texts.length < 5) {
      const lines = texts[texts.length - 1].split('\n');
      lines.splice(random(lines.length + 1), random(3), ...Array.from({ length: random(3) }, line));
      if (lines.join('\n') !== texts[texts.length - 1]) texts.push(lines.join('\n'));
    }
    const { states, move, remove } = recorded(...texts);
    const step = random(3);
    try {
      const result = states(move('moveDown', step));
      assert.deepEqual([...result.slice(0, step + 1), ...result.slice(step + 2)], [...texts.slice(0, step + 1), ...texts.slice(step + 2)]);
      moved += 1;
    } catch (error) {
      assert.match((error as Error).message, /builds on/);
      refused += 1;
    }
    for (const resolution of [undefined, 'mine', 'script'] as const) {
      const result = remove(step, resolution);
      if (result.conflicts.length > 0 && !resolution) continue;
      assert.equal(states(result.presentation).length, 5 - 1 - result.emptied.length);
    }
  }
  assert.ok(moved > 700 && refused > 50, `${moved} moved, ${refused} refused`);
});

test('steps of the example are moved and removed on disk and restored', async () => {
  const root = tempDir();
  await copyTree(path.join(ROOT, 'examples', 'basic-typescript'), root);
  const file = path.join(root, '.better-live-coding', 'presentation.json');
  const source = fs.readFileSync(file, 'utf8');
  const before = (await loadProject(root)).project!.checkpoints!;
  let moved = 0;
  let removed = 0;
  for (let step = 0; step < before.steps.length; step += 1) {
    const change = await editPresentationFile(root, { kind: 'moveDown', step }).catch((error) => assert.match(error.message, /builds on|not possible/));
    if (change) {
      moved += 1;
      assert.deepEqual((await loadProject(root)).project!.checkpoints!.states.at(-1), before.states.at(-1));
      await undoPresentationEdit(root, change);
    }
    let result = await removeStepFromFile(root, step);
    if (result.status === 'conflict') result = await removeStepFromFile(root, step, { resolution: 'script' });
    assert.ok(result.status === 'removed');
    removed += 1;
    const { diagnostics } = await validateProject(root);
    // Only the comparison with the finished example may fail now.
    assert.deepEqual(diagnostics.filter((item) => item.severity === 'error' && !/Final state/.test(item.message)), []);
    assert.ok(!diagnostics.some((item) => /manifest/.test(item.message)));
    await undoPresentationEdit(root, result.change);
    assert.equal(fs.readFileSync(file, 'utf8'), source);
  }
  assert.ok(moved > 0 && removed === before.steps.length, `${moved} moved`);
});

const file = (text: string) => recordedFile(text);

/** New steps for `a.ts` and other files, recorded on top of the state after step `after`. */
function insertion(base: ReturnType<typeof recorded>, after: number, versions: string[], others: { initial?: Record<string, string>; changes?: Record<string, string | null> } = {}) {
  const start = base.set.states[after + 1]['a.ts'];
  const recording: Recording = {
    version: 1,
    workingDirectory: '.',
    exclude: [],
    initial: { ...(typeof start === 'string' ? { 'a.ts': file(start) } : {}), ...Object.fromEntries(Object.entries(others.initial ?? {}).map(([name, text]) => [name, file(text)])) },
    steps: versions.map((text, index) => ({
      title: `N${index + 1}`,
      changes: { 'a.ts': file(text), ...(index === 0 ? Object.fromEntries(Object.entries(others.changes ?? {}).map(([name, text]) => [name, text === null ? null : file(text)])) : {}) }
    }))
  };
  return (resolution?: 'mine' | 'script') => insertSteps(base.presentation, base.set, recording, after, resolution);
}

test('new steps are inserted and carried to the end', () => {
  const base = recorded('a\n', 'a\nb\n', 'a\nb\nc\n');
  const middle = insertion(base, 0, ['new\na\nb\n', 'new\nmore\na\nb\n'])();
  assert.deepEqual([middle.conflicts, middle.emptied, middle.added], [[], [], {}]);
  assert.deepEqual(titles(middle.presentation), [['S1', 'N1', 'N2', 'S2']]);
  assert.equal(new Set(middle.presentation.chapters[0].steps.map((step) => step.id)).size, 4);
  assert.deepEqual(base.states(middle.presentation), ['a\n', 'a\nb\n', 'new\na\nb\n', 'new\nmore\na\nb\n', 'new\nmore\na\nb\nc\n']);
  const first = insertion(base, START, ['new\na\n'])();
  assert.deepEqual(titles(first.presentation), [['N1', 'S1', 'S2']]);
  assert.deepEqual(base.states(first.presentation), ['a\n', 'new\na\n', 'new\na\nb\n', 'new\na\nb\nc\n']);
  const last = insertion(base, 1, ['a\nb\nc\nd\n'])();
  assert.deepEqual(titles(last.presentation), [['S1', 'S2', 'N1']]);
});

test('new steps can use files that the presentation did not contain', () => {
  const base = recorded('a\n', 'a\nb\n', 'a\nb\nc\n');
  const { presentation, added } = insertion(base, 0, ['a\nx\nb\n'], { initial: { 'old.ts': 'old\n', 'idle.ts': 'idle\n' }, changes: { 'old.ts': 'old\nline\n', 'new.ts': 'new\n' } })();
  assert.deepEqual(added, { 'old.ts': file('old\n'), 'new.ts': null });
  const { states } = buildCheckpoints(presentation, { 'a.ts': 'a\n', 'old.ts': 'old\n' }, {});
  assert.deepEqual(states.at(-1), { 'a.ts': 'a\nx\nb\nc\n', 'new.ts': 'new\n', 'old.ts': 'old\nline\n' });
});

test('new steps and a later step can change the same place', () => {
  const base = recorded('a\n', 'say("one");\n', 'say("two");\n');
  const insert = insertion(base, 0, ['say("three");\n']);
  assert.deepEqual(insert().conflicts.map((item) => item.step), [1]);
  assert.deepEqual(base.states(insert('script').presentation), ['a\n', 'say("one");\n', 'say("three");\n', 'say("two");\n']);
  const mine = insert('mine');
  assert.deepEqual([mine.emptied, base.states(mine.presentation).at(-1)], [['S2'], 'say("three");\n']);
  // The new step already wrote what the later step would write.
  assert.deepEqual(insertion(base, 0, ['say("two");\n'])().emptied, ['S2']);
});

test('random new steps always play', () => {
  let seed = 9;
  const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
  const line = () => `${['let', 'use', 'run'][random(3)]} ${['ab', 'cd', 'ef', 'gh'][random(4)]};`;
  const change = (text: string) => {
    const lines = text.split('\n');
    lines.splice(random(lines.length + 1), random(3), ...Array.from({ length: 1 + random(2) }, line));
    return lines.join('\n') === text ? `${text}\n${line()}` : lines.join('\n');
  };
  for (let round = 0; round < 1000; round += 1) {
    const texts = [Array.from({ length: 6 }, line).join('\n')];
    while (texts.length < 4) texts.push(change(texts[texts.length - 1]));
    const base = recorded(...texts);
    const after = random(4) - 1;
    const one = change(texts[after + 1]);
    const two = change(one);
    for (const resolution of ['mine', 'script'] as const) {
      const states = base.states(insertion(base, after, [one, two])(resolution).presentation);
      assert.deepEqual(states.slice(0, after + 4), [...texts.slice(0, after + 2), one, two]);
    }
  }
});

/** The example with a recording that was started after its first step. */
async function exampleWithRecording(prepare?: (root: string) => void) {
  const root = tempDir();
  await copyTree(path.join(ROOT, 'examples', 'basic-typescript'), root);
  prepare?.(root);
  const project = (await loadProject(root)).project!;
  const states = project.checkpoints!.states;
  const work = project.workingDirectory;
  for (const [name, text] of Object.entries(states[1])) {
    if (text === null) fs.rmSync(path.join(work, name), { force: true });
    else {
      fs.mkdirSync(path.dirname(path.join(work, name)), { recursive: true });
      fs.writeFileSync(path.join(work, name), text);
    }
  }
  fs.writeFileSync(path.join(work, 'notes.md'), 'before\n');
  const { recording } = await startRecording(root, { workingDirectory: project.presentation.workspace?.workingDirectory, insert: insertionPoint(project, 0) });
  fs.writeFileSync(path.join(work, 'notes.md'), 'before\nafter\n');
  const next = await recordStep(root, recording, 'Notes', pendingChanges(recording, await captureRecording(root, recording)));
  return { root, project, recording: next };
}

test('a recording is added to the presentation on disk and taken back', async () => {
  const useSnapshot = (root: string) => {
    const config = path.join(root, '.better-live-coding', 'presentation.json');
    const presentation = JSON.parse(fs.readFileSync(config, 'utf8'));
    const { initialDirectory, workingDirectory = '.' } = presentation.workspace;
    delete presentation.workspace.initialDirectory;
    delete presentation.workspace.finalDirectory;
    fs.cpSync(path.join(root, initialDirectory), path.join(root, workingDirectory), { recursive: true });
    fs.writeFileSync(config, JSON.stringify(presentation, null, 2));
  };
  const root = tempDir();
  await copyTree(path.join(ROOT, 'examples', 'basic-typescript'), root);
  useSnapshot(root);
  assert.equal(hasStoredStart((await loadProject(root)).project!), false);
  await generateCheckpointFiles(root, { capture: true });
  const { project, recording } = await (async () => {
    const example = await exampleWithRecording((target) => {
      useSnapshot(target);
      fs.cpSync(path.join(root, '.better-live-coding', 'checkpoints'), path.join(target, '.better-live-coding', 'checkpoints'), { recursive: true });
    });
    fs.rmSync(root, { recursive: true });
    fs.cpSync(example.root, root, { recursive: true });
    return example;
  })();
  const read = (name: string) => fs.readFileSync(path.join(root, name), 'utf8');
  const before = [read('.better-live-coding/presentation.json'), read(INITIAL_SNAPSHOT)];
  const reloaded = (await loadRecording(root))!;
  assert.deepEqual(reloaded.insert, recording.insert, 'the place survives a reload');
  const result = await insertRecording(root, reloaded);
  assert.ok(result.status === 'inserted');
  assert.deepEqual([result.first, result.emptied], [1, []]);
  const { checkpoints } = (await loadProject(root)).project!;
  assert.equal(checkpoints!.steps.length, project.checkpoints!.steps.length + 1);
  assert.deepEqual(checkpoints!.states.map((state) => state['notes.md']).slice(0, 4), ['before\n', 'before\n', 'before\nafter\n', 'before\nafter\n']);
  assert.ok(!(await validateProject(root)).diagnostics.some((item) => item.severity === 'error' || /manifest/.test(item.message)));
  await assert.rejects(insertRecording(root, reloaded), /was changed since/);
  await undoPresentationEdit(root, result.change);
  assert.deepEqual([read('.better-live-coding/presentation.json'), read(INITIAL_SNAPSHOT)], before);
});

test('a starting folder without the new file is not filled up silently', async () => {
  const { root, project, recording } = await exampleWithRecording();
  const directory = project.presentation.workspace!.initialDirectory!;
  await assert.rejects(insertRecording(root, recording), /notes\.md is new to the presentation/);
  fs.writeFileSync(path.join(root, directory, 'notes.md'), 'before\r\n');
  const result = await insertRecording(root, recording);
  assert.ok(result.status === 'inserted');
  assert.equal((await loadProject(root)).project!.checkpoints!.states.at(-1)!['notes.md'], 'before\nafter\n');
});
