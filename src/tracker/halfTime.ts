/**
 * HALF (owner 2026-12-25): the clock runs at double BPM while the beat keeps its feel, the M8 way of getting
 * finer timing (170 BPM with groove 0C plays like 85 with 06). A step holds 12 ticks instead of 6, so swing,
 * MTT, DEL and RET land twice as finely.
 *
 * Turning it on doubles what counts clock ticks in the phrases: BPM, every groove row, MTT, and DEL / RET /
 * KIL / OFF / PSL. Everything else (count-in, delays, LFO and MOD times, sidechain, tables, bar lengths)
 * reads `feelBpm`, so its numbers and its sound stay as they were. Off halves the same values again.
 */
import type { Pattern, ProjectSettings } from '../project/projectController';
import { clampMtt, M8_TICKS_PER_STEP } from './timingGrid';
import { isValidGroove, MAX_GROOVE_TICKS, normalizeGrooves } from './grooves';

/** The clock range a project may have. */
export const CLOCK_BPM = { min: 40, max: 300 } as const;

type Tempo = Pick<ProjectSettings, 'bpm' | 'halfTime'>;

/** The tempo the beat is felt at: half the clock while HALF is on. */
export function feelBpm(settings: Tempo): number {
  return settings.halfTime ? settings.bpm / 2 : settings.bpm;
}

/** Clock ticks in a straight step: 6, or 12 while HALF is on. */
export function straightTicks(settings: Pick<ProjectSettings, 'halfTime'>): number {
  return settings.halfTime ? M8_TICKS_PER_STEP * 2 : M8_TICKS_PER_STEP;
}

const NUMBER_CODES: ReadonlySet<string> = new Set(['DEL', 'KIL', 'NOFF', 'PSL']);

/** One value there or back. `lossy`: it had no exact match, so it plays a little differently. */
interface Scaled { value: number; lossy: boolean }

function scaleTicks(value: number, on: boolean, max: number): Scaled {
  if (value <= 0) return { value, lossy: false };
  if (on) return { value: Math.min(max, value * 2), lossy: value * 2 > max };
  return { value: Math.max(1, Math.round(value / 2)), lossy: value % 2 !== 0 };
}

/** A tick command's value; RET is two digits: Y ticks between hits, or with Y 0 one hit after X ticks. */
export function scaleCommand(code: string | undefined, value: number | undefined, on: boolean): Scaled | null {
  if (code === undefined || value === undefined || !Number.isFinite(value)) return null;
  if (NUMBER_CODES.has(code)) return scaleTicks(value, on, 255);
  if (code !== 'RET') return null;
  const x = value >> 4, y = value & 15;
  if (y > 0) {
    const every = scaleTicks(y, on, 15);
    return { value: (x << 4) | every.value, lossy: every.lossy };
  }
  const after = scaleTicks(x, on, 15);
  return { value: after.value << 4, lossy: after.lossy };
}

function scaleMtt(value: number, on: boolean): Scaled {
  const exact = on ? value * 2 : value / 2;
  const next = clampMtt(Math.sign(exact) * Math.round(Math.abs(exact)));
  return { value: next === 0 ? 0 : next, lossy: next !== exact };
}

/** Groove rows; halving keeps the groove's total (0D 0B becomes 07 05), so the bar never changes length. */
export function scaleGroove(rows: readonly number[], on: boolean): { rows: number[]; lossy: boolean } {
  if (on) return { rows: rows.map((row) => Math.min(MAX_GROOVE_TICKS, row * 2)), lossy: rows.some((row) => row * 2 > MAX_GROOVE_TICKS) };
  let ticks = 0, given = 0;
  const half = rows.map((row) => {
    ticks += row;
    const next = row === 0 ? 0 : Math.max(1, Math.round(ticks / 2) - given);
    given += next;
    return next;
  });
  return { rows: isValidGroove(half) ? half : [...rows], lossy: rows.some((row) => row % 2 !== 0) };
}

interface HitCells {
  subTickOffset?: number;
  fx?: string; fxValue?: number;
  fx2?: string; fx2Value?: number;
  fx3?: string; fx3Value?: number;
}

/** Scales one hit's nudge and tick commands in place; returns how many had no exact match. */
function scaleHit(hit: HitCells, on: boolean): number {
  let lossy = 0;
  if (hit.subTickOffset) {
    const next = scaleMtt(hit.subTickOffset, on);
    hit.subTickOffset = next.value;
    if (next.lossy) lossy++;
  }
  const first = scaleCommand(hit.fx, hit.fxValue, on);
  if (first) hit.fxValue = first.value;
  const second = scaleCommand(hit.fx2, hit.fx2Value, on);
  if (second) hit.fx2Value = second.value;
  const third = scaleCommand(hit.fx3, hit.fx3Value, on);
  if (third) hit.fx3Value = third.value;
  return lossy + [first, second, third].filter((cell) => cell?.lossy).length;
}

/** Why HALF can't change now, or null. */
export function halfTimeBlocked(settings: Tempo): string | null {
  if (!settings.halfTime && settings.bpm * 2 > CLOCK_BPM.max) return `HALF NEEDS ${CLOCK_BPM.max / 2} BPM OR LESS`;
  if (settings.halfTime && settings.bpm / 2 < CLOCK_BPM.min) return `SET ${CLOCK_BPM.min * 2} BPM OR MORE TO TURN HALF OFF`;
  return null;
}

/** Turns HALF on or off in place; returns how many values had no exact match. */
export function applyHalfTime(settings: ProjectSettings, patterns: readonly Pattern[], on: boolean): number {
  if (Boolean(settings.halfTime) === on) return 0;
  const blocked = halfTimeBlocked(settings);
  if (blocked) throw new RangeError(blocked);
  let lossy = 0;
  settings.bpm = on ? settings.bpm * 2 : settings.bpm / 2;
  settings.grooves = normalizeGrooves(settings.grooves).map((rows) => {
    const next = scaleGroove(rows, on);
    if (next.lossy) lossy++;
    return next.rows;
  });
  if (on) settings.halfTime = true;
  else delete settings.halfTime;
  for (const pattern of patterns) for (const track of pattern.tracks) for (const step of track.steps) {
    // A stack's first hit is the step itself, so its values are counted once.
    const own = scaleHit(step, on);
    const stacked = (step.events ?? []).reduce((sum, event) => sum + scaleHit(event, on), 0);
    lossy += step.events?.length ? stacked : own;
  }
  return lossy;
}
