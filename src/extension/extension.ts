import * as vscode from 'vscode';
import { Controller } from './controller';
import { GitImporter } from './gitImporter';
import { HandoutExporter } from './handoutExporter';
import { PresenterView } from './presenterView';
import { PreviewViewProvider } from './previewView';
import { Recorder } from './recorder';
import { RecordingView } from './recordingView';
import { StepEditor } from './stepEditor';
import { setTranslator } from '../utilities/l10n';

export function activate(context: vscode.ExtensionContext): { controller: Controller; recorder: Recorder; recordingView: RecordingView; gitImporter: GitImporter; stepEditor: StepEditor; handoutExporter: HandoutExporter } {
  setTranslator((message, ...values) => vscode.l10n.t(message, ...values));
  const preview = new PreviewViewProvider();
  const presenterView = new PresenterView();
  const controller = new Controller(context, {
    update: (state) => {
      preview.update(state);
      presenterView.update(state);
    }
  });
  const recorder = new Recorder(controller);
  const recordingView = new RecordingView(recorder);
  const gitImporter = new GitImporter(controller, recorder);
  const stepEditor = new StepEditor(controller, recorder);
  recorder.insertRecording = (root, recording) => stepEditor.insert(root, recording);
  const handoutExporter = new HandoutExporter(controller);
  controller.recorder = recorder;
  context.subscriptions.push(controller, presenterView, recorder, recordingView, stepEditor, vscode.window.registerWebviewViewProvider(PreviewViewProvider.viewId, preview));

  const commands: Record<string, (argument?: unknown) => Promise<unknown>> = {
    'betterLiveCoding.initialize': () => controller.initialize(),
    'betterLiveCoding.importCommits': () => gitImporter.run(),
    'betterLiveCoding.startRecording': () => recorder.start(),
    'betterLiveCoding.recordStep': () => recorder.record(),
    'betterLiveCoding.undoRecordedStep': () => recorder.undo(),
    'betterLiveCoding.finishRecording': () => recorder.finish(),
    'betterLiveCoding.discardRecording': () => recorder.discard(),
    'betterLiveCoding.renameRecordedStep': (node) => recordingView.rename(node),
    'betterLiveCoding.showRecordedChange': (node) => recordingView.showChange(node),
    'betterLiveCoding.start': () => controller.start(),
    'betterLiveCoding.editSteps': () => stepEditor.run(),
    'betterLiveCoding.exportHandout': () => handoutExporter.run(),
    'betterLiveCoding.startPractice': () => controller.startPractice(),
    'betterLiveCoding.practiceHint': () => controller.practiceHint(),
    'betterLiveCoding.practiceCompare': () => controller.practiceCompare(),
    'betterLiveCoding.practiceSolution': () => controller.practiceSolution(),
    'betterLiveCoding.nextStep': () => controller.nextStep(),
    'betterLiveCoding.pauseResume': () => controller.pauseResume(),
    'betterLiveCoding.setSpeed': () => controller.setSpeed(),
    'betterLiveCoding.faster': () => controller.changeSpeed(1),
    'betterLiveCoding.slower': () => controller.changeSpeed(-1),
    'betterLiveCoding.skip': () => controller.skip(),
    'betterLiveCoding.restartStep': () => controller.restartStep(),
    'betterLiveCoding.restartAll': () => controller.restartAll(),
    'betterLiveCoding.restoreCheckpoint': () => controller.restoreCheckpoint(),
    'betterLiveCoding.validate': () => controller.validate(),
    'betterLiveCoding.previewSteps': () => controller.previewSteps(),
    'betterLiveCoding.presenterView': async () => {
      await controller.preparePreview();
      await presenterView.open();
    },
    'betterLiveCoding.generateCheckpoints': () => controller.generateCheckpoints(),
    'betterLiveCoding.generateCandidates': () => controller.generateCandidates(),
    'betterLiveCoding.exit': () => controller.exit()
  };
  for (const [name, handler] of Object.entries(commands)) {
    context.subscriptions.push(
      vscode.commands.registerCommand(name, async (argument?: unknown) => {
        try {
          await handler(argument);
        } catch (error) {
          vscode.window.showErrorMessage(`Better Live Coding: ${(error as Error).message}`);
        }
      })
    );
  }
  void recorder.resume();
  return { controller, recorder, recordingView, gitImporter, stepEditor, handoutExporter };
}

export function deactivate(): void {
  // Nothing to clean up: context keys reset with the window and no background work survives.
}
