/**
 * EUCLID's hits as the phrase uses them (owner 2026-12-23): ROT 00 always starts on step 0, so STEPS 10 /
 * HITS 4 is a four-on-the-floor kick. The generator's own phase puts its last hit on the last step; one
 * step of rotation brings that hit round to the start.
 */
import { generateEuclideanSteps } from './euclideanGenerator';
import { PHRASE_STEPS } from './timingGrid';

export function euclidPattern(steps: number, hits: number, rotation: number): boolean[] {
  return generateEuclideanSteps(steps, hits, rotation + 1);
}

/**
 * How far EUCLID rounded each step's hit up to the grid. Hit k of 3 in 16 belongs at k x 16 / 3 (0, 5.33, 10.67) and
 * lands on 0, 6 and 11; ROT turns the even places along with the hits.
 */
export function euclidPulls(steps: number, hits: number, rotation: number): number[] {
  return euclidPattern(steps, hits, rotation).map((hit, step) => {
    const at = (((step - rotation) % steps) + steps) % steps;
    return hit ? Math.round((at - (Math.floor((at * hits) / steps) * steps) / hits) * 10000) / 10000 : 0;
  });
}

/** The steps APPLY fills, true where a hit goes. */
export interface EuclidPlan {
  hits: boolean[];
  /** How far each hit was rounded up from perfectly even spacing, 0 to 1 step (POCKET's PULL); 0 without a hit. */
  pulls: number[];
}

/** The pattern repeats from the phrase's first step and is cut at its end, so a short pattern fills the 16 steps. */
export function euclidPlan(steps: number, hits: number, rotation: number): EuclidPlan {
  const pattern = euclidPattern(steps, hits, rotation);
  const pulls = euclidPulls(steps, hits, rotation);
  const filled = Array.from({ length: PHRASE_STEPS }, (_, at) => at % steps);
  return { hits: filled.map((at) => pattern[at]), pulls: filled.map((at) => pulls[at]) };
}
