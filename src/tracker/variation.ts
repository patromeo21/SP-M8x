/**
 * SP-M8x Hybrid Music Production Suite
 * variation.ts — Seeded variation commands (Stage 4.4e-6c).
 *
 * CHA XX: chance the step plays at all (00 never, 80 about half, FF always).
 * NTH XX: the note always plays; the step's FX fire only every XXth loop (00/01 = every loop).
 * RND XX: wobbles the value of the command just to its left by up to +/-XX.
 * SED XX: sets the track's random seed.
 *
 * Every roll comes from the seed, the loop number, the track and the step, so each loop rolls
 * differently but a song plays the same way every time it starts (until RE-ROLL or a new SED).
 */

import { commandInfo } from './commandRegistry';

export const VARIATION_CODES: ReadonlySet<string> = new Set(['CHA', 'NTH', 'RND', 'SED']);

/** Seed a phrase uses until RE-ROLL gives it its own. */
export function defaultPatternSeed(patternIndex: number): number {
  return (0x5eed + Math.imul(patternIndex + 1, 0x9e3779b1)) >>> 0;
}

/** A repeatable 0..1 roll for one seed, loop, track, step and purpose. */
export function seededUnit(seed: number, pass: number, track: number, step: number, salt = 0): number {
  let x = (seed >>> 0) ^ Math.imul(pass | 0, 0x85ebca6b) ^ Math.imul(track | 0, 0xc2b2ae35) ^ Math.imul(step | 0, 0x27d4eb2f) ^ Math.imul(salt | 0, 0x165667b1);
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return (x >>> 0) / 0x100000000;
}

/** A roll generator for one hit: each call gives the next 0..1 value. */
export function seededRandom(seed: number, pass: number, track: number, step: number): () => number {
  let salt = 100;
  return () => seededUnit(seed, pass, track, step, salt++);
}

export interface FxCells {
  fx?: string; fxValue?: number;
  fx2?: string; fx2Value?: number;
  fx3?: string; fx3Value?: number;
}

const PAIRS = [['fx', 'fxValue'], ['fx2', 'fx2Value'], ['fx3', 'fx3Value']] as const;

/** The value of the first cell holding `code`, or undefined. */
export function cellValue(cells: FxCells, code: string): number | undefined {
  for (const [codeKey, valueKey] of PAIRS) {
    if (cells[codeKey] === code) {
      const value = cells[valueKey];
      return typeof value === 'number' && Number.isFinite(value) ? value : commandInfo(code)?.defaultValue ?? 0;
    }
  }
  return undefined;
}

/** The track's seed: its first SED value, else the phrase seed mixed with the track number. */
export function trackSeed(steps: readonly FxCells[], patternSeed: number, track: number): number {
  for (const step of steps) {
    const sed = cellValue(step, 'SED');
    if (sed !== undefined) return (Math.imul(Math.max(0, Math.min(255, Math.round(sed))) + 1, 0x01000193) ^ 0x811c9dc5) >>> 0;
  }
  return (patternSeed ^ Math.imul(track + 1, 0x9e3779b1)) >>> 0;
}

/** CHA: does the step play this time? */
export function chancePasses(value: number, roll: number): boolean {
  const chance = Math.max(0, Math.min(255, Math.round(value))) / 255;
  return roll < chance;
}

/** NTH: do the step's FX fire on this loop? 0 and 1 mean every loop. */
export function nthPasses(value: number, pass: number): boolean {
  const every = Math.max(0, Math.min(255, Math.round(value)));
  return every <= 1 || pass % every === 0;
}

/** The cells with every FX cleared, for an NTH step on a loop it skips. CHA/NTH/SED stay. */
export function withoutFx<T extends FxCells>(cells: T): T {
  const next: FxCells = { ...cells };
  for (const [codeKey, valueKey] of PAIRS) {
    const code = cells[codeKey];
    if (code === undefined || code === '' || code === 'OFF' || (code !== 'RND' && VARIATION_CODES.has(code))) continue;
    delete next[codeKey];
    delete next[valueKey];
  }
  return next as T;
}

/**
 * RND: each RND cell wobbles the value of the cell just to its left by up to +/-XX, kept inside
 * that command's range. RND in FX1 has nothing to its left and does nothing.
 */
export function applyRandom<T extends FxCells>(cells: T, random: () => number): T {
  if (!PAIRS.some(([codeKey]) => cells[codeKey] === 'RND')) return cells;
  const next: FxCells = { ...cells };
  for (let index = 1; index < PAIRS.length; index++) {
    const [codeKey, valueKey] = PAIRS[index];
    if (cells[codeKey] !== 'RND') continue;
    const [leftCode, leftValue] = PAIRS[index - 1];
    const target = next[leftCode];
    const info = commandInfo(target);
    if (!target || target === 'OFF' || !info || target === 'RND') continue;
    const depth = Math.max(0, Math.min(255, Math.round(cells[valueKey] ?? 0)));
    const base = typeof next[leftValue] === 'number' ? (next[leftValue] as number) : info.defaultValue;
    const wobble = Math.round((random() * 2 - 1) * depth);
    next[leftValue] = Math.max(info.min, Math.min(info.max, base + wobble));
  }
  return next as T;
}
