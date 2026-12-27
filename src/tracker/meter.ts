/**
 * METER (owner 2026-12-27): a phrase is a row of bars, each with its own length and count. LEN is their total, up to
 * 64 steps. The count only says where the click and the beat lines fall. A phrase without `meter` is bars of 4/4 and
 * plays exactly as before METER.
 */
import { STEPS_PER_BAR } from './timingGrid';

export type MeterSig = '4/4' | '3/4' | '6/8' | '5/8' | '7/8' | '9/8' | '5/4' | '12/8' | '11/8' | '7/4';
/** `count` picks one of the meter's counts; missing = its usual one. */
export interface MeterBar { sig: MeterSig; count?: number }

export const MAX_PHRASE_STEPS = 64;

/** Each meter's counts, the usual one first, as groups of steps. */
const COUNTS: Record<MeterSig, readonly (readonly number[])[]> = {
  '4/4': [[4, 4, 4, 4]],
  '3/4': [[4, 4, 4]],
  '6/8': [[6, 6]],
  '5/8': [[6, 4], [4, 6]],
  '7/8': [[4, 4, 6], [6, 4, 4], [4, 6, 4]],
  '9/8': [[6, 6, 6], [4, 4, 4, 6]],
  '5/4': [[12, 8], [8, 12]],
  '12/8': [[6, 6, 6, 6]],
  '11/8': [[6, 6, 6, 4], [4, 6, 6, 6]],
  '7/4': [[16, 12], [12, 16]],
};
export const METER_SIGS: readonly MeterSig[] = ['4/4', '3/4', '6/8', '5/8', '7/8', '9/8', '5/4', '12/8', '11/8', '7/4'];

const isSig = (value: unknown): value is MeterSig => METER_SIGS.some((sig) => sig === value);
export const barSteps = (sig: MeterSig): number => COUNTS[sig][0].reduce((sum, group) => sum + group, 0);
/** The counts to choose from, as they are said: "2+2+3". Empty for a meter with only one. */
export function meterCounts(sig: MeterSig): string[] {
  const unit = sig.endsWith('/4') ? 4 : 2;
  return COUNTS[sig].length > 1 ? COUNTS[sig].map((groups) => groups.map((group) => group / unit).join('+')) : [];
}

export const meterLength = (bars: readonly MeterBar[]): number => bars.reduce((sum, { sig }) => sum + barSteps(sig), 0);
export const isPlainMeter = (bars: readonly MeterBar[]): boolean => bars.every(({ sig }) => sig === '4/4');

/** A meter fit to use, or null. */
export function cleanMeter(value: unknown): MeterBar[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const bars: MeterBar[] = [];
  for (const item of value as readonly unknown[]) {
    if (typeof item !== 'object' || item === null || !('sig' in item) || !isSig(item.sig)) return null;
    const count = 'count' in item && typeof item.count === 'number' && Number.isInteger(item.count) && item.count > 0 && item.count < COUNTS[item.sig].length ? item.count : 0;
    bars.push(count > 0 ? { sig: item.sig, count } : { sig: item.sig });
  }
  return meterLength(bars) <= MAX_PHRASE_STEPS ? bars : null;
}

interface Metered { length: number; meter?: readonly MeterBar[] }

/** The phrase's bars; without a meter, bars of 4/4. */
export function phraseBars({ length, meter }: Metered): readonly MeterBar[] {
  return meter ?? Array.from({ length: Math.max(1, Math.round(length / STEPS_PER_BAR)) }, (): MeterBar => ({ sig: '4/4' }));
}

/** What the click does on a step: the 1 of a bar, a count, a quarter inside a count, or nothing. */
export type Beat = 'bar' | 'count' | 'quarter' | null;
/** A phrase's steps on its count; steps past the end run round. */
export interface PhraseBeats {
  /** The phrase step each bar starts on. */
  starts: readonly number[];
  beats: readonly Beat[];
}

export function phraseBeats(phrase: Metered): PhraseBeats {
  const starts: number[] = [];
  const beats: Beat[] = [];
  for (const { sig, count } of phraseBars(phrase)) {
    starts.push(beats.length);
    const quarters = sig.endsWith('/4');
    (COUNTS[sig][count ?? 0] ?? COUNTS[sig][0]).forEach((steps, group) => {
      for (let step = 0; step < steps; step++) beats.push(step === 0 ? (group === 0 ? 'bar' : 'count') : quarters && step % 4 === 0 ? 'quarter' : null);
    });
  }
  return { starts, beats };
}

/** The bars of a phrase with a meter, for its feel; undefined in 4/4. */
export const oddBars = (phrase: Metered | undefined): PhraseBeats | undefined => (phrase?.meter ? phraseBeats(phrase) : undefined);

/** The first bar line at or after phrase step `step`, which may lie in a later round. */
export function barLineFrom({ starts, beats }: PhraseBeats, step: number): number {
  const round = Math.floor(step / beats.length) * beats.length;
  return round + (starts.find((start) => round + start >= step) ?? beats.length);
}
/** The bar line at or before phrase step `step`. */
export function barLineAt({ starts, beats }: PhraseBeats, step: number): number {
  const round = Math.floor(step / beats.length) * beats.length;
  let line = round;
  for (const start of starts) if (round + start <= step) line = round + start;
  return line;
}

/**
 * A groove as the phrase plays it. A phrase with a meter starts the groove again on every bar (owner 2026-12-27), so
 * its rows are laid out for the whole phrase. Without one the rows just repeat.
 */
export function layGroove(rows: readonly number[], phrase: Metered | undefined): readonly number[] {
  if (!phrase?.meter) return rows;
  return phrase.meter.flatMap(({ sig }) => Array.from({ length: barSteps(sig) }, (_, step) => rows[step % rows.length]));
}

/** The meter in a few letters, for the phrase header: "7/8 5/8", or the first bar and how many follow. */
export function meterLabel(bars: readonly MeterBar[]): string {
  return bars.length <= 2 ? bars.map(({ sig }) => sig).join(' ') : `${bars[0].sig} +${bars.length - 1}`;
}

/** Pages of 16 steps a phrase shows; the last one is short when its bars end inside it. */
export const PAGE_STEPS = 16;
export const phrasePages = (length: number): number => Math.max(1, Math.ceil(length / PAGE_STEPS));

/**
 * AUTO (owner 2026-12-27): the one bar that takes the phrase to the next 16, 32, 48 or 64 steps, so it lands with
 * 4/4 again; 7/8 gets 9/8. Null when it lands already or no meter is that long.
 */
export function closingBar(bars: readonly MeterBar[]): { sig: MeterSig; lands: number } | null {
  const length = meterLength(bars);
  if (length % STEPS_PER_BAR === 0) return null;
  for (let lands = STEPS_PER_BAR; lands <= MAX_PHRASE_STEPS; lands += STEPS_PER_BAR) {
    const sig = METER_SIGS.find((item) => barSteps(item) === lands - length);
    if (sig) return { sig, lands };
  }
  return null;
}

/** The beat a phrase step is in, `end` not included: up to the next count or quarter, or four steps without a meter. */
export function beatAt(bars: PhraseBeats | undefined, step: number): { start: number; end: number } {
  if (!bars) return { start: step - (step % 4), end: step - (step % 4) + 4 };
  let start = step;
  while (start > 0 && !bars.beats[start]) start--;
  let end = step + 1;
  while (end < bars.beats.length && !bars.beats[end]) end++;
  return { start, end };
}

/** `count` bars of a phrase from the bar at `step` on, going round: their steps, and where bars and beats fall in them. */
export function barsFrom({ starts, beats }: PhraseBeats, step: number, count: number): { steps: number; bars: number[]; beats: number[] } {
  let index = starts.filter((start) => start <= step % beats.length).length - 1;
  const taken = { steps: 0, bars: [] as number[], beats: [] as number[] };
  for (let bar = 0; bar < count; bar++, index = (index + 1) % starts.length) {
    const from = starts[index];
    const to = starts[index + 1] ?? beats.length;
    taken.bars.push(taken.steps);
    for (let at = from; at < to; at++) if (beats[at]) taken.beats.push(taken.steps + at - from);
    taken.steps += to - from;
  }
  return taken;
}

/** How many equal cuts fall on `marks` in `steps` steps; 0 when they are not evenly spaced. */
export function evenCuts(marks: readonly number[], steps: number): number {
  return marks.every((mark, index) => mark * marks.length === index * steps) ? marks.length : 0;
}
