import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RehearsalClock } from '../src/presentation/rehearsal';

const ids = ['a', 'b', 'c'];

test('a complete run is measured step by step', () => {
  const clock = new RehearsalClock();
  clock.begin(0, 1000);
  clock.begin(1, 1500);
  clock.begin(1, 1700); // The same step again, for example after a question.
  clock.begin(2, 3000);
  assert.deepEqual(clock.finish(ids, 3400), { a: 500, b: 1500, c: 400 });
  assert.equal(clock.running, false);
});

test('runs that start later, leave out a step or go back are not measured', () => {
  for (const steps of [[1, 2], [0, 2], [0, 1, 2, 1], [0, 1]]) {
    const clock = new RehearsalClock();
    steps.forEach((step, index) => clock.begin(step, index));
    assert.equal(clock.finish(ids, 100), undefined, steps.join());
  }
  const clock = new RehearsalClock();
  [0, 1, 0, 1, 2].forEach((step, index) => clock.begin(step, index * 10));
  assert.deepEqual(clock.finish(ids, 50), { a: 10, b: 10, c: 10 }, 'starting over is a new run');
});

test('a run is compared with the last one', () => {
  const last = { a: 100, b: 200, c: 300, removed: 5 };
  const clock = new RehearsalClock();
  assert.deepEqual(clock.compare(ids, 0, last, 0), { elapsed: undefined, total: 600, step: 100 });
  clock.begin(0, 1000);
  assert.equal(clock.compare(ids, 1, last, 1050).behind, 0, 'it is too early to be faster');
  assert.equal(clock.compare(ids, 1, last, 1130).behind, 30);
  clock.begin(1, 1060);
  assert.deepEqual(clock.compare(ids, 2, last, 1070), { elapsed: 70, total: 600, step: 300, behind: -40 });
  assert.equal(clock.compare(ids, 2, last, 1350).behind, 50);
  assert.deepEqual(clock.compare([...ids, 'new'], 2, last, 1070), { elapsed: 70 }, 'a new step was never measured');
  assert.deepEqual(clock.compare(ids, 2, undefined, 1070), { elapsed: 70 });
});
