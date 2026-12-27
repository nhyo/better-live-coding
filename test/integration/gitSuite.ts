/** Creates a presentation from commits with VS Code's own Git extension. The workspace is a subfolder of the repository. */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

interface Api {
  controller: { session?: { steps: { step: { title: string } }[]; machine: { completedSteps: number }; restore(index: number): Promise<string[]> } };
  gitImporter: { run(options: { commits: string[]; title: string }): Promise<void> };
}

export async function run(): Promise<void> {
  const log = (message: string) => console.log(`  [git-import] ${message}`);
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
  const { commits, status } = JSON.parse(fs.readFileSync(path.join(root, '..', '..', 'expected.json'), 'utf8')) as { commits: { hash: string; app: string }[]; status: string };
  assert.equal(status, '');
  const api = (await vscode.extensions.getExtension('better-live-coding.better-live-coding')!.activate()) as Api;

  // Uncommitted work needs a confirmation; dialogs are refused in tests, so nothing may be created.
  const app = read('app.ts');
  fs.writeFileSync(path.join(root, 'app.ts'), `${app}// not committed\n`);
  await assert.rejects(api.gitImporter.run({ commits: [commits[4].hash], title: 'Unconfirmed' }), /dialog/i);
  assert.ok(!fs.existsSync(path.join(root, '.better-live-coding')));
  fs.writeFileSync(path.join(root, 'app.ts'), app);
  log('✓ files with uncommitted changes need a confirmation');

  // The third commit is left out, so its change belongs to the last step.
  await api.gitImporter.run({ commits: [commits[1].hash, commits[2].hash, commits[4].hash], title: 'From Git' });
  const source = read('.better-live-coding/presentation.json');
  const presentation = JSON.parse(source) as { workspace: { workingDirectory: string }; chapters: { steps: { title: string }[] }[] };
  assert.equal(presentation.workspace.workingDirectory, '.');
  assert.deepEqual(presentation.chapters[0].steps.map((step) => step.title), ['Add a second value', 'Rename the helper', 'Print both']);
  assert.ok(!/never-read-me|outside|logo/.test(source + read('.better-live-coding/checkpoints/initial.json')), 'no secrets, files outside of the folder or binary files');
  log('✓ chosen commits became steps of a presentation');

  await vscode.commands.executeCommand('betterLiveCoding.start');
  const session = api.controller.session!;
  assert.equal(session.machine.completedSteps, 3, 'the working tree is at the last commit');
  await session.restore(0);
  const normalized = (file: string) => read(file).replace(/\r\n/g, '\n');
  assert.equal(normalized('app.ts'), commits[0].app);
  assert.ok(fs.existsSync(path.join(root, 'helper.ts')) && !fs.existsSync(path.join(root, 'tools.ts')));
  for (const index of [1, 2, 4]) {
    await vscode.commands.executeCommand('betterLiveCoding.nextStep');
    assert.equal(normalized('app.ts'), commits[index].app, `state of commit ${index}`);
  }
  assert.ok(!fs.existsSync(path.join(root, 'helper.ts')) && fs.existsSync(path.join(root, 'tools.ts')));
  assert.equal(session.machine.completedSteps, 3);
  await vscode.commands.executeCommand('betterLiveCoding.exit');
  log('✓ playback reproduced the state of every chosen commit');
}
