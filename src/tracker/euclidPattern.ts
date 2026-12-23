/**
 * EUCLID's hits as the phrase uses them (owner 2026-12-23): ROT 00 always starts on step 0, so STEPS 10 /
 * HITS 4 is a four-on-the-floor kick. The generator's own phase puts its last hit on the last step; one
 * step of rotation brings that hit round to the start.
 */
import { generateEuclideanSteps } from './euclideanGenerator';

export function euclidPattern(steps: number, hits: number, rotation: number): boolean[] {
  return generateEuclideanSteps(steps, hits, rotation + 1);
}
