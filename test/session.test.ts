import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOM, normalizeEol } from '../src/utilities/text';
import { PresentationSession } from '../src/presentation/session';
import { MemoryHost, VirtualClock } from '../src/testing/hosts';
import { resolvePacing } from '../src/engine/pacing';
import { PAGE_START, SERVER_START, MemoryStore, makeSession, nonLinearPresentation, presentation } from './helpers';

const startFiles = () => ({ 'page.html': PAGE_START, 'server.ts': SERVER_START });

test('each Enter runs exactly one semantic step and verifies its checkpoint', async () => {
  const { session, host, checkpoints } = makeSession(nonLinearPresentation(), startFiles());
  for (let index = 0; index < checkpoints.steps.length; index += 1) {
    const result = await session.next();
    assert.equal(result.status, 'completed');
    assert.equal(session.machine.completedSteps, index + 1);
    for (const file of checkpoints.files) assert.equal(host.diskText(file), checkpoints.states[index + 1][file]);
  }
  assert.deepEqual(await session.next(), { status: 'finished' });
});

test('a second Enter during a running step is ignored', async () => {
  const { session } = makeSession(nonLinearPresentation(), startFiles());
  const first = session.next();
  const second = await session.next();
  assert.deepEqual(second, { status: 'ignored', reason: 'running' });
  assert.equal((await first).status, 'completed');
  assert.equal(session.machine.completedSteps, 1);
});

test('the next file opens only after Enter, never in advance', async () => {
  const { session, host } = makeSession(nonLinearPresentation(), startFiles());
  for (let index = 0; index < 4; index += 1) {
    await session.next();
    const lastEvent = host.events.filter((event) => event.type !== 'status').at(-1);
    assert.notEqual(lastEvent?.type, 'open');
  }
  // Step 4 ("backend") switched to server.ts; page.html is not reopened until the next Enter.
  assert.equal(host.activeFile(), 'server.ts');
  const before = host.events.length;
  await session.next();
  const opens = host.events.slice(before).filter((event) => event.type === 'open').map((event) => event.file);
  assert.deepEqual(opens, ['page.html']);
});

test('pause stops typing; resume continues at the exact position', async () => {
  const clock = new VirtualClock();
  const { session, host, checkpoints } = makeSession(nonLinearPresentation(), startFiles(), { clock });
  let inserts = 0;
  let pausedInserts = 0;
  let pauseSleeps = 0;
  let snapshot = '';
  host.beforeInsert = () => {
    if (session.machine.paused) pausedInserts += 1;
    inserts += 1;
    if (inserts === 10) {
      session.togglePause();
    }
  };
  clock.onSleep = () => {
    if (!session.machine.paused) return;
    pauseSleeps += 1;
    if (pauseSleeps === 1) snapshot = host.documents.get('page.html')!.raw;
    if (pauseSleeps === 40) {
      // Nothing changed while paused.
      assert.equal(host.documents.get('page.html')!.raw, snapshot);
      session.togglePause();
    }
  };
  const result = await session.next();
  assert.equal(result.status, 'completed');
  assert.equal(pausedInserts, 0);
  assert.ok(pauseSleeps >= 40);
  assert.equal(host.diskText('page.html'), checkpoints.states[1]['page.html']);
  assert.ok(host.statuses.some((status) => status.startsWith('Paused')));
});

test('skip applies the deterministic end checkpoint of the step', async () => {
  const { session, host, checkpoints } = makeSession(nonLinearPresentation(), startFiles());
  await session.next();
  await session.next();
  await session.next();
  let inserts = 0;
  host.beforeInsert = () => {
    inserts += 1;
    if (inserts === 3) session.skip();
  };
  const result = await session.next();
  assert.equal(result.status, 'skipped');
  assert.equal(session.machine.completedSteps, 4);
  for (const file of checkpoints.files) assert.equal(normalizeEol((await host.readFile(file))!), checkpoints.states[4][file]);
});

test('restart rolls back to the step start and runs the step again', async () => {
  const { session, host, checkpoints } = makeSession(nonLinearPresentation(), startFiles());
  await session.next();
  let inserts = 0;
  let restart: ReturnType<typeof session.restartStep> | undefined;
  host.beforeInsert = () => {
    inserts += 1;
    if (inserts === 6) restart = session.restartStep();
  };
  const interrupted = await session.next();
  assert.equal(interrupted.status, 'aborted');
  assert.ok(restart);
  assert.equal((await restart).status, 'completed');
  host.beforeInsert = undefined;
  assert.equal(session.machine.completedSteps, 2);
  assert.equal(host.diskText('page.html'), checkpoints.states[2]['page.html']);
});

test('restore writes only declared files and never touches others', async () => {
  const files = { ...startFiles(), '.env.local': 'SECRET_TOKEN=abc', 'notes.md': '# untouched' };
  const { session, host, checkpoints } = makeSession(nonLinearPresentation(), files);
  assert.deepEqual(checkpoints.files, ['page.html', 'server.ts']);
  for (let index = 0; index < 5; index += 1) await session.next();
  const changed = await session.restore(0);
  assert.deepEqual(changed.sort(), ['page.html', 'server.ts']);
  assert.equal(host.disk.get('.env.local'), 'SECRET_TOKEN=abc');
  assert.equal(host.disk.get('notes.md'), '# untouched');
  assert.ok(!host.events.some((event) => event.file === '.env.local' || event.file === 'notes.md'));
  assert.equal(session.machine.completedSteps, 0);
  assert.deepEqual(await session.filesChangedBy(0), []);
});

/** The presenter changes an open or closed file; returns the new text. */
function replaceText(host: MemoryHost, file: string, change: (text: string) => string): string {
  const document = host.documents.get(file);
  const text = change(document?.raw ?? host.disk.get(file)!);
  if (document) document.raw = text;
  else host.disk.set(file, text);
  return text;
}

test('edits made between steps are kept by every following step', async () => {
  const { session, host, checkpoints } = makeSession(nonLinearPresentation(), startFiles());
  await session.next();
  const retries = (text: string) => text.replace("let error = '';", "let error = '';\n  let retries = 3;");
  replaceText(host, 'page.html', retries);
  host.externalEdit('server.ts', '// typed by hand\n');
  while (session.nextStep) assert.equal((await session.next()).status, 'completed');
  assert.equal(host.diskText('page.html'), retries(checkpoints.states[5]['page.html']!));
  assert.equal(host.diskText('server.ts'), '// typed by hand\n' + checkpoints.states[5]['server.ts']);
  assert.deepEqual(session.improvised, ['page.html', 'server.ts']);
  await session.restore(5);
  assert.deepEqual(session.improvised, []);
});

test('an overlapping edit changes nothing until the presenter decides', async () => {
  const run = async (resolution: 'mine' | 'script') => {
    const { session, host, checkpoints } = makeSession(nonLinearPresentation(), startFiles());
    await session.next();
    const edited = replaceText(host, 'page.html', (text) => text.replace('  <!-- ui -->', '  <my-button />'));
    const result = await session.next();
    assert.ok(result.status === 'conflict');
    assert.deepEqual(result.conflicts.map((item) => item.file), ['page.html']);
    assert.match(result.conflicts[0].mine!, /my-button/);
    assert.match(result.conflicts[0].script!, /upload\(\)/);
    assert.equal(host.documents.get('page.html')?.raw ?? host.disk.get('page.html'), edited);
    assert.equal(session.running, false);
    assert.equal((await session.next(resolution)).status, 'completed');
    assert.equal(session.machine.completedSteps, 2);
    return { text: await host.readFile('page.html'), edited, scripted: checkpoints.states[2]['page.html'] };
  };
  const mine = await run('mine');
  assert.equal(mine.text, mine.edited);
  const script = await run('script');
  assert.equal(script.text, script.scripted);
});

test('restart, skip and an interrupted step keep earlier edits', async () => {
  const { session, host, checkpoints } = makeSession(nonLinearPresentation(), startFiles());
  await session.next();
  const note = (text: string) => text.replace('<main>', '<main class="mine">');
  replaceText(host, 'page.html', note);
  assert.equal((await session.next()).status, 'completed');
  assert.deepEqual(await session.unexpectedFiles(), []);
  assert.equal((await session.restartStep()).status, 'completed');
  assert.equal(host.diskText('page.html'), note(checkpoints.states[2]['page.html']!));

  let inserts = 0;
  host.beforeInsert = () => {
    inserts += 1;
    if (inserts === 3) session.skip();
  };
  assert.equal((await session.next()).status, 'skipped');
  assert.equal(host.diskText('page.html'), note(checkpoints.states[3]['page.html']!));

  await session.next();
  inserts = 0;
  let stopped: Promise<void> | undefined;
  host.beforeInsert = () => {
    inserts += 1;
    if (inserts === 3) stopped = session.interrupt('test');
  };
  assert.equal((await session.next()).status, 'aborted');
  await stopped;
  assert.equal(host.diskText('page.html'), note(checkpoints.states[4]['page.html']!));
});

test('undoing a failed step keeps the edits made before it', async () => {
  const { session, host } = makeSession(nonLinearPresentation(), startFiles());
  for (let index = 0; index < 3; index += 1) await session.next();
  const edited = '// by hand\n' + SERVER_START;
  host.externalEdit('server.ts', '// by hand\n');
  let inserts = 0;
  host.beforeInsert = () => {
    inserts += 1;
    if (inserts === 2) host.externalEdit('server.ts', 'x');
  };
  assert.equal((await session.next()).status, 'error');
  host.beforeInsert = undefined;
  await session.rollBack();
  assert.equal(host.diskText('server.ts'), edited);
  assert.equal((await session.next()).status, 'completed');
});

test('an edit that drifts during a step stops it instead of writing into the wrong place', async () => {
  const { session, host } = makeSession(nonLinearPresentation(), startFiles());
  for (let index = 0; index < 3; index += 1) await session.next();
  let inserts = 0;
  host.beforeInsert = (file) => {
    inserts += 1;
    // While the step types in server.ts, someone edits page.html... and server.ts drifts too.
    if (inserts === 2 && file === 'server.ts') host.externalEdit('server.ts', 'x');
  };
  const result = await session.next();
  assert.equal(result.status, 'error');
  assert.equal(session.machine.completedSteps, 3);
  await session.restore(3);
  host.beforeInsert = undefined;
  assert.equal((await session.next()).status, 'completed');
});

test('after a reload the current checkpoint is recognised from file contents', async () => {
  const store = new MemoryStore();
  const first = makeSession(nonLinearPresentation(), startFiles(), { store });
  await first.session.next();
  await first.session.next();
  // "Reload": a brand-new session over the same disk content.
  const disk = Object.fromEntries(first.host.disk);
  const second = makeSession(nonLinearPresentation(), startFiles(), { host: new MemoryHost(disk), store });
  const detected = await second.session.detectCheckpoint();
  assert.equal(detected.index, 2);
  assert.equal(detected.saved?.completedSteps, 2);
});

test('progress from before a correction of the starting files does not count', async () => {
  const store = new MemoryStore();
  const first = makeSession(nonLinearPresentation(), startFiles(), { store });
  await first.session.next();
  const files = { ...startFiles(), 'server.ts': `// new\n${SERVER_START}` };
  const host = () => new MemoryHost(Object.fromEntries(first.host.disk));
  assert.equal((await makeSession(nonLinearPresentation(), files, { host: host(), store }).session.detectCheckpoint()).saved, undefined);
  // Older versions did not save this.
  delete store.value!.startHash;
  assert.equal((await makeSession(nonLinearPresentation(), startFiles(), { host: host(), store }).session.detectCheckpoint()).saved?.completedSteps, 1);
});

test('a crash mid-step leaves no matching checkpoint; the saved session says where to restore', async () => {
  const store = new MemoryStore();
  const { session, host } = makeSession(nonLinearPresentation(), startFiles(), { store });
  await session.next();
  let inserts = 0;
  let crashed: Record<string, string> = {};
  host.beforeInsert = () => {
    inserts += 1;
    if (inserts === 4) crashed = Object.fromEntries([...host.documents].map(([file, document]) => [file, document.raw]));
  };
  await session.next();
  const disk = { ...Object.fromEntries(host.disk), ...crashed };
  store.value = { ...store.value!, completedSteps: 1, running: true };
  const reloaded = makeSession(nonLinearPresentation(), startFiles(), { host: new MemoryHost(disk), store });
  const detected = await reloaded.session.detectCheckpoint();
  assert.equal(detected.index, -1);
  assert.equal(detected.saved?.running, true);
  await reloaded.session.restore(detected.saved!.completedSteps);
  assert.equal((await reloaded.session.detectCheckpoint()).index, 1);
});

test('saves never run formatters (save without formatting)', async () => {
  const { session, host } = makeSession(nonLinearPresentation(), startFiles());
  let formatterCalls = 0;
  host.formatOnSave = (text) => {
    formatterCalls += 1;
    return text.toUpperCase();
  };
  for (let index = 0; index < 5; index += 1) await session.next();
  const saves = host.events.filter((event) => event.type === 'save');
  assert.ok(saves.length >= 5);
  assert.ok(saves.every((event) => event.detail === 'withoutFormatting'));
  assert.equal(formatterCalls, 0);
});

test('IntelliSense and parameter hints are shown and closed before the step completes', async () => {
  const definition = presentation([
    {
      id: 'c',
      title: 'C',
      steps: [
        {
          id: 'endpoint',
          title: 'Endpoint',
          operations: [
            {
              type: 'replace',
              file: 'server.ts',
              anchor: { text: '// endpoint' },
              effects: { suggestAfter: ['Resp'], parameterHintsAfter: ['handleUpload('] },
              text: 'export const POST = async ({ request }) => {\n  const body = await request.json();\n  return Response.json(await handleUpload(body));\n};'
            }
          ]
        }
      ]
    }
  ]);
  const { session, host } = makeSession(definition, startFiles());
  await session.next();
  const types = host.events.map((event) => event.type);
  assert.ok(types.filter((type) => type === 'suggest').length >= 3, 'request. / Resp / Response.');
  assert.ok(types.includes('hints'));
  assert.equal(host.widgetsVisible, false);
  // Every trigger is followed by a hide before the next character.
  for (let index = 0; index < host.events.length; index += 1) {
    if (host.events[index].type !== 'suggest' && host.events[index].type !== 'hints') continue;
    const nextInsert = host.events.findIndex((event, position) => position > index && event.type === 'insert');
    const hide = host.events.findIndex((event, position) => position > index && event.type === 'hide');
    assert.ok(hide !== -1 && (nextInsert === -1 || hide < nextInsert));
  }
});

test('thinking status, selection before replace and cursor before insert', async () => {
  const definition = nonLinearPresentation();
  definition.chapters[0].steps[1].operations[0].thinking = 'Where does the button go?';
  const { session, host } = makeSession(definition, startFiles());
  await session.next();
  const before = host.events.length;
  await session.next();
  const events = host.events.slice(before);
  assert.ok(host.statuses.includes('Thinking · Where does the button go?'));
  const firstSelect = events.find((event) => event.type === 'select')!;
  assert.notDeepEqual(firstSelect.at, firstSelect.end, 'replace shows the selection first');
  const deleteIndex = events.findIndex((event) => event.type === 'delete');
  assert.ok(events.indexOf(firstSelect) < deleteIndex);
  // Cursor ends after the inserted text.
  const last = host.selection!;
  assert.deepEqual(last.anchor, last.active);
  assert.equal(last.anchor.line, 6);
});

test('LF and CRLF documents keep their line endings through animation and restore', async () => {
  const crlf = { 'page.html': PAGE_START.replace(/\n/g, '\r\n'), 'server.ts': SERVER_START };
  const { session, host, checkpoints } = makeSession(nonLinearPresentation(), crlf);
  for (let index = 0; index < 5; index += 1) assert.equal((await session.next()).status, 'completed');
  const page = host.disk.get('page.html')!;
  assert.ok(page.includes('\r\n'));
  assert.ok(!/[^\r]\n/.test(page), 'no bare LF in the CRLF document');
  assert.ok(!host.disk.get('server.ts')!.includes('\r'), 'LF document stays LF');
  await session.restore(2);
  const restored = host.disk.get('page.html')!;
  assert.ok(!/[^\r]\n/.test(restored));
  assert.equal(normalizeEol(restored), checkpoints.states[2]['page.html']);
});

test('createFile uses the configured EOL; deleteFile removes only the declared file', async () => {
  const definition = presentation(
    [
      {
        id: 'c',
        title: 'C',
        steps: [
          { id: 'create', title: 'Create', operations: [{ type: 'createFile', file: 'src/new.ts', text: 'export const a = 1;\nexport const b = 2;\n' }] },
          { id: 'remove', title: 'Remove', operations: [{ type: 'deleteFile', file: 'server.ts' }] }
        ]
      }
    ],
    { workspace: { newFileEol: 'crlf' } }
  );
  const { session, host } = makeSession(definition, { ...startFiles(), 'keep.ts': 'keep' });
  assert.equal((await session.next()).status, 'completed');
  assert.equal(host.disk.get('src/new.ts'), 'export const a = 1;\r\nexport const b = 2;\r\n');
  assert.equal((await session.next()).status, 'completed');
  assert.equal(host.disk.has('server.ts'), false);
  assert.equal(host.disk.get('keep.ts'), 'keep');
  await session.restore(0);
  assert.equal(host.disk.has('src/new.ts'), false);
  assert.equal(host.disk.get('server.ts'), SERVER_START);
});

test('exit during a step rolls back to its start checkpoint and stops typing', async () => {
  const { session, host, checkpoints } = makeSession(nonLinearPresentation(), startFiles());
  let inserts = 0;
  let afterExit = 0;
  let exited = false;
  host.beforeInsert = () => {
    if (exited) afterExit += 1;
    inserts += 1;
    if (inserts === 5) {
      exited = true;
      void session.exit();
    }
  };
  const result = await session.next();
  assert.equal(result.status, 'aborted');
  assert.equal(afterExit, 0);
  assert.equal(host.diskText('page.html'), checkpoints.states[0]['page.html']);
});

test('fixed-speed mode (Human Mode off) still produces identical results', async () => {
  const settings = resolvePacing({ humanMode: false, fixedTypingDelayMs: 1 });
  const clock = new VirtualClock();
  const { session, host, checkpoints } = makeSession(nonLinearPresentation(), startFiles(), { settings, clock });
  for (let index = 0; index < 5; index += 1) await session.next();
  assert.equal(host.diskText('page.html'), checkpoints.states[5]['page.html']);
  assert.ok(clock.now < 20000);
});

test('PresentationSession refuses checkpoints outside the range', async () => {
  const { session } = makeSession(nonLinearPresentation(), startFiles());
  await assert.rejects(() => session.restore(99), RangeError);
  assert.ok(session instanceof PresentationSession);
});

test('files with a byte order mark can be presented and keep it', async () => {
  const files = { 'page.html': BOM + PAGE_START, 'server.ts': BOM + SERVER_START };
  const { session, host, checkpoints } = makeSession(nonLinearPresentation(), files);
  for (let index = 0; index < checkpoints.steps.length; index += 1) assert.equal((await session.next()).status, 'completed');
  for (const file of checkpoints.files) assert.equal(host.disk.get(file), BOM + checkpoints.states.at(-1)![file]);
  await session.restore(0);
  assert.equal(host.disk.get('page.html'), files['page.html']);

  // Written without ever being opened in an editor.
  const unopened = makeSession(nonLinearPresentation(), files);
  await unopened.session.restore(4);
  assert.equal(unopened.host.disk.get('server.ts'), BOM + unopened.checkpoints.states[4]['server.ts']);
});

test('a file or storage failure before typing reports an error and leaves the session usable', async () => {
  const { session, host, store } = makeSession(nonLinearPresentation(), startFiles());
  const readFile = host.readFile.bind(host);
  host.readFile = async () => {
    throw new Error('EBUSY');
  };
  const failed = await session.next();
  assert.ok(failed.status === 'error' && failed.message === 'EBUSY');
  assert.equal(session.running, false);
  host.readFile = readFile;

  const save = store.save.bind(store);
  store.save = async () => {
    throw new Error('storage unavailable');
  };
  assert.equal((await session.next()).status, 'error');
  assert.equal(session.running, false);
  store.save = save;

  await session.restore(0);
  assert.equal((await session.next()).status, 'completed');
});

test('restart while idle replays the step that was just played', async () => {
  const { session, checkpoints } = makeSession(nonLinearPresentation(), startFiles());
  await session.next();
  await session.next();
  for (let repeat = 0; repeat < 2; repeat += 1) {
    const result = await session.restartStep();
    assert.ok(result.status === 'completed' && result.step.step.id === checkpoints.steps[1].step.id);
    assert.equal(session.machine.completedSteps, 2);
  }
  // After a restore nothing has been played yet: the upcoming step is the current one.
  await session.restore(3);
  const upcoming = await session.restartStep();
  assert.ok(upcoming.status === 'completed' && upcoming.step.step.id === checkpoints.steps[3].step.id);
});

test('edits that a restart would discard are reported first', async () => {
  const { session, host } = makeSession(nonLinearPresentation(), startFiles());
  await session.next();
  assert.deepEqual(await session.unexpectedFiles(), []);
  host.externalEdit('page.html', 'user edit');
  assert.deepEqual(await session.unexpectedFiles(), ['page.html']);
});
