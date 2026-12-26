import { MTT_PER_TICK } from './timingGrid';

/**
 * POCKET (owner 2026-12-26): a track's own feel, saved with its phrase. Nothing is random and nothing drifts: the
 * bar stays where it is and only the track's steps move inside it. With no value set a track plays as it always did.
 *
 * SWING  the in-between steps land late, on 16ths or on 8ths; it takes the groove's place on this track.
 * LEAN   the beats sit late while the steps between them stay put.
 * PUSH   the whole track sits late.
 *
 * One unit is one MTT unit, 1/48 of a straight step (312.5 / BPM ms), at the tempo the beat is felt at.
 */
export interface Pocket {
  /** One of SWINGS, in percent. Missing = the track follows the groove. */
  swing?: number;
  /** SWING and LEAN count in 8ths instead of 16ths. */
  eighths?: boolean;
  lean?: number;
  push?: number;
}

/** Whole groove rows at 24 ticks a step, so 58% is 1C 14, as an M8 at 96 PPQN would play it. */
export const SWINGS: readonly number[] = [50, 52, 54, 56, 58, 60, 62, 65, 67, 71];
/** LEAN and PUSH run 0-F. */
export const POCKET_MOST = 15;

const around = (step: number, count: number) => ((step % count) + count) % count;

/** A step never lands closer than this to the next one, in units. */
export const POCKET_GUARD = 6;

/** How far SWING moves phrase step `step` from an even grid, in units; `stepUnits` = an even step's length. */
function swingOffset(pocket: Pocket, step: number, stepUnits: number): number {
  if (pocket.swing === undefined) return 0;
  const longer = ((2 * Math.round((pocket.swing * 48) / 100) - 48) / 48) * stepUnits;
  const group = pocket.eighths ? 2 : 1;
  const at = around(step, 2 * group);
  return Math.min(at, 2 * group - at) * longer;
}

/** How late LEAN and PUSH put phrase step `step`, in units. */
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
 * twice as fast. `grooveStep` is the groove's own count, when it did not start with the phrase.
 */
export function feelOffset(pocket: Pocket | undefined, step: number, rows: readonly number[], scale: number, grooveStep = step): number {
  if (!pocket) return 0;
  const even = rows.reduce((sum, ticks) => sum + ticks, 0) / rows.length;
  const at = (ahead: number) => leanPush(pocket, step + ahead) * scale + (pocket.swing === undefined ? 0
    : swingOffset(pocket, step + ahead, even * MTT_PER_TICK) - grooveOffset(rows, grooveStep + ahead));
  // On a groove with very short rows the feel stops just before the next step.
  return Math.min(at(0), rows[around(grooveStep, rows.length)] * MTT_PER_TICK + at(1) - POCKET_GUARD);
}

const amount = (value: unknown): number =>
  (typeof value === 'number' && Number.isInteger(value) ? Math.max(0, Math.min(POCKET_MOST, value)) : 0);

/** A POCKET fit to save: only what is set, or undefined when nothing is. */
export function cleanPocket(raw: unknown): Pocket | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { swing, eighths, lean, push }: Pocket = raw;
  const pocket: Pocket = {
    ...(typeof swing === 'number' && SWINGS.includes(swing) ? { swing } : {}),
    ...(eighths === true ? { eighths } : {}),
    ...(amount(lean) > 0 ? { lean: amount(lean) } : {}),
    ...(amount(push) > 0 ? { push: amount(push) } : {}),
  };
  return Object.keys(pocket).length > 0 ? pocket : undefined;
}
