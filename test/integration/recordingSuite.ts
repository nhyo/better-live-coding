/** Records a small demo in a real VS Code extension host, then plays it back. */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

interface Node {
  type: string;
  changes?: { file: string; kind: string; added: number; removed: number }[];
}

interface Api {
  controller: { presentationAvailable: boolean; session?: { steps: unknown[]; improvised: string[]; machine: { completedSteps: number }; restore(index: number): Promise<string[]> } };
  recorder: {
    isRecording: boolean;
    stepCount: number;
    start(options: { workingDirectory: string }): Promise<void>;
    record(title: string): Promise<void>;
    finish(title: string): Promise<void>;
    rename(index: number, title: string): Promise<void>;
  };
  recordingView: { getChildren(node?: Node): Node[]; getTreeItem(node: Node): vscode.TreeItem };
}

export async function run(): Promise<void> {
  const log = (message: string) => console.log(`  [recording] ${message}`);
  const api = (await vscode.extensions.getExtension('better-live-coding.better-live-coding')!.activate()) as Api;
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const app = path.join(root, 'app.ts');
  const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
  const start = read('app.ts');

  assert.deepEqual(api.recordingView.getChildren(), [], 'the panel shows its welcome text');
  assert.equal(api.controller.presentationAvailable, false, 'no play buttons without a presentation');
  await api.recorder.start({ workingDirectory: '.' });
  assert.equal(api.recorder.isRecording, true);
  const pending = () => api.recordingView.getChildren()[0];
  const waitPending = async (expected: Node['changes'], label: string) => {
    for (let attempt = 0; attempt < 100 && JSON.stringify(pending().changes) !== JSON.stringify(expected); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(pending().changes, expected, label);
  };
  /** Opens the comparison of a file node and returns both sides. */
  const compare = async (node: Node) => {
    await vscode.commands.executeCommand('betterLiveCoding.showRecordedChange', node);
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    assert.ok(input instanceof vscode.TabInputTextDiff, 'a comparison is open');
    const text = async (uri: vscode.Uri) => (await vscode.workspace.openTextDocument(uri)).getText().replace(/\r\n/g, '\n');
    return [await text(input.original), await text(input.modified)];
  };

  // Step 1 is typed in an editor and left unsaved.
  const editor = await vscode.window.showTextDocument(vscode.Uri.file(app));
  await editor.edit((builder) => builder.insert(new vscode.Position(1, 0), 'const second = 2;\n'));
  await waitPending([{ file: 'app.ts', kind: 'edited', added: 1, removed: 0 }], 'unsaved text appears in the panel');
  assert.equal(editor.document.isDirty, true, 'showing changes does not save them');
  assert.deepEqual(api.recordingView.getChildren(pending()).map((node) => node.type), ['file', 'action']);
  assert.deepEqual(await compare(api.recordingView.getChildren(pending())[0]), [start, editor.document.getText()]);
  log('✓ the panel shows unsaved changes and compares them');
  await api.recorder.record('Add a value');
  assert.equal(api.recorder.stepCount, 1);
  assert.equal(editor.document.isDirty, false);
  log('✓ an unsaved edit was saved and recorded');

  await vscode.commands.executeCommand('betterLiveCoding.start');
  assert.equal(api.controller.session, undefined);
  log('✓ presenting is refused while recording');

  fs.writeFileSync(path.join(root, 'helper.ts'), 'export const help = () => 1;\n');
  await waitPending([{ file: 'helper.ts', kind: 'created', added: 1, removed: 0 }], 'a file created outside the editor appears');
  await api.recorder.record('Create a helper');
  await waitPending([], 'nothing is waiting after the mark');
  await api.recorder.rename(0, 'Add a second value');
  const [, first] = api.recordingView.getChildren();
  assert.equal(api.recordingView.getTreeItem(first).label, '1. Add a second value');
  assert.deepEqual(await compare(api.recordingView.getChildren(first)[0]), [start, read('app.ts')]);
  log('✓ recorded steps are listed, renamed and compared');
  await api.recorder.record('Nothing');
  assert.equal(api.recorder.stepCount, 2, 'a mark without changes is not recorded');
  const final = { app: read('app.ts'), helper: read('helper.ts') };

  await api.recorder.finish('Recorded demo');
  assert.equal(api.recorder.isRecording, false);
  assert.equal(api.controller.presentationAvailable, true, 'the panel offers to play the result');
  assert.deepEqual(api.recordingView.getChildren(), []);
  log('✓ finished into presentation.json');

  await vscode.commands.executeCommand('betterLiveCoding.start');
  const session = api.controller.session!;
  const playAll = async () => {
    while (session.machine.completedSteps < session.steps.length) {
      const before = session.machine.completedSteps;
      await vscode.commands.executeCommand('betterLiveCoding.nextStep');
      assert.equal(session.machine.completedSteps, before + 1, `step ${before + 1} ran; app.ts:\n${read('app.ts')}`);
    }
  };
  assert.equal(session.machine.completedSteps, 2, 'starts at the final checkpoint');
  await session.restore(0);
  assert.equal(read('app.ts'), start);
  assert.equal(fs.existsSync(path.join(root, 'helper.ts')), false);
  await playAll();
  assert.deepEqual({ app: read('app.ts'), helper: read('helper.ts') }, final);
  log('✓ playback typed every recorded step and reproduced the files');

  // Improvise between two steps: an unsaved edit moves the code and stays.
  await session.restore(0);
  await vscode.commands.executeCommand('betterLiveCoding.nextStep');
  const improvised = await vscode.window.showTextDocument(vscode.Uri.file(app));
  await improvised.edit((builder) => builder.insert(new vscode.Position(0, 0), '// a question from the audience\n'));
  assert.deepEqual(session.improvised, ['app.ts']);
  await playAll();
  assert.equal(improvised.document.getText().replace(/\r\n/g, '\n'), `// a question from the audience\n${final.app}`);
  assert.equal(read('helper.ts'), final.helper);
  await session.restore(0);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  fs.writeFileSync(app, `// before the first step\n${start}`);
  // Another program wrote the file: VS Code needs a moment to reload it.
  for (let attempt = 0; attempt < 100 && !(await vscode.workspace.openTextDocument(app)).getText().startsWith('// before'); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  await playAll();
  assert.equal(read('app.ts'), `// before the first step\n${final.app}`);
  await session.restore(session.steps.length);
  assert.deepEqual({ app: read('app.ts'), helper: read('helper.ts') }, final);
  await vscode.commands.executeCommand('betterLiveCoding.exit');
  log('✓ improvised edits were kept while the next steps were typed');
}
