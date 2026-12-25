import { K, LCD_COLORS } from './lcdText';
import { RELIEF_BANDS, RELIEF_COLUMNS, STAGE_BINS, ZERO_HEIGHT, dbHeight, readStage, toDb, type Relief } from './lcdMath';

/** The waveform picture inside the LCD, in dots, and where it sits on the screen. */
export const SCENE_W = 330;
export const SCENE_H = 152;
export const SCENE_X = 4;
export const SCENE_Y = 12;
/** Dots across the front edge of the landscape. */
export const FRONT_W = 241;

const W = FRONT_W * K;
const D = 68 * K;
const PX_W = SCENE_W * K;
const PX_H = SCENE_H * K;
const BASE = 140 * K;
const HISTORY = 96;
const HISTORY_MS = 1300;

/** Dracula spectrum: quiet to 0 dB. Past 0 dB the picture is solid white (owner 2026-12-23). */
export const RAMP = [[52, 54, 70], [68, 71, 90], [98, 114, 164], [189, 147, 249], [139, 233, 253], [80, 250, 123], [241, 250, 140], [255, 184, 108], [255, 85, 85]] as const;
const WHITE = [248, 248, 242] as const;
export const WHITE_INDEX = 60;
export const RED_INDEX = 55;
export const DITHER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((step) => (step + 0.5) / 16);

export const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
export const smooth = (t: number) => t * t * (3 - 2 * t);
export const pack = (rgb: readonly number[], dim = 1) => ((255 << 24) | (Math.round(rgb[2] * dim) << 16) | (Math.round(rgb[1] * dim) << 8) | Math.round(rgb[0] * dim)) >>> 0;

const palette = (dim: number): Uint32Array => Uint32Array.from({ length: 64 }, (_, i) => {
  if (i > RED_INDEX) return pack(WHITE, dim);
  const at = (i / RED_INDEX) * (RAMP.length - 1);
  const from = Math.min(RAMP.length - 2, Math.floor(at));
  return pack(RAMP[from].map((value, c) => value + (RAMP[from + 1][c] - value) * (at - from)), dim);
});
export const LIT = palette(1);
export const OUTSIDE = palette(0.66);
export const INK = pack([0, 0, 0]);
const CUT = pack([139, 233, 253]);

/** The Dracula colour for a height 0-1 (step lights). */
export function heightColor(height: number): string {
  if (height > ZERO_HEIGHT + 0.004) return LCD_COLORS.text;
  const rgb = RAMP[clamp(Math.round((height / ZERO_HEIGHT) * (RAMP.length - 1)), 0, RAMP.length - 1)];
  return `rgb(${rgb.join(',')})`;
}

export interface SceneView {
  now: number;
  /** Seconds since the last frame. */
  dt: number;
  /** Playing: the stereo stage. Stopped: the sample with its slices. */
  playing: boolean;
  /** The part of the sample in use (the slice, or start to end), 0-1 of the whole sample. */
  region: readonly [number, number];
  /** 0 = low and wide, 1 = seen from above (drag on the LCD). */
  tilt: number;
}

/** The moving 3D pixel waveform of one track. One instance per LCD; it owns its buffers and never allocates while drawing. */
export class WaveScene {
  public readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private readonly image: ImageData;
  private readonly pixels: Uint32Array;
  private readonly heights = new Float32Array((W + 1) * (D + 1));
  private readonly relief = new Float32Array((W + 1) * (D + 1));
  private readonly rest = new Float32Array(W + 1);
  private readonly lift = new Float32Array(W + 1);
  private readonly shape = new Float32Array(W + 1);
  private readonly skyline = new Int16Array(PX_W);
  private readonly rows = Array.from({ length: HISTORY }, () => new Float32Array(W + 1));
  private readonly times = new Float64Array(HISTORY);
  private readonly power = new Float32Array(STAGE_BINS + 1);
  private readonly spread = new Float32Array(STAGE_BINS + 1).fill(-1);
  private readonly bins: Int16Array;
  private readonly fractions: Float32Array;
  private readonly sideFade: Float32Array;
  private readonly hillFade: Float32Array;
  private readonly sine = new Float32Array(W + 1);
  private readonly cosine = new Float32Array(W + 1);
  private readonly drift = new Float32Array(W + 1);
  private head = 0;
  private level = 0;
  /** Where the auditioned pad was last frame, and how high (-1: just started). */
  private soundAt = -1;
  private soundHeight = 0;
  private stage = 0;
  private phase = 0;
  private hasRelief = false;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = PX_W;
    this.canvas.height = PX_H;
    const context = this.canvas.getContext('2d');
    if (!context) throw new Error('The LCD needs a 2D canvas.');
    this.context = context;
    this.image = context.createImageData(PX_W, PX_H);
    this.pixels = new Uint32Array(this.image.data.buffer);
    this.bins = Int16Array.from({ length: W + 1 }, (_, i) => Math.min(STAGE_BINS - 1, Math.floor((i / W) * STAGE_BINS)));
    this.fractions = Float32Array.from({ length: W + 1 }, (_, i) => (i / W) * STAGE_BINS - this.bins[i]);
    this.sideFade = Float32Array.from({ length: W + 1 }, (_, i) => smooth(clamp(Math.min(i, W - i) / 16, 0, 1)));
    this.hillFade = Float32Array.from({ length: W + 1 }, (_, i) => 1 - Math.abs((i / W) * 2 - 1) ** 3);
  }

  /** Forgets what was heard (another track is followed now). */
  public clear(): void {
    for (const row of this.rows) row.fill(0);
    this.power.fill(0);
    this.spread.fill(-1);
    this.lift.fill(0);
    this.soundAt = -1;
    this.level = 0;
  }

  /** The sample shown while stopped; null for an empty pad. */
  public setSample(relief: Relief | null): void {
    this.hasRelief = relief !== null;
    this.lift.fill(0);
    this.soundAt = -1;
    if (!relief) return;
    const { bands, peaks } = relief;
    for (let r = 0; r <= D; r++) {
      const at = (r / D) * (RELIEF_BANDS + 5) - 3;
      const band = clamp(at, 0, RELIEF_BANDS - 1.001);
      const low = Math.floor(band);
      const mix = band - low;
      const rim = smooth(clamp((at + 3) / 3, 0, 1)) * smooth(clamp((RELIEF_BANDS + 2 - at) / 3, 0, 1));
      for (let i = 0; i <= W; i++) {
        const c = (i / W) * RELIEF_COLUMNS;
        const column = Math.min(RELIEF_COLUMNS - 1, Math.floor(c));
        const a = column * RELIEF_BANDS + low;
        const b = a + RELIEF_BANDS;
        const left = bands[a] * (1 - mix) + bands[a + 1] * mix;
        const right = bands[b] * (1 - mix) + bands[b + 1] * mix;
        this.relief[r * (W + 1) + i] = (left + (right - left) * (c - column)) * rim;
      }
    }
    for (let i = 0; i <= W; i++) {
      let peak = 0;
      const middle = Math.round((i / W) * (peaks.length - 1));
      for (let k = Math.max(0, middle - 3); k <= Math.min(peaks.length - 1, middle + 3); k++) peak = Math.max(peak, peaks[k]);
      this.rest[i] = 0.34 * dbHeight(toDb(peak)) * Math.min(1, Math.min(i, W - i) / 14 + 0.2);
    }
  }

  /** Adds what the followed track played since the last frame. The dB arrays are null when there is no audio. */
  public hear(now: number, dt: number, levelDb: number, leftDb: Float32Array | null, rightDb: Float32Array | null): void {
    this.level = Math.max(dbHeight(levelDb), this.level - dt * 0.75);
    if (leftDb && rightDb) readStage(leftDb, rightDb, this.power, this.spread);
    const row = this.rows[this.head];
    const spread = this.spread;
    for (let i = 0; i <= W; i++) {
      const k = this.bins[i];
      const f = this.fractions[i];
      const p0 = spread[k ? k - 1 : 0];
      const p1 = spread[k];
      const p2 = spread[k + 1];
      const p3 = spread[Math.min(STAGE_BINS, k + 2)];
      const curve = p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)));
      row[i] = Math.max(0, this.level + curve) * this.sideFade[i];
    }
    this.times[this.head] = now;
    this.head = (this.head + 1) % HISTORY;
  }

  /** The auditioned pad has stopped: the next one starts fresh. */
  public silence(): void {
    this.soundAt = -1;
  }

  /** While stopped, an auditioned pad lifts its own waveform where it is sounding (0-1 of the sample). */
  public sound(position: number, levelDb: number): void {
    const height = dbHeight(levelDb);
    const at = Math.round(clamp(position, 0, 1) * W);
    // A short sample crosses many dots between two frames: join them up. A jump back is a new hit or a loop.
    const from = this.soundAt >= 0 && at >= this.soundAt ? this.soundAt : at;
    for (let i = Math.max(0, from - 5); i <= Math.min(W, at + 5); i++) {
      const between = at > from ? clamp((i - from) / (at - from), 0, 1) : 1;
      const here = this.soundHeight + (height - this.soundHeight) * between;
      const lift = at > from ? here : height;
      if (lift > this.lift[i]) this.lift[i] = lift;
    }
    this.soundAt = at;
    this.soundHeight = height;
  }

  public draw(view: SceneView): HTMLCanvasElement {
    const { now, dt, tilt } = view;
    this.stage = view.playing ? Math.min(1, this.stage + dt * 6) : Math.max(0, this.stage - dt * 3);
    this.phase += dt * (view.playing ? 1.3 : 0.6);
    const lean = (34 + 50 * tilt) * K;
    const full = (122 - 34 - 50 * tilt) * K;
    this.shapeLand(now, dt, full, (1.2 - 0.4 * tilt) * K);
    this.paintLand(view.region, lean, full);
    this.context.putImageData(this.image, 0, 0);
    return this.canvas;
  }

  private shapeLand(now: number, dt: number, full: number, tall: number): void {
    const { heights, stage } = this;
    if (stage < 1) {
      for (let i = 0; i <= W; i++) {
        this.lift[i] = Math.max(0, this.lift[i] - dt * 0.9);
        this.shape[i] = Math.max(this.rest[i], this.lift[i]) * (1 - stage);
      }
      for (let r = 0; r <= D; r++) {
        const o = r * (W + 1);
        for (let i = 0; i <= W; i++) heights[o + i] = this.hasRelief ? this.shape[i] * this.relief[o + i] : 0;
      }
    } else heights.fill(0);
    if (stage > 0) {
      const newest = this.head - 1 + HISTORY;
      let k = 0;
      for (let r = 0; r <= D; r++) {
        const at = now - (r / D) * HISTORY_MS;
        while (k < HISTORY - 2 && this.times[(newest - k) % HISTORY] > at) k++;
        const older = (newest - k) % HISTORY;
        const newer = k ? (newest - k + 1) % HISTORY : older;
        const span = this.times[newer] - this.times[older];
        const mix = span > 0 ? clamp((at - this.times[older]) / span, 0, 1) : 0;
        const a = this.rows[older];
        const b = this.rows[newer];
        const o = r * (W + 1);
        for (let i = 0; i <= W; i++) heights[o + i] += (a[i] + (b[i] - a[i]) * mix) * stage;
      }
    }
    // The floor breathes a little; the louder the spot, the stiller it stands, so levels read true.
    for (let i = 0; i <= W; i++) {
      const u = (i / W) * 22;
      this.sine[i] = Math.sin(0.55 * u + this.phase);
      this.cosine[i] = Math.cos(0.55 * u + this.phase);
      this.drift[i] = 0.5 * Math.cos(0.85 * u - 1.3 * this.phase);
    }
    for (let r = 0; r <= D; r++) {
      const o = r * (W + 1);
      const c = 0.9 * Math.cos((r / D) * 4.5);
      const s = 0.9 * Math.sin((r / D) * 4.5);
      for (let i = 0; i <= W; i++) {
        const h = heights[o + i];
        heights[o + i] = h * full + (0.9 + this.sine[i] * c + this.cosine[i] * s + this.drift[i]) * this.hillFade[i] * tall * (1 - Math.min(1, h / ZERO_HEIGHT));
      }
    }
  }

  private paintLand(region: readonly [number, number], lean: number, full: number): void {
    const { heights, pixels, skyline } = this;
    pixels.fill(0);
    skyline.fill(PX_H);
    const onStage = this.stage >= 0.5;
    const from = region[0] * W;
    const to = region[1] * W;
    const cutting = !onStage && region[1] - region[0] < 0.999;
    const shade = 47 / ZERO_HEIGHT / full;
    const white = ZERO_HEIGHT * full + 1.5;
    for (let r = 0; r <= D; r++) {
      const shift = Math.round((71 * K * r) / D);
      const ground = BASE - (r / D) * lean;
      const o = r * (W + 1);
      const front = r === 0;
      for (let i = 0; i <= W; i++) {
        const d = heights[o + i];
        const x = shift + i;
        const top = Math.max(0, Math.round(ground - d));
        const horizon = skyline[x];
        if (top >= horizon) continue;
        const before = front ? d : heights[o - W - 1 + i];
        const behind = r < D ? heights[o + W + 1 + i] : d;
        const bottom = Math.min(front ? BASE : Math.round(ground + (lean / D) * 2.5 + Math.max(0, d - before)), BASE, horizon - 1);
        skyline[x] = top;
        const flat = d < 5 * K;
        const light = clamp(0.84 - (0.018 / K) * Math.abs(behind - before) + 0.05 * (i < W ? heights[o + i + 1] - d : 0), 0.55, 0.95);
        const cut = cutting && (Math.abs(i - from) < 0.9 || Math.abs(i - to) < 0.9) && (front || d > 1.5 * K);
        const colors = onStage || (i >= from && i <= to) ? LIT : OUTSIDE;
        const band = Math.round((1.4 * d) / K + 1.2 * Math.sin((0.045 * i) / K + this.phase + (0.08 * r) / K)) + 300;
        for (let y = top, p = top * PX_W + x; y <= bottom; y++, p += PX_W) {
          const up = ground - y;
          const over = up > white;
          const lit = cut ? 1 : over ? 0.97 : front ? clamp(0.45 + up / 180, 0.45, 0.95) : flat ? ((Math.floor(y / K) + band) % 3 ? 1 : 0.12) : light;
          pixels[p] = DITHER[4 * (y & 3) + (x & 3)] < lit
            ? (cut ? CUT : colors[over ? WHITE_INDEX : clamp(Math.floor(8 + (up - 3) * shade), 0, RED_INDEX)])
            : INK;
        }
      }
    }
  }
}
