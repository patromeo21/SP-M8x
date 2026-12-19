/**
 * M8 grooves (Stage 6 step 3b-1, owner 2026-12-13): the song keeps 32 grooves. Each is a list of
 * 1-16 rows; a row is how many M8 ticks its step lasts (06 = a straight step), 00 skips the step,
 * and the list ends where the rows end ('--' on screen). Steps take rows in turn, so a groove of
 * 07 05 swings every pair of steps. Groove 00 starts straight (06 06) and is editable like any other
 * (M8, owner 2026-12-18). No presets.
 *
 * PPQ per groove (groove parity part 3, M8 manual): a groove counts its rows in ticks of 24, 48, 96 or
 * 192 per quarter note, so a straight step is 06, 0C, 18 or 30. At 192 a groove tick is one engine
 * position (and one MTT unit). Changing PPQ keeps the rows as typed (owner plan: no automatic
 * conversion; the page shows the speed). DEL, RET and the other tick commands keep the 24 PPQ tick.
 */

import { M8_TICKS_PER_STEP, POSITIONS_PER_TICK } from './timingGrid';

export const GROOVE_COUNT = 32;
export const MAX_GROOVE_ROWS = 16;
export const MAX_GROOVE_TICKS = 255;
export const STRAIGHT_GROOVE: readonly number[] = [M8_TICKS_PER_STEP, M8_TICKS_PER_STEP];
export const GROOVE_PPQS = [24, 48, 96, 192] as const;
export type GroovePpq = (typeof GROOVE_PPQS)[number];
export const DEFAULT_GROOVE_PPQ: GroovePpq = 24;

export function isGroovePpq(value: unknown): value is GroovePpq {
  return GROOVE_PPQS.some((ppq) => ppq === value);
}

/** 32 PPQ settings from a save: missing or unknown ones are 24. */
export function normalizeGroovePpq(raw: unknown): GroovePpq[] {
  const list = Array.isArray(raw) ? raw : [];
  return Array.from({ length: GROOVE_COUNT }, (_, index) => {
    const value: unknown = list[index];
    return isGroovePpq(value) ? value : DEFAULT_GROOVE_PPQ;
  });
}

/** A straight step at this PPQ, in that groove's ticks (06, 0C, 18, 30). */
export function straightRow(ppq: number): number {
  return (M8_TICKS_PER_STEP * ppq) / DEFAULT_GROOVE_PPQ;
}

/** Engine positions (1/8 of a 24 PPQ tick) in one tick of a groove at `ppq`. */
export function positionsPerGrooveTick(ppq: number): number {
  return (POSITIONS_PER_TICK * DEFAULT_GROOVE_PPQ) / (isGroovePpq(ppq) ? ppq : DEFAULT_GROOVE_PPQ);
}

/** A groove's rows as engine positions. */
export function groovePositions(rows: readonly number[], ppq: number): number[] {
  const each = positionsPerGrooveTick(ppq);
  return rows.map((ticks) => ticks * each);
}

/**
 * How fast the groove moves through phrase steps against straight ones (1 = song tempo, 2 = twice as
 * fast): the steps a pass covers (a 00 row still uses up its step) against the ticks it takes.
 */
export function grooveSpeed(rows: readonly number[], ppq: number): number {
  const cycle = rows.reduce((sum, value) => sum + value, 0);
  return cycle > 0 ? (rows.length * straightRow(ppq)) / cycle : 1;
}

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

/** For steps 0-15: true where the groove starts the step later than a straight grid would. */
export function grooveDelayedSteps(rows: readonly number[], ppq: number = DEFAULT_GROOVE_PPQ): boolean[] {
  const safe = isValidGroove(rows) ? rows : STRAIGHT_GROOVE;
  const straight = isValidGroove(rows) ? straightRow(ppq) : M8_TICKS_PER_STEP;
  return Array.from({ length: 16 }, (_, step) => ticksBefore(safe, step) > step * straight);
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
