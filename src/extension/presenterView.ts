/** Speaker notes in a window of their own, for a screen that the audience does not see. */

import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { renderPresenterHtml } from '../presentation/presenter';
import { PreviewState } from '../presentation/preview';
import { t } from '../utilities/l10n';

const VIEW_TYPE = 'betterLiveCoding.presenter';

export class PresenterView implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private state: PreviewState | undefined;

  dispose(): void {
    this.panel?.dispose();
  }

  update(state: PreviewState | undefined): void {
    this.state = state;
    if (this.panel) this.panel.webview.html = renderPresenterHtml(state, randomBytes(16).toString('base64'), this.panel.webview.cspSource);
  }

  async open(): Promise<void> {
    if (this.panel) {
      this.panel.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel(VIEW_TYPE, t('Presenter View'), vscode.ViewColumn.Active, { enableScripts: false, localResourceRoots: [] });
    this.panel = panel;
    panel.onDidDispose(() => (this.panel = undefined));
    this.update(this.state);
    await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
    // Other files should not open next to the notes.
    if (presenterViewIsActive()) await vscode.commands.executeCommand('workbench.action.lockEditorGroup');
  }
}

/** Where to open code: not in the window with the notes, even if that was used last. */
export function columnForCode(): vscode.ViewColumn | undefined {
  return presenterViewIsActive() ? vscode.ViewColumn.One : undefined;
}

function presenterViewIsActive(): boolean {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  // VS Code puts a prefix before the type.
  return input instanceof vscode.TabInputWebview && input.viewType.endsWith(VIEW_TYPE);
}
