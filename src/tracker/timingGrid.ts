/**
 * One timing grid for the whole app (Stage 6 step 2; owner option B, 2026-12-12).
 *
 * The engine places events on 48 positions per step: 6 M8 ticks x 8 micro-ticks (192 PPQN,
 * 768 per bar). Since step 3a every tick value (DEL, RET, KIL, OFF, PSL, TIC, MOD envelope and
 * LFO ticks, sidechain HOLD / RELEASE / OFFSET) counts M8 ticks, 6 per straight step; saved
 * values convert once on load (m8TicksFromOld). SUB keeps its 8 per step until step 3c turns it
 * into the MTT column, and the RMX tick modes keep eighths of a step (they are modes, not values).
 *
 * Every "ticks per step" figure in the app comes from here; no module keeps its own 8.
 */

export const STEPS_PER_BAR = 16;
/** Engine positions per step (6 M8 ticks x 8 micro-ticks). */
export const POSITIONS_PER_STEP = 48;
export const POSITIONS_PER_BAR = STEPS_PER_BAR * POSITIONS_PER_STEP;
/** M8 ticks per straight step (groove 06 06), shown from step 3 on. */
export const M8_TICKS_PER_STEP = 6;
/** MTT micro-ticks per M8 tick (step 3). */
export const POSITIONS_PER_M8_TICK = POSITIONS_PER_STEP / M8_TICKS_PER_STEP;
/** Ticks per step for every tick value: M8 ticks (step 3a, 2026-12-13). */
export const TICKS_PER_STEP = M8_TICKS_PER_STEP;
/** Engine positions in one tick. */
export const POSITIONS_PER_TICK = POSITIONS_PER_STEP / TICKS_PER_STEP;
/** SUB offsets per step, until step 3c turns SUB into the MTT column. */
export const SUB_TICKS_PER_STEP = 8;
/** Engine positions in one SUB unit (and in one unit of the old groove presets). */
export const POSITIONS_PER_SUB_TICK = POSITIONS_PER_STEP / SUB_TICKS_PER_STEP;
/** Eighths of a step for the RMX tick modes (T4 / T3 / T2 / 5+3), which are modes, not saved values. */
export const RMX_EIGHTHS_PER_STEP = 8;

/**
 * An old 8-per-step tick value in M8 ticks (step 3a): x 6/8, rounded to the nearest tick. Values
 * that were a multiple of 4 stay exact; a non-zero value never becomes 0.
 */
export function m8TicksFromOld(oldTicks: number): number {
  if (!Number.isFinite(oldTicks)) return 0;
  // Rounded by size, so +2 and -2 both become 2 ticks (early and late nudges stay mirror images).
  const size = Math.max(1, Math.round((Math.abs(oldTicks) * M8_TICKS_PER_STEP) / SUB_TICKS_PER_STEP));
  return oldTicks === 0 ? 0 : Math.sign(oldTicks) * size;
}

/** Seconds per tick for a step of this length. */
export function tickSeconds(stepSeconds: number): number {
  return stepSeconds / TICKS_PER_STEP;
}

/** Seconds per engine position for a step of this length. */
export function positionSeconds(stepSeconds: number): number {
  return stepSeconds / POSITIONS_PER_STEP;
}

/** Ticks as engine positions (exact: 1 M8 tick = 8 positions). */
export function ticksToPositions(ticks: number): number {
  return ticks * POSITIONS_PER_TICK;
}

/** The part of an audio context the heard-time maths reads (an AudioContext fits). */
export interface HeardClock {
  currentTime: number;
  baseLatency?: number;
  outputLatency?: number;
}

/** Longest sound delay trusted (Bluetooth can report about 0.2 s; anything past this is a bad reading). */
const MAX_SOUND_DELAY_SECONDS = 0.5;

/**
 * How long the device takes to get sound from the audio clock to the speaker (owner, 2026-12-13:
 * the loop wrap looked early because the cursor ran ahead of the sound). Safari on iPadOS 18.4+
 * reports outputLatency; older versions report only baseLatency.
 */
export function soundDelaySeconds(clock: HeardClock): number {
  const base = typeof clock.baseLatency === 'number' && Number.isFinite(clock.baseLatency) && clock.baseLatency > 0 ? clock.baseLatency : 0;
  const output = typeof clock.outputLatency === 'number' && Number.isFinite(clock.outputLatency) && clock.outputLatency > 0 ? clock.outputLatency : 0;
  return Math.min(MAX_SOUND_DELAY_SECONDS, base + output);
}

/** The audio-clock time being heard right now; playheads draw from this, not from currentTime. */
export function heardTime(clock: HeardClock): number {
  return clock.currentTime - soundDelaySeconds(clock);
}
