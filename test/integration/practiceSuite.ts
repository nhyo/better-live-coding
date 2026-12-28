/** A learner writes the steps of a presentation in a real VS Code extension host. */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

interface Api {
  recorder: { isRecording: boolean; startInsertion(root: string, after: number, confirmed?: boolean): Promise<void>; record(title: string): Promise<void>; finish(): Promise<void> };
  stepEditor: { apply(root: string, edit: object): Promise<void>; undo(root: string): Promise<void>; remove(root: string, step: number, resolution?: string): Promise<void>; openCode(root: string, step: number, file: string): Promise<void>; renameLater(target: object, text: string, names: string[]): Promise<void> };
  handoutExporter: { create(root: string): Promise<string> };
  controller: {
    presenting: boolean;
    run: { elapsed?: number; behind?: number; total?: number };
    speed: number;
    practice: { hint: number; files: { file: string; kind: string }[] };
    session?: { steps: { step: { title: string; objective?: string } }[]; running: boolean; restore(index: number): Promise<string[]>; machine: { completedSteps: number } };
  };
}

export async function run(): Promise<void> {
  const log = (message: string) => console.log(`  [practice] ${message}`);
  const { controller, recorder, stepEditor, handoutExporter } = (await vscode.extensions.getExtension('better-live-coding.better-live-coding')!.activate()) as Api;
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const app = path.join(root, 'app.ts');
  const command = (name: string) => vscode.commands.executeCommand(`betterLiveCoding.${name}`);
  const done = () => controller.session!.machine.completedSteps;
  const wait = async (condition: () => boolean, label: string) => {
    for (let attempt = 0; attempt < 100 && !condition(); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(condition(), label);
  };

  await stepEditor.apply(root, { kind: 'objective', step: 0, objective: 'Declare second' });
  await stepEditor.apply(root, { kind: 'merge', step: 0 });
  await stepEditor.undo(root);
  await stepEditor.apply(root, { kind: 'merge', step: 0 });
  await stepEditor.apply(root, { kind: 'split', step: 0, first: [1], title: 'Later' });
  assert.match(await handoutExporter.create(root), /### 2\. Later\n/);
  await stepEditor.undo(root);
  await stepEditor.undo(root);
  assert.match(await handoutExporter.create(root), /### 1\. .+\n\nDeclare second\n/);
  log('✓ a joined step was restored, and the handout contains the description');

  const config = path.join(root, '.better-live-coding', 'presentation.json');
  const original = fs.readFileSync(config, 'utf8');
  const working = fs.readFileSync(app, 'utf8');
  await stepEditor.openCode(root, 0, 'app.ts');
  const diff = vscode.window.tabGroups.activeTabGroup.activeTab!;
  assert.ok(diff.input instanceof vscode.TabInputTextDiff);
  const code = await vscode.workspace.openTextDocument(diff.input.modified);
  const write = async (from: string, to: string) => {
    const change = new vscode.WorkspaceEdit();
    const at = code.getText().indexOf(from);
    assert.ok(at >= 0, `${from} is shown`);
    change.replace(code.uri, new vscode.Range(code.positionAt(at), code.positionAt(at + from.length)), to);
    assert.ok(await vscode.workspace.applyEdit(change));
    assert.ok(await code.save(), 'the correction is saved');
  };
  await write('second = 2', 'second = 22');
  await write('second = 22', 'second = 3');
  const corrected = await handoutExporter.create(root);
  assert.match(corrected, /const second = 3;/);
  assert.doesNotMatch(corrected, /second = 2/);
  assert.equal(fs.readFileSync(app, 'utf8'), working, 'the working files are not touched');
  await stepEditor.undo(root);
  assert.equal(fs.readFileSync(config, 'utf8'), original, 'both saves are undone at once');
  await wait(() => code.getText().includes('second = 2;'), 'the open document follows the undo');
  await write('second', 'other');
  assert.match(await handoutExporter.create(root), /log\(first, second\)/, 'later steps still use the old name');
  const [folder, stepId] = JSON.parse(code.uri.query) as string[];
  await stepEditor.renameLater({ root: folder, stepId, file: 'app.ts' }, code.getText(), ['second']);
  const renamed = await handoutExporter.create(root);
  assert.match(renamed, /log\(first, other\)/);
  assert.doesNotMatch(renamed, /(?<!Declare )\bsecond\b/, 'only the objective keeps the word');
  await stepEditor.undo(root);
  assert.equal(fs.readFileSync(config, 'utf8'), original, 'the rename is undone with its correction');
  await wait(() => code.getText().includes('second = 2;'), 'the document follows again');
  await vscode.window.tabGroups.close(diff);
  log('✓ the code of a step was corrected by saving it, and restored');

  const snapshot = path.join(root, '.better-live-coding', 'checkpoints', 'initial.json');
  const recorded = fs.readFileSync(snapshot, 'utf8');
  await stepEditor.remove(root, 0, 'mine');
  assert.doesNotMatch(await handoutExporter.create(root), /Declare second/);
  await stepEditor.undo(root);
  assert.equal(fs.readFileSync(config, 'utf8'), original, 'the removed step is back');
  log('✓ a step was removed and restored');
  await stepEditor.openCode(root, -1, 'app.ts');
  const opened = vscode.window.tabGroups.activeTabGroup.activeTab!;
  assert.ok(opened.input instanceof vscode.TabInputText);
  assert.match(opened.label, /Starting file/);
  const start = await vscode.workspace.openTextDocument(opened.input.uri);
  const insert = async (text: string) => {
    const change = new vscode.WorkspaceEdit();
    change.insert(start.uri, new vscode.Position(0, 0), text);
    assert.ok(await vscode.workspace.applyEdit(change));
    assert.ok(await start.save(), 'the starting file is saved');
  };
  await insert('// intro');
  await insert('// An ');
  const introduced = await handoutExporter.create(root);
  assert.match(introduced, /\/\/ An \/\/ intro/);
  assert.equal(fs.readFileSync(app, 'utf8'), working, 'the working files are still not touched');
  await stepEditor.undo(root);
  assert.equal(fs.readFileSync(snapshot, 'utf8'), recorded);
  assert.equal(fs.readFileSync(config, 'utf8'), original);
  await wait(() => !start.getText().includes('intro'), 'the starting file follows the undo');
  await vscode.window.tabGroups.close(opened);
  log('✓ a starting file was corrected by saving it, and restored');

  const start0 = fs.readFileSync(app, 'utf8');
  await recorder.startInsertion(root, 0, true);
  assert.equal(recorder.isRecording, true);
  assert.match(fs.readFileSync(app, 'utf8'), /second = 2/, 'the files show the end of the first step');
  await assert.rejects(stepEditor.apply(root, { kind: 'merge', step: 0 }), /recording new steps/);
  const typing = await vscode.window.showTextDocument(vscode.Uri.file(app));
  assert.ok(await typing.edit((builder) => builder.insert(new vscode.Position(2, 0), 'const third = 3;\n')));
  await recorder.record('Add a third value');
  fs.writeFileSync(path.join(root, 'notes.md'), 'notes\n');
  await recorder.record('Take notes');
  await recorder.finish();
  assert.equal(recorder.isRecording, false);
  assert.ok(!fs.existsSync(path.join(root, '.better-live-coding', 'recording.json')));
  const longer = await handoutExporter.create(root);
  assert.match(longer, /### 2\. Add a third value\n/);
  assert.match(longer, /### 3\. Take notes\n/);
  assert.match(longer, /third = 3;[^]*log\(first, second\)/);
  await command('start');
  assert.equal(done(), 3, 'the presentation continues after the new steps');
  while (done() < 5) await command('nextStep');
  assert.equal(fs.readFileSync(app, 'utf8'), 'const first = 1;\nconst second = 2;\nconst third = 3;\n\nconsole.log(first, second);\n');
  await controller.session!.restore(0);
  assert.equal(fs.readFileSync(app, 'utf8'), start0);
  assert.ok(!fs.existsSync(path.join(root, 'notes.md')));
  await command('exit');
  await stepEditor.undo(root);
  assert.equal(fs.readFileSync(config, 'utf8'), original, 'the new steps are taken back');
  assert.equal(fs.readFileSync(snapshot, 'utf8'), recorded);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  log('✓ new steps were recorded in the middle, played and taken back');

  const isNotes = (tab: vscode.Tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('betterLiveCoding.presenter');
  const notesGroup = () => vscode.window.tabGroups.all.find((group) => group.tabs.some(isNotes))!;
  await command('start');
  assert.equal(done(), 0);
  assert.equal(controller.run.elapsed, undefined);
  while (controller.session!.machine.completedSteps < controller.session!.steps.length) {
    await command('presenterView');
    await wait(() => vscode.window.tabGroups.activeTabGroup === notesGroup(), 'the presenter view is active');
    const before = done();
    await command('nextStep');
    assert.equal(done(), before + 1);
    if (controller.session!.machine.completedSteps < controller.session!.steps.length) assert.ok(controller.run.elapsed! > 0);
    assert.equal(notesGroup().tabs.length, 1, 'code never opens next to the notes');
  }
  const { total } = controller.run;
  assert.ok(total! > 0, 'a complete run is measured');
  await controller.session!.restore(0);
  await command('nextStep');
  assert.deepEqual([controller.run.total, typeof controller.run.behind], [total, 'number'], 'the next run is compared with it');
  assert.ok(vscode.window.tabGroups.all.length > 1, 'the notes have a window of their own');
  await controller.session!.restore(0);
  await command('exit');
  await vscode.window.tabGroups.close(notesGroup());
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  log('✓ code is typed outside the window with the speaker notes, and the run is timed');

  await command('startPractice');
  assert.equal(controller.session!.steps[0].step.objective, 'Declare second');
  await assert.rejects(stepEditor.apply(root, { kind: 'merge', step: 0 }), /Exit/);
  log('✓ steps can be described, but not while practicing');
  assert.equal(done(), 0);
  assert.deepEqual(controller.practice.files.map((item) => item.file), ['app.ts']);
  const editor = await vscode.window.showTextDocument(vscode.Uri.file(app));
  const type = (line: number, text: string) => editor.edit((builder) => builder.insert(new vscode.Position(line, 0), text));

  await command('nextStep');
  assert.equal(done(), 0, 'the play command does not write the step');
  await type(1, 'const secnd = 2\n');
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(done(), 0, 'a wrong line does not count');
  await command('practiceHint');
  assert.equal(controller.practice.hint, 1);
  await editor.edit((builder) => builder.replace(editor.document.lineAt(1).range, 'const second=2;'));
  await wait(() => done() === 1, 'the step counts without saving and with other spacing');
  assert.equal(editor.document.isDirty, true);
  assert.equal(controller.practice.hint, 0, 'hints start again with every step');
  log('✓ a written step is recognized while typing');

  assert.deepEqual(controller.practice.files.map((item) => [item.file, item.kind]), [['helper.ts', 'create']]);
  await command('practiceCompare');
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab!;
  assert.ok(tab.input instanceof vscode.TabInputTextDiff);
  assert.equal((await vscode.workspace.openTextDocument(tab.input.modified)).getText(), 'export const help = () => 1;\n');
  await vscode.window.tabGroups.close(tab);
  log('✓ the solution can be compared');

  // Leaving and coming back continues, although the spacing matches no checkpoint.
  await editor.document.save();
  await command('exit');
  assert.equal(controller.presenting, false);
  await command('startPractice');
  assert.equal(done(), 1);
  fs.writeFileSync(path.join(root, 'helper.ts'), "export const help = () => 1;\n");
  await wait(() => done() === 2, 'a file created outside the editor counts');
  log('✓ practice continues after leaving, and new files are noticed');

  // The learner's spacing would need a confirmation; without it the last step can be shown.
  const document = await vscode.workspace.openTextDocument(app);
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, document.lineAt(1).range, 'const second = 2;');
  await vscode.workspace.applyEdit(edit);
  await document.save();
  await command('faster');
  await command('faster');
  await command('slower');
  assert.equal(controller.speed, 1.25);
  await command('practiceSolution');
  assert.equal(done(), 3);
  assert.equal(document.getText().replace(/\r\n/g, '\n'), 'const first = 1;\nconst second = 2;\n\nconsole.log(first, second);\n');
  assert.equal(controller.session!.running, false);
  await command('exit');
  for (let count = 0; count < 9; count += 1) await command('slower');
  assert.equal(controller.speed, 0.5, 'the speed stops at the slowest one');
  log('✓ the extension writes a step on request, at the chosen speed');
}
