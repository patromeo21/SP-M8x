/**
 * ECH XY (Stage 6 step 3d, owner-approved 2026-12-13/14): a per-hit echo throw locked to the tempo.
 * X picks the echo time from a fixed list of 16 (straight, triplet and "drunk but exact" times for the
 * Dilla / Chris Dave / D'Angelo / Karriem Riggins feel), Y is feedback 0-F (0 = one echo).
 * Times are worked out in seconds from the tempo, so every repeat lands exactly.
 */

export interface EchoTime {
  readonly label: string;
  /** Length in sixteenth notes (one step at the default 16 steps per bar). */
  readonly sixteenths: number;
}

export const ECH_TIMES: readonly EchoTime[] = [
  { label: '1/32', sixteenths: 1 / 2 },
  { label: '1/16 septuplet', sixteenths: 4 / 7 },
  { label: '1/16 triplet', sixteenths: 2 / 3 },
  { label: '1/16 quintuplet', sixteenths: 4 / 5 },
  { label: '1/16', sixteenths: 1 },
  { label: '1/8 triplet', sixteenths: 4 / 3 },
  { label: '1/8 quintuplet', sixteenths: 8 / 5 },
  { label: '1/8', sixteenths: 2 },
  { label: '1/4 triplet', sixteenths: 8 / 3 },
  { label: '3/16', sixteenths: 3 },
  { label: '1/4', sixteenths: 4 },
  { label: '5/16', sixteenths: 5 },
  { label: '3/8', sixteenths: 6 },
  { label: '7/16', sixteenths: 7 },
  { label: '1/2', sixteenths: 8 },
  { label: '3/4', sixteenths: 12 },
];

/** The echo line's length (each of the 32 voice slots holds one; kept short to save memory). */
export const ECH_MAX_SECONDS = 2;
/** Feedback at Y = F; never 1, so echoes always die away. */
export const ECH_MAX_FEEDBACK = 0.72;
/** A new ECH cell: 1/8 with a little feedback. */
export const ECH_DEFAULT = 0x73;

const byte = (value: number): number => (Number.isFinite(value) ? Math.max(0, Math.min(255, Math.round(value))) : ECH_DEFAULT);

/**
 * Echo time in seconds at this tempo. A long time at a slow tempo that does not fit the echo line
 * is halved (and halved again) so it still lands on the beat grid, e.g. 3/4 at 83 BPM plays as 3/8.
 */
export function echSeconds(value: number, bpm: number): number {
  const time = ECH_TIMES[byte(value) >> 4];
  const tempo = Number.isFinite(bpm) && bpm > 0 ? bpm : 120;
  let seconds = (time.sixteenths * 15) / tempo;
  while (seconds > ECH_MAX_SECONDS) seconds /= 2;
  return seconds;
}

/** Feedback gain for Y (0 = a single echo, F = long tail). */
export function echFeedback(value: number): number {
  return ((byte(value) & 0xf) / 15) * ECH_MAX_FEEDBACK;
}

/** Wet level: a single echo sits back; longer tails come forward a little. */
export function echWet(value: number): number {
  return 0.45 + ((byte(value) & 0xf) / 15) * 0.25;
}

/** Plain words for a value, e.g. "5/16 · feedback 6 of F" (the command help page uses this later). */
export function echLabel(value: number): string {
  const v = byte(value);
  return `${ECH_TIMES[v >> 4].label} · feedback ${(v & 0xf).toString(16).toUpperCase()} of F`;
}

/**
 * An ECH value saved before step 3d (one 00-FF value for time and feedback together) as ECH XY:
 * the nearest list time to the old echo time at the project's tempo, and the nearest feedback.
 */
export function echFromOld(oldValue: number, bpm: number): number {
  const norm = byte(oldValue) / 255;
  const oldSeconds = 0.0625 + norm * (0.75 - 0.0625);
  const oldFeedback = Math.min(ECH_MAX_FEEDBACK, 0.1 + norm * 0.62);
  const tempo = Number.isFinite(bpm) && bpm > 0 ? bpm : 120;
  let best = 0;
  let bestDistance = Infinity;
  ECH_TIMES.forEach((time, index) => {
    const distance = Math.abs(Math.log(((time.sixteenths * 15) / tempo) / oldSeconds));
    if (distance < bestDistance - 1e-12) {
      best = index;
      bestDistance = distance;
    }
  });
  const y = Math.max(0, Math.min(15, Math.round((oldFeedback / ECH_MAX_FEEDBACK) * 15)));
  return (best << 4) | y;
}
