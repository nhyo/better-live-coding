import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFile, checkFiles, describeSpot } from '../src/presentation/practice';
import { PRACTICE_COMMANDS, PreviewState, renderPreviewHtml } from '../src/presentation/preview';
import { PAGE_START, SERVER_START, makeSession, nonLinearPresentation } from './helpers';

const right = (file: string, actual: string, solution: string) => assert.equal(checkFile(file, actual, solution), undefined, `${file}: ${actual}`);
const wrong = (file: string, actual: string, solution: string) => assert.ok(checkFile(file, actual, solution), `${file}: ${actual}`);

test('layout does not matter where the language ignores it', () => {
  const solution = "function add(a, b) {\n  return a + b;\n}\n\nlog('done');\n";
  right('a.ts', 'function add(a,b){\n\n\treturn a+b;  \n}\nlog("done");', solution);
  wrong('a.ts', 'function add(a, b) {\n  return a - b;\n}\nlog("done");', solution);
  wrong('a.ts', 'function add(a, b) { return a + b; }\nlog("done");', solution);
  wrong('a.ts', 'returna;', 'return a;');
  right('a.css', '.a .b{\n    color: red;\n}', '.a .b{\n  color: red;\n}');
  wrong('a.css', '.a.b{', '.a .b{');
  wrong('run.sh', 'a = 1', 'a=1');
  wrong('main.go', "x := 'a'", 'x := "a"');
});

test('nesting matters in languages that use indentation', () => {
  const solution = 'def f(x):\n    if x:\n        return 1\n    return 2\n';
  right('a.py', 'def f(x):\n  if x:\n    return 1\n\n  return 2', solution);
  right('a.py', 'def f(x):\n\tif x:\n\t\treturn 1\n\treturn 2', solution);
  wrong('a.py', 'def f(x):\n    if x:\n        return 1\n        return 2\n', solution);
  wrong('a.yml', 'a:\nb: 1', 'a:\n  b: 1');
  right('a.ts', 'if (x) {\ny();\n}', 'if (x) {\n  y();\n}');
});

test('files to create and delete, and where edits belong', () => {
  assert.deepEqual(checkFiles(['new', 'old', 'same'], { new: null, old: 'x', same: 'y' }, { new: 'n\n\nm\n', old: null, same: 'y' }), [
    { file: 'new', kind: 'create', spots: [{ kind: 'add', from: 0, to: 0, solution: ['n', '', 'm'] }] },
    { file: 'old', kind: 'delete', spots: [] }
  ]);
  const check = checkFile('a.ts', 'one();\n\nwrong();\n\nextra();\nlast();\n', 'zero();\none();\nright();\n  more();\nlast();\nend();\n');
  assert.deepEqual(check?.spots, [
    { kind: 'add', from: 0, to: 0, solution: ['zero();'] },
    { kind: 'change', from: 3, to: 5, solution: ['right();', '  more();'] },
    { kind: 'add', from: 6, to: 6, solution: ['end();'] }
  ]);
  assert.deepEqual(check?.spots.map(describeSpot), ['Add 1 line(s) at the top', 'Change line 3–5', 'Add 1 line(s) after line 6']);
  assert.deepEqual(checkFile('a.ts', '\n', 'x\n')?.spots, [{ kind: 'add', from: 0, to: 0, solution: ['x'] }]);
  assert.deepEqual(checkFile('a.ts', 'x\n', '')?.spots, [{ kind: 'remove', from: 1, to: 1, solution: [] }]);
});

test('following every hint always solves the step', () => {
  let seed = 11;
  const random = (limit: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return Math.floor((seed / 0x7fffffff) * limit) % limit;
  };
  const text = () => Array.from({ length: random(9) }, () => ['', 'a();', 'b = 1;', "c('x');", '}', '  d();'][random(6)]).join('\n');
  for (let round = 0; round < 3000; round += 1) {
    const mine = text();
    const solution = text();
    const lines = mine.split('\n');
    // From the bottom, so that earlier line numbers stay valid.
    for (const spot of [...(checkFile('a.ts', mine, solution)?.spots ?? [])].reverse()) {
      if (spot.kind === 'add') lines.splice(spot.from, 0, ...spot.solution);
      else lines.splice(spot.from - 1, spot.to - spot.from + 1, ...spot.solution);
    }
    assert.equal(checkFile('a.ts', lines.join('\n'), solution), undefined, JSON.stringify({ mine, solution, lines }));
  }
});

test('advancing marks a step as written by the learner', async () => {
  const { session, host } = makeSession(nonLinearPresentation(), { 'page.html': PAGE_START, 'server.ts': SERVER_START });
  await session.advance();
  assert.equal(session.machine.completedSteps, 1);
  assert.deepEqual(session.improvised, []);
  while (session.nextStep) await session.advance();
  await session.advance();
  assert.equal(session.machine.completedSteps, session.steps.length);
  assert.equal(host.diskText('page.html'), PAGE_START, 'no file was written');
});

test('the panel reveals the code only with the second hint and links only allowed commands', () => {
  const { session } = makeSession(nonLinearPresentation(), { 'page.html': PAGE_START, 'server.ts': SERVER_START });
  const html = (hint: number) =>
    renderPreviewHtml(
      {
        presentation: nonLinearPresentation(), steps: session.steps, completedSteps: 0, active: true, running: false, paused: false, checkpointLabel: '',
        practice: { hint, files: [{ file: 'page.html', kind: 'edit', spots: [{ kind: 'add', from: 1, to: 1, solution: ['<secret>'] }] }] }
      } satisfies PreviewState,
      'n',
      'csp'
    );
  assert.ok(!html(0).includes('after line 1') && !html(0).includes('secret'));
  assert.ok(html(1).includes('after line 1') && !html(1).includes('secret'));
  assert.ok(html(2).includes('&lt;secret&gt;') && !html(2).includes('<secret>'));
  for (const [, command] of html(1).matchAll(/href="command:([^"]+)"/g)) assert.ok(PRACTICE_COMMANDS.includes(command), command);
});
