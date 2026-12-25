/** MST maths (CSS step 4g): the mix from low to high notes, and what the master chain holds back. No drawing here. */
import { ZERO_HEIGHT, stagePan, toDb } from './lcdMath';

export const NOTE_BINS = 64;
const LOW_HZ = 30;
const SPAN = 16000 / LOW_HZ;
/** Mixes carry less energy the higher they go; this lifts the top end so hats stand as tall as they sound. */
const TILT_PER_OCTAVE = 0.62;
const STEEPNESS = 2.15;
const NEIGHBOURS = [Math.exp(-9 / 14.58), Math.exp(-36 / 14.58)];

/** Where a note sits across the picture, 0-1 (30 Hz to 16 kHz). */
export const noteAt = (hz: number): number => Math.log(hz / LOW_HZ) / Math.log(SPAN);

const energy = new Float32Array(NOTE_BINS + 1);
/**
 * The mix by note: `out` gets, per bin, the height to take off the loudest note (0 there, negative elsewhere).
 * `power` keeps the last read, so the hills move calmly. False (and `out` untouched) in silence.
 */
export function readNotes(leftDb: Float32Array, rightDb: Float32Array, sampleRate: number, power: Float32Array, out: Float32Array): boolean {
  const width = sampleRate / (2 * leftDb.length);
  const last = leftDb.length - 1;
  for (let b = 0; b <= NOTE_BINS; b++) {
    const from = Math.min(last, Math.max(1, Math.floor((LOW_HZ * SPAN ** ((b - 0.5) / NOTE_BINS)) / width)));
    const to = Math.min(last, Math.ceil((LOW_HZ * SPAN ** ((b + 0.5) / NOTE_BINS)) / width));
    let loudest = -200;
    for (let k = from; k <= to; k++) loudest = Math.max(loudest, leftDb[k], rightDb[k]);
    energy[b] = Math.exp(loudest * 0.2302585) * 2 ** ((b / NOTE_BINS) * Math.log2(SPAN) * TILT_PER_OCTAVE);
  }
  let top = 0;
  for (let i = 0; i <= NOTE_BINS; i++) {
    let value = energy[i];
    NEIGHBOURS.forEach((share, k) => { value += share * ((energy[i - k - 1] ?? 0) + (energy[i + k + 1] ?? 0)); });
    power[i] = power[i] * 0.45 + value * 0.55;
    top = Math.max(top, power[i]);
  }
  if (!(top > 1e-10)) return false;
  for (let i = 0; i <= NOTE_BINS; i++) {
    out[i] = power[i] > 0 ? ((10 * Math.log10(power[i] / top)) / 48) * ZERO_HEIGHT * STEEPNESS : -1;
  }
  return true;
}

const peakOf = (data: Float32Array, count: number): number => {
  let peak = 0;
  for (let i = data.length - count; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
  return peak;
};

/** Quieter than this is silence (a stopped master still carries a trace of noise). */
const SILENT_DB = -80;

/** The master's numbers: DB NOW, PEAK, AVG, GLUE and LIMIT, and where the mix wanted to go before it was held back. */
export class MstLevels {
  public now = -Infinity;
  public peak = -Infinity;
  public average = -Infinity;
  /** Gain change of the glue compressor, and of the rest of the chain (limiter, tape, ceiling): 0 or below. */
  public glue = 0;
  public limit = 0;
  /** All that is held back, in dB (0 or above). */
  public held = 0;
  /** Where the mix wanted to be, and where it is. */
  public wanted = -Infinity;
  public out = -200;
  private into = -200;
  private power = 0;
  private peakAt = 0;

  public clear(): void {
    this.now = this.peak = this.average = this.wanted = -Infinity;
    this.glue = this.limit = this.held = this.power = 0;
    this.into = this.out = -200;
  }

  /** `fresh`: samples since the last read. `unityDb`: the chain's level change when it holds nothing back. */
  public hear(at: number, dt: number, fresh: number, out: readonly [Float32Array, Float32Array], into: readonly [Float32Array, Float32Array], unityDb: number, glueDb: number): void {
    const count = Math.max(1, Math.min(out[0].length, fresh));
    const heard = toDb(Math.max(peakOf(out[0], count), peakOf(out[1], count)));
    const sent = toDb(Math.max(peakOf(into[0], count), peakOf(into[1], count)));
    this.out = Math.max(heard, this.out - dt * 60, -200);
    this.into = Math.max(sent, this.into - dt * 60, -200);
    const held = this.out > -60 && Number.isFinite(unityDb) ? Math.max(0, this.into - (this.out - unityDb)) : 0;
    this.held = held > this.held ? held : Math.max(held, this.held - dt * 40);
    this.wanted = this.out + (this.held > 0.4 ? this.held : 0);
    this.glue = Math.min(0, glueDb);
    this.limit = Math.min(0, -(this.held + this.glue));
    let sum = 0;
    for (let i = out[0].length - count; i < out[0].length; i++) sum += (out[0][i] ** 2 + out[1][i] ** 2) / 2;
    this.power += (sum / count - this.power) * (1 - Math.exp(-dt / 0.4));
    this.average = this.power > 10 ** (SILENT_DB / 10) ? 10 * Math.log10(this.power) : -Infinity;
    this.fall(at, dt, heard);
  }

  /** Nothing to read: the numbers fall back. */
  public rest(at: number, dt: number): void {
    this.held = Math.max(0, this.held - dt * 40);
    this.glue = this.limit = 0;
    this.out = this.into = -200;
    this.wanted = this.average = -Infinity;
    this.power = 0;
    this.fall(at, dt, -Infinity);
  }

  private fall(at: number, dt: number, heard: number): void {
    this.now -= dt * 55;
    if (this.now < SILENT_DB) this.now = -Infinity;
    if (heard > this.now && heard > SILENT_DB) this.now = heard;
    if (this.now >= this.peak || at - this.peakAt > 1600) {
      this.peak = this.now;
      this.peakAt = at;
    }
  }
}

/** One track in GRAVITY: its level (dB), where it sits (-1..+1) and how wide it is (0-1). */
export function readPlayer(left: Float32Array, right: Float32Array, fresh: number, stereoSample: boolean): { db: number; pan: number; width: number } {
  let peak = 0;
  let l2 = 1e-12;
  let r2 = 1e-12;
  let both = 0;
  for (let i = left.length - Math.max(1, Math.min(left.length, fresh)); i < left.length; i++) {
    const l = left[i];
    const r = right[i];
    const level = stereoSample ? Math.max(Math.abs(l), Math.abs(r)) : Math.sqrt(l * l + r * r);
    if (level > peak) peak = level;
    l2 += l * l;
    r2 += r * r;
    both += l * r;
  }
  const width = l2 > 1e-9 && r2 > 1e-9 ? Math.max(0, Math.min(1, 1 - Math.abs(both) / Math.sqrt(l2 * r2))) : 0;
  return { db: toDb(peak), pan: stagePan(l2, r2), width };
}

/** Big whole-number dB for the LCD ("---" in silence). */
export const wholeDb = (db: number): string => (db > -99 ? String(Math.round(db) || 0) : '---');
