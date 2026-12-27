/**
 * M8 grooves (Stage 6 step 3b-1, owner 2026-12-13): the song keeps 32 grooves. Each is a list of
 * 1-16 rows; a row is how many M8 ticks its step lasts (06 = a straight step), 00 skips the step,
 * and the list ends where the rows end ('--' on screen). Steps take rows in turn, so a groove of
 * 07 05 swings every pair of steps. Groove 00 starts straight (06 06) and is editable like any other
 * (M8, owner 2026-12-18). No presets.
 */

import { M8_TICKS_PER_STEP } from './timingGrid';

export const GROOVE_COUNT = 32;
export const MAX_GROOVE_ROWS = 16;
export const MAX_GROOVE_TICKS = 255;
export const STRAIGHT_GROOVE: readonly number[] = [M8_TICKS_PER_STEP, M8_TICKS_PER_STEP];

/** A usable groove: 1-16 whole rows of 00-FF with at least one step that takes time. */
export function isValidGroove(rows: unknown): rows is number[] {
  return Array.isArray(rows) && rows.length >= 1 && rows.length <= MAX_GROOVE_ROWS &&
    rows.every((value) => Number.isInteger(value) && value >= 0 && value <= MAX_GROOVE_TICKS) &&
    rows.some((value) => value > 0);
}

/** 32 grooves from a save: unusable or missing ones become straight. */
export function normalizeGrooves(raw: unknown): number[][] {
  const list = Array.isArray(raw) ? raw : [];
  return Array.from({ length: GROOVE_COUNT }, (_, index) =>
    isValidGroove(list[index]) ? [...(list[index] as number[])] : [...STRAIGHT_GROOVE]);
}

/** Ticks from the groove's start to the start of step `step` (rows repeat). */
function ticksBefore(rows: readonly number[], step: number): number {
  const cycle = rows.reduce((sum, value) => sum + value, 0);
  const whole = Math.floor(step / rows.length);
  let ticks = whole * cycle;
  for (let row = 0; row < step % rows.length; row++) ticks += rows[row];
  return ticks;
}

/** For the first `count` steps: true where the groove starts the step later than a straight grid (`straight` ticks a step) would. */
export function grooveDelayedSteps(rows: readonly number[], straight = M8_TICKS_PER_STEP, count = 16): boolean[] {
  const safe = isValidGroove(rows) ? rows : STRAIGHT_GROOVE;
  return Array.from({ length: count }, (_, step) => ticksBefore(safe, step) > step * straight);
}

/** Swing as the M8 shows it for a two-row groove: the first row's share of the pair (07 05 = 58%). */
export function swingPercent(rows: readonly number[]): number | null {
  if (rows.length !== 2) return null;
  const pair = rows[0] + rows[1];
  return pair > 0 ? Math.round((rows[0] / pair) * 100) : null;
}

/** Ticks one pass through the groove takes (24 = one straight beat). */
export function grooveCycleTicks(rows: readonly number[]): number {
  return rows.reduce((sum, value) => sum + value, 0);
}
