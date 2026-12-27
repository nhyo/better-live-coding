/** Predicts how long the runner types, from the same rhythm it uses. Kept in step with `StepRunner` by a test. */

import { Presentation, presentationSeed } from '../config/types';
import type { CheckpointSet } from '../checkpoints/checkpoints';
import { applyPlan, planOperation } from './operations';
import { PacingSettings, characterDelay, editorEffect, fileSwitchPause, operationEndPause, resolvePace, thinkingPause } from './pacing';

/** Milliseconds per step at normal speed. Pauses of the presenter between steps are not included. */
export function estimateSteps(presentation: Presentation, checkpoints: CheckpointSet, settings: PacingSettings): number[] {
  const seed = presentationSeed(presentation);
  let active: string | undefined;
  return checkpoints.steps.map(({ step }, stepIndex) => {
    let total = 0;
    const wait = (milliseconds: number) => (total += Math.max(0, Math.round(milliseconds)));
    let files = checkpoints.states[stepIndex];
    step.operations.forEach((operation, operationIndex) => {
      const plan = planOperation(files, operation, operationIndex);
      files = applyPlan(files, plan);
      const pace = resolvePace(operation, step);
      if (active !== operation.file || plan.kind === 'createFile') wait(fileSwitchPause(settings));
      active = operation.file;
      if (plan.kind === 'replaceFile') return;
      wait(thinkingPause(settings, pace));
      if (plan.kind === 'createFile' || plan.kind === 'edit') {
        const characters = [...plan.insertText];
        let typed = '';
        characters.forEach((character, index) => {
          typed += character;
          wait(characterDelay(settings, { seed, stepId: step.id, operationIndex, index, character, previous: characters[index - 1], next: characters[index + 1], pace }));
          wait(editorEffect(settings, operation, pace, characters, index, typed)?.visibleMs ?? 0);
        });
      }
      if (plan.kind === 'deleteFile') active = undefined;
      if (plan.kind !== 'open' && plan.kind !== 'cursor') wait(operationEndPause(settings, pace));
    });
    return total;
  });
}
