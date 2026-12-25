/**
 * Hold-and-drag on a list cell (note, pad, command...), owner 2026-12-22: the same gesture as the hex
 * values, moving through the picker's own list. Up is the next entry, down the one before.
 */
import { AXIS_LOCK_PX, AXIS_RELOCK_PAUSE_MS } from './dragEngine';

/** Finger travel per list entry: a little more than a value step, so a command is easy to land on. */
export const DRAG_PX_PER_CHOICE = 9;

/**
 * The entry after dragging `dy` pixels (up is negative). A value outside the list (an empty note cell)
 * lands on `startAt` with the first step, either way. Under one step of travel changes nothing.
 */
export function dragChoice(choices: readonly string[], value: string, startAt: string | undefined, dy: number): string {
  if (choices.length === 0) return value;
  const steps = Math.trunc(-dy / DRAG_PX_PER_CHOICE);
  if (steps === 0) return value;
  const from = choices.indexOf(value);
  const start = from >= 0 ? from : Math.max(0, startAt === undefined ? 0 : choices.indexOf(startAt));
  const moved = from >= 0 ? steps : steps - Math.sign(steps);
  return choices[Math.max(0, Math.min(choices.length - 1, start + moved))];
}

/** Sideways travel per entry: longer, so one entry at a time is easy to land on. */
export const SIDE_PX_PER_CHOICE = 14;

/**
 * A drag through a list in either direction (owner 2026-12-25, M8 style): up / down moves quicker, sideways
 * slower. The first few pixels pick the direction; a short pause frees it again, as on the values.
 */
export class ChoiceDrag {
  private axis: 'up' | 'side' | null = null;
  private anchor: { x: number; y: number };
  private last: { x: number; y: number; t: number };
  /** Travel so far, in up-pixels. */
  private travel = 0;

  constructor(private readonly choices: readonly string[], private readonly value: string, private readonly startAt: string | undefined, x: number, y: number, t: number) {
    this.anchor = { x, y };
    this.last = { x, y, t };
  }

  public hasMoved(): boolean {
    return this.axis !== null || this.travel !== 0;
  }

  /** The finger is at (x, y) at time t: the entry it has reached. */
  public move(x: number, y: number, t: number): string {
    if (this.axis !== null && t - this.last.t >= AXIS_RELOCK_PAUSE_MS) {
      this.axis = null;
      this.anchor = { x: this.last.x, y: this.last.y };
    }
    let from: { x: number; y: number } = this.last;
    if (this.axis === null) {
      const dx = Math.abs(x - this.anchor.x), dy = Math.abs(y - this.anchor.y);
      this.last = { x, y, t };
      if (dx + dy < AXIS_LOCK_PX) return this.reached();
      this.axis = dx > dy ? 'side' : 'up';
      from = this.anchor; // the pixels that picked the direction count too
    }
    this.travel += this.axis === 'side' ? ((x - from.x) * DRAG_PX_PER_CHOICE) / SIDE_PX_PER_CHOICE : from.y - y;
    this.last = { x, y, t };
    return this.reached();
  }

  private reached(): string {
    return dragChoice(this.choices, this.value, this.startAt, -Math.round(this.travel * 1000) / 1000);
  }
}
