/**
 * Read-only preview model and HTML for the side panel. Pure functions so the
 * rendering is testable without VS Code.
 */

import { FlatStep, Presentation } from '../config/types';
import { resolvePace } from '../engine/pacing';
import { t } from '../utilities/l10n';
import { PracticeFile, describeSpot } from './practice';
import { RunTiming } from './rehearsal';

/** The only commands that links in the panel may run. */
export const PRACTICE_COMMANDS = ['betterLiveCoding.practiceHint', 'betterLiveCoding.practiceCompare', 'betterLiveCoding.practiceSolution', 'betterLiveCoding.restartStep'];
const MAX_SPOTS = 8;

export interface PreviewState {
  presentation: Presentation;
  steps: FlatStep[];
  completedSteps: number;
  active: boolean;
  running: boolean;
  paused: boolean;
  checkpointLabel: string;
  /** Files with edits of the presenter that the next steps keep. */
  improvised?: string[];
  /** Set in practice mode: what is still missing, and how much of it to reveal (0–2). */
  practice?: { hint: number; files: PracticeFile[] };
  /** Typing time in milliseconds at the chosen speed, for the current step and from there to the end. */
  timing?: { speed: number; step: number; remaining: number };
  /** Real time of this run and the last one, measured when it is called. Only for the presenter. */
  run?: () => RunTiming;
}

export function formatDuration(milliseconds: number): string {
  const seconds = Math.max(1, Math.round(milliseconds / 1000));
  return seconds < 60 ? t('{0} s', seconds) : t('{0} min {1} s', Math.floor(seconds / 60), seconds % 60);
}

export function statusText(steps: FlatStep[], completedSteps: number): string {
  if (steps.length === 0) return t('No steps');
  if (completedSteps >= steps.length) return t('Complete');
  const next = steps[completedSteps];
  return t('Stage {0} · Step {1}/{2}', next.chapterIndex + 1, next.stepIndexInChapter + 1, next.stepsInChapter);
}

export function stepPace(flat: FlatStep): string {
  const paces = new Set(flat.step.operations.filter((operation) => !['moveCursor', 'selectRange', 'openFile', 'deleteFile'].includes(operation.type)).map((operation) => resolvePace(operation, flat.step)));
  if (paces.size === 0) return '—';
  return [...paces].sort().map((pace) => (pace === 'slow' ? t('slow') : t('fast'))).join(' + ');
}

export function stepFiles(flat: FlatStep): string[] {
  const files: string[] = [];
  for (const operation of flat.step.operations) if (!files.includes(operation.file)) files.push(operation.file);
  return files;
}

export function renderPreviewHtml(state: PreviewState | undefined, nonce: string, cspSource: string): string {
  const head = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style nonce="${nonce}">
body{font-family:var(--vscode-font-family);font-size:var(--vscode-font-size);color:var(--vscode-foreground);padding:0 8px 12px}
h1{font-size:1.1em;margin:10px 0 4px}h2{font-size:1em;margin:14px 0 4px;color:var(--vscode-descriptionForeground)}
.badge{display:inline-block;padding:1px 6px;border-radius:8px;background:var(--vscode-badge-background);color:var(--vscode-badge-foreground);font-size:.85em}
.muted{color:var(--vscode-descriptionForeground)}ul{padding-left:18px;margin:4px 0}li{margin:2px 0}
.files,.actions{list-style:none;padding-left:0}.files ul{list-style:disc}.actions li{margin:4px 0}a{color:var(--vscode-textLink-foreground)}pre{margin:2px 0;padding:4px 6px;white-space:pre-wrap;font-family:var(--vscode-editor-font-family);background:var(--vscode-textCodeBlock-background)}
.current{font-weight:600}.done{opacity:.6}code{font-family:var(--vscode-editor-font-family)}
table{border-collapse:collapse}td{padding:1px 8px 1px 0;vertical-align:top}kbd{border:1px solid var(--vscode-widget-border,#888);border-radius:3px;padding:0 3px;font-size:.85em}
</style></head><body>`;
  if (!state) {
    return `${head}<h1>Better Live Coding</h1><p class="muted">${escapeHtml(t('No presentation loaded. Record one in the Recording panel, or run "Initialize Presentation" to write it by hand.'))}</p></body></html>`;
  }
  const { presentation, steps, completedSteps } = state;
  const current = steps[completedSteps];
  const next = steps[completedSteps + 1];
  const mode = state.practice && !state.running ? t('Your turn') : !state.active ? t('Not presenting') : state.paused ? t('Paused') : state.running ? t('Typing') : t('Waiting for Enter');
  const parts: string[] = [head];
  parts.push(`<h1>${escapeHtml(presentation.title)}</h1>`);
  parts.push(`<p><span class="badge">${escapeHtml(statusText(steps, completedSteps))}</span> <span class="muted">${escapeHtml(mode)}</span></p>`);
  parts.push(`<p class="muted">${escapeHtml(state.checkpointLabel)}</p>`);
  if (state.timing && current && !state.practice) parts.push(`<p class="muted">${escapeHtml(t('About {0} of typing left at {1}× speed', formatDuration(state.timing.remaining), state.timing.speed))}</p>`);
  if (state.improvised?.length) parts.push(`<p>✎ ${escapeHtml(t('Your edits are kept: {0}', state.improvised.join(', ')))}</p>`);
  if (state.practice && current) parts.push(...renderPractice(current, state.practice, state.running));
  else if (current) {
    parts.push(`<h2>${escapeHtml(state.running ? t('Current step') : t('Next step (Enter)'))}</h2>`);
    parts.push(`<table>
<tr><td class="muted">${escapeHtml(t('Chapter'))}</td><td>${escapeHtml(current.chapter.title)}</td></tr>
<tr><td class="muted">${escapeHtml(t('Step'))}</td><td>${escapeHtml(current.step.title)}</td></tr>
<tr><td class="muted">${escapeHtml(t('Objective'))}</td><td>${escapeHtml(current.step.objective ?? current.chapter.objective ?? '—')}</td></tr>
<tr><td class="muted">${escapeHtml(t('Files'))}</td><td>${stepFiles(current).map((file) => `<code>${escapeHtml(file)}</code>`).join('<br>')}</td></tr>
<tr><td class="muted">${escapeHtml(t('Operations'))}</td><td>${current.step.operations.length}</td></tr>
<tr><td class="muted">${escapeHtml(t('Pace'))}</td><td>${escapeHtml(stepPace(current))}${state.timing ? ` · ${escapeHtml(formatDuration(state.timing.step))}` : ''}</td></tr>
</table>`);
    parts.push(`<h2>${escapeHtml(t('Afterwards'))}</h2><p>${next ? `${escapeHtml(next.chapter.title)} · ${escapeHtml(next.step.title)}` : `<span class="muted">${escapeHtml(t('Final step'))}</span>`}</p>`);
  } else {
    parts.push(`<p>${escapeHtml(t('All steps are complete.'))}</p>`);
  }
  parts.push(`<h2>${escapeHtml(t('Outline'))}</h2>`);
  for (const [chapterIndex, chapter] of presentation.chapters.entries()) {
    parts.push(`<div><b>${chapterIndex + 1}. ${escapeHtml(chapter.title)}</b><ul>`);
    for (const flat of steps.filter((item) => item.chapterIndex === chapterIndex)) {
      const cls = flat.index < completedSteps ? 'done' : flat.index === completedSteps ? 'current' : '';
      const mark = flat.index < completedSteps ? '✓' : flat.index === completedSteps ? '▶' : '·';
      parts.push(`<li class="${cls}">${mark} ${escapeHtml(flat.step.title)} <span class="muted">(${escapeHtml(t('{0} ops · {1}', flat.step.operations.length, stepPace(flat)))})</span></li>`);
    }
    parts.push('</ul></div>');
  }
  if (state.practice) {
    parts.push(`<h2>${escapeHtml(t('Shortcuts'))}</h2><table>
<tr><td><kbd>Ctrl/Cmd+Alt+H</kbd></td><td>${escapeHtml(t('Next hint'))}</td></tr>
<tr><td><kbd>Ctrl/Cmd+Alt+R</kbd></td><td>${escapeHtml(t('Start this step again'))}</td></tr>
<tr><td><kbd>Ctrl/Cmd+Alt+Q</kbd></td><td>${escapeHtml(t('Exit practice mode'))}</td></tr>
</table></body></html>`);
    return parts.join('\n');
  }
  parts.push(`<h2>${escapeHtml(t('Shortcuts'))}</h2><table>
<tr><td><kbd>Enter</kbd></td><td>${escapeHtml(t('Run next step (editor focused, presentation mode on)'))}</td></tr>
<tr><td><kbd>Ctrl/Cmd+Alt+P</kbd></td><td>${escapeHtml(t('Pause or resume'))}</td></tr>
<tr><td><kbd>Ctrl/Cmd+Alt+S</kbd></td><td>${escapeHtml(t('Skip current animation'))}</td></tr>
<tr><td><kbd>Ctrl/Cmd+Alt+R</kbd></td><td>${escapeHtml(t('Restart current step'))}</td></tr>
<tr><td><kbd>Ctrl/Cmd+Alt+.</kbd></td><td>${escapeHtml(t('Play faster'))}</td></tr>
<tr><td><kbd>Ctrl/Cmd+Alt+,</kbd></td><td>${escapeHtml(t('Play slower'))}</td></tr>
<tr><td><kbd>Ctrl/Cmd+Alt+Q</kbd></td><td>${escapeHtml(t('Exit presentation mode'))}</td></tr>
</table></body></html>`);
  return parts.join('\n');
}

function renderPractice(current: FlatStep, practice: NonNullable<PreviewState['practice']>, running: boolean): string[] {
  const { hint, files } = practice;
  const objective = current.step.objective ?? current.chapter.objective;
  const parts = [`<h2>${escapeHtml(t('Write this step'))}</h2><p><b>${escapeHtml(current.step.title)}</b></p>`];
  if (objective) parts.push(`<p>${escapeHtml(objective)}</p>`);
  if (running) return parts;
  parts.push('<ul class="files">');
  for (const file of new Set([...stepFiles(current), ...files.map((item) => item.file)])) {
    const open = files.find((item) => item.file === file);
    parts.push(`<li>${open ? '○' : '✓'} <code>${escapeHtml(file)}</code>`);
    if (open && open.kind !== 'edit') parts.push(` <span class="muted">${escapeHtml(open.kind === 'create' ? t('Create this file') : t('Delete this file'))}</span>`);
    if (open && hint >= 1 && open.spots.length > 0) {
      parts.push('<ul>');
      for (const spot of open.spots.slice(0, MAX_SPOTS)) {
        parts.push(`<li>${escapeHtml(describeSpot(spot))}${hint >= 2 && spot.solution.length > 0 ? `<pre>${escapeHtml(spot.solution.join('\n'))}</pre>` : ''}</li>`);
      }
      if (open.spots.length > MAX_SPOTS) parts.push(`<li class="muted">${escapeHtml(t('and {0} more', open.spots.length - MAX_SPOTS))}</li>`);
      parts.push('</ul>');
    }
    parts.push('</li>');
  }
  parts.push('</ul>');
  const link = (command: string, label: string) => `<li><a href="command:betterLiveCoding.${command}">${escapeHtml(label)}</a></li>`;
  parts.push(`<ul class="actions">${hint < 2 ? link('practiceHint', hint === 0 ? t('Hint: where?') : t('Hint: show the code')) : ''}${link('practiceCompare', t('Compare with the solution'))}${link('practiceSolution', t('Write this step for me'))}${link('restartStep', t('Start this step again'))}</ul>`);
  return parts;
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] as string);
}
