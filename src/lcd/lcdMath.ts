/** LCD maths (CSS step 4d): dB heights, left-right positions and a sample's own relief. No drawing here. */

/** 0 dB stands at 3/4 of the height; the top quarter is the white zone above it, up to +12 dB. */
export const ZERO_HEIGHT = 0.75;
const LOW_DB = 48;
const OVER_DB = 12;

export const toDb = (value: number): number => (value > 0 ? 20 * Math.log10(value) : -Infinity);

/** Height 0-1 for a level in dB: -48 = floor, 0 = ZERO_HEIGHT, +12 = top. */
export function dbHeight(db: number): number {
  if (!(db > -LOW_DB)) return 0;
  return db <= 0 ? ((db + LOW_DB) / LOW_DB) * ZERO_HEIGHT : Math.min(1, ZERO_HEIGHT + (db / OVER_DB) * (1 - ZERO_HEIGHT));
}

/** "-6.2", "+3.0", "0.0" or "-INF". */
export function formatDb(db: number): string {
  if (!(db > -99)) return '-INF';
  if (Math.abs(db) < 0.05) return '0.0';
  return `${db > 0 ? '+' : ''}${db.toFixed(1)}`;
}

/**
 * Peak level of the newest `count` samples. A one-channel sample keeps its level wherever it is panned
 * (the two sides add up to it); a stereo sample reads its louder side, as a DAW meter does.
 */
export function peakLevel(left: Float32Array, right: Float32Array, count: number, stereoSample: boolean): number {
  let peak = 0;
  const from = Math.max(0, left.length - count);
  for (let i = from; i < left.length; i++) {
    const l = Math.abs(left[i]);
    const r = Math.abs(right[i]);
    const level = stereoSample ? Math.max(l, r) : Math.sqrt(l * l + r * r);
    if (level > peak) peak = level;
  }
  return peak;
}

/** Bins across the stage; the outer STAGE_EDGE bins are margin, so a hard-panned sound keeps its full width. */
export const STAGE_BINS = 64;
const STAGE_EDGE = 4;
const SPREAD = Array.from({ length: 12 }, (_, i) => Math.exp((-i * i) / (2 * 2.7 * 2.7)));
const CONTRAST = 1.7;

/** Where a sound sits, -1 left to +1 right, from its power on each side. */
export const stagePan = (leftPower: number, rightPower: number): number =>
  (Math.atan2(Math.sqrt(rightPower), Math.sqrt(leftPower)) / (Math.PI / 2)) * 2 - 1;

/** The stage bin for a position -1..+1 (fractional). */
export const stageBin = (pan: number): number => ((pan + 1) / 2) * (STAGE_BINS - 2 * STAGE_EDGE) + STAGE_EDGE;

const powerScratch = new Float32Array(STAGE_BINS + 1);

/**
 * How the sound is spread from left to right, note by note: `out` gets, per bin, the height to take off the
 * loudest spot (0 there, negative elsewhere). `power` keeps the last read, so the hills move calmly.
 * Returns false (and leaves `out` alone) when there is nothing to hear.
 */
export function readStage(leftDb: Float32Array, rightDb: Float32Array, power: Float32Array, out: Float32Array): boolean {
  powerScratch.fill(0);
  let total = 0;
  for (let k = 1; k < leftDb.length; k++) {
    const l = Math.exp(leftDb[k] * 0.2302585);
    const r = Math.exp(rightDb[k] * 0.2302585);
    const sum = l + r;
    if (!(sum > 1e-11)) continue;
    const bin = stageBin(stagePan(l, r));
    const at = Math.min(STAGE_BINS - 1, Math.floor(bin));
    powerScratch[at] += sum * (1 - (bin - at));
    powerScratch[at + 1] += sum * (bin - at);
    total += sum;
  }
  if (!(total > 1e-9)) return false;
  let top = 0;
  for (let i = 0; i <= STAGE_BINS; i++) {
    let value = powerScratch[i];
    for (let k = 1; k < SPREAD.length; k++) value += SPREAD[k] * ((powerScratch[i - k] ?? 0) + (powerScratch[i + k] ?? 0));
    power[i] = power[i] * 0.45 + value * 0.55;
    if (power[i] > top) top = power[i];
  }
  for (let i = 0; i <= STAGE_BINS; i++) {
    out[i] = power[i] > 0 ? ((10 * Math.log10(power[i] / top)) / LOW_DB) * ZERO_HEIGHT * CONTRAST : -1;
  }
  return true;
}

export const RELIEF_COLUMNS = 60;
export const RELIEF_BANDS = 22;

export interface Relief {
  /** Loudest point of each part of the sample, 0-1 of full scale. */
  peaks: Float32Array;
  /** RELIEF_COLUMNS + 1 rows of RELIEF_BANDS: how strong each note range is at that moment, 0-1. */
  bands: Float32Array;
}

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const angle = (-2 * Math.PI) / size;
    for (let k = 0; k < size / 2; k++) {
      const c = Math.cos(angle * k);
      const s = Math.sin(angle * k);
      for (let p = k; p < n; p += size) {
        const q = p + size / 2;
        const x = re[q] * c - im[q] * s;
        const y = re[q] * s + im[q] * c;
        re[q] = re[p] - x;
        im[q] = im[p] - y;
        re[p] += x;
        im[p] += y;
      }
    }
  }
}

const bandHz = (band: number): number => 40 * Math.pow(350, band / RELIEF_BANDS);

/** A sample's own landscape: start to end across, low to high notes in depth. */
export function sampleRelief(channels: readonly Float32Array[], sampleRate: number, columns: number): Relief {
  const work = sampleReliefSteps(channels, sampleRate, columns);
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}

/** The same in small pieces (each well under a millisecond), so the LCD can spread it over frames. */
export function* sampleReliefSteps(channels: readonly Float32Array[], sampleRate: number, columns: number): Generator<undefined, Relief, undefined> {
  const length = channels[0]?.length ?? 0;
  const peaks = new Float32Array(columns);
  for (const data of channels) {
    for (let i = 0; i < length; i++) {
      const at = Math.min(columns - 1, Math.floor((i / length) * columns));
      const value = Math.abs(data[i]);
      if (value > peaks[at]) peaks[at] = value;
      if ((i & 16383) === 16383) yield undefined;
    }
  }
  const size = 1024;
  const bands = new Float32Array((RELIEF_COLUMNS + 1) * RELIEF_BANDS);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let column = 0; column <= RELIEF_COLUMNS; column++) {
    const start = Math.round((column / RELIEF_COLUMNS) * length) - size / 4;
    for (let i = 0; i < size; i++) {
      let value = 0;
      for (const data of channels) value += data[start + i] ?? 0;
      re[i] = value * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
      im[i] = 0;
    }
    fft(re, im);
    const row = column * RELIEF_BANDS;
    let top = 1e-9;
    for (let band = 0; band < RELIEF_BANDS; band++) {
      const from = Math.max(1, Math.floor((bandHz(band) / sampleRate) * size));
      const to = Math.min(size / 2, Math.max(from + 1, Math.ceil((bandHz(band + 1) / sampleRate) * size)));
      let value = 0;
      for (let k = from; k < to; k++) value = Math.max(value, Math.hypot(re[k], im[k]));
      bands[row + band] = value;
      top = Math.max(top, value);
    }
    for (let band = 0; band < RELIEF_BANDS; band++) {
      bands[row + band] = Math.max(0, 1 + toDb(bands[row + band] / top) / 30) ** 1.8;
    }
    yield undefined;
  }
  return { peaks, bands };
}
