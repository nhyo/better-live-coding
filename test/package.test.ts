import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ROOT } from './helpers';

const json = (file: string) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
const source = fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8');
const english: Record<string, string> = json('package.nls.json');
const chinese: Record<string, string> = json('package.nls.zh-cn.json');
/** The manifest as VS Code shows it in English. */
const manifest = JSON.parse(source, (_key, value) => (typeof value === 'string' && /^%.+%$/.test(value) ? (english[value.slice(1, -1)] ?? value) : value));

test('all required commands are contributed with their exact titles', () => {
  const titles = manifest.contributes.commands.map((command: { category: string; title: string }) => `${command.category}: ${command.title}`);
  for (const title of [
    'Initialize Presentation',
    'Start Recording',
    'Record Step',
    'Undo Last Recorded Step',
    'Finish Recording',
    'Discard Recording',
    'Start Presentation Mode',
    'Run Next Step',
    'Pause or Resume',
    'Skip Current Animation',
    'Restart Current Step',
    'Restart from Initial Checkpoint',
    'Restore Checkpoint',
    'Validate Presentation',
    'Preview Steps',
    'Generate Checkpoints',
    'Exit Presentation Mode'
  ]) {
    assert.ok(titles.includes(`Better Live Coding: ${title}`), title);
  }
});

test('every command used in menus and views is contributed', () => {
  const known = new Set(manifest.contributes.commands.map((command: { command: string }) => command.command));
  for (const items of Object.values(manifest.contributes.menus) as { command: string }[][]) for (const item of items) assert.ok(known.has(item.command), item.command);
  for (const welcome of manifest.contributes.viewsWelcome) for (const [, id] of welcome.contents.matchAll(/command:([\w.]+)/g)) assert.ok(known.has(id), id);
});

test('the walkthrough only uses existing commands and packaged pages, in both languages', () => {
  const known = new Set(manifest.contributes.commands.map((command: { command: string }) => command.command));
  const [{ steps }] = manifest.contributes.walkthroughs;
  assert.equal(steps.length, 3);
  for (const step of steps) {
    for (const [, id] of `${step.description} ${step.completionEvents.join(' ')}`.matchAll(/(?:command:|onCommand:)([\w.]+)/g)) assert.ok(known.has(id) || id.startsWith('workbench.'), id);
    for (const texts of [english, chinese]) assert.ok(fs.existsSync(path.join(ROOT, texts[`walkthrough.${step.id}.media`])), step.id);
  }
});

test('only a tested release is published to the Marketplace, without a stored token', () => {
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  const job = workflow.slice(workflow.indexOf('\n  marketplace:'));
  assert.match(job, /if: startsWith\(github\.ref, 'refs\/tags\/v'\)/);
  assert.match(job, /needs: release/);
  assert.match(job, /--oidc/);
  assert.doesNotMatch(job, /secrets\./);
});

test('manifest texts exist in English and Chinese, with the same command links', () => {
  const used = [...source.matchAll(/"%([\w.]+)%"/g)].map((match) => match[1]).sort();
  assert.deepEqual(Object.keys(english).sort(), used);
  assert.deepEqual(Object.keys(chinese).sort(), used);
  const links = (text: string) => [...text.matchAll(/\(command:[\w.]+\)|\$\([\w-]+\)/g)].map((match) => match[0]);
  for (const key of used) assert.deepEqual(links(chinese[key]), links(english[key]), key);
});

test('Enter is bound only in presentation mode or while a practice step is shown, with a focused editor, never in the terminal', () => {
  const enter = manifest.contributes.keybindings.filter((binding: { key: string }) => binding.key === 'enter');
  assert.equal(enter.length, 3);
  for (const binding of enter) {
    assert.equal(binding.command, 'betterLiveCoding.nextStep');
    assert.match(binding.when, /^betterLiveCoding\.(presentationMode|practiceMode && betterLiveCoding\.running) /);
    assert.match(binding.when, /editorTextFocus/);
    assert.match(binding.when, /!terminalFocus/);
  }
  // While idle, Enter must not steal suggestion acceptance or rename input.
  const idle = enter.find((binding: { when: string }) => binding.when.includes('!betterLiveCoding.running'));
  assert.match(idle.when, /!suggestWidgetVisible/);
  assert.match(idle.when, /!renameInputVisible/);
  // While a step runs, Enter is swallowed (ignored by the command) so it cannot accept a shown completion.
  assert.ok(enter.some((binding: { when: string }) => /&& betterLiveCoding\.running/.test(binding.when)));
});

test('configuration uses the betterLiveCoding namespace with the documented defaults', () => {
  const properties = manifest.contributes.configuration.properties;
  assert.equal(properties['betterLiveCoding.fastTypingDelayMinMs'].default, 12);
  assert.equal(properties['betterLiveCoding.fastTypingDelayMaxMs'].default, 25);
  assert.equal(properties['betterLiveCoding.slowTypingDelayMinMs'].default, 35);
  assert.equal(properties['betterLiveCoding.slowTypingDelayMaxMs'].default, 60);
  assert.ok(Object.keys(properties).every((key) => key.startsWith('betterLiveCoding.')));
  assert.equal(manifest.contributes.jsonValidation[0].fileMatch, '**/.better-live-coding/presentation.json');
});

test('identity and license metadata', () => {
  assert.equal(manifest.name, 'better-live-coding');
  assert.equal(manifest.publisher, 'better-live-coding');
  assert.equal(manifest.displayName, 'Better Live Coding');
  assert.equal(manifest.version, '1.17.0');
  assert.equal(manifest.license, 'MIT');
  assert.equal(manifest.dependencies, undefined, 'no runtime dependencies');
});

test('the VSIX allow-list never includes environment files, sources maps of tests or examples', () => {
  const ignore = fs.readFileSync(path.join(ROOT, '.vscodeignore'), 'utf8').split(/\r?\n/);
  assert.equal(ignore[0], '**', 'everything is excluded by default');
  const included = ignore.filter((line) => line.startsWith('!'));
  assert.ok(included.every((line) => !/env|examples|test|node_modules/.test(line)), included.join(', '));
});

function walk(folder: string): string[] {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(folder, entry.name);
    return entry.isDirectory() ? walk(absolute) : [absolute];
  });
}

test('runtime code does not hard-code any project-specific content', () => {
  const forbidden = [/cart.ts/, /formatPrice/, /legacy-discount/, /finial/i, /TODO: Add/];
  const sources = walk(path.join(ROOT, 'src')).filter((file) => file.endsWith('.ts'));
  assert.ok(sources.length > 10);
  for (const file of sources) {
    const content = fs.readFileSync(file, 'utf8');
    for (const pattern of forbidden) assert.ok(!pattern.test(content), `${path.relative(ROOT, file)} contains ${pattern}`);
  }
});

test('runtime code never spawns processes or opens network connections', () => {
  const sources = walk(path.join(ROOT, 'src')).filter((file) => file.endsWith('.ts'));
  for (const file of sources) {
    const content = fs.readFileSync(file, 'utf8');
    assert.ok(!/child_process|node:https?['"]|\bfetch\(|XMLHttpRequest|node:net|node:dgram/.test(content.replace(/'[^'\n]*'|`[^`]*`/g, "''")), path.relative(ROOT, file));
  }
});
