/** "Export Handout": saves the presentation as Markdown for learners to keep. */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { createHandout } from '../presentation/handout';
import { loadProject } from '../presentation/project';
import { t } from '../utilities/l10n';
import type { Controller } from './controller';

export class HandoutExporter {
  constructor(private readonly controller: Controller) {}

  async run(): Promise<void> {
    const folder = await this.controller.pickFolder(true);
    if (!folder) {
      vscode.window.showErrorMessage(t('No {0} found in this workspace.', this.controller.configFile()));
      return;
    }
    const markdown = await this.create(folder.uri.fsPath);
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(folder.uri.fsPath, 'handout.md')),
      filters: { Markdown: ['md'] },
      title: t('Export Handout')
    });
    if (!target) return;
    await vscode.workspace.fs.writeFile(target, Buffer.from(markdown, 'utf8'));
    await vscode.commands.executeCommand('markdown.showPreview', target);
  }

  /** Also used by tests and other extensions. */
  async create(root: string): Promise<string> {
    const { project, diagnostics } = await loadProject(root, { configFile: this.controller.configFile() });
    if (!project?.checkpoints) throw new Error(diagnostics.find((item) => item.severity === 'error')?.message ?? t('unknown error'));
    return createHandout(project.presentation, project.checkpoints);
  }
}
