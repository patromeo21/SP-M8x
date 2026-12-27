import { MTT_PER_TICK } from './timingGrid';

/**
 * POCKET (owner 2026-12-26): a track's own feel, saved with its phrase. Nothing is random and nothing drifts: the
 * bar stays where it is and only the track's steps move inside it. With no value set a track plays as it always did.
 *
 * SWING  the in-between steps land late, on 16ths or on 8ths; it takes the groove's place on this track.
 * LEAN   the beats sit late while the steps between them stay put.
 * PUSH   the whole track sits late, or early below 0.
 * PULL   EUCLID's hits slide back from the step grid to perfectly even spacing.
 *
 * One unit is one MTT unit, 1/48 of a straight step (312.5 / BPM ms), at the tempo the beat is felt at.
 */
export interface Pocket {
  /** One of SWINGS, in percent. Missing = the track follows the groove. */
  swing?: number;
  /** SWING and LEAN count in 8ths instead of 16ths. */
  eighths?: boolean;
  lean?: number;
  /** -15 (F early) to 15 (F late). */
  push?: number;
  /** 0 = on the step, 15 = exactly even. Moves only hits that carry a pull distance. */
  pull?: number;
}

/** Whole groove rows at 24 ticks a step, so 58% is 1C 14, as an M8 at 96 PPQN would play it. */
export const SWINGS: readonly number[] = [50, 52, 54, 56, 58, 60, 62, 65, 67, 71];
/** LEAN and PULL run 0-F, PUSH F early to F late. */
export const POCKET_MOST = 15;

const around = (step: number, count: number) => ((step % count) + count) % count;

/** A step never lands closer than this to the next one, in units. */
export const POCKET_GUARD = 6;

/** The phrase steps its bars start on (METER). */
interface Bars { starts: readonly number[] }
function barAt({ starts }: Bars, step: number, length: number): { start: number; end: number } {
  const next = starts.findIndex((start) => start > step);
  return next < 0 ? { start: starts[starts.length - 1], end: length } : { start: starts[next - 1], end: starts[next] };
}
/** A row's place in its bar, for LEAN; without a meter the row itself. */
export function rowInBar(row: number, length: number, bars: Bars | undefined): number {
  if (!bars) return row;
  const at = around(row, length);
  return at - barAt(bars, at, length).start;
}

/** How far SWING moves phrase step `step` from an even grid, in units; `stepUnits` = an even step's length. */
function swingOffset(pocket: Pocket, step: number, stepUnits: number): number {
  if (pocket.swing === undefined) return 0;
  const longer = ((2 * Math.round((pocket.swing * 48) / 100) - 48) / 48) * stepUnits;
  const group = pocket.eighths ? 2 : 1;
  const at = around(step, 2 * group);
  return Math.min(at, 2 * group - at) * longer;
}

/** Where LEAN and PUSH put phrase step `step`, in units; early below 0. */
export function leanPush(pocket: Pocket, step: number): number {
  return (around(step, pocket.eighths ? 4 : 2) === 0 ? pocket.lean ?? 0 : 0) + (pocket.push ?? 0);
}

/** How far a groove itself puts step `step` from an even grid of the same tempo, in units. */
function grooveOffset(rows: readonly number[], step: number): number {
  const at = around(step, rows.length);
  let before = 0;
  let cycle = 0;
  rows.forEach((ticks, row) => { if (row < at) before += ticks; cycle += ticks; });
  return (before - (at * cycle) / rows.length) * MTT_PER_TICK;
}

/**
 * Where a track with `pocket` plays phrase step `step`, in units from where the groove `rows` (ticks) puts it. SWING
 * stands on the even grid in the groove's place; LEAN and PUSH go on top. `scale` is 2 under HALF, whose clock runs
 * twice as fast. `grooveStep` is the groove's own count, when it did not start with the phrase. With `bars` (a phrase
 * with a METER, its groove laid out for the whole phrase) the feel starts again on every bar, as the groove does.
 */
export function feelOffset(pocket: Pocket | undefined, step: number, rows: readonly number[], scale: number, grooveStep = step, bars?: Bars): number {
  if (!pocket) return 0;
  if (bars) {
    const at = around(step, rows.length);
    const { start, end } = barAt(bars, at, rows.length);
    const own = rows.slice(start, end);
    const even = own.reduce((sum, ticks) => sum + ticks, 0) / own.length;
    const place = (from: number) => leanPush(pocket, from) * scale + (pocket.swing === undefined ? 0
      : swingOffset(pocket, from, even * MTT_PER_TICK) - grooveOffset(own, from));
    return Math.min(place(at - start), rows[at] * MTT_PER_TICK + place(at + 1 === end ? 0 : at + 1 - start) - POCKET_GUARD);
  }
  const even = rows.reduce((sum, ticks) => sum + ticks, 0) / rows.length;
  const at = (ahead: number) => leanPush(pocket, step + ahead) * scale + (pocket.swing === undefined ? 0
    : swingOffset(pocket, step + ahead, even * MTT_PER_TICK) - grooveOffset(rows, grooveStep + ahead));
  // On a groove with very short rows the feel stops just before the next step.
  return Math.min(at(0), rows[around(grooveStep, rows.length)] * MTT_PER_TICK + at(1) - POCKET_GUARD);
}

/** A row as far as PULL needs it: whether it plays a hit, and how far EUCLID rounded each one up (0 to 1 step). */
interface PulledRow {
  note?: string;
  instrumentId?: number | null;
  pull?: number;
  events?: readonly { note?: string; pull?: number }[];
}
const plays = (note: string | undefined) => Boolean(note) && note !== '---' && note !== 'OFF';

/** The pull distance of a row's hits, its shortest one; null when it plays none. */
export function leastPull(row: PulledRow | undefined): number | null {
  if (!row) return null;
  const pulls = row.events?.length ? row.events.filter((event) => plays(event.note)).map((event) => event.pull ?? 0)
    : row.instrumentId !== null && row.instrumentId !== undefined && plays(row.note) ? [row.pull ?? 0] : [];
  return pulls.length > 0 ? Math.min(...pulls) : null;
}

/**
 * How far back PULL moves a hit that EUCLID rounded up by one whole step (`reach`), and the furthest any hit of this
 * step may go (`limit`), so it stays behind the hits of the step before (`before`: their leastPull). `rowBefore` is
 * the length of the step before on the track's groove, `gap` the way back to where that step plays; any one unit.
 */
export function pullRange(pocket: Pocket, rowBefore: number, gap: number, before: number | null, guard: number): { reach: number; limit: number } {
  const reach = ((pocket.pull ?? 0) / POCKET_MOST) * rowBefore;
  return { reach, limit: before === null ? Infinity : Math.max(0, gap + before * reach - guard) };
}

/** pullRange for phrase step `step` on the groove `rows`, in units (see feelOffset). */
export function pullAt(pocket: Pocket | undefined, step: number, rows: readonly number[], scale: number, before: number | null, grooveStep = step, bars?: Bars): { reach: number; limit: number } {
  if (!pocket?.pull) return { reach: 0, limit: 0 };
  const straight = rows[around(grooveStep - 1, rows.length)] * MTT_PER_TICK;
  const from = (feel: Pocket) => straight + feelOffset(feel, step, rows, scale, grooveStep, bars) - feelOffset(feel, step - 1, rows, scale, grooveStep - 1, bars);
  return pullRange(pocket, Math.max(0, from({ swing: pocket.swing, eighths: pocket.eighths })), from(pocket), before, POCKET_GUARD);
}

/** A pull distance fit to save, or undefined. */
export function cleanPull(value: unknown): number | undefined {
  return typeof value === 'number' && value >= 0 && value < 1 ? value : undefined;
}

const amount = (value: unknown, least = 0): number =>
  (typeof value === 'number' && Number.isInteger(value) ? Math.max(least, Math.min(POCKET_MOST, value)) : 0);

/** A POCKET fit to save: only what is set, or undefined when nothing is. */
export function cleanPocket(raw: unknown): Pocket | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { swing, eighths, lean, push, pull }: Pocket = raw;
  const pocket: Pocket = {
    ...(typeof swing === 'number' && SWINGS.includes(swing) ? { swing } : {}),
    ...(eighths === true ? { eighths } : {}),
    ...(amount(lean) > 0 ? { lean: amount(lean) } : {}),
    ...(amount(push, -POCKET_MOST) !== 0 ? { push: amount(push, -POCKET_MOST) } : {}),
    ...(amount(pull) > 0 ? { pull: amount(pull) } : {}),
  };
  return Object.keys(pocket).length > 0 ? pocket : undefined;
}
