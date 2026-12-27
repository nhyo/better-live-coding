import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { buildCheckpoints } from '../src/checkpoints/checkpoints';
import { estimateSteps } from '../src/engine/estimate';
import { SPEEDS, playbackClock } from '../src/engine/host';
import { DEFAULT_PACING, PacingSettings } from '../src/engine/pacing';
import { loadProject } from '../src/presentation/project';
import { formatDuration } from '../src/presentation/preview';
import { PresentationSession } from '../src/presentation/session';
import { MemoryHost, VirtualClock } from '../src/testing/hosts';
import { ROOT, presentation } from './helpers';

async function compare(demo: Parameters<typeof estimateSteps>[0], checkpoints: Parameters<typeof estimateSteps>[1], settings: PacingSettings): Promise<void> {
  const clock = new VirtualClock();
  const files = Object.fromEntries(Object.entries(checkpoints.states[0]).filter((entry): entry is [string, string] => entry[1] !== null));
  const session = new PresentationSession({ presentation: demo, checkpoints, host: new MemoryHost(files, clock), clock, settings });
  const measured: number[] = [];
  for (let index = 0; index < checkpoints.steps.length; index += 1) {
    const start = clock.now;
    assert.equal((await session.next()).status, 'completed');
    measured.push(clock.now - start);
  }
  assert.deepEqual(estimateSteps(demo, checkpoints, settings), measured);
}

test('the estimate equals the time the runner takes', async () => {
  const { project } = await loadProject(path.join(ROOT, 'examples', 'basic-typescript'));
  for (const settings of [DEFAULT_PACING, { ...DEFAULT_PACING, humanMode: false }, { ...DEFAULT_PACING, editorEffects: false, linePauseMs: 33.4 }]) {
    await compare(project!.presentation, project!.checkpoints!, settings);
  }
});

test('the estimate covers every kind of operation', async () => {
  const demo = presentation([
    {
      id: 'c',
      title: 'C',
      steps: [
        {
          id: 'one',
          title: 'One',
          operations: [
            { type: 'openFile', file: 'a.ts' },
            { type: 'moveCursor', file: 'a.ts', anchor: { text: 'one' } },
            { type: 'selectRange', file: 'a.ts', anchor: { text: 'one' } },
            { type: 'replace', file: 'a.ts', anchor: { text: 'one' }, text: 'foo.bar(1);\n\n', effects: { suggestAfter: ['fo'], parameterHintsAfter: ['1'] } },
            { type: 'delete', file: 'a.ts', anchor: { text: 'foo' }, pace: 'slow' }
          ]
        },
        {
          id: 'two',
          title: 'Two',
          operations: [
            { type: 'createFile', file: 'b.ts', text: 'x.y(z)', effects: { auto: false } },
            { type: 'replaceFile', file: 'a.ts', text: 'all', transient: true },
            { type: 'deleteFile', file: 'b.ts' },
            { type: 'insertAfter', file: 'a.ts', anchor: { text: 'all' }, text: '!' }
          ]
        }
      ]
    }
  ]);
  await compare(demo, buildCheckpoints(demo, { 'a.ts': 'one\n' }, {}), DEFAULT_PACING);
});

test('playback follows the speed at once and makes up for slow timers, but not for interruptions', async () => {
  let now = 1000;
  let speed = 1;
  const clock = playbackClock(() => speed, { sleep: async (milliseconds) => void (now += Math.ceil(milliseconds / 16) * 16) }, () => now);
  const play = async (count: number) => {
    const start = now;
    for (let index = 0; index < count; index += 1) {
      now += 3;
      await clock.sleep(20);
    }
    return now - start;
  };
  const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) <= 40, `${actual} instead of ${expected}`);
  near(await play(500), 10_000);
  speed = 2;
  near(await play(500), 5_000);
  speed = 0.5;
  near(await play(500), 20_000);
  now += 5000;
  near(await play(10), 400);
});

test('speeds and durations', () => {
  assert.ok(SPEEDS.includes(1));
  assert.deepEqual(SPEEDS, [...SPEEDS].sort((a, b) => a - b));
  assert.deepEqual([0, 59_400, 59_600, 125_000].map(formatDuration), ['1 s', '59 s', '1 min 0 s', '2 min 5 s']);
});
