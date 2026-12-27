/**
 * Writes `.better-live-coding/checkpoints/initial.json` and `manifest.json`.
 * Shared by the VS Code command and the command-line scripts.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createManifest, declaredFiles, snapshotFromFiles } from './checkpoints';
import { listFiles, readDeclared, resolveInside } from './fileStore';
import { isInside } from '../utilities/paths';
import { CHECKPOINT_DIRECTORY, INITIAL_SNAPSHOT, MANIFEST, loadProject } from '../presentation/project';
import { generateCandidates, CandidateReport } from '../presentation/candidates';
import { FileSet } from '../engine/operations';
import { normalizeEol } from '../utilities/text';
import { Diagnostic } from '../config/types';

export interface GenerateResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  written: string[];
  checkpoints: number;
}

/**
 * @param capture When true (or when no initial checkpoint exists and no
 * initialDirectory is configured) the working directory is recorded as the
 * initial state. Callers must confirm with the user first.
 */
export async function generateCheckpointFiles(root: string, options: { capture?: boolean; configFile?: string } = {}): Promise<GenerateResult> {
  const written: string[] = [];
  if (options.capture) {
    const first = await loadProject(root, options);
    const presentation = first.project?.presentation;
    if (!presentation) return { ok: false, diagnostics: first.diagnostics, written, checkpoints: 0 };
    const files = declaredFiles(presentation);
    const raw = await readDeclared(first.project!.workingDirectory, files);
    const snapshot = snapshotFromFiles(raw, files);
    await fs.mkdir(path.join(root, CHECKPOINT_DIRECTORY), { recursive: true });
    await fs.writeFile(path.join(root, INITIAL_SNAPSHOT), `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    written.push(INITIAL_SNAPSHOT);
  }
  const { project, diagnostics } = await loadProject(root, options);
  if (!project?.checkpoints) return { ok: false, diagnostics, written, checkpoints: 0 };
  const manifest = createManifest(project.presentation, project.checkpoints);
  await fs.mkdir(path.join(root, CHECKPOINT_DIRECTORY), { recursive: true });
  await fs.writeFile(path.join(root, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  written.push(MANIFEST);
  return { ok: true, diagnostics, written, checkpoints: manifest.checkpoints.length };
}

/** Reads every text file below `base`. Binary and non-UTF-8 files are listed in `skipped`. */
export async function readDirectoryFileSet(base: string): Promise<{ files: FileSet; skipped: string[] }> {
  const files: FileSet = {};
  const skipped: string[] = [];
  for (const file of await listFiles(base)) {
    const text = decodeText(await fs.readFile(await resolveInside(base, file)));
    if (text === undefined) skipped.push(file);
    else files[file] = normalizeEol(text);
  }
  return { files, skipped };
}

function decodeText(content: Uint8Array): string | undefined {
  if (content.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch {
    return undefined;
  }
}

export async function generateCandidateFile(root: string, start: string, end: string, output: string): Promise<CandidateReport> {
  const startBase = path.resolve(root, start);
  const endBase = path.resolve(root, end);
  for (const base of [startBase, endBase]) {
    if (!isInside(path.resolve(root), base)) throw new Error(`${base} is outside the workspace folder.`);
  }
  const before = await readDirectoryFileSet(startBase);
  const after = await readDirectoryFileSet(endBase);
  const skipped = [...new Set([...before.skipped, ...after.skipped])].sort();
  // A file that is text on one side only must not look created or deleted.
  for (const file of skipped) {
    delete before.files[file];
    delete after.files[file];
  }
  const report = generateCandidates(before.files, after.files, {
    start: start.replace(/\\/g, '/'),
    end: end.replace(/\\/g, '/')
  });
  if (skipped.length > 0) report.skipped = skipped;
  await fs.mkdir(path.dirname(path.resolve(root, output)), { recursive: true });
  await fs.writeFile(path.resolve(root, output), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return report;
}
