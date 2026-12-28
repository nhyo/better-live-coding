/** What only the presenter should see: speaker notes, the coming step and the time left. */

import { FlatStep } from '../config/types';
import { t } from '../utilities/l10n';
import { RunTiming } from './rehearsal';
import { PreviewState, escapeHtml, formatDuration } from './preview';

const SEPARATOR = ' / ';

/** Notes are written in a single line, with slashes between the points. */
export function notesToLine(notes: string | undefined): string {
  return points(notes).join(SEPARATOR);
}

export function lineToNotes(line: string): string {
  return line
    .split(/\s\/(?=\s|$)/)
    .map((point) => point.trim())
    .filter(Boolean)
    .join('\n');
}

function points(notes: string | undefined): string[] {
  return (notes ?? '')
    .split(/\r?\n/)
    .map((point) => point.trim())
    .filter(Boolean);
}

export function renderPresenterHtml(state: PreviewState | undefined, nonce: string, cspSource: string): string {
  const parts = [`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style nonce="${nonce}">
body{font-family:var(--vscode-font-family);font-size:20px;line-height:1.5;color:var(--vscode-foreground);max-width:46em;margin:0 auto;padding:16px 24px}
h1{font-size:1.5em;line-height:1.3;margin:4px 0 12px}h2{font-size:.8em;font-weight:600;margin:28px 0 0;color:var(--vscode-descriptionForeground)}
ul{padding-left:1.1em;margin:8px 0}li{margin:8px 0}.run{font-weight:600;margin:0}.muted{color:var(--vscode-descriptionForeground)}.small{font-size:.8em}
.before{border-bottom:1px solid var(--vscode-widget-border,#8884);padding-bottom:12px}.before h2{margin-top:12px}.before b{font-weight:600}
</style></head><body>`];
  const end = '</body></html>';
  if (!state) return `${parts[0]}<p class="muted">${escapeHtml(t('No presentation loaded.'))}</p>${end}`;
  const { steps, completedSteps, running, timing } = state;
  const current = steps[completedSteps];
  const mode = state.paused ? t('Paused') : running ? t('Typing') : undefined;
  const progress = current
    ? [
        t('Step {0} of {1}', completedSteps + 1, steps.length),
        ...(mode ? [mode] : []),
        ...(timing ? [t('About {0} of typing left at {1}× speed', formatDuration(timing.remaining), timing.speed)] : [])
      ].join(' · ')
    : t('All steps are complete.');
  parts.push(`<p class="muted small">${escapeHtml(progress)}</p>`);
  const run = state.practice ? undefined : state.run?.();
  if (run && (run.elapsed !== undefined || run.total !== undefined)) parts.push(`<p class="run">${escapeHtml(describeRun(run))}</p>`);
  // The code of a step is usually explained after it was typed, so its notes stay until the next one begins.
  const before = running ? undefined : steps[completedSteps - 1];
  if (before) parts.push(`<div class="before"><h2>${escapeHtml(t('Just shown'))}</h2><b>${escapeHtml(before.step.title)}</b>${renderNotes(before, state)}</div>`);
  if (current) {
    parts.push(`<h2>${escapeHtml(running ? t('Current step') : t('Next step (Enter)'))}</h2><h1>${escapeHtml(current.step.title)}</h1>${run?.step === undefined ? '' : `<p class="muted small">${escapeHtml(t('Last time you spent {0} on this step', formatDuration(run.step)))}</p>`}${renderNotes(current, state, true)}`);
    const next = steps[completedSteps + 1];
    parts.push(`<h2>${escapeHtml(t('Afterwards'))}</h2><p>${escapeHtml(next ? next.step.title : t('Final step'))}</p>`);
  }
  return parts.join('\n') + end;
}

/** Whole minutes: the view changes rarely, and seconds would only distract. */
function describeRun({ elapsed, behind, total }: RunTiming): string {
  const length = total === undefined ? [] : [t('last time {0} in total', formatDuration(total))];
  if (elapsed === undefined) return length.join('');
  const minutes = Math.round((behind ?? 0) / 60_000);
  return [
    elapsed < 60_000 ? t('Just started') : t('{0} min so far', Math.floor(elapsed / 60_000)),
    ...(behind === undefined ? [] : [minutes > 0 ? t('{0} min slower than last time', minutes) : minutes < 0 ? t('{0} min faster than last time', -minutes) : t('as fast as last time')]),
    ...length
  ].join(' · ');
}

function renderNotes(flat: FlatStep, state: PreviewState, placeholder = false): string {
  // A learner should not find the answer here.
  if (state.practice) return placeholder ? `<p class="muted small">${escapeHtml(t('Notes are hidden in practice mode.'))}</p>` : '';
  const items = points(flat.step.notes);
  if (items.length > 0) return `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`;
  return placeholder ? `<p class="muted small">${escapeHtml(t('No speaker notes. Add them with Edit Steps.'))}</p>` : '';
}
