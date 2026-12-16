/**
 * Performance MUTE / SOLO (Stage 6 step 8, owner-approved 2026-12-15): live drops for tracks
 * (MIXER M / S buttons) and pads (MPC Pad Mute-style MUTE and SOLO modes on the pad bar).
 * Performance only: never recorded, never saved, cleared on reload.
 *
 * A hit is heard when its track and pad are not muted, and, if any track is soloed, its track is
 * one of them, and, if any pad is soloed, its pad is one of them (MPC rules: solo wins over the rest).
 *
 * Gesture (Elektron / MPC style): a press flips the state at once; a press held past
 * HOLD_MOMENTARY_MS flips it back on release (momentary), a quick tap leaves it flipped (latch).
 * Prior-art check: MPC Track Mute / Pad Mute and Elektron mute gesture behaviour; own code.
 */

export const TRACK_COUNT = 8;
export const HOLD_MOMENTARY_MS = 300;

export interface PerformanceMutes {
  readonly trackMute: readonly boolean[];
  readonly trackSolo: readonly boolean[];
  readonly padMute: readonly string[];
  readonly padSolo: readonly string[];
}

export function emptyPerformanceMutes(): PerformanceMutes {
  return {
    trackMute: Array.from({ length: TRACK_COUNT }, () => false),
    trackSolo: Array.from({ length: TRACK_COUNT }, () => false),
    padMute: [],
    padSolo: [],
  };
}

/** Whether a hit on this track and pad is heard under the current mutes and solos. */
export function isHeard(state: PerformanceMutes, trackIndex: number, padId: string): boolean {
  if (state.trackMute[trackIndex]) return false;
  if (state.padMute.includes(padId)) return false;
  if (state.trackSolo.some(Boolean) && !state.trackSolo[trackIndex]) return false;
  if (state.padSolo.length > 0 && !state.padSolo.includes(padId)) return false;
  return true;
}

/** Whether a pad is silenced by someone else's solo (for its dimmed look). */
export function isPadSoloedOut(state: PerformanceMutes, padId: string): boolean {
  return state.padSolo.length > 0 && !state.padSolo.includes(padId);
}

export function isTrackSoloedOut(state: PerformanceMutes, trackIndex: number): boolean {
  return state.trackSolo.some(Boolean) && !state.trackSolo[trackIndex];
}

export type MuteKind = 'mute' | 'solo';

export function withTrack(state: PerformanceMutes, kind: MuteKind, trackIndex: number, on: boolean): PerformanceMutes {
  if (!Number.isInteger(trackIndex) || trackIndex < 0 || trackIndex >= TRACK_COUNT) return state;
  const list = [...(kind === 'mute' ? state.trackMute : state.trackSolo)];
  list[trackIndex] = on;
  return kind === 'mute' ? { ...state, trackMute: list } : { ...state, trackSolo: list };
}

export function withPad(state: PerformanceMutes, kind: MuteKind, padId: string, on: boolean): PerformanceMutes {
  const current = kind === 'mute' ? state.padMute : state.padSolo;
  const list = on ? (current.includes(padId) ? [...current] : [...current, padId]) : current.filter((id) => id !== padId);
  return kind === 'mute' ? { ...state, padMute: list } : { ...state, padSolo: list };
}

/** Clears every pad mute (or every pad solo) at once: the quick way out after a breakdown. */
export function clearPads(state: PerformanceMutes, kind: MuteKind): PerformanceMutes {
  return kind === 'mute' ? { ...state, padMute: [] } : { ...state, padSolo: [] };
}

export function trackIsOn(state: PerformanceMutes, kind: MuteKind, trackIndex: number): boolean {
  return Boolean((kind === 'mute' ? state.trackMute : state.trackSolo)[trackIndex]);
}

export function padIsOn(state: PerformanceMutes, kind: MuteKind, padId: string): boolean {
  return (kind === 'mute' ? state.padMute : state.padSolo).includes(padId);
}

/**
 * Tap = latch, hold = momentary. `press` flips at once and returns the release handler, which
 * flips back only when the press lasted HOLD_MOMENTARY_MS or longer.
 */
export function latchOrHold(isOn: () => boolean, set: (on: boolean) => void, now: () => number = () => performance.now()): () => void {
  const before = isOn();
  const pressedAt = now();
  set(!before);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (now() - pressedAt >= HOLD_MOMENTARY_MS) set(before);
  };
}
