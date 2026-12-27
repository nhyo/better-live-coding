/**
 * Recording panel: what the next mark would record, what every recorded step
 * contains, and which files are left out. Selecting a file opens a read-only
 * comparison. The panel only displays state; all changes go through Recorder.
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { ChangeSummary, RecordedFiles, RecordedStep, recordedState, summarizeChanges } from '../presentation/recording';
import type { Recorder } from './recorder';
import { t } from '../utilities/l10n';

const SCHEME = 'better-live-coding-recording';

export type RecordingNode =
  | { type: 'pending'; changes: ChangeSummary[] }
  | { type: 'step'; index: number; title: string; changes: ChangeSummary[] }
  /** `step` is undefined for changes that are not recorded yet. */
  | { type: 'file'; step: number | undefined; change: ChangeSummary; parent: RecordingNode }
  /** Always visible, unlike toolbar buttons, which VS Code shows only on hover. */
  | { type: 'action'; action: 'record' | 'finish'; parent?: RecordingNode }
  | { type: 'skipped'; files: string[] }
  | { type: 'skippedFile'; file: string; parent: RecordingNode };

export class RecordingView implements vscode.TreeDataProvider<RecordingNode>, vscode.TextDocumentContentProvider, vscode.Disposable {
  static readonly viewId = 'betterLiveCoding.recordingView';
  private readonly treeChanged = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.treeChanged.event;
  private readonly view: vscode.TreeView<RecordingNode>;
  private readonly disposables: vscode.Disposable[];
  private wasRecording = false;
  /** Recorded steps never change, so their line counts are computed once. */
  private readonly summaries = new WeakMap<RecordedStep, ChangeSummary[]>();
  /** Makes comparison addresses unique, because VS Code caches virtual documents. */
  private revision = 0;

  constructor(private readonly recorder: Recorder) {
    this.view = vscode.window.createTreeView(RecordingView.viewId, { treeDataProvider: this });
    this.disposables = [
      this.view,
      this.treeChanged,
      vscode.workspace.registerTextDocumentContentProvider(SCHEME, this),
      recorder.onDidChange(() => this.refresh())
    ];
  }

  dispose(): void {
    for (const item of this.disposables) item.dispose();
  }

  // -------------------------------------------------------------------- tree

  getChildren(node?: RecordingNode): RecordingNode[] {
    if (!node) return this.roots();
    if (node.type === 'pending') {
      const files: RecordingNode[] = node.changes.map((change) => ({ type: 'file', step: undefined, change, parent: node }));
      return files.length > 0 ? [...files, { type: 'action', action: 'record', parent: node }] : [];
    }
    if (node.type === 'step') return node.changes.map((change) => ({ type: 'file', step: node.index, change, parent: node }));
    if (node.type === 'skipped') return node.files.map((file) => ({ type: 'skippedFile', file, parent: node }));
    return [];
  }

  getParent(node: RecordingNode): RecordingNode | undefined {
    return 'parent' in node ? node.parent : undefined;
  }

  private roots(): RecordingNode[] {
    const current = this.recorder.current;
    if (!current) return [];
    const { recording } = current;
    const nodes: RecordingNode[] = recording.steps.map((step, index) => {
      const changes = this.summaries.get(step) ?? summarizeChanges(recordedState(recording, index), step.changes);
      this.summaries.set(step, changes);
      return { type: 'step', index, title: step.title, changes };
    });
    // The step being written comes first: it is what the author needs to see.
    nodes.unshift({ type: 'pending', changes: summarizeChanges(recordedState(recording), this.recorder.liveChanges) });
    if (this.recorder.skipped.length > 0) nodes.push({ type: 'skipped', files: this.recorder.skipped });
    if (recording.steps.length > 0) nodes.push({ type: 'action', action: 'finish' });
    return nodes;
  }

  getTreeItem(node: RecordingNode): vscode.TreeItem {
    const { Collapsed, Expanded, None } = vscode.TreeItemCollapsibleState;
    switch (node.type) {
      case 'pending': {
        const number = this.recorder.stepCount + 1;
        const item = new vscode.TreeItem(t('Now: step {0}', number), node.changes.length > 0 ? Expanded : None);
        item.id = node.changes.length > 0 ? 'pending' : 'pending-empty';
        item.contextValue = node.changes.length > 0 ? 'pending' : undefined;
        item.description = node.changes.length > 0 ? totals(node.changes) : t('no changes yet');
        item.iconPath = new vscode.ThemeIcon('circle-large-filled', new vscode.ThemeColor('charts.red'));
        item.tooltip = node.changes.length > 0 ? t('These changes are not recorded yet. Record the step when it is finished.') : t('Write code; your changes appear here.');
        return item;
      }
      case 'step': {
        const item = new vscode.TreeItem(`${node.index + 1}. ${node.title}`, Collapsed);
        item.id = `step-${node.index}`;
        item.contextValue = 'step';
        item.description = totals(node.changes);
        item.iconPath = new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('charts.green'));
        item.tooltip = t('Recorded step {0}: {1}', node.index + 1, node.title);
        return item;
      }
      case 'file': {
        const { change } = node;
        const item = new vscode.TreeItem(path.posix.basename(change.file), None);
        const folder = path.posix.dirname(change.file);
        item.id = `${node.step ?? 'pending'}:${change.file}`;
        item.description = [lineCounts(change), folder === '.' ? '' : folder].filter(Boolean).join(' · ');
        item.iconPath = icon(change.kind);
        item.tooltip = t('{0}: {1}. Select to compare.', change.file, change.kind === 'created' ? t('new file') : change.kind === 'deleted' ? t('deleted') : t('edited'));
        item.command = { command: 'betterLiveCoding.showRecordedChange', title: t('Show Recorded Change'), arguments: [node] };
        return item;
      }
      case 'action': {
        const record = node.action === 'record';
        const item = new vscode.TreeItem(record ? t('Record this step…') : t('Finish recording…'), None);
        item.id = `action:${node.action}`;
        item.iconPath = new vscode.ThemeIcon(record ? 'check' : 'play');
        item.tooltip = record ? t('The step is finished: give it a title and start the next one.') : this.recorder.current?.recording.insert ? t('Add the recorded steps to the presentation.') : t('Create the presentation from the recorded steps.');
        item.command = { command: record ? 'betterLiveCoding.recordStep' : 'betterLiveCoding.finishRecording', title: item.label as string };
        return item;
      }
      case 'skipped': {
        const item = new vscode.TreeItem(t('Not recorded'), Collapsed);
        item.id = 'skipped';
        item.description = t('{0} file{1}', node.files.length, node.files.length === 1 ? '' : 's');
        item.iconPath = new vscode.ThemeIcon('circle-slash');
        item.tooltip = t('Binary files, files that are not UTF-8 and files over 512 KB cannot be recorded.');
        return item;
      }
      case 'skippedFile': {
        const item = new vscode.TreeItem(node.file, None);
        item.id = `skipped:${node.file}`;
        return item;
      }
    }
  }

  private refresh(): void {
    this.revision += 1;
    this.treeChanged.fire();
    const recording = this.recorder.isRecording;
    const files = Object.keys(this.recorder.liveChanges).length;
    this.view.badge = recording && files > 0 ? { value: files, tooltip: t('{0} changed file(s) not recorded yet', files) } : undefined;
    const insert = this.recorder.current?.recording.insert;
    const place = insert && (insert.after ? t('new steps after "{0}"', insert.title) : t('new steps before the first one'));
    this.view.description = recording ? [t('{0} recorded', this.recorder.stepCount), place].filter(Boolean).join(' · ') : undefined;
    if (recording && !this.wasRecording) {
      const first = this.roots()[0];
      // Shows the panel without taking the focus away from the editor.
      if (first) void this.view.reveal(first, { focus: false, select: false }).then(undefined, () => undefined);
    }
    this.wasRecording = recording;
  }

  // ---------------------------------------------------------------- commands

  async rename(node: unknown): Promise<void> {
    if (!isNode(node) || node.type !== 'step') return;
    const title = await vscode.window.showInputBox({
      title: t('Rename Step {0}', node.index + 1),
      value: node.title,
      validateInput: (value) => (value.trim() === '' ? t('Enter a title.') : undefined)
    });
    if (title) await this.recorder.rename(node.index, title);
  }

  async showChange(node: unknown): Promise<void> {
    const current = this.recorder.current;
    if (!current || !isNode(node) || node.type !== 'file') return;
    const { recording, root } = current;
    const { file, kind } = node.change;
    const index = node.step ?? recording.steps.length;
    const before = this.stateUri(index, file);
    const after =
      node.step !== undefined
        ? this.stateUri(index + 1, file)
        : kind === 'deleted'
          ? this.stateUri(-1, file)
          : vscode.Uri.file(path.resolve(root, recording.workingDirectory, file));
    const label = node.step === undefined ? t('not recorded yet') : t('step {0}', node.step + 1);
    await vscode.commands.executeCommand('vscode.diff', before, after, `${path.posix.basename(file)} (${label})`, { preview: true, preserveFocus: true });
  }

  /** Address of a file after `count` recorded steps; -1 is an empty document. */
  private stateUri(count: number, file: string): vscode.Uri {
    return vscode.Uri.from({ scheme: SCHEME, path: `/${file}`, query: `${count}&${this.revision}` });
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    const recording = this.recorder.current?.recording;
    const count = Number(uri.query.split('&')[0]);
    if (!recording || !(count >= 0)) return '';
    const files: RecordedFiles = recordedState(recording, count);
    return files[uri.path.slice(1)]?.text ?? '';
  }
}

function isNode(value: unknown): value is RecordingNode {
  return typeof value === 'object' && value !== null && 'type' in value;
}

function lineCounts(change: { added: number; removed: number }): string {
  return [change.added > 0 ? `+${change.added}` : '', change.removed > 0 ? `−${change.removed}` : ''].filter(Boolean).join(' ');
}

function totals(changes: ChangeSummary[]): string {
  const sum = changes.reduce((total, change) => ({ added: total.added + change.added, removed: total.removed + change.removed }), { added: 0, removed: 0 });
  return [t('{0} file{1}', changes.length, changes.length === 1 ? '' : 's'), lineCounts(sum)].filter(Boolean).join(' · ');
}

function icon(kind: ChangeSummary['kind']): vscode.ThemeIcon {
  if (kind === 'created') return new vscode.ThemeIcon('diff-added', new vscode.ThemeColor('gitDecoration.addedResourceForeground'));
  if (kind === 'deleted') return new vscode.ThemeIcon('diff-removed', new vscode.ThemeColor('gitDecoration.deletedResourceForeground'));
  return new vscode.ThemeIcon('diff-modified', new vscode.ThemeColor('gitDecoration.modifiedResourceForeground'));
}
