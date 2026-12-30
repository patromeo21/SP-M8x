/**
 * Shared touch drag engine (owner request 2026-12-16): how knobs (and later every slider and number
 * box) turn under a finger, like a hardware sampler / DAW knob with acceleration.
 *
 * - The value moves in notches (a knob's finest step).
 * - Drag up / down: COARSE, a bigger notch jump (about 1/64 of the range, so 00-FF moves in 4s).
 * - Drag sideways: FINE, exactly one notch.
 * - The first few pixels decide the direction; after a short pause the direction can change.
 * - Drag speed: slow drags move exactly one step at a time, faster ones speed up smoothly to at
 *   most 4x. Leftover movement carries over, so very slow drags still land on every value.
 *
 * Prior-art check: the accelerated-knob behaviour of DAWs and MPC touch knobs; own code.
 */

export const PX_PER_NOTCH = 6;
export const AXIS_LOCK_PX = 6;
export const AXIS_RELOCK_PAUSE_MS = 250;
/** Below this speed (px per ms) there is no speed-up. */
export const SLOW_SPEED = 0.25;
/** At this speed and above the drag runs at MAX_GAIN. */
export const FAST_SPEED = 1.25;
export const MAX_GAIN = 4;
/** Coarse steps are about this share of the range. */
export const COARSE_DIVISIONS = 64;

export type DragAxis = 'coarse' | 'fine';

export function coarseNotches(totalNotches: number): number {
  return Math.max(1, Math.round(totalNotches / COARSE_DIVISIONS));
}

/** Speed-up for a drag speed in px per ms: 1 when slow, up to MAX_GAIN when fast. */
export function speedGain(speed: number): number {
  if (!Number.isFinite(speed) || speed <= SLOW_SPEED) return 1;
  const t = Math.min(1, (speed - SLOW_SPEED) / (FAST_SPEED - SLOW_SPEED));
  return 1 + (MAX_GAIN - 1) * t;
}

export class KnobDrag {
  private notch: number;
  private axis: DragAxis | null = null;
  private anchorX: number;
  private anchorY: number;
  private lastX: number;
  private lastY: number;
  private lastT: number;
  private carry = 0;
  private speed = 0;

  constructor(
    startNotch: number,
    private readonly totalNotches: number,
    x: number,
    y: number,
    t: number,
    /** Sideways never speeds up, for values that must land exactly (number boxes, owner 2026-12-30). */
    private readonly steadyFine = false,
  ) {
    this.notch = Math.max(0, Math.min(totalNotches, Math.round(startNotch)));
    this.anchorX = this.lastX = x;
    this.anchorY = this.lastY = y;
    this.lastT = t;
  }

  /** The axis in use (null until the drag has picked one). */
  public currentAxis(): DragAxis | null {
    return this.axis;
  }

  /** Whether the finger has travelled far enough to count as a drag (not a tap). */
  public hasMoved(): boolean {
    return this.axis !== null;
  }

  /** Moves the drag to (x, y) at time t; returns the new notch (0..totalNotches). */
  public move(x: number, y: number, t: number): number {
    const dt = Math.max(1, t - this.lastT);
    if (this.axis !== null && t - this.lastT >= AXIS_RELOCK_PAUSE_MS) {
      // A pause frees the direction, so a coarse sweep can finish with a fine nudge.
      this.axis = null;
      this.anchorX = this.lastX;
      this.anchorY = this.lastY;
      this.carry = 0;
    }
    const dx = x - this.lastX;
    const dy = y - this.lastY;
    this.lastX = x;
    this.lastY = y;
    this.lastT = t;
    if (this.axis === null) {
      const totalX = x - this.anchorX;
      const totalY = y - this.anchorY;
      if (Math.abs(totalX) + Math.abs(totalY) < AXIS_LOCK_PX) return this.notch;
      this.axis = Math.abs(totalX) > Math.abs(totalY) ? 'fine' : 'coarse';
      // The pixels used to decide count toward the first move.
      return this.apply(this.axis === 'fine' ? totalX : -totalY, Math.hypot(totalX, totalY) / dt);
    }
    const along = this.axis === 'fine' ? dx : -dy;
    return this.apply(along, Math.abs(along) / dt);
  }

  private apply(distance: number, rawSpeed: number): number {
    this.speed = this.speed * 0.5 + rawSpeed * 0.5;
    this.carry += (distance * (this.steadyFine && this.axis === 'fine' ? 1 : speedGain(this.speed))) / PX_PER_NOTCH;
    // A hair of tolerance so six 1/6-notch moves make exactly one notch (float sums fall just short).
    const steps = Math.trunc(this.carry + Math.sign(this.carry) * 1e-9);
    if (steps === 0) return this.notch;
    this.carry -= steps;
    const size = this.axis === 'coarse' ? coarseNotches(this.totalNotches) : 1;
    const next = this.notch + steps * size;
    this.notch = Math.max(0, Math.min(this.totalNotches, next));
    if (next !== this.notch) this.carry = 0; // pinned at an end: no stored push past it
    return this.notch;
  }
}

/** Two taps within this time, each without moving, are a double-tap. */
export const DOUBLE_TAP_MS = 300;
/** A press that moves less than this (px) and lasts less than TAP_MAX_MS is a tap. */
export const TAP_SLOP_PX = 8;
export const TAP_MAX_MS = 250;

/**
 * Double-tap detector for anything a finger can also drag. Feed it presses and releases;
 * `release` returns true on the second quick, still tap.
 */
export class DoubleTap {
  private downX = 0;
  private downY = 0;
  private downT = 0;
  private lastTapT = -Infinity;

  public press(x: number, y: number, t: number): void {
    this.downX = x;
    this.downY = y;
    this.downT = t;
  }

  public release(x: number, y: number, t: number): boolean {
    const still = Math.hypot(x - this.downX, y - this.downY) < TAP_SLOP_PX && t - this.downT < TAP_MAX_MS;
    if (!still) {
      this.lastTapT = -Infinity;
      return false;
    }
    if (t - this.lastTapT < DOUBLE_TAP_MS) {
      this.lastTapT = -Infinity;
      return true;
    }
    this.lastTapT = t;
    return false;
  }
}
