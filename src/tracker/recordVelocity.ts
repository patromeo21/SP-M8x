/**
 * Pad velocity (Stage 6 step 6, owner-approved 2026-12-15): what VOL a pad hit plays and records at.
 * Velocity changes volume only, as MPC and SP-404 do out of the box; it is the phrase's VOL column
 * (00-7F), the same value playback already uses.
 *
 * FIXED (default): every hit uses one level (MPC Full Level when it is 7F).
 * ZONE: where the pad is touched sets it: top edge 7F, bottom edge 20 (a quiet ghost, never silent).
 * iPad browsers report no touch pressure, so the touch position stands in for it. Hits with no touch
 * position (a mouse click, the keyboard) use the FIXED level.
 *
 * Both settings are saved on this device (like REC QUANT), not in the project.
 * Prior-art check: position-to-velocity as on touch-screen pad apps; a few lines of own code.
 */

export type VelocityMode = 'fixed' | 'zone';

export const VELOCITY_MAX = 0x7f;
/** Owner 2026-12-15: the bottom edge of a pad in ZONE mode. */
export const ZONE_MIN_VELOCITY = 0x20;
export const VELOCITY_MODE_DEFAULT: VelocityMode = 'fixed';
export const FIXED_VELOCITY_DEFAULT = VELOCITY_MAX;

const MODE_KEY = 'spm8x.velMode';
const FIXED_KEY = 'spm8x.velFixed';

export function isVelocityMode(value: unknown): value is VelocityMode {
  return value === 'fixed' || value === 'zone';
}

/** A velocity byte, 01-7F (00 would record a silent hit). */
export function clampVelocity(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.min(VELOCITY_MAX, Math.round(value))) : VELOCITY_MAX;
}

/** ZONE: 0 = top edge of the pad (7F), 1 = bottom edge (20); straight line between. */
export function zoneVelocity(fromTop: number): number {
  const position = Number.isFinite(fromTop) ? Math.max(0, Math.min(1, fromTop)) : 0;
  return Math.round(VELOCITY_MAX - (VELOCITY_MAX - ZONE_MIN_VELOCITY) * position);
}

/** The VOL a hit gets: ZONE with a touch position, otherwise the FIXED level. */
export function hitVelocity(mode: VelocityMode, fixed: number, fromTop: number | null): number {
  return mode === 'zone' && fromTop !== null ? zoneVelocity(fromTop) : clampVelocity(fixed);
}

function readStorage(key: string): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  } catch {
    // Private mode or full storage: the setting lasts until reload.
  }
}

let mode: VelocityMode = (() => {
  const raw = readStorage(MODE_KEY);
  return isVelocityMode(raw) ? raw : VELOCITY_MODE_DEFAULT;
})();
let fixed: number = (() => {
  const raw = readStorage(FIXED_KEY);
  return raw === null ? FIXED_VELOCITY_DEFAULT : clampVelocity(Number(raw));
})();

export function velocityMode(): VelocityMode {
  return mode;
}

export function fixedVelocity(): number {
  return fixed;
}

export function setVelocityMode(next: VelocityMode): void {
  mode = next;
  writeStorage(MODE_KEY, next);
}

export function setFixedVelocity(next: number): void {
  fixed = clampVelocity(next);
  writeStorage(FIXED_KEY, String(fixed));
}

/**
 * The touch position of the pad press being handled right now. A pad's pointer handler sets it
 * around its (synchronous) press call, so every layer of that press reads the same touch and two
 * fingers landing together never swap positions.
 */
let pressFromTop: number | null = null;

export function withTouchPosition<T>(fromTop: number, press: () => T): T {
  const previous = pressFromTop;
  pressFromTop = Number.isFinite(fromTop) ? Math.max(0, Math.min(1, fromTop)) : null;
  try {
    return press();
  } finally {
    pressFromTop = previous;
  }
}

/** The VOL for the pad press being handled now (read synchronously at the start of the press). */
export function currentHitVelocity(): number {
  return hitVelocity(mode, fixed, pressFromTop);
}
