/**
 * Hold-and-drag on a list cell (note, pad, command...), owner 2026-12-22: the same gesture as the hex
 * values, moving through the picker's own list. Up is the next entry, down the one before.
 */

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
