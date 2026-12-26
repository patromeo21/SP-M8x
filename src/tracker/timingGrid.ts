/**
 * One timing grid for the whole app (Stage 6 step 2; owner option B, 2026-12-12).
 *
 * The engine places events on 48 positions per step: 6 M8 ticks x 8 micro-ticks (192 PPQN,
 * 768 per bar). Since step 3a every tick value (DEL, RET, KIL, OFF, PSL, TIC, MOD envelope and
 * LFO ticks, sidechain HOLD / RELEASE / OFFSET) counts M8 ticks, 6 per straight step; saved
 * values convert once on load (m8TicksFromOld). Since step 3c a phrase step's timing nudge is the MTT
 * column; since groove parity part 2 (owner 2026-12-18) one MTT unit is 1/8 of an M8 tick, a fixed
 * time at a tempo (48 in a straight step, the engine's own resolution), on any groove row. The
 * RMX (DJFX LOOPER) tick modes keep eighths of a step (they are modes, not values).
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
/** Old SUB eighths per step (saved phrase nudges before step 3c; table row SUB, pause readout). */
export const SUB_TICKS_PER_STEP = 8;
/** Engine positions in one SUB unit (and in one unit of the old groove presets). */
export const POSITIONS_PER_SUB_TICK = POSITIONS_PER_STEP / SUB_TICKS_PER_STEP;
/** Eighths of a step for the RMX tick modes (T4 / T3 / T2 / 5+3), which are modes, not saved values. */
export const RMX_EIGHTHS_PER_STEP = 8;

/**
 * MTT (step 3c; groove parity part 2, owner 2026-12-18): a phrase step's timing nudge in 1/8 M8 ticks
 * (M8 manual: MTT counts subticks, 8 per tick), so a value is the same time on any groove row. M8 wrapped
 * hex: 01-7F late, FF-80 early (FF = 1/8 tick early). How far a hit can move is one step of its own row
 * (mttRowLimits); the saved value is kept whole.
 */
export const MTT_PER_STEP = POSITIONS_PER_STEP;
/** MTT units in one M8 tick. */
export const MTT_PER_TICK = POSITIONS_PER_M8_TICK;
export const MTT_EARLIEST = -128;
export const MTT_LATEST = 127;
/** The MTT range before part 2 (48ths of a step), kept for converting older saves. */
const OLD_MTT_EARLIEST = -48;
const OLD_MTT_LATEST = 47;

/**
 * LOOP (owner 2026-12-26): how many steps a track plays before it repeats. Its own length while that is shorter
 * than the phrase, else the phrase's (so a phrase shortened under a loop just plays through).
 */
export function trackSteps(loop: number | undefined, phraseLength: number): number {
  return loop !== undefined && Number.isInteger(loop) && loop >= 1 && loop < phraseLength ? loop : phraseLength;
}

/** A saved MTT value, whole and in range (anything else is 00). */
export function clampMtt(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  return Math.max(MTT_EARLIEST, Math.min(MTT_LATEST, Math.round(raw)));
}

/** An old SUB nudge (eighths of a step) as MTT: x 6, exact; +8 (a whole step late) becomes 2F. */
export function mttFromOldSub(oldSub: number): number {
  return Math.max(OLD_MTT_EARLIEST, Math.min(OLD_MTT_LATEST, clampMtt(oldSub * (MTT_PER_STEP / SUB_TICKS_PER_STEP))));
}

/**
 * How far MTT reaches on a row `rowUnits` long (its ticks x 8): one step of the row either way, within
 * 80-7F (groove parity A2, owner 2026-12-18). A skipped row (00) has no room: 00.
 */
export function mttRowLimits(rowUnits: number): { earliest: number; latest: number } {
  const units = Number.isFinite(rowUnits) ? Math.max(0, Math.round(rowUnits)) : 0;
  if (units === 0) return { earliest: 0, latest: 0 };
  return { earliest: Math.max(MTT_EARLIEST, -units), latest: Math.min(MTT_LATEST, units - 1) };
}

/** A saved MTT as it plays on a row `rowUnits` long. */
export function clampMttToRow(value: unknown, rowUnits: number): number {
  const { earliest, latest } = mttRowLimits(rowUnits);
  return Math.max(earliest, Math.min(latest, clampMtt(value)));
}

/**
 * An MTT saved before part 2 (48ths of a step on a row of `rowTicks`) in fixed 1/8 ticks, so it lands
 * where it did: x rowTicks / 6. Straight rows are unchanged.
 */
export function mttFromStepShare(value: number, rowTicks: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(rowTicks) || rowTicks <= 0) return clampMtt(value);
  return clampMtt((value * rowTicks) / M8_TICKS_PER_STEP);
}

/** MTT as M8 wrapped hex: 05 late, FF = 1/8 tick early, 00 on time. */
export function mttHex(value: number): string {
  const v = clampMtt(value);
  return (v < 0 ? 256 + v : v).toString(16).toUpperCase().padStart(2, '0');
}

/** Typed MTT hex back to a value: 80-FF read as early (FF = -1); "-01" also works. Null if not MTT. */
export function parseMtt(text: string): number | null {
  const trimmed = text.trim().replace(/^−/, '-');
  const match = /^(-?)([0-9a-fA-F]{1,2})$/.exec(trimmed);
  if (!match) return null;
  const raw = parseInt(match[2], 16);
  const value = match[1] === '-' ? -raw : raw >= 0x80 ? raw - 256 : raw;
  return value < MTT_EARLIEST || value > MTT_LATEST ? null : value;
}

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

/**
 * Seconds per M8 tick, from the length of a STRAIGHT (06) step. A tick has one fixed length at a
 * tempo (M8: 24 ticks per quarter note); a groove row only says how many ticks its step lasts, so
 * never pass a grooved step's length here (groove parity A, owner 2026-12-18).
 */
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
