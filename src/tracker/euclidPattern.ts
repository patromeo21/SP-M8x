/**
 * EUCLID's hits as the phrase uses them (owner 2026-12-23): ROT 00 always starts on step 0, so STEPS 10 /
 * HITS 4 is a four-on-the-floor kick. The generator's own phase puts its last hit on the last step; one
 * step of rotation brings that hit round to the start.
 */
import { generateEuclideanSteps } from './euclideanGenerator';
import { STEPS_PER_BAR } from './timingGrid';

export function euclidPattern(steps: number, hits: number, rotation: number): boolean[] {
  return generateEuclideanSteps(steps, hits, rotation + 1);
}

/** Where APPLY writes (owner 2026-12-26): the 16 steps in view, the whole phrase, or a loop as long as STEPS. */
export type EuclidTarget = 'page' | 'phrase' | 'loop';
export const EUCLID_TARGETS: readonly EuclidTarget[] = ['page', 'phrase', 'loop'];

/** The steps APPLY fills: from phrase step `start` on, true where a hit goes. */
export interface EuclidPlan {
  start: number;
  hits: boolean[];
}

/**
 * PAGE and PHRASE repeat the pattern from their first step and cut it at their end, so a short pattern fills the
 * bar. LOOP writes it once: the track itself then repeats at that length.
 */
export function euclidPlan(
  target: EuclidTarget, steps: number, hits: number, rotation: number, page: number, phraseLength: number,
): EuclidPlan {
  const pattern = euclidPattern(steps, hits, rotation);
  const start = target === 'page' ? Math.min(phraseLength - STEPS_PER_BAR, page * STEPS_PER_BAR) : 0;
  const end = target === 'page' ? start + STEPS_PER_BAR : target === 'phrase' ? phraseLength : steps;
  return { start, hits: Array.from({ length: end - start }, (_, at) => pattern[at % steps]) };
}
