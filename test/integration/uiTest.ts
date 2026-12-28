/**
 * Answers the dialogs, lists and messages of the extension in a real VS Code window and
 * checks the files they lead to.
 *
 *   VSCODE_EXECUTABLE=/path/to/code node out/test/integration/uiTest.js
 *
 * A screenshot of a failure is written to `BLC_SCREENSHOT`, if that is set.
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { downloadAndUnzipVSCode } from '@vscode/test-electron';
import { Window, pause, until } from './driver';

const START = 'const first = 1;\n\nconsole.log(first);\n';
const STEPS = [
  { id: 'value', title: 'Add a value', operations: [{ type: 'insertAfter', file: 'app.ts', anchor: { text: 'const first = 1;\n' }, text: 'const second = 2;\n' }] },
  { id: 'helper', title: 'Create a helper', operations: [{ type: 'createFile', file: 'helper.ts', text: 'export const help = () => 1;\n\nexport const more = () => 2;\n' }] },
  { id: 'change', title: 'Change the value', operations: [{ type: 'replace', file: 'app.ts', anchor: { text: 'second = 2;' }, text: 'second = 20;' }] },
  { id: 'print', title: 'Print both', operations: [{ type: 'replace', file: 'app.ts', anchor: { text: 'log(first)' }, text: 'log(first, second)' }] }
];

async function main(): Promise<void> {
  const extension = path.resolve(__dirname, '..', '..', '..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'blc-integration-'));
  const root = path.join(temp, 'demo');
  const own = path.join(root, '.better-live-coding');
  fs.mkdirSync(path.join(own, 'checkpoints'), { recursive: true });
  const app = path.join(root, 'app.ts');
  const config = path.join(own, 'presentation.json');
  fs.writeFileSync(app, START);
  fs.writeFileSync(config, `${JSON.stringify({ version: 1, title: 'Demo', workspace: { workingDirectory: '.' }, chapters: [{ id: 'all', title: 'All', steps: STEPS }] }, null, 2)}\n`);
  fs.writeFileSync(path.join(own, 'checkpoints', 'initial.json'), JSON.stringify({ version: 1, files: { 'app.ts': { eol: 'lf', text: START }, 'helper.ts': null } }));
  const userData = path.join(temp, 'user-data');
  fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
  const delays = (typing: number) => Object.fromEntries(['fixedTypingDelayMs', 'thinkingPauseMs', 'fileSwitchPauseMs', 'suggestionVisibleMs'].map((name) => [`betterLiveCoding.${name}`, name === 'fixedTypingDelayMs' ? typing : 0]));
  const configure = (typing: number) =>
    fs.writeFileSync(
      path.join(userData, 'User', 'settings.json'),
      JSON.stringify({
        // Drawn by the window itself instead of the operating system.
        'window.dialogStyle': 'custom',
        'files.simpleDialog.enable': true,
        'chat.disableAIFeatures': true,
        'workbench.secondarySideBar.defaultVisibility': 'hidden',
        'workbench.startupEditor': 'none',
        'security.workspace.trust.enabled': false,
        'editor.autoClosingBrackets': 'never',
        'editor.autoClosingQuotes': 'never',
        'editor.autoIndent': 'none',
        'files.eol': '\n',
        'betterLiveCoding.humanMode': false,
        'betterLiveCoding.editorEffects': false,
        ...delays(typing)
      })
    );
  configure(0);
  const executable = process.env.VSCODE_EXECUTABLE || (await downloadAndUnzipVSCode(process.env.VSCODE_VERSION));
  const args = [root, `--extensionDevelopmentPath=${process.env.BLC_EXTENSION_PATH || extension}`, '--extensions-dir', path.join(temp, 'extensions'), '--disable-extension', 'vscode.git', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes'];
  const window = await Window.open(executable, args, userData);
  let failed = false;
  try {
    await run(window, { root, app, config, slow: (on) => configure(on ? 200 : 0) });
  } catch (error) {
    failed = true;
    console.error(error);
    for (const part of ['.monaco-dialog-box', '.quick-input-widget', '.notifications-toasts', '.statusbar']) {
      console.error(`${part}: ${JSON.stringify(await window.text(part).catch(() => 'unknown'))}`);
    }
    if (process.env.BLC_SCREENSHOT) await window.screenshot(process.env.BLC_SCREENSHOT).catch(() => undefined);
  }
  await window.close();
  try {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  } catch {
    console.warn(`Could not remove ${temp} (still locked by VS Code); remove it manually.`);
  }
  process.exit(failed ? 1 : 0);
}

async function run(window: Window, { root, app, config, slow }: { root: string; app: string; config: string; slow(on: boolean): void }): Promise<void> {
  const log = (message: string) => console.log(`  [ui] ✓ ${message}`);
  const read = (file: string) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const titles = () => (JSON.parse(read(config)).chapters as { steps: { title: string }[] }[]).flatMap((chapter) => chapter.steps.map((step) => step.title));
  const changed = (before: string) => until(() => (read(config) !== before ? true : undefined), 'the presentation is saved');
  const original = read(config);
  const recording = path.join(root, '.better-live-coding', 'recording.json');
  const editStep = async (step: string, entry: string) => {
    await window.command('Better Live Coding: Edit Steps');
    await window.see('.quick-input-titlebar', 'Edit Steps');
    await window.pick(step);
    await window.see('.quick-input-titlebar', step);
    await window.pick(entry);
  };
  /** The list of steps opens again after every edit. */
  const closeSteps = async () => {
    await window.see('.quick-input-titlebar', 'Edit Steps');
    await until(async () => {
      await window.press('Escape');
      return window.gone('.quick-input-widget', 1000).then(() => true);
    }, 'the list of steps closes');
  };
  const undo = async () => {
    await window.command('Better Live Coding: Edit Steps');
    await window.pick('Undo the last edit');
    await until(() => (read(config) === original ? true : undefined), 'the edit is undone');
    await closeSteps();
  };

  await window.command('Welcome: Open Walkthrough...');
  await window.pick('Get Started with Better Live Coding');
  await window.see('.gettingStartedContainer', 'Record your code once');
  await window.press('w', true);
  await window.gone('.gettingStartedContainer');
  log('the walkthrough opens');

  // Switching the files can overwrite work, so nothing may happen before the answer.
  const own = `${START}// my own work\n`;
  fs.writeFileSync(app, own);
  await editStep('1. Add a value', 'Record new steps after this one');
  const warning = await window.dialog('Switch your files');
  assert.match(warning, /not part of the presentation/);
  assert.match(warning, /app\.ts/);
  await window.cancelDialog();
  assert.equal(read(app), own);
  assert.ok(!fs.existsSync(recording));
  log('files with other code are not switched without a yes');

  await editStep('1. Add a value', 'Record new steps after this one');
  await window.dialog('Switch your files');
  await window.choose('Switch Files');
  await until(() => (fs.existsSync(recording) ? true : undefined), 'the recording starts');
  const first = START.replace('1;\n', '1;\nconst second = 2;\n');
  assert.equal(read(app), first);
  const recordFive = async () => {
    fs.writeFileSync(app, first.replace('second = 2;', 'second = 5;'));
    await window.command('Better Live Coding: Record Step');
    await window.answer('What did you just add?', 'Use five');
    await until(() => (JSON.parse(read(recording)).steps.length === 1 ? true : undefined), 'the step is recorded');
    await window.command('Better Live Coding: Finish Recording');
  };
  await recordFive();
  const conflict = await window.dialog('Step 3 changes the same place as your new steps');
  assert.match(conflict, /Your new steps:\s+const second = 5;/);
  assert.match(conflict, /This step so far:\s+const second = 20;/);
  await window.cancelDialog();
  assert.ok(fs.existsSync(recording), 'Escape goes on recording');
  assert.equal(read(config), original);
  await window.command('Better Live Coding: Finish Recording');
  await window.dialog('Step 3 changes');
  await window.choose('Keep the Later Step');
  await changed(original);
  assert.deepEqual(titles(), ['Add a value', 'Use five', 'Create a helper', 'Change the value', 'Print both']);
  await until(() => (fs.existsSync(recording) ? undefined : true), 'the recording ends');
  await window.clickNotification('Continue from Here');
  await window.see('.statusbar', 'Step 3/5');
  await window.command('Better Live Coding: Exit Presentation Mode');
  log('new steps were recorded, a conflict was decided and the presentation continued');
  await undo();

  await editStep('1. Add a value', 'Record new steps after this one');
  await window.dialog('Switch your files');
  await window.choose('Switch Files');
  await until(() => (fs.existsSync(recording) ? true : undefined), 'the recording starts');
  await recordFive();
  await window.dialog('Step 3 changes');
  await window.choose('Keep My New Code');
  await changed(original);
  assert.match(read(config), /second = 5/);
  assert.doesNotMatch(read(config), /second = 20/);
  await until(() => (fs.existsSync(recording) ? undefined : true), 'the recording ends');
  log('the newly recorded code was kept instead of the later step');
  await undo();

  await editStep('1. Add a value', 'Remove the step');
  assert.match(await window.dialog('Step 3 changes code that the removed step wrote'), /This step so far:\s+const second = 20;/);
  await window.cancelDialog();
  assert.equal(read(config), original);
  await closeSteps();
  await editStep('1. Add a value', 'Remove the step');
  await window.dialog('Step 3 changes');
  await window.choose('Leave the Code Out');
  await changed(original);
  assert.deepEqual(titles(), ['Create a helper', 'Print both']);
  await window.see('.notifications-toasts', 'had nothing left to do and were removed too: Change the value');
  await closeSteps();
  await undo();
  await editStep('1. Add a value', 'Remove the step');
  await window.dialog('Step 3 changes');
  await window.choose('Keep the Later Step');
  await changed(original);
  assert.ok(!titles().includes('Add a value'));
  assert.match(read(config), /const second = 20;/);
  await closeSteps();
  log('a step was removed after deciding about the code that a later step changes');
  await undo();

  const shown = async (text: string) => window.see('.editor.modified .view-lines', text);
  const rewrite = async (from: string, to: string) => {
    await shown(from);
    const text = (await window.text('.editor.modified .view-line')).replace(/\n+$/, '');
    await window.click('.editor.modified .view-line', from);
    await window.press('a', true);
    await window.write(text.replace(from, to));
    await shown(to);
    await window.press('s', true);
  };
  const closeEditors = async () => window.command('View: Close All Editors');
  await editStep('1. Add a value', 'Correct the code');
  await rewrite('second = 2;', 'second = 7;');
  assert.match(await window.dialog('Step 3 changes the place you corrected'), /Your correction:\s+const second = 7;/);
  await window.cancelDialog();
  assert.equal(read(config), original, 'Escape saves nothing');
  await window.click('.editor.modified .view-line', 'second = 7;');
  await window.press('s', true);
  await window.dialog('Step 3 changes');
  await window.choose('Keep My Correction');
  await changed(original);
  assert.doesNotMatch(read(config), /second = 20/);
  await undo();
  await shown('second = 2;');
  await rewrite('second = 2;', 'second = 7;');
  await window.dialog('Step 3 changes');
  await window.choose('Keep the Later Step');
  await changed(original);
  assert.match(read(config), /second = 7/);
  assert.match(read(config), /second = 20/);
  log('a correction was saved after deciding about a later step');
  await undo();
  await shown('second = 2;');
  await rewrite('second', 'other');
  await changed(original);
  const half = read(config);
  await window.see('.notifications-toasts', 'later steps still write a name you removed');
  await window.clickNotification('Rename to "other" There Too');
  await changed(half);
  assert.match(read(config), /log\(first, other\)|, other/);
  assert.doesNotMatch(read(config), /second/);
  log('a name was changed in later steps with the button of the message');
  await undo();
  await closeEditors();

  await editStep('2. Create a helper', 'Split the step');
  await window.pick('help = () => 1');
  await window.click('.quick-input-widget .monaco-button', 'OK');
  await window.answer('Title of the new step', 'More help');
  await changed(original);
  assert.deepEqual(titles(), ['Add a value', 'Create a helper', 'More help', 'Change the value', 'Print both']);
  await closeSteps();
  log('a step was split by checking its parts');
  await undo();

  await window.command('Better Live Coding: Export Handout');
  await window.see('.quick-input-widget', 'Export Handout');
  await window.click('.quick-input-widget .monaco-button', 'OK');
  assert.match(await until(() => (fs.existsSync(path.join(root, 'handout.md')) ? read(path.join(root, 'handout.md')) : undefined), 'the handout is saved'), /Print both/);
  await window.see('.tab', 'Preview handout.md');
  log('a handout was saved where the dialog suggested');
  await closeEditors();

  const helper = path.join(root, 'helper.ts');
  const steps = (count: number) => window.see('.statusbar', `Step ${count}/4`);
  const reset = () => {
    fs.writeFileSync(app, START);
    fs.rmSync(helper, { force: true });
  };
  const next = () => window.command('Better Live Coding: Run Next Step');

  await editStep('1. Add a value', 'Write speaker notes');
  await window.answer('What do you want to say', 'Mention the types / then run it');
  await changed(original);
  assert.match(read(config), /"notes": "Mention the types\\nthen run it"/);
  await closeSteps();
  reset();
  await window.command('Better Live Coding: Start Presentation Mode');
  await steps(1);
  await window.command('Better Live Coding: Open Presenter View');
  assert.match(await window.seeInPanel('then run it'), /Next step \(Enter\)\s+Add a value\s+Mention the types\s+then run it/);
  // The new window can take the focus a moment later.
  await until(async () => {
    await window.activate();
    await window.click('.monaco-editor .view-line', 'console.log');
    return (await window.text('.statusbar')).includes('Ln 3') ? true : undefined;
  }, 'the cursor is in the code');
  await window.press('Enter');
  await steps(2);
  await window.seeInPanel('Just started');
  assert.match(await window.seeInPanel('Just shown'), /Just shown\s+Add a value\s+Mention the types[^]*Next step \(Enter\)\s+Create a helper/);
  await window.command('Better Live Coding: Exit Presentation Mode');
  log('speaker notes were written and followed the presentation in a window of their own');
  await undo();
  reset();
  await window.command('Better Live Coding: Start Presentation Mode');
  await steps(1);
  await window.click('.monaco-editor .view-line', 'console.log');
  await window.press('Enter');
  await steps(2);
  await next();
  await steps(3);
  fs.writeFileSync(app, first.replace('second = 2;', 'second = 8;'));
  await window.see('.view-lines', 'export const help');
  await next();
  const overlap = await window.dialog('Your edits overlap the step "Change the value"');
  assert.match(overlap, /Your version:\s+const second = 8;/);
  await window.cancelDialog();
  await steps(3);
  assert.match(read(app), /second = 8;/);
  await next();
  await window.dialog('Your edits overlap');
  await window.choose('Use the Script');
  await until(() => (read(app).includes('second = 20;') ? true : undefined), 'the version of the script is typed');
  await steps(4);
  await window.command('Better Live Coding: Exit Presentation Mode');

  const at = (text: string) => until(() => (read(app) === text ? true : undefined), 'the file has the expected text');
  const helped = 'export const help = () => 1;\n\nexport const more = () => 2;\n';
  fs.writeFileSync(app, first);
  fs.writeFileSync(helper, helped);
  await window.command('Better Live Coding: Start Presentation Mode');
  await steps(3);
  const eight = first.replace('second = 2;', 'second = 8;');
  fs.writeFileSync(app, eight);
  await next();
  await window.dialog('Your edits overlap');
  await window.choose('Keep Mine');
  await steps(4);
  await at(eight);
  await next();
  await window.see('.statusbar', 'Complete');
  await at(eight.replace('log(first)', 'log(first, second)'));
  await window.command('Better Live Coding: Exit Presentation Mode');
  log('an edit between two steps was kept, or replaced by the script, as chosen');

  // Slow typing, so that the shortcuts reach a running step.
  reset();
  slow(true);
  await pause(2000); // VS Code notices the changed setting.
  await window.command('Better Live Coding: Start Presentation Mode');
  await steps(1);
  await window.click('.monaco-editor .view-line', 'console.log');
  await window.press('Enter');
  await window.see('.view-lines', 'const s');
  await window.press('.', true, true);
  await window.see('.statusbar', 'Playback speed 1.25×');
  await window.press(',', true, true);
  await window.see('.statusbar', 'Playback speed 1×');
  await window.press('p', true, true);
  await window.see('.statusbar', 'Paused');
  await pause(500);
  const paused = await window.text('.view-lines');
  assert.doesNotMatch(paused, /second = 2;/, 'the step is still being typed');
  await pause(1500);
  assert.equal(await window.text('.view-lines'), paused, 'nothing is typed during the pause');
  await window.press('p', true, true);
  await window.press('s', true, true);
  await steps(2);
  await at(first);
  await window.press('r', true, true);
  await steps(1);
  await window.see('.view-lines', 'const s');
  await window.press('s', true, true);
  await steps(2);
  await at(first);
  await window.press('q', true, true);
  await until(async () => ((await window.text('.statusbar')).includes('Stage') ? undefined : true), 'presentation mode ends');
  slow(false);
  log('the shortcuts change the speed, pause, finish and restart a step and end the presentation');

  reset();
  await window.command('Better Live Coding: Start Practice Mode');
  await window.see('.statusbar', '1/4');
  fs.writeFileSync(app, START.replace('1;\n', '1;\nconst wrong = 0;\n'));
  await window.command('Better Live Coding: Practice: Write This Step for Me');
  assert.match(await window.dialog('replaced by the script'), /app\.ts/);
  await window.cancelDialog();
  assert.match(read(app), /wrong = 0/, 'Escape keeps the code of the learner');
  await window.command('Better Live Coding: Practice: Write This Step for Me');
  await window.dialog('replaced by the script');
  await window.choose('Write This Step');
  await until(() => (read(app) === first ? true : undefined), 'the step is written');
  await window.command('Better Live Coding: Exit Presentation Mode');
  log('practice asks before it replaces the code of the learner');

  reset();
  await window.command('Better Live Coding: Start Practice Mode');
  await window.seeInPanel('Write this step');
  await window.clickInPanel('Hint: where?');
  await window.clickInPanel('Hint: show the code');
  await window.seeInPanel('const second = 2;');
  await window.clickInPanel('Compare with the solution');
  await window.see('.tab', 'yours ↔ solution');
  await window.see('.editor.modified .view-lines', 'const second = 2;');
  await closeEditors();
  await window.command('Better Live Coding: Exit Presentation Mode');
  await window.command('Better Live Coding: Start Practice Mode');
  await window.click('.monaco-editor .view-line', 'const first');
  await window.press('End');
  await window.press('Enter');
  await window.write('const wrong');
  await window.see('.view-lines', 'const wrong');
  await window.clickInPanel('Start this step again');
  await window.dialog('Start this step again?');
  await window.choose('Start Again');
  await at(START);
  await window.click('.monaco-editor .view-line', 'const first');
  await window.press('End');
  await window.press('Enter');
  await window.write('const second = 2;');
  await steps(2);
  await window.press('s', true);
  await at(first);
  await window.clickInPanel('Write this step for me');
  await steps(3);
  await until(() => (read(helper) === helped ? true : undefined), 'the helper is written');
  await window.press('q', true, true);
  log('the links in the practice panel work, and a step written by hand counts');
}

void main();
