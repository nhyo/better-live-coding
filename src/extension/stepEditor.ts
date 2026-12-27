/** "Edit Steps": a list of all steps and the prompts to describe, join and group them. */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { parsePresentation } from '../config/load';
import { Presentation } from '../config/types';
import { FileChange, StepEdit, availableEdits, editPresentationFile, locateStep, undoPresentationEdit } from '../presentation/editSteps';
import { t } from '../utilities/l10n';
import type { Controller } from './controller';

export class StepEditor {
  /** Edits of this window that can be undone, per folder. */
  private readonly changes = new Map<string, FileChange[]>();

  constructor(private readonly controller: Controller) {}

  async run(): Promise<void> {
    if (this.controller.presenting) {
      vscode.window.showWarningMessage(t('Exit presentation or practice mode before editing the steps.'));
      return;
    }
    const folder = await this.controller.pickFolder(true);
    if (!folder) {
      vscode.window.showErrorMessage(t('No {0} found in this workspace.', this.controller.configFile()));
      return;
    }
    const root = folder.uri.fsPath;
    let current = 0;
    for (;;) {
      const presentation = await this.read(root);
      const step = await pickStep(presentation, current, this.changes.get(root)?.length ?? 0);
      if (step === undefined) return;
      if (step === 'undo') {
        await this.undo(root);
        continue;
      }
      current = step;
      const edit = await promptEdit(presentation, step);
      if (edit) await this.apply(root, edit);
    }
  }

  /** Also used by tests and other extensions. */
  async apply(root: string, edit: StepEdit): Promise<void> {
    this.requireEditable(root);
    const change = await editPresentationFile(root, edit, this.controller.configFile());
    this.changes.set(root, [...(this.changes.get(root) ?? []), change]);
    await this.controller.reloadPreview(root);
  }

  async undo(root: string): Promise<void> {
    this.requireEditable(root);
    const change = this.changes.get(root)?.pop();
    if (!change) return;
    try {
      await undoPresentationEdit(root, change, this.controller.configFile());
    } catch (error) {
      // Earlier edits build on this one.
      this.changes.delete(root);
      throw error;
    }
    await this.controller.reloadPreview(root);
  }

  private requireEditable(root: string): void {
    if (this.controller.presenting) throw new Error(t('Exit presentation or practice mode before editing the steps.'));
    const file = path.resolve(root, this.controller.configFile());
    const open = vscode.workspace.textDocuments.find((document) => document.uri.toString() === vscode.Uri.file(file).toString());
    if (open?.isDirty) throw new Error(t('Save {0} first; it has unsaved changes.', this.controller.configFile()));
  }

  private async read(root: string): Promise<Presentation> {
    const uri = vscode.Uri.file(path.resolve(root, this.controller.configFile()));
    const { presentation, diagnostics } = parsePresentation(Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8'));
    if (!presentation) throw new Error(diagnostics.find((item) => item.severity === 'error')?.message ?? t('unknown error'));
    return presentation;
  }
}

type StepItem = vscode.QuickPickItem & { step?: number | 'undo' };

function pickStep(presentation: Presentation, active: number, undoable: number): Promise<number | 'undo' | undefined> {
  const items: StepItem[] = undoable > 0 ? [{ label: t('$(discard) Undo the last edit'), step: 'undo' }] : [];
  let index = 0;
  for (const chapter of presentation.chapters) {
    items.push({ label: chapter.title, kind: vscode.QuickPickItemKind.Separator });
    for (const step of chapter.steps) {
      items.push({ label: `${index + 1}. ${step.title}`, detail: step.objective ?? t('$(info) No objective yet: learners in practice mode only see the title.'), step: index });
      index += 1;
    }
  }
  // Not showQuickPick: after an edit the list opens again at the same step.
  const picker = vscode.window.createQuickPick<StepItem>();
  picker.title = t('Edit Steps · {0}', presentation.title);
  picker.placeholder = t('Choose a step to change, or press Escape when you are done');
  picker.matchOnDetail = true;
  picker.items = items;
  picker.activeItems = items.filter((item) => item.step === Math.min(active, index - 1));
  return new Promise((resolve) => {
    picker.onDidAccept(() => {
      resolve(picker.selectedItems[0]?.step);
      picker.hide();
    });
    picker.onDidHide(() => {
      resolve(undefined);
      picker.dispose();
    });
    picker.show();
  });
}

async function promptEdit(presentation: Presentation, index: number): Promise<StepEdit | undefined> {
  const at = locateStep(presentation, index);
  const chapter = presentation.chapters[at.chapter];
  const step = chapter.steps[at.step];
  const labels: Record<StepEdit['kind'], [string, string | undefined]> = {
    title: [t('$(edit) Change the title'), step.title],
    objective: [t('$(note) Describe the objective'), step.objective],
    merge: [t('$(fold-down) Join with the next step'), chapter.steps[at.step + 1]?.title],
    chapterTitle: [t('$(book) Rename the chapter'), chapter.title],
    splitChapter: [t('$(split-vertical) Start a new chapter here'), undefined],
    joinChapter: [t('$(fold-up) Join with the previous chapter'), presentation.chapters[at.chapter - 1]?.title]
  };
  const picked = await vscode.window.showQuickPick(
    availableEdits(presentation, index).map((kind) => ({ label: labels[kind][0], description: labels[kind][1], kind_: kind })),
    { title: `${index + 1}. ${step.title}`, placeHolder: t('What do you want to change?') }
  );
  if (!picked) return undefined;
  const kind = picked.kind_;
  if (kind === 'merge' || kind === 'joinChapter') return { kind, step: index };
  if (kind === 'objective') {
    const objective = await vscode.window.showInputBox({
      title: `${index + 1}. ${step.title}`,
      prompt: t('What should be written in this step? Name the variables and functions to use. Leave empty to remove it.'),
      value: step.objective,
      ignoreFocusOut: true
    });
    return objective === undefined ? undefined : { kind, step: index, objective };
  }
  const title = await vscode.window.showInputBox({
    title: kind === 'title' ? `${index + 1}. ${step.title}` : t('Chapter'),
    prompt: kind === 'title' ? t('Title of the step') : t('Title of the chapter'),
    value: kind === 'title' ? step.title : kind === 'chapterTitle' ? chapter.title : '',
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim() ? undefined : t('Enter a title.'))
  });
  return title?.trim() ? { kind, step: index, title } : undefined;
}
