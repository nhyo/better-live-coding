/** Speaker notes in a window of their own, for a screen that the audience does not see. */

import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { renderPresenterHtml } from '../presentation/presenter';
import { PreviewState } from '../presentation/preview';
import { t } from '../utilities/l10n';

const VIEW_TYPE = 'betterLiveCoding.presenter';
/** The time so far goes on while nothing else happens. */
const REFRESH_MS = 5000;

export class PresenterView implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private state: PreviewState | undefined;
  private shown = '';
  private timer: NodeJS.Timeout | undefined;

  dispose(): void {
    this.panel?.dispose();
  }

  update(state: PreviewState | undefined): void {
    this.state = state;
    this.render();
  }

  private render(): void {
    if (!this.panel) return;
    const { cspSource } = this.panel.webview;
    // Replacing the page scrolls to its top, so only when something is different.
    const content = renderPresenterHtml(this.state, '', cspSource);
    if (content === this.shown) return;
    this.shown = content;
    this.panel.webview.html = renderPresenterHtml(this.state, randomBytes(16).toString('base64'), cspSource);
  }

  async open(): Promise<void> {
    if (this.panel) {
      this.panel.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel(VIEW_TYPE, t('Presenter View'), vscode.ViewColumn.Active, { enableScripts: false, localResourceRoots: [] });
    this.panel = panel;
    this.timer = setInterval(() => this.render(), REFRESH_MS);
    panel.onDidDispose(() => {
      clearInterval(this.timer);
      this.panel = undefined;
      this.shown = '';
    });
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
