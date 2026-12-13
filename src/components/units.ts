/**
 * Stage 5 (2026-12-13): small unit readouts beside panel numbers (tracker cells stay pure hex).
 * Times read in steps (one 16th-note step), so they keep their meaning at any tempo.
 */
import { TICKS_PER_STEP } from '../project/instruments';

/** Ticks as steps, e.g. 4 ticks -> "0.5 st". */
export function stepsUnit(ticks: number): string {
  const steps = Math.round((ticks / TICKS_PER_STEP) * 100) / 100;
  return `${steps} st`;
}

/** A 0..max value as a percentage, e.g. 128 of 255 -> "50%". */
export function percentUnit(value: number, max: number): string {
  return `${Math.round((Math.max(0, Math.min(max, value)) / max) * 100)}%`;
}
