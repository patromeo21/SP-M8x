/**
 * One timing grid for the whole app (Stage 6 step 2; owner option B, 2026-12-12).
 *
 * The engine places events on 48 positions per step: 6 M8 ticks x 8 micro-ticks (192 PPQN,
 * 768 per bar). Saved values (SUB, DEL, RET, KIL, TIC, mod ticks, RMX ticks, sidechain ticks)
 * still count in the older 8-per-step ticks until step 3 moves the screen and the saves to M8
 * ticks. Each old tick is exactly 6 positions, so nothing moves in between.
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
/** Ticks per step that saved values use until step 3 converts them. */
export const TICKS_PER_STEP = 8;
/** Engine positions in one saved-value tick. */
export const POSITIONS_PER_TICK = POSITIONS_PER_STEP / TICKS_PER_STEP;

/** Seconds per saved-value tick for a step of this length. */
export function tickSeconds(stepSeconds: number): number {
  return stepSeconds / TICKS_PER_STEP;
}

/** Seconds per engine position for a step of this length. */
export function positionSeconds(stepSeconds: number): number {
  return stepSeconds / POSITIONS_PER_STEP;
}

/** Saved-value ticks as engine positions (exact: 1 tick = 6 positions). */
export function ticksToPositions(ticks: number): number {
  return ticks * POSITIONS_PER_TICK;
}
