/**
 * M8-style hex values (2026-12-07 decision): numbers show as hex for display only; saved values
 * never change. Signed values show a sign in front ("+0C", "-0C"); zero shows plain "00".
 */

/** Unsigned hex, upper case, padded to at least `digits` (e.g. 127 -> "7F", 5 -> "05"). */
export function toHex(value: number, digits = 2): string {
  const n = Math.max(0, Math.round(Number.isFinite(value) ? value : 0));
  return n.toString(16).toUpperCase().padStart(digits, '0');
}

/** Signed hex: "+0C", "-0C" or "00". Uses a real minus sign for readability. */
export function toSignedHex(value: number, digits = 2): string {
  const n = Math.round(Number.isFinite(value) ? value : 0);
  if (n === 0) return toHex(0, digits);
  return `${n < 0 ? '−' : '+'}${toHex(Math.abs(n), digits)}`;
}

/** Digits needed to show every value up to `max` (at least 1). */
export function hexDigits(max: number): number {
  return Math.max(1, Math.ceil(Math.log2(Math.max(1, Math.abs(Math.round(max))) + 1) / 4));
}

/**
 * Reads typed hex ("7f", "+0c", "-0C", "−0C"). Returns null for anything that is not hex,
 * so a typo never changes the value.
 */
export function parseHex(text: string): number | null {
  const trimmed = text.trim().replace(/^−/, '-');
  const match = /^([+-]?)([0-9a-fA-F]{1,4})$/.exec(trimmed);
  if (!match) return null;
  const magnitude = parseInt(match[2], 16);
  return match[1] === '-' ? -magnitude : magnitude;
}

export function clampValue(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

/** Pixels of finger travel per value step when dragging on a number. */
export const DRAG_PX_PER_STEP = 6;
/** Finger travel before a touch counts as a drag rather than a tap. */
export const DRAG_START_PX = 6;

/**
 * Value after dragging `dy` pixels (up is negative, so dragging up raises the value), like a knob.
 * Wide ranges move faster so FF is reachable in one swipe, unless `fine` asks for single steps.
 */
export function dragValue(start: number, dy: number, min: number, max: number, fine = false): number {
  const span = max - min;
  const stepSize = span > 64 && !fine ? 2 : 1;
  const steps = Math.trunc(-dy / DRAG_PX_PER_STEP);
  return clampValue(start + steps * stepSize, min, max);
}

/** A 1-based number (step, row, slice) shown M8-style from 00: 1 -> "00", 16 -> "0F". */
export function hexFrom1(oneBased: number, digits = 2): string {
  return toHex(oneBased - 1, digits);
}

/** Slice readout: slice 1 -> "S00" (2026-12-08). */
export function sliceTag(slice: number): string {
  return `S${hexFrom1(slice)}`;
}

/** Steps a real-unit slider is split into for hex display: 00-7F (2026-12-07 decision). */
export const POSITION_STEPS = 127;

/**
 * Slider value -> hex position. Unsigned ranges map to 00-7F; signed ranges (min = -max, e.g. pan)
 * map to -40..+40 around 00 (M8 style, centre = 00).
 */
export function rangePosition(value: number, min: number, max: number): number {
  if (max <= min) return 0;
  if (min === -max) return Math.round((value / max) * (POSITION_STEPS + 1) / 2);
  return Math.round(((value - min) / (max - min)) * POSITION_STEPS);
}

/** Hex position -> slider value, snapped to the slider's own step. */
export function positionValue(position: number, min: number, max: number, step: number): number {
  const raw = min === -max
    ? (position / ((POSITION_STEPS + 1) / 2)) * max
    : min + (position / POSITION_STEPS) * (max - min);
  const clamp = (v: number) => Math.max(min, Math.min(max, Number(v.toFixed(6))));
  // Snap to the slider's step when that keeps the same position, so values stay tidy; otherwise
  // keep the in-between value, so every nudge moves (a coarse slider never gets stuck).
  const snapped = step > 0 ? clamp(Math.round((raw - min) / step) * step + min) : clamp(raw);
  return rangePosition(snapped, min, max) === position ? snapped : clamp(raw);
}
