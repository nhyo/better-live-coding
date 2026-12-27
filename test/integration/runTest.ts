/**
 * Launches a real VS Code with isolated user-data and extensions directories,
 * loads the extension from this repository and runs `suite.ts` inside the
 * extension host against temporary copies of the examples.
 *
 *   VSCODE_EXECUTABLE=/path/to/code node out/test/integration/runTest.js
 *
 * Pass `basic-typescript`, `recording`, `git-import` or `practice` to run only one of the suites.
 * Without VSCODE_EXECUTABLE, @vscode/test-electron downloads a stable build.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';

function copyTree(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(source, target);
    else fs.writeFileSync(target, fs.readFileSync(source));
  }
}

/** A repository whose subfolder `packages/demo` is opened; `expected.json` tells the suite what each commit contains. */
function createRepository(root: string): string {
  const demo = path.join(root, 'packages', 'demo');
  fs.mkdirSync(demo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  const commits: { hash: string; app: string }[] = [];
  const commit = (message: string, app: string) => {
    fs.writeFileSync(path.join(demo, 'app.ts'), app);
    git('add', '-A');
    git('commit', '-q', '-m', message);
    commits.push({ hash: git('rev-parse', 'HEAD'), app });
  };
  git('init', '-q');
  fs.writeFileSync(path.join(root, '.gitignore'), 'expected.json\n');
  fs.writeFileSync(path.join(demo, 'helper.ts'), 'export const help = () => 1;\nexport const more = () => 2;\n');
  commit('Start', 'const first = 1;\n\nconsole.log(first);\n');
  fs.writeFileSync(path.join(demo, 'logo.png'), Buffer.from([0x89, 0x50, 0, 1]));
  fs.writeFileSync(path.join(demo, '.env'), 'API_TOKEN=never-read-me\n');
  fs.writeFileSync(path.join(root, 'outside.ts'), 'export {};\n');
  commit('Add a second value\n\nDetails that are not part of the title', 'const first = 1;\nconst second = 2;\n\nconsole.log(first);\n');
  fs.renameSync(path.join(demo, 'helper.ts'), path.join(demo, 'tools.ts'));
  commit('Rename the helper', 'const first = 1;\nconst second = 2;\n\nconsole.log(first); // help\n');
  commit('Not chosen', '// demo\nconst first = 1;\nconst second = 2;\n\nconsole.log(first); // help\n');
  commit('Print both', '// demo\nconst first = 1;\nconst second = 2;\n\nconsole.log(first, second);\n');
  fs.writeFileSync(path.join(root, 'expected.json'), JSON.stringify({ commits, status: git('status', '--porcelain') }));
  return demo;
}

/** A small presentation at its initial state. */
function createPractice(root: string): void {
  const start = 'const first = 1;\n\nconsole.log(first);\n';
  const steps = [
    { id: 'value', title: 'Add a value', operations: [{ type: 'insertAfter', file: 'app.ts', anchor: { text: 'const first = 1;\n' }, text: 'const second = 2;\n' }] },
    { id: 'helper', title: 'Create a helper', operations: [{ type: 'createFile', file: 'helper.ts', text: 'export const help = () => 1;\n' }] },
    { id: 'print', title: 'Print both', operations: [{ type: 'replace', file: 'app.ts', anchor: { text: 'log(first)' }, text: 'log(first, second)' }] }
  ];
  const config = path.join(root, '.better-live-coding');
  fs.mkdirSync(path.join(config, 'checkpoints'), { recursive: true });
  fs.writeFileSync(path.join(root, 'app.ts'), start);
  fs.writeFileSync(
    path.join(config, 'presentation.json'),
    JSON.stringify({ version: 1, title: 'Practice', workspace: { workingDirectory: '.' }, chapters: [{ id: 'all', title: 'All', steps }] })
  );
  fs.writeFileSync(path.join(config, 'checkpoints', 'initial.json'), JSON.stringify({ version: 1, files: { 'app.ts': { eol: 'lf', text: start }, 'helper.ts': null } }));
}

async function main(): Promise<void> {
  const root = path.resolve(__dirname, '..', '..', '..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'blc-integration-'));
  const workspace = path.join(temp, 'workspace');
  for (const name of ['basic-typescript']) {
    const example = path.join(root, 'examples', name);
    copyTree(path.join(example, '.better-live-coding'), path.join(workspace, name, '.better-live-coding'));
    copyTree(path.join(example, 'initial'), path.join(workspace, name, 'initial'));
    copyTree(path.join(example, 'final'), path.join(workspace, name, 'final'));
    copyTree(path.join(example, 'initial'), path.join(workspace, name, 'practice'));
    // Files with a byte order mark: one that is edited and one that is deleted by the presentation.
    for (const directory of ['initial', 'practice']) {
      for (const file of ['src/main.ts', 'src/scratch.ts']) {
        const target = path.join(workspace, name, directory, file);
        fs.writeFileSync(target, `\uFEFF${fs.readFileSync(target, 'utf8')}`);
      }
    }
    // A secret that must never be read or modified.
    fs.writeFileSync(path.join(workspace, name, 'practice', '.env.local'), 'API_TOKEN=never-read-me\n');
    const config = path.join(workspace, name, '.better-live-coding', 'presentation.json');
    const data = JSON.parse(fs.readFileSync(config, 'utf8'));
    delete data.$schema;
    fs.writeFileSync(config, JSON.stringify(data, null, 2));
  }
  fs.mkdirSync(path.join(workspace, 'recording'), { recursive: true });
  fs.writeFileSync(path.join(workspace, 'recording', 'app.ts'), 'const first = 1;\n\nconsole.log(first);\n');
  const folders: Record<string, string> = { 'git-import': createRepository(path.join(workspace, 'git-import')) };
  createPractice(path.join(workspace, 'practice'));
  const userData = path.join(temp, 'user-data');
  fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
  // Aggressive save participants: they must NOT change checkpointed files.
  fs.writeFileSync(
    path.join(userData, 'User', 'settings.json'),
    JSON.stringify(
      {
        'editor.formatOnSave': true,
        'files.trimTrailingWhitespace': true,
        'files.insertFinalNewline': true,
        'files.trimFinalNewlines': true,
        'files.eol': '\n',
        'workbench.startupEditor': 'none',
        'security.workspace.trust.enabled': false,
        'betterLiveCoding.humanMode': false,
        'betterLiveCoding.fixedTypingDelayMs': 5,
        'betterLiveCoding.thinkingPauseMs': 0,
        'betterLiveCoding.fileSwitchPauseMs': 0,
        'betterLiveCoding.suggestionVisibleMs': 20,
        'betterLiveCoding.editorEffects': true
      },
      null,
      2
    )
  );
  let exitCode = 0;
  const suites: Record<string, string> = { 'basic-typescript': 'suite.js', recording: 'recordingSuite.js', 'git-import': 'gitSuite.js', practice: 'practiceSuite.js' };
  const selected = process.argv.slice(2);
  for (const [name, suite] of Object.entries(suites)) {
    if (selected.length > 0 && !selected.includes(name)) continue;
    console.log(`
=== Integration: ${name} ===`);
    const code = await runTests({
      vscodeExecutablePath: process.env.VSCODE_EXECUTABLE || undefined,
      version: process.env.VSCODE_VERSION,
      extensionDevelopmentPath: process.env.BLC_EXTENSION_PATH || root,
      extensionTestsPath: path.join(__dirname, suite),
      extensionTestsEnv: { BLC_EXAMPLE: name },
      launchArgs: [
        folders[name] ?? path.join(workspace, name),
        '--user-data-dir',
        userData,
        '--extensions-dir',
        path.join(temp, 'extensions'),
        '--disable-workspace-trust',
        '--skip-welcome',
        '--skip-release-notes'
      ]
    }).catch((error) => {
      console.error(error);
      return 1;
    });
    if (code !== 0) exitCode = code;
  }
  try {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  } catch {
    console.warn(`Could not remove ${temp} (still locked by VS Code); remove it manually.`);
  }
  process.exit(exitCode);
}

void main();
