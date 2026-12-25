/**
 * Where the S and E markers show in the zoomed waveform (step 4j, owner 2026-12-25). A marker outside the
 * view is never drawn on its edge, where it looked like the sample's real end: it becomes a tag that
 * names the side it is on, and tapping the tag moves the view to it.
 */

/** A finger has to move this far (px) before a marker follows it, so a tap can't change the sample. */
export const MARKER_SLIP_PX = 4;

export type MarkerSide = 'left' | 'in' | 'right';

/** Which side of the view a marker is on. */
export function markerSide(frame: number, viewStart: number, viewEnd: number): MarkerSide {
  if (frame < viewStart) return 'left';
  return frame > viewEnd ? 'right' : 'in';
}

/** The view start (frames) that shows a marker: S a little in from the left, E a little in from the right. */
export function viewStartFor(edge: 'start' | 'end', frame: number, viewLength: number, length: number): number {
  const inset = viewLength * (edge === 'start' ? 0.15 : 0.85);
  return Math.max(0, Math.min(Math.max(0, length - viewLength), Math.round(frame - inset)));
}

/** A drag's position once it has passed the slip distance (it starts from there, with no jump), or null before. */
export function dragPastSlip(startX: number, clientX: number): number | null {
  const moved = clientX - startX;
  if (Math.abs(moved) < MARKER_SLIP_PX) return null;
  return clientX - Math.sign(moved) * MARKER_SLIP_PX;
}

/** Seconds for a tag: tenths under a minute, m:ss above. */
export function tagTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  if (safe < 59.95) return `${safe.toFixed(1)}s`;
  const whole = Math.round(safe);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
