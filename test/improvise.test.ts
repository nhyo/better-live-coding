import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Operation, Step } from '../src/config/types';
import { FileSet, applyStep } from '../src/engine/operations';
import { candidateOperationsForFile } from '../src/presentation/candidates';
import { Resolution, adaptStep } from '../src/presentation/improvise';

const step = (...operations: Operation[]): Step => ({ id: 's', title: 'S', operations });
const text = (...lines: string[]) => `${lines.join('\n')}\n`;

/** Adapts, and checks that playing the adapted step really gives the promised result. */
function adapt(item: Step, scripted: FileSet, actual: FileSet, resolution?: Resolution) {
  const result = adaptStep(item, scripted, actual, resolution);
  assert.deepEqual(applyStep(actual, result.step), result.end);
  return result;
}

test('an insertion follows its line, wherever the presenter moved it', () => {
  const add = step({ type: 'insertAfter', file: 'a', anchor: { text: 'let one = 1;' }, text: '\nlet two = 2;' });
  const cases: [string, string][] = [
    [text('// new', 'let one = 1;', 'end();'), text('// new', 'let one = 1;', 'let two = 2;', 'end();')],
    [text('let one = 1; // note', 'end();'), text('let one = 1; // note', 'let two = 2;', 'end();')],
    [text('let one = 1;', 'log(one);', 'end();'), text('let one = 1;', 'let two = 2;', 'log(one);', 'end();')]
  ];
  for (const [mine, expected] of cases) {
    const { end, conflicts } = adapt(add, { a: text('let one = 1;', 'end();') }, { a: mine });
    assert.deepEqual(conflicts, []);
    assert.equal(end.a, expected);
  }
});

test('line anchors move with the text', () => {
  const change = step(
    { type: 'replace', file: 'a', anchor: { line: 3, column: 1, endLine: 4, endColumn: 1 }, text: 'x(2);\n' },
    { type: 'selectRange', file: 'a', anchor: { line: 3, column: 1, endLine: 3, endColumn: 2 } }
  );
  const { end, conflicts, step: adapted } = adapt(change, { a: text('x();', 'y();', 'x();') }, { a: text('// one', '// two', 'x();', 'y();', 'x();') });
  assert.deepEqual(conflicts, []);
  assert.equal(end.a, text('// one', '// two', 'x();', 'y();', 'x(2);'));
  assert.equal(adapted.operations[1].anchor?.line, 5);
});

test('code the presenter already typed is not typed twice', () => {
  const add = step({ type: 'insertAfter', file: 'a', anchor: { text: 'one' }, text: '\ntwo' }, { type: 'createFile', file: 'b', text: 'new' });
  const { end, conflicts, step: adapted } = adapt(add, { a: text('one', 'three'), b: null }, { a: text('// top', 'one', 'two', 'three'), b: 'new' });
  assert.deepEqual(conflicts, []);
  assert.deepEqual(adapted.operations, []);
  assert.equal(end.a, text('// top', 'one', 'two', 'three'));
});

test('files created, changed or removed by the presenter need a decision', () => {
  const cases: [Operation, string | null, string | null, string | null][] = [
    // operation, scripted before, actual before, result with "script"
    [{ type: 'createFile', file: 'a', text: 'script' }, null, 'mine', 'script'],
    [{ type: 'deleteFile', file: 'a' }, 'old', 'old and mine', null],
    [{ type: 'insertAfter', file: 'a', anchor: { text: 'old' }, text: '!' }, 'old', null, 'old!'],
    [{ type: 'replaceFile', file: 'a', transient: true, text: 'script' }, 'old', 'mine', 'script']
  ];
  for (const [operation, scripted, actual, script] of cases) {
    assert.equal(adapt(step(operation), { a: scripted }, { a: actual }).conflicts.length, 1, operation.type);
    assert.equal(adapt(step(operation), { a: scripted }, { a: actual }, 'mine').end.a, actual, operation.type);
    assert.equal(adapt(step(operation), { a: scripted }, { a: actual }, 'script').end.a, script, operation.type);
  }
});

test('an instant file replacement applies only its own differences', () => {
  const replace = step({ type: 'replaceFile', file: 'a', transient: true, text: text('one', 'TWO', 'three', 'four') });
  const { end, conflicts, step: adapted } = adapt(replace, { a: text('one', 'two', 'three', 'four') }, { a: text('one', 'two', 'three', 'four', 'mine') });
  assert.deepEqual(conflicts, []);
  assert.equal(end.a, text('one', 'TWO', 'three', 'four', 'mine'));
  assert.equal(adapted.operations[0].type, 'replaceFile');
});

test('random edits: nothing the presenter wrote is lost, nothing scripted is missing', () => {
  let seed = 7;
  const random = (limit: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return Math.floor((seed / 0x7fffffff) * limit) % limit;
  };
  let id = 0;
  /** Changes a file line by line; new lines carry unique marks. Repeated lines make anchors ambiguous. */
  const mutate = (source: string, mark: string, edits: number) => {
    const lines = source.split('\n');
    for (let edit = 0; edit < edits; edit += 1) {
      const at = random(lines.length + 1);
      const kind = random(4);
      if (kind === 0 && lines.length > 1) lines.splice(Math.min(at, lines.length - 1), 1);
      else if (kind === 1) lines.splice(Math.min(at, lines.length - 1), 1, `${mark}${(id += 1)};`);
      else lines.splice(at, 0, ...Array.from({ length: 1 + random(2) }, () => `${mark}${(id += 1)};`));
    }
    return lines.join('\n');
  };
  const marks = (source: string, mark: string) => source.split('\n').filter((line) => line.startsWith(mark));
  let clean = 0;
  for (let round = 0; round < 3000; round += 1) {
    const base = Array.from({ length: 1 + random(10) }, () => ['}', '', 'a();', 'b();', 'c();'][random(5)]).join('\n');
    const after = mutate(base, 'script', 1 + random(3));
    const mine = mutate(base, 'mine', 1 + random(3));
    const item = step(...candidateOperationsForFile('f', base, after, { exactRanges: true }).map(({ operation }) => operation));
    const { end, conflicts } = adapt(item, { f: base }, { f: mine });
    assert.deepEqual(marks(end.f!, 'mine'), marks(mine, 'mine'), JSON.stringify({ base, after, mine }));
    if (conflicts.length === 0) {
      clean += 1;
      assert.deepEqual(marks(end.f!, 'script'), marks(after, 'script'), JSON.stringify({ base, after, mine }));
    }
    const script = adapt(item, { f: base }, { f: mine }, 'script');
    for (const line of marks(after, 'script')) assert.ok(script.end.f!.split('\n').includes(line), JSON.stringify({ base, after, mine, line }));
  }
  assert.ok(clean > 1000, `${clean} rounds without a conflict`);
});
