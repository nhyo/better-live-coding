/** Records a small demo in a real VS Code extension host, then plays it back. */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

interface Api {
  controller: { session?: { steps: unknown[]; machine: { completedSteps: number }; restore(index: number): Promise<string[]> } };
  recorder: {
    isRecording: boolean;
    stepCount: number;
    start(options: { workingDirectory: string }): Promise<void>;
    record(title: string): Promise<void>;
    finish(title: string): Promise<void>;
  };
}

export async function run(): Promise<void> {
  const log = (message: string) => console.log(`  [recording] ${message}`);
  const api = (await vscode.extensions.getExtension('better-live-coding.better-live-coding')!.activate()) as Api;
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const app = path.join(root, 'app.ts');
  const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
  const start = read('app.ts');

  await api.recorder.start({ workingDirectory: '.' });
  assert.equal(api.recorder.isRecording, true);

  // Step 1 is typed in an editor and left unsaved.
  const editor = await vscode.window.showTextDocument(vscode.Uri.file(app));
  await editor.edit((builder) => builder.insert(new vscode.Position(1, 0), 'const second = 2;\n'));
  await api.recorder.record('Add a value');
  assert.equal(api.recorder.stepCount, 1);
  assert.equal(editor.document.isDirty, false);
  log('✓ an unsaved edit was saved and recorded');

  await vscode.commands.executeCommand('betterLiveCoding.start');
  assert.equal(api.controller.session, undefined);
  log('✓ presenting is refused while recording');

  fs.writeFileSync(path.join(root, 'helper.ts'), 'export const help = () => 1;\n');
  await api.recorder.record('Create a helper');
  await api.recorder.record('Nothing');
  assert.equal(api.recorder.stepCount, 2, 'a mark without changes is not recorded');
  const final = { app: read('app.ts'), helper: read('helper.ts') };

  await api.recorder.finish('Recorded demo');
  assert.equal(api.recorder.isRecording, false);
  log('✓ finished into presentation.json');

  await vscode.commands.executeCommand('betterLiveCoding.start');
  const session = api.controller.session!;
  assert.equal(session.machine.completedSteps, 2, 'starts at the final checkpoint');
  await session.restore(0);
  assert.equal(read('app.ts'), start);
  assert.equal(fs.existsSync(path.join(root, 'helper.ts')), false);
  while (session.machine.completedSteps < session.steps.length) await vscode.commands.executeCommand('betterLiveCoding.nextStep');
  assert.deepEqual({ app: read('app.ts'), helper: read('helper.ts') }, final);
  await vscode.commands.executeCommand('betterLiveCoding.exit');
  log('✓ playback typed every recorded step and reproduced the files');
}
