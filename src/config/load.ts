/**
 * Parses and structurally validates a presentation file. This validator has no
 * runtime dependencies and mirrors `schemas/presentation.schema.json`; the test
 * suite checks that both agree on every example and fixture.
 */

import { PathError, isSensitivePath, normalizeRelativePath } from '../utilities/paths';
import {
  Anchor,
  Diagnostic,
  OPERATION_TYPES,
  OperationType,
  Presentation
} from './types';
import { t } from '../utilities/l10n';

export const CONFIG_DIRECTORY = '.better-live-coding';
export const CONFIG_FILE = `${CONFIG_DIRECTORY}/presentation.json`;
export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface LoadResult {
  presentation?: Presentation;
  diagnostics: Diagnostic[];
}

const PACES = ['fast', 'slow', 'auto'];
const SCROLLS = ['center', 'centerIfOutside', 'top', 'minimal', 'none'];
const ANCHORED: OperationType[] = ['insertBefore', 'insertAfter', 'replace', 'delete', 'moveCursor', 'selectRange'];
const TEXTUAL: OperationType[] = ['insertBefore', 'insertAfter', 'replace', 'createFile', 'replaceFile'];

export function parsePresentation(source: string): LoadResult {
  let data: unknown;
  try {
    data = JSON.parse(source.replace(/^﻿/, ''));
  } catch (error) {
    return {
      diagnostics: [
        {
          severity: 'error',
          message: t('presentation.json is not valid JSON: {0}', (error as Error).message),
          hint: t('Fix the JSON syntax (trailing commas and comments are not allowed).')
        }
      ]
    };
  }
  return validatePresentationObject(data);
}

export function validatePresentationObject(data: unknown): LoadResult {
  const diagnostics: Diagnostic[] = [];
  const error = (message: string, location?: string, extra: Partial<Diagnostic> = {}) =>
    diagnostics.push({ severity: 'error', message, location, ...extra });
  const warning = (message: string, location?: string, extra: Partial<Diagnostic> = {}) =>
    diagnostics.push({ severity: 'warning', message, location, ...extra });

  if (!isObject(data)) {
    error(t('The presentation must be a JSON object.'));
    return { diagnostics };
  }

  checkKnownKeys(data, ['$schema', 'version', 'title', 'description', 'workspace', 'humanMode', 'chapters'], '', warning);

  if (data.version !== 1) error(t('Missing or unsupported "version"; expected 1.'), 'version', { hint: t('Add "version": 1.') });
  if (typeof data.title !== 'string' || data.title.trim() === '') {
    error(t('Missing required string "title".'), 'title', { hint: t('Add a short presentation title.') });
  }
  if (data.description !== undefined && typeof data.description !== 'string') error(t('"description" must be a string.'), 'description');

  // workspace
  if (data.workspace !== undefined) {
    if (!isObject(data.workspace)) {
      error(t('"workspace" must be an object.'), 'workspace');
    } else {
      const workspace = data.workspace;
      checkKnownKeys(workspace, ['workingDirectory', 'initialDirectory', 'finalDirectory', 'files', 'newFileEol'], 'workspace', warning);
      for (const key of ['workingDirectory', 'initialDirectory', 'finalDirectory'] as const) {
        if (workspace[key] === undefined) continue;
        checkPath(workspace[key], `workspace.${key}`, error, true);
      }
      if (workspace.files !== undefined) {
        if (!Array.isArray(workspace.files)) error(t('"workspace.files" must be an array of relative paths.'), 'workspace.files');
        else workspace.files.forEach((file, index) => checkPath(file, `workspace.files[${index}]`, error, false));
      }
      if (workspace.newFileEol !== undefined && !['lf', 'crlf'].includes(workspace.newFileEol as string)) {
        error(t('"workspace.newFileEol" must be "lf" or "crlf".'), 'workspace.newFileEol');
      }
    }
  }

  // humanMode
  if (data.humanMode !== undefined) {
    if (!isObject(data.humanMode)) error(t('"humanMode" must be an object.'), 'humanMode');
    else {
      checkKnownKeys(data.humanMode, ['enabled', 'seed'], 'humanMode', warning);
      if (data.humanMode.enabled !== undefined && typeof data.humanMode.enabled !== 'boolean') {
        error(t('"humanMode.enabled" must be a boolean.'), 'humanMode.enabled');
      }
      if (data.humanMode.seed !== undefined && typeof data.humanMode.seed !== 'string') {
        error(t('"humanMode.seed" must be a string.'), 'humanMode.seed');
      }
    }
  }

  // chapters
  if (!Array.isArray(data.chapters) || data.chapters.length === 0) {
    error(t('"chapters" must be a non-empty array.'), 'chapters', { hint: t('Add at least one chapter with one step.') });
    return { diagnostics };
  }

  const chapterIds = new Map<string, number>();
  const stepIds = new Map<string, string>();
  data.chapters.forEach((chapter: unknown, chapterIndex: number) => {
    const at = `chapters[${chapterIndex}]`;
    if (!isObject(chapter)) {
      error(t('Each chapter must be an object.'), at);
      return;
    }
    checkKnownKeys(chapter, ['id', 'title', 'objective', 'steps'], at, warning);
    const chapterId = typeof chapter.id === 'string' ? chapter.id : undefined;
    if (!chapterId || !ID_PATTERN.test(chapterId)) {
      error(t('Chapter {0} needs an "id" made of letters, digits, ".", "_" or "-".', chapterIndex + 1), `${at}.id`);
    } else if (chapterIds.has(chapterId)) {
      error(t('Duplicate chapter id "{0}".', chapterId), `${at}.id`, {
        chapterId,
        hint: t('Chapter ids must be unique; "{0}" is already used by chapter {1}.', chapterId, (chapterIds.get(chapterId) ?? 0) + 1)
      });
    } else {
      chapterIds.set(chapterId, chapterIndex);
    }
    if (typeof chapter.title !== 'string' || chapter.title.trim() === '') {
      error(t('Chapter "{0}" needs a "title".', chapterId ?? chapterIndex + 1), `${at}.title`, { chapterId });
    }
    if (chapter.objective !== undefined && typeof chapter.objective !== 'string') error(t('"objective" must be a string.'), `${at}.objective`);
    if (!Array.isArray(chapter.steps) || chapter.steps.length === 0) {
      error(t('Chapter "{0}" needs a non-empty "steps" array.', chapterId ?? chapterIndex + 1), `${at}.steps`, { chapterId });
      return;
    }

    chapter.steps.forEach((step: unknown, stepIndex: number) => {
      const stepAt = `${at}.steps[${stepIndex}]`;
      if (!isObject(step)) {
        error(t('Each step must be an object.'), stepAt, { chapterId });
        return;
      }
      checkKnownKeys(step, ['id', 'title', 'objective', 'notes', 'pace', 'thinking', 'operations'], stepAt, warning);
      const stepId = typeof step.id === 'string' ? step.id : undefined;
      if (!stepId || !ID_PATTERN.test(stepId)) {
        error(t('Step {0} of chapter "{1}" needs an "id" made of letters, digits, ".", "_" or "-".', stepIndex + 1, chapterId), `${stepAt}.id`, { chapterId });
      } else if (stepIds.has(stepId)) {
        error(t('Duplicate step id "{0}".', stepId), `${stepAt}.id`, {
          chapterId,
          stepId,
          hint: t('Step ids must be unique across the whole presentation; "{0}" is already used in chapter "{1}".', stepId, stepIds.get(stepId))
        });
      } else {
        stepIds.set(stepId, chapterId ?? String(chapterIndex));
      }
      const context = { chapterId, stepId };
      if (typeof step.title !== 'string' || step.title.trim() === '') error(t('Step "{0}" needs a "title".', stepId), `${stepAt}.title`, context);
      for (const key of ['objective', 'notes', 'thinking'] as const) {
        if (step[key] !== undefined && typeof step[key] !== 'string') error(t('"{0}" must be a string.', key), `${stepAt}.${key}`, context);
      }
      if (step.pace !== undefined && !PACES.includes(step.pace as string)) {
        error(t('"pace" must be one of {0}.', PACES.join(', ')), `${stepAt}.pace`, context);
      }
      if (!Array.isArray(step.operations) || step.operations.length === 0) {
        error(t('Step "{0}" needs a non-empty "operations" array.', stepId), `${stepAt}.operations`, context);
        return;
      }
      step.operations.forEach((operation: unknown, operationIndex: number) =>
        validateOperation(operation, `${stepAt}.operations[${operationIndex}]`, context, error, warning)
      );
    });
  });

  if (diagnostics.some((item) => item.severity === 'error')) return { diagnostics };
  return { presentation: normalizePaths(data as unknown as Presentation), diagnostics };
}

/** Gives every declared file one canonical spelling, so `./src/a.ts` and `src\\a.ts` share one state. */
function normalizePaths(source: Presentation): Presentation {
  const presentation = structuredClone(source);
  if (presentation.workspace?.files) presentation.workspace.files = presentation.workspace.files.map((file) => normalizeRelativePath(file));
  for (const chapter of presentation.chapters) {
    for (const step of chapter.steps) {
      for (const operation of step.operations) operation.file = normalizeRelativePath(operation.file);
    }
  }
  return presentation;
}

function validateOperation(
  operation: unknown,
  at: string,
  context: { chapterId?: string; stepId?: string },
  error: (message: string, location?: string, extra?: Partial<Diagnostic>) => void,
  warning: (message: string, location?: string, extra?: Partial<Diagnostic>) => void
): void {
  if (!isObject(operation)) {
    error(t('Each operation must be an object.'), at, context);
    return;
  }
  checkKnownKeys(
    operation,
    ['type', 'file', 'label', 'anchor', 'text', 'expectBefore', 'expectAfter', 'pace', 'thinking', 'effects', 'scroll', 'cursor', 'transient'],
    at,
    warning
  );
  const type = operation.type as OperationType;
  if (!OPERATION_TYPES.includes(type)) {
    error(t('Unknown operation type "{0}". Use one of: {1}.', String(operation.type), OPERATION_TYPES.join(', ')), `${at}.type`, context);
    return;
  }
  const file = checkPath(operation.file, `${at}.file`, (message, location) => error(message, location, context), false);
  const extra = { ...context, file };

  if (ANCHORED.includes(type)) {
    if (!isObject(operation.anchor)) {
      error(t('"{0}" requires an "anchor".', type), `${at}.anchor`, { ...extra, hint: t('Add "anchor": { "text": "..." } with text that occurs exactly once.') });
    } else {
      validateAnchor(operation.anchor as Anchor, type, `${at}.anchor`, extra, error);
    }
  } else if (operation.anchor !== undefined && type !== 'openFile') {
    warning(t('"anchor" is ignored for "{0}".', type), `${at}.anchor`, extra);
  } else if (type === 'openFile' && operation.anchor !== undefined && isObject(operation.anchor)) {
    validateAnchor(operation.anchor as Anchor, type, `${at}.anchor`, extra, error);
  }

  if (operation.text !== undefined) {
    const valid = typeof operation.text === 'string' || (Array.isArray(operation.text) && operation.text.every((line) => typeof line === 'string'));
    if (!valid) error(t('"text" must be a string or an array of strings.'), `${at}.text`, extra);
  }
  if (TEXTUAL.includes(type) && operation.text === undefined && type !== 'createFile') {
    error(t('"{0}" requires "text" (use "delete" to remove code).', type), `${at}.text`, extra);
  }
  if (!TEXTUAL.includes(type) && operation.text !== undefined) {
    warning(t('"text" is ignored for "{0}".', type), `${at}.text`, extra);
  }
  if (type === 'replaceFile' && operation.transient !== true) {
    error(
      t('"replaceFile" is only allowed as a declared instant change. Set "transient": true, or animate the change with insert/replace/delete operations.'),
      `${at}.transient`,
      extra
    );
  }
  if (operation.transient !== undefined && typeof operation.transient !== 'boolean') error(t('"transient" must be a boolean.'), `${at}.transient`, extra);
  for (const key of ['label', 'expectBefore', 'expectAfter', 'thinking'] as const) {
    if (operation[key] !== undefined && typeof operation[key] !== 'string') error(t('"{0}" must be a string.', key), `${at}.${key}`, extra);
  }
  if (operation.pace !== undefined && !PACES.includes(operation.pace as string)) error(t('"pace" must be one of {0}.', PACES.join(', ')), `${at}.pace`, extra);
  if (operation.scroll !== undefined && !SCROLLS.includes(operation.scroll as string)) {
    error(t('"scroll" must be one of {0}.', SCROLLS.join(', ')), `${at}.scroll`, extra);
  }
  if (operation.cursor !== undefined && !['start', 'end'].includes(operation.cursor as string)) error(t('"cursor" must be "start" or "end".'), `${at}.cursor`, extra);
  if (operation.effects !== undefined) {
    if (!isObject(operation.effects)) error(t('"effects" must be an object.'), `${at}.effects`, extra);
    else {
      checkKnownKeys(operation.effects, ['auto', 'suggestAfter', 'parameterHintsAfter'], `${at}.effects`, warning);
      if (operation.effects.auto !== undefined && typeof operation.effects.auto !== 'boolean') error(t('"effects.auto" must be a boolean.'), `${at}.effects.auto`, extra);
      for (const key of ['suggestAfter', 'parameterHintsAfter'] as const) {
        const list = operation.effects[key];
        if (list !== undefined && !(Array.isArray(list) && list.every((item) => typeof item === 'string' && item.length > 0))) {
          error(t('"effects.{0}" must be an array of non-empty strings.', key), `${at}.effects.${key}`, extra);
        }
      }
    }
  }
}

function validateAnchor(
  anchor: Anchor,
  type: OperationType,
  at: string,
  extra: Partial<Diagnostic>,
  error: (message: string, location?: string, extra?: Partial<Diagnostic>) => void
): void {
  const hasText = anchor.text !== undefined;
  const hasRegex = anchor.regex !== undefined;
  const hasLine = anchor.line !== undefined;
  if (hasText && hasRegex) error(t('Use either "anchor.text" or "anchor.regex", not both.'), at, extra);
  if (!hasText && !hasRegex && !hasLine) {
    error(t('An anchor needs "text", "regex" or "line".'), at, { ...extra, hint: t('Prefer a short, unique "text" anchor.') });
  }
  if (hasText && (typeof anchor.text !== 'string' || anchor.text.length === 0)) error(t('"anchor.text" must be a non-empty string.'), `${at}.text`, extra);
  if (hasRegex) {
    if (typeof anchor.regex !== 'string' || anchor.regex.length === 0) error(t('"anchor.regex" must be a non-empty string.'), `${at}.regex`, extra);
    else {
      const flags = anchor.flags ?? '';
      if (typeof flags !== 'string' || !/^[imsu]*$/.test(flags)) {
        error(t('"anchor.flags" may only contain i, m, s and u.'), `${at}.flags`, extra);
      } else {
        try {
          new RegExp(anchor.regex, flags);
        } catch (failure) {
          error(t('"anchor.regex" is not a valid regular expression: {0}', (failure as Error).message), `${at}.regex`, extra);
        }
      }
    }
  }
  for (const key of ['line', 'column', 'endLine', 'endColumn'] as const) {
    const value = anchor[key];
    if (value !== undefined && !(Number.isInteger(value) && value >= 1)) error(t('"anchor.{0}" must be an integer ≥ 1.', key), `${at}.${key}`, extra);
  }
  if (anchor.column !== undefined && anchor.line === undefined) error(t('"anchor.column" requires "anchor.line".'), `${at}.column`, extra);
  if ((anchor.endLine !== undefined) !== (anchor.endColumn !== undefined)) error(t('"anchor.endLine" and "anchor.endColumn" must be used together.'), at, extra);
  if (anchor.endLine !== undefined && (hasText || hasRegex)) error(t('"anchor.endLine" cannot be combined with text or regex anchors.'), at, extra);
  if (!hasText && !hasRegex && hasLine && ['replace', 'delete', 'selectRange'].includes(type) && anchor.endLine === undefined) {
    error(t('A line/column anchor for "{0}" needs "endLine" and "endColumn".', type), at, extra);
  }
}

function checkPath(
  value: unknown,
  location: string,
  error: (message: string, location?: string) => void,
  directory: boolean
): string | undefined {
  if (typeof value !== 'string') {
    error(t('{0} must be a relative path string.', location), location);
    return undefined;
  }
  try {
    const normalized = normalizeRelativePath(value, location);
    if (!directory && normalized === '.') {
      error(t('{0} must name a file.', location), location);
      return undefined;
    }
    if (isSensitivePath(normalized)) {
      error(
        t('{0} "{1}" points at an environment, credential, dependency or VCS path. Better Live Coding never reads or writes those.', location, value),
        location
      );
      return undefined;
    }
    return normalized;
  } catch (failure) {
    if (failure instanceof PathError) {
      error(failure.message, location);
      return undefined;
    }
    throw failure;
  }
}

function checkKnownKeys(
  object: Record<string, unknown>,
  keys: string[],
  at: string,
  warning: (message: string, location?: string) => void
): void {
  for (const key of Object.keys(object)) {
    if (!keys.includes(key)) warning(t('Unknown property "{0}" is ignored.', key), at ? `${at}.${key}` : key);
  }
}

function isObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
