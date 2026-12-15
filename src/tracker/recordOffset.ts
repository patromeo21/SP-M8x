/**
 * Recording delay compensation (Stage 6 step 5a, owner-approved 2026-12-15).
 *
 * You play along with what you hear, and what you hear leaves the iPad later than the audio clock
 * says (output delay), and the touch reaches the app a little late too. A recorded hit is moved back
 * by that delay so it lands where you heard the beat. The delay is measured once per device with
 * CALIBRATE (tap along with the click; the median gap is kept) and saved on this device only, not in
 * the project. Until then the browser's own estimate (base + output latency) is used.
 *
 * Prior-art check: the tap-along method is what web DAWs and open-source latency testers use; the
 * browser's outputLatency alone reads low on some devices and has no touch delay in it. Our own code.
 */
import { soundDelaySeconds, type HeardClock } from './timingGrid';

const STORAGE_KEY = 'spm8x.recordOffsetMs';
/** Longest offset we accept (Bluetooth headphones can be ~250 ms). */
export const MAX_RECORD_OFFSET_MS = 300;
/** CALIBRATE: one bar to listen, then two bars of taps. */
export const CALIBRATION_BEATS = 12;
export const CALIBRATION_LISTEN_BEATS = 4;
/** Taps further than this from the middle of the others are ignored (a slip, not your delay). */
const OUTLIER_MS = 60;
/** Fewer steady taps than this and the result is not trusted. */
const MIN_TAPS = 4;

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** The calibrated offset on this device in ms, or null before CALIBRATE (or after RESET). */
export function savedRecordOffsetMs(): number | null {
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    if (raw === null || raw === undefined) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 && value <= MAX_RECORD_OFFSET_MS ? value : null;
  } catch {
    return null;
  }
}

/** Saves a calibrated offset on this device; null clears it (back to the browser's estimate). */
export function saveRecordOffsetMs(ms: number | null): void {
  try {
    const store = storage();
    if (!store) return;
    if (ms === null) store.removeItem(STORAGE_KEY);
    else store.setItem(STORAGE_KEY, String(Math.round(Math.max(0, Math.min(MAX_RECORD_OFFSET_MS, ms)))));
  } catch {
    // Private browsing or storage full: the browser's estimate stays in use.
  }
}

/** The delay to take off a recorded hit, in seconds. */
export function recordOffsetSeconds(clock: HeardClock): number {
  const saved = savedRecordOffsetMs();
  return saved !== null ? saved / 1000 : soundDelaySeconds(clock);
}

/** A hit's audio-clock time moved back to where it was heard. */
export function compensatedRecordTime(time: number, clock: HeardClock): number {
  return time - recordOffsetSeconds(clock);
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * The offset from a CALIBRATE run, in ms: each tap's gap to its nearest beat (taps during the listen
 * bar are skipped), slips more than 60 ms from the middle are dropped, and the median of the rest is
 * kept. Null when there are too few steady taps. Tapping ahead of the beat on average gives 0.
 */
export function calibrationOffsetMs(taps: readonly number[], beats: readonly number[], listenBeats = CALIBRATION_LISTEN_BEATS): number | null {
  const counted = beats.slice(listenBeats);
  if (counted.length < 2) return null;
  const beatGap = counted[1] - counted[0];
  const gaps: number[] = [];
  for (const tap of taps) {
    if (!Number.isFinite(tap) || tap < counted[0] - beatGap / 2) continue;
    let nearest = counted[0];
    for (const beat of counted) if (Math.abs(tap - beat) < Math.abs(tap - nearest)) nearest = beat;
    const gap = tap - nearest;
    if (Math.abs(gap) < beatGap / 2) gaps.push(gap * 1000);
  }
  if (gaps.length < MIN_TAPS) return null;
  const middle = median(gaps);
  const steady = gaps.filter((gap) => Math.abs(gap - middle) <= OUTLIER_MS);
  if (steady.length < MIN_TAPS) return null;
  return Math.round(Math.max(0, Math.min(MAX_RECORD_OFFSET_MS, median(steady))));
}
