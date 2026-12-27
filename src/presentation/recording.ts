/**
 * Recording mode: the author codes normally and marks each finished step. Every
 * mark stores the files that changed; finishing turns the sequence of states
 * into a playable presentation. Only the result of a step is kept, never the
 * keystrokes in between.
 *
 * The recording lives in `.better-live-coding/recording.json`, so it survives a
 * reload or crash. Nothing here writes to the recorded files themselves.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { InitialSnapshot, buildCheckpoints, declaredFiles } from '../checkpoints/checkpoints';
import { exists, listFiles, resolveInside } from '../checkpoints/fileStore';
import { generateCheckpointFiles } from '../checkpoints/generate';
import { CONFIG_DIRECTORY, CONFIG_FILE, validatePresentationObject } from '../config/load';
import { Operation, Presentation } from '../config/types';
import { FileSet } from '../engine/operations';
import { renameWhenFree, replaceFile } from '../utilities/replaceFile';
import { isInside, isSensitivePath, normalizeRelativePath } from '../utilities/paths';
import { Eol, decodeText, detectEol, normalizeEol } from '../utilities/text';
import { candidateOperationsForFile, diffLines } from './candidates';
import { CHECKPOINT_DIRECTORY, INITIAL_SNAPSHOT, MANIFEST } from './project';
import { t } from '../utilities/l10n';

export const RECORDING_FILE = `${CONFIG_DIRECTORY}/recording.json`;

/** Generated files and folders that nobody types in a demo. Matched against every path segment. */
export const DEFAULT_RECORDING_EXCLUDE = [
  'dist',
  'build',
  'out',
  'target',
  'coverage',
  'vendor',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.vscode',
  '.DS_Store',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'Cargo.lock',
  'poetry.lock',
  'composer.lock',
  'Gemfile.lock'
];

export const MAX_FILE_BYTES = 512 * 1024;
export const MAX_FILES = 5000;
export const MAX_TOTAL_BYTES = 32 * 1024 * 1024;

export interface RecordedFile {
  eol: Eol;
  /** LF-normalized text. */
  text: string;
}

export type RecordedFiles = Record<string, RecordedFile>;

export interface RecordedStep {
  title: string;
  /** Files changed by this step. `null` = deleted. */
  changes: Record<string, RecordedFile | null>;
}

export interface Recording {
  version: 1;
  /** Relative to the workspace folder. */
  workingDirectory: string;
  exclude: string[];
  initial: RecordedFiles;
  steps: RecordedStep[];
  /** The steps are added to the existing presentation instead of becoming a new one. */
  insert?: InsertionPoint;
}

export interface InsertionPoint {
  /** Id of the step before the new ones; empty = before the first step. */
  after: string;
  /** Title of that step, for display. */
  title: string;
  /** The presentation the recording belongs to. */
  presentationHash: string;
  startHash: string;
}

export interface Capture {
  files: RecordedFiles;
  /** Binary, non-UTF-8, unreadable or very large files. */
  skipped: string[];
}

export class RecordingError extends Error {}

/** Reads one file; undefined when it cannot be recorded (binary, not UTF-8, too large or unreadable). */
export async function captureFile(base: string, name: string): Promise<RecordedFile | undefined> {
  try {
    const absolute = await resolveInside(base, name);
    if ((await fs.stat(absolute)).size > MAX_FILE_BYTES) return undefined;
    const text = decodeText(await fs.readFile(absolute));
    return text === undefined ? undefined : recordedFile(text);
  } catch {
    return undefined;
  }
}

export function recordedFile(text: string): RecordedFile {
  return { eol: detectEol(text), text: normalizeEol(text) };
}

/** Reads the text files of the working directory (never environment, credential, dependency or VCS files). */
export async function captureFiles(base: string, options: { exclude?: string[]; ignore?: (absolute: string) => boolean } = {}): Promise<Capture> {
  const exclude = new Set((options.exclude ?? DEFAULT_RECORDING_EXCLUDE).map((name) => name.toLowerCase()));
  const names = await listFiles(base, '', (relative) => {
    const name = relative.slice(relative.lastIndexOf('/') + 1).toLowerCase();
    return exclude.has(name) || (options.ignore?.(path.join(base, relative)) ?? false);
  });
  if (names.length > MAX_FILES) {
    throw new RecordingError(
      t('The folder contains {0} files (limit {1}). Record a subfolder, or add generated folders to "betterLiveCoding.recordingExclude".', names.length, MAX_FILES)
    );
  }
  const files: RecordedFiles = {};
  const skipped: string[] = [];
  let total = 0;
  for (const name of names) {
    const file = await captureFile(base, name);
    if (file === undefined) skipped.push(name);
    else files[name] = file;
    total += file?.text.length ?? 0;
    if (total > MAX_TOTAL_BYTES) {
      throw new RecordingError(t('The folder contains too much text to record. Record a subfolder, or extend "betterLiveCoding.recordingExclude".'));
    }
  }
  return { files, skipped };
}

/** Captures the working directory of a recording, leaving out the extension's own files. */
export function captureRecording(root: string, recording: Pick<Recording, 'workingDirectory' | 'exclude'>, configFile = CONFIG_FILE): Promise<Capture> {
  const own = path.resolve(root, CONFIG_DIRECTORY);
  const config = path.resolve(root, configFile);
  return captureFiles(path.resolve(root, recording.workingDirectory), {
    exclude: recording.exclude,
    ignore: (absolute) => isInside(own, absolute) || path.resolve(absolute) === config
  });
}

/** Whether a path below the working directory belongs to the recording (same rules as `captureRecording`). */
export function isRecordable(root: string, recording: Pick<Recording, 'workingDirectory' | 'exclude'>, relative: string, configFile = CONFIG_FILE): boolean {
  if (relative === '' || isSensitivePath(relative)) return false;
  const exclude = new Set(recording.exclude.map((name) => name.toLowerCase()));
  if (relative.split('/').some((segment) => exclude.has(segment.toLowerCase()))) return false;
  const absolute = path.resolve(root, recording.workingDirectory, relative);
  return !isInside(path.resolve(root, CONFIG_DIRECTORY), absolute) && absolute !== path.resolve(root, configFile);
}

export interface ChangeSummary {
  file: string;
  kind: 'created' | 'edited' | 'deleted';
  /** Lines. */
  added: number;
  removed: number;
}

/** What a set of changes does, for display. */
export function summarizeChanges(before: RecordedFiles, changes: RecordedStep['changes']): ChangeSummary[] {
  const count = (text: string) => (text === '' ? 0 : text.replace(/\n$/, '').split('\n').length);
  return Object.entries(changes).map(([file, content]) => {
    const old = before[file];
    if (!old) return { file, kind: 'created', added: count(content?.text ?? ''), removed: 0 };
    if (content === null) return { file, kind: 'deleted', added: 0, removed: count(old.text) };
    // Without the final newline, so that it does not count as an extra empty line.
    const strip = (text: string) => text.replace(/\n$/, '');
    const hunks = diffLines(strip(old.text), strip(content.text));
    return {
      file,
      kind: 'edited',
      added: hunks.reduce((total, hunk) => total + hunk.newLines.length, 0),
      removed: hunks.reduce((total, hunk) => total + hunk.oldEnd - hunk.oldStart, 0)
    };
  });
}

/** State after the first `count` recorded steps. */
export function recordedState(recording: Recording, count = recording.steps.length): RecordedFiles {
  const files = { ...recording.initial };
  for (const step of recording.steps.slice(0, count)) {
    for (const [file, content] of Object.entries(step.changes)) {
      if (content === null) delete files[file];
      else files[file] = content;
    }
  }
  return files;
}

/** Changes since the last recorded step. Files that cannot be read as text right now count as unchanged. */
export function pendingChanges(recording: Recording, capture: Capture): RecordedStep['changes'] {
  const before = recordedState(recording);
  const changes: RecordedStep['changes'] = {};
  const skipped = new Set(capture.skipped);
  for (const file of [...new Set([...Object.keys(before), ...Object.keys(capture.files)])].sort()) {
    if (skipped.has(file)) continue;
    const now = capture.files[file];
    if (!now) changes[file] = null;
    else if (before[file]?.text !== now.text) changes[file] = now;
  }
  return changes;
}

/** Operations that turn one state into the next: new files, then edits, then deletions. */
export function operationsForChanges(before: RecordedFiles, changes: RecordedStep['changes']): Operation[] {
  const created: Operation[] = [];
  const edited: Operation[] = [];
  const deleted: Operation[] = [];
  for (const [file, content] of Object.entries(changes)) {
    const old = before[file];
    if (content === null) {
      if (old) deleted.push({ type: 'deleteFile', file });
    } else if (!old) {
      created.push({ type: 'createFile', file, text: lines(content.text) });
    } else {
      for (const { operation } of candidateOperationsForFile(file, old.text, content.text, { exactRanges: true })) {
        const { label: _label, ...rest } = operation;
        edited.push(rest.text === undefined ? rest : { ...rest, text: lines(rest.text as string) });
      }
    }
  }
  return [...created, ...edited, ...deleted];
}

function lines(text: string): string | string[] {
  return text.includes('\n') ? text.split('\n') : text;
}

export interface BuiltRecording {
  presentation: Presentation;
  initial: InitialSnapshot;
}

/** Builds the presentation and proves that playing it reproduces every recorded state. */
export function buildRecording(recording: Recording, title: string): BuiltRecording {
  if (recording.steps.length === 0) throw new RecordingError(t('Nothing has been recorded yet.'));
  const createdEols: Eol[] = [];
  const steps = recording.steps.map((step, index) => {
    const before = recordedState(recording, index);
    for (const [file, content] of Object.entries(step.changes)) if (content && !before[file]) createdEols.push(content.eol);
    return { id: `step-${index + 1}`, title: step.title, operations: operationsForChanges(before, step.changes) };
  });
  const presentation: Presentation = {
    version: 1,
    title,
    workspace: {
      workingDirectory: recording.workingDirectory,
      newFileEol: createdEols.filter((eol) => eol === 'crlf').length * 2 > createdEols.length ? 'crlf' : 'lf'
    },
    humanMode: { enabled: true, seed: title },
    chapters: [{ id: 'recorded', title, steps }]
  };
  const failure = validatePresentationObject(presentation).diagnostics.find((item) => item.severity === 'error');
  if (failure) throw new RecordingError(t('The recording cannot be turned into a presentation: {0}', failure.message));

  const declared = declaredFiles(presentation);
  const initial: InitialSnapshot = { version: 1, files: Object.fromEntries(declared.map((file) => [file, recording.initial[file] ?? null])) };
  const start: FileSet = Object.fromEntries(declared.map((file) => [file, recording.initial[file]?.text ?? null]));
  const { states } = buildCheckpoints(presentation, start, {});
  states.forEach((state, index) => {
    const expected = recordedState(recording, index);
    for (const file of declared) {
      if (state[file] !== (expected[file]?.text ?? null)) {
        throw new RecordingError(t('Step {0} does not reproduce the recorded content of {1}.', index, file));
      }
    }
  });
  return { presentation, initial };
}

// ------------------------------------------------------------------- storage

export async function loadRecording(root: string): Promise<Recording | undefined> {
  let source: string;
  try {
    source = await fs.readFile(path.join(root, RECORDING_FILE), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  let data: Recording;
  try {
    data = JSON.parse(source) as Recording;
  } catch {
    throw new RecordingError(t('{0} is not valid JSON.', RECORDING_FILE));
  }
  if (data?.version !== 1 || typeof data.workingDirectory !== 'string' || !data.initial || !Array.isArray(data.steps) || !Array.isArray(data.exclude)) {
    throw new RecordingError(t('{0} is not a recording this version understands.', RECORDING_FILE));
  }
  const { insert } = data;
  if (insert !== undefined && (typeof insert !== 'object' || insert === null || ![insert.after, insert.title, insert.presentationHash, insert.startHash].every((value) => typeof value === 'string'))) {
    throw new RecordingError(t('{0} is not a recording this version understands.', RECORDING_FILE));
  }
  // The file can be edited or come with a repository: never follow it outside the workspace.
  data.workingDirectory = normalizeRelativePath(data.workingDirectory, 'workingDirectory');
  return data;
}

async function saveRecording(root: string, recording: Recording): Promise<void> {
  const target = path.join(root, RECORDING_FILE);
  await fs.mkdir(path.dirname(target), { recursive: true });
  // Replace atomically: a crash while saving must not lose the steps recorded so far.
  await replaceFile(target, `${JSON.stringify(recording)}\n`);
}

export async function startRecording(
  root: string,
  options: { workingDirectory?: string; exclude?: string[]; configFile?: string; insert?: InsertionPoint } = {}
): Promise<{ recording: Recording; skipped: string[] }> {
  if (await exists(path.join(root, RECORDING_FILE))) throw new RecordingError(t('A recording is already in progress.'));
  const recording: Recording = {
    version: 1,
    workingDirectory: normalizeRelativePath(options.workingDirectory || '.', 'workingDirectory'),
    exclude: options.exclude ?? DEFAULT_RECORDING_EXCLUDE,
    initial: {},
    steps: [],
    ...(options.insert ? { insert: options.insert } : {})
  };
  const capture = await captureRecording(root, recording, options.configFile);
  recording.initial = capture.files;
  await saveRecording(root, recording);
  return { recording, skipped: capture.skipped };
}

export async function recordStep(root: string, recording: Recording, title: string, changes: RecordedStep['changes']): Promise<Recording> {
  if (Object.keys(changes).length === 0) throw new RecordingError(t('Nothing changed since the last recorded step.'));
  const next = { ...recording, steps: [...recording.steps, { title, changes }] };
  await saveRecording(root, next);
  return next;
}

export async function renameStep(root: string, recording: Recording, index: number, title: string): Promise<Recording> {
  if (!recording.steps[index]) throw new RecordingError(t('Step {0} does not exist.', index + 1));
  const next = { ...recording, steps: recording.steps.map((step, position) => (position === index ? { ...step, title } : step)) };
  await saveRecording(root, next);
  return next;
}

/** Forgets the last mark. The files keep their content, so the changes become part of the next step. */
export async function undoStep(root: string, recording: Recording): Promise<Recording> {
  if (recording.steps.length === 0) throw new RecordingError(t('There is no recorded step to undo.'));
  const next = { ...recording, steps: recording.steps.slice(0, -1) };
  await saveRecording(root, next);
  return next;
}

export async function discardRecording(root: string): Promise<void> {
  await fs.rm(path.join(root, RECORDING_FILE), { force: true });
}

export interface FinishResult {
  presentation: Presentation;
  written: string[];
  /** Earlier files that were renamed instead of overwritten. */
  backups: string[];
}

/** Writes the presentation and its checkpoints, then removes the recording. */
export async function finishRecording(root: string, recording: Recording, title: string, configFile = CONFIG_FILE): Promise<FinishResult> {
  const { presentation, initial } = buildRecording(recording, title);
  const config = path.resolve(root, configFile);
  if (!isInside(path.resolve(root), config)) throw new RecordingError(t('{0} is outside the workspace folder.', configFile));
  const backups: string[] = [];
  for (const file of [configFile, INITIAL_SNAPSHOT, MANIFEST]) {
    const backup = await moveToBackup(root, file);
    if (backup) backups.push(backup);
  }
  await fs.mkdir(path.dirname(config), { recursive: true });
  await fs.mkdir(path.join(root, CHECKPOINT_DIRECTORY), { recursive: true });
  await fs.writeFile(path.join(root, INITIAL_SNAPSHOT), `${JSON.stringify(initial, null, 2)}\n`, 'utf8');
  await fs.writeFile(config, `${JSON.stringify(presentation, null, 2)}\n`, 'utf8');
  const result = await generateCheckpointFiles(root, { configFile });
  if (!result.ok) {
    const failure = result.diagnostics.find((item) => item.severity === 'error');
    throw new RecordingError(t('The recorded presentation could not be loaded: {0}. The recording was kept.', failure?.message ?? t('unknown error')));
  }
  await discardRecording(root);
  return { presentation, written: [configFile, INITIAL_SNAPSHOT, ...result.written], backups };
}

async function moveToBackup(root: string, file: string): Promise<string | undefined> {
  if (!(await exists(path.join(root, file)))) return undefined;
  const { dir, name, ext } = path.posix.parse(file.replace(/\\/g, '/'));
  for (let index = 1; ; index += 1) {
    const backup = path.posix.join(dir, `${name}.backup-${index}${ext}`);
    if (await exists(path.join(root, backup))) continue;
    await renameWhenFree(path.join(root, file), path.join(root, backup));
    return backup;
  }
}
