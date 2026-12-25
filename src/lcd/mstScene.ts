/**
 * MST on the LCD (CSS step 4g, approved look: docs/design/lcd-reference.html). Two pictures of the whole mix:
 * NIGHT RANGE: low to high notes as mountains. Front = now, behind = the last three beats, under the water =
 * what the master chain holds back, moon = place in the 16 steps (red when the mix goes past 0 dB).
 * GRAVITY: one hill a track, left to right as panned, drums at the back; the floor sinks under what is held back.
 * Past 0 dB both leave after-images: the further past, the more of them.
 */
import { ZERO_HEIGHT, dbHeight } from './lcdMath';
import { NOTE_BINS } from './mstMath';
import { K } from './lcdText';
import { DITHER, FRONT_W, INK, LIT, OUTSIDE, RAMP, RED_INDEX, SCENE_H, SCENE_W, WHITE_INDEX, clamp, pack, smooth } from './waveScene';

export type MstLook = 'range' | 'gravity';
export interface MstView {
  now: number;
  dt: number;
  look: MstLook;
  playing: boolean;
  /** Step in the 16 on screen, and the beat count. */
  step: number;
  averageDb: number;
  wantedDb: number;
  /** dB held back by the master chain. */
  held: number;
  /** Delay feedback as wind, 0-1. */
  wind: number;
  tilt: number;
}
interface Player { depth: number; wanted: number; heard: number; x: number; width: number }

const W = FRONT_W * K;
const D = 68 * K;
const PX_W = SCENE_W * K;
const PX_H = SCENE_H * K;
const SEA_LEVEL = 113 * K;
const RANGE_H = 84 * K;
const SKY_TOP = 17 * K;
const GHOST_INDEX = [WHITE_INDEX, WHITE_INDEX, 55, 48, 30, 20, 12] as const;

const mix = (a: readonly number[], b: readonly number[], t: number) => a.map((value, i) => Math.round(value + (b[i] - value) * t));
const rampAt = (at: number): number[] => {
  const n = clamp(at, 0, 1) * (RAMP.length - 1);
  const from = Math.min(RAMP.length - 2, Math.floor(n));
  return mix(RAMP[from], RAMP[from + 1], n - from);
};
/** The range's colours, near to far: the further back, the closer to the night. */
const NIGHT = [1, 0.6, 0.42, 0.3, 0.2].map((near) => Uint32Array.from({ length: 64 }, (_, i) =>
  pack(mix([14, 12, 26], i > RED_INDEX ? [248, 248, 242] : rampAt(0.1 + (i / RED_INDEX) * 0.9), near))));
const MOON = [[232, 226, 250], [150, 138, 190], [74, 66, 110], [34, 30, 56]].map((rgb) => pack(rgb));
const BLOOD = [[255, 85, 85], [190, 52, 66], [110, 30, 52], [52, 18, 34]].map((rgb) => pack(rgb));
const SEA = [[139, 233, 253], [80, 150, 200], [52, 84, 140], [36, 42, 80]].map((rgb) => pack(rgb));
const dither = (x: number, y: number): number => DITHER[4 * (y & 3) + (x & 3)];

export class MstScene {
  public readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private readonly image: ImageData;
  private readonly pixels: Uint32Array;
  private readonly skyline = new Int16Array(PX_W);
  private readonly bins = Int16Array.from({ length: W + 1 }, (_, i) => Math.min(NOTE_BINS - 1, Math.floor((i / W) * NOTE_BINS)));
  private readonly fractions = Float32Array.from({ length: W + 1 }, (_, i) => { const at = (i / W) * NOTE_BINS; return at - Math.min(NOTE_BINS - 1, Math.floor(at)); });
  private readonly edge = Float32Array.from({ length: W + 1 }, (_, i) =>
    smooth(clamp(Math.min(i / 16, (W - i) / 16), 0, 1)) * smooth(clamp(Math.min(i / 70, (W - i) / 60), 0, 1)));
  /** Heights by note this moment, falling gently, and the loudest of this beat. */
  private readonly notes = new Float32Array(W + 1);
  private readonly front = new Float32Array(W + 1);
  private readonly beatTop = new Float32Array(W + 1);
  private back: Float32Array[] = [];
  private backAt = 0;
  private beat = -1;
  private images: { at: number; count: number; heights: Float32Array; top: number }[] = [];
  private imageAt = 0;
  private moonHeat = 0;
  private wanted = 0;
  private heard = 0;
  private hitAt = 0;
  private phase = 0;
  private readonly players: Player[];
  private ghosts: { at: number; count: number; x: number; depth: number; spread: number; height: number }[] = [];
  private rings: { at: number; x: number; depth: number; size: number }[] = [];
  private ringAt = 0;
  private readonly well = { depth: 0, x: W / 2, row: D, toX: W / 2, toRow: D };
  private readonly rowHeights = new Float32Array(W + 1);
  private readonly pull = new Float32Array(W + 1);

  constructor(tracks = 8) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = PX_W;
    this.canvas.height = PX_H;
    const context = this.canvas.getContext('2d');
    if (!context) throw new Error('The LCD needs a 2D canvas.');
    this.context = context;
    this.image = context.createImageData(PX_W, PX_H);
    this.pixels = new Uint32Array(this.image.data.buffer);
    this.players = Array.from({ length: tracks }, (_, i) => ({ depth: D * (0.95 - (0.9 * i) / (tracks - 1)), wanted: 0, heard: 0, x: W / 2, width: 0 }));
  }

  public clear(): void {
    this.notes.fill(0);
    this.front.fill(0);
    this.beatTop.fill(0);
    this.back = [];
    this.images = [];
    this.ghosts = [];
    this.rings = [];
    this.wanted = this.heard = this.well.depth = this.moonHeat = 0;
    this.beat = -1;
    for (const player of this.players) player.wanted = player.heard = 0;
  }

  /** NIGHT RANGE: `curve` is each note's height below the loudest one. */
  public hearNotes(dt: number, wantedDb: number, heardDb: number, curve: Float32Array): void {
    this.settle(0, dt * 0.75, wantedDb, heardDb);
    for (let i = 0; i <= W; i++) {
      const k = this.bins[i];
      const f = this.fractions[i];
      const p0 = curve[k ? k - 1 : 0];
      const p1 = curve[k];
      const p2 = curve[k + 1];
      const p3 = curve[Math.min(NOTE_BINS, k + 2)];
      this.notes[i] = Math.max(0, this.wanted + p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)))) * this.edge[i];
    }
  }

  /** GRAVITY: the loudest track stands at the true master level; the rest keep their distance from it. */
  public hearPlayers(now: number, dt: number, wantedDb: number, heardDb: number, held: number, tracks: readonly { db: number; pan: number; width: number }[]): void {
    let best = -200;
    let bestAt = 0;
    tracks.forEach((track, i) => {
      const player = this.players[i];
      if (track.db > -60) {
        player.x += (((track.pan + 1) / 2) * (W - 44 * K) + 22 * K - player.x) * 0.35;
        player.width += (track.width - player.width) * 0.12;
      }
      if (track.db > best) {
        best = track.db;
        bestAt = i;
      }
    });
    const fall = dt * 0.5;
    const hit = this.settle(now, fall, wantedDb, heardDb);
    const lead = this.players[bestAt];
    if (best > -60 && (hit || held < 1)) {
      this.well.toX = lead.x;
      this.well.toRow = lead.depth;
    }
    if (best > -60 && wantedDb > 0.3 && now - this.imageAt > 170) {
      this.imageAt = now;
      this.ghosts.push({ at: now, count: imageCount(wantedDb), x: lead.x, depth: lead.depth, spread: (8.5 + 15 * lead.width) * K, height: dbHeight(wantedDb) });
      if (this.ghosts.length > 4) this.ghosts.shift();
    }
    if (hit && held > 1.5 && now - this.ringAt > 420) {
      this.ringAt = now;
      this.rings.push({ at: now + 90, x: lead.x, depth: lead.depth, size: Math.min(9, held * 1.1) * K });
    }
    tracks.forEach((track, i) => {
      const player = this.players[i];
      const below = track.db - best;
      const playing = track.db > -60;
      player.wanted = Math.max(playing ? dbHeight(wantedDb + below) : 0, player.wanted - fall);
      player.heard = Math.min(player.wanted, Math.max(playing ? dbHeight(wantedDb + below - held) : 0, player.heard - fall));
    });
  }

  private settle(now: number, fall: number, wantedDb: number, heardDb: number): boolean {
    const hit = dbHeight(wantedDb) > this.wanted + 0.05;
    this.wanted = Math.max(dbHeight(wantedDb), this.wanted - fall);
    this.heard = Math.max(dbHeight(heardDb), this.heard - fall);
    if (hit) this.hitAt = now;
    return hit;
  }

  public draw(view: MstView): HTMLCanvasElement {
    this.phase += view.dt * (view.playing ? 1.3 : 0.6);
    this.pixels.fill(0);
    if (view.look === 'range') this.drawRange(view);
    else this.drawGravity(view);
    this.context.putImageData(this.image, 0, 0);
    return this.canvas;
  }

  /** Where each track's number goes in GRAVITY, in dots inside the picture. */
  public playerLabels(tilt: number): { x: number; y: number; height: number }[] {
    return this.players.map((player) => ({ x: 241 + (71 * player.depth) / D + 5, y: 140 - (player.depth / D) * (34 + 50 * tilt) - 4, height: player.wanted }));
  }

  private drawRange({ now, dt, playing, step, averageDb, wantedDb, held, wind }: MstView): void {
    const { pixels, front, notes, beatTop } = this;
    const cut = Math.max(0, this.wanted - this.heard);
    let top = 0.001;
    for (let i = 0; i <= W; i++) {
      const height = Math.max(0, notes[i] - cut);
      front[i] = Math.max(height, front[i] - dt * 0.62);
      if (height > beatTop[i]) beatTop[i] = height;
      if (front[i] > top) top = front[i];
    }
    const beat = playing ? step >> 2 : -1;
    if (beat !== this.beat) {
      if (beat >= 0 && this.beat >= 0) {
        this.back.unshift(beatTop.slice());
        if (this.back.length > 3) this.back.pop();
        this.backAt = now;
      }
      this.beat = beat;
      beatTop.fill(0);
    }
    if (!playing) for (const row of this.back) for (let i = 0; i <= W; i++) row[i] *= 1 - dt * 1.8;
    if (wantedDb > 0.3 && now - this.imageAt > 170) {
      this.imageAt = now;
      this.images.push({ at: now, count: imageCount(wantedDb), heights: notes.slice(), top: Math.max(...notes) });
      if (this.images.length > 3) this.images.shift();
    }
    this.drawMoon(dt, playing ? ((step & 15) + 0.5) / 16 : 0.5, averageDb, playing && wantedDb > 0);

    // Far to near: earlier beats step back once a beat, then stand still.
    const slide = smooth(clamp((now - this.backAt) / 230, 0, 1));
    for (let k = this.back.length - 1; k >= 0; k--) {
      const away = k + slide;
      if (away > 2.97) continue;
      const colors = NIGHT[Math.min(4, Math.round(1 + away * 0.85))];
      const left = Math.round(away * 21 * K);
      const ground = Math.round(SEA_LEVEL - away * 11.5 * K);
      const scale = RANGE_H * (1 - 0.16 * away);
      let was = -1;
      for (let i = 0; i <= W; i++) {
        const x = left + Math.round(i * (1 - 0.03 * away));
        if (x >= PX_W) break;
        const y = Math.round(ground - this.back[k][i] * scale);
        const from = was < 0 ? y : Math.min(y, was);
        const rim = Math.max(y, was) + K;
        was = y;
        const color = clamp(Math.floor(8 + (47 * this.back[k][i]) / ZERO_HEIGHT), 8, RED_INDEX);
        for (let yy = Math.max(SKY_TOP, from); yy < ground; yy++) {
          pixels[yy * PX_W + x] = yy <= rim ? colors[color]
            : dither(x, yy) < 0.42 * (1 - (yy - y) / (26 * K)) ? colors[Math.max(6, Math.floor(color - ((yy - y) / K) * 1.1))] : INK;
        }
      }
    }

    // After-images: where the mix tried to go past 0 dB.
    for (const image of this.images) {
      const age = Math.floor((now - image.at) / 55);
      if (age > 16) continue;
      for (let k = image.count; k >= 1; k--) {
        if (age < k - 1 || age > 8 + k) continue;
        const color = NIGHT[0][ghostColor(k, age)];
        let was = -1;
        for (let i = 0; i <= W; i++) {
          const height = image.heights[i];
          if (height < image.top * 0.64) {
            was = -1;
            continue;
          }
          const y = Math.round(SEA_LEVEL - height * RANGE_H - (k - 1) * 4 * K * clamp((height / image.top - 0.64) * 5, 0, 1));
          const from = was < 0 ? y : Math.min(y, was);
          const to = Math.max(y, was);
          was = y;
          for (let yy = Math.max(SKY_TOP, from); yy <= to + 1; yy++) if (k < 3 || ((i >> 1) + (yy >> 1)) % k !== 0) pixels[yy * PX_W + i] = color;
        }
      }
    }

    // Now: lit from the moon, with a ledge every 6 dB.
    const ledge = (6 / 48) * ZERO_HEIGHT * RANGE_H;
    let was = -1;
    for (let i = 0; i <= W; i++) {
      const y = Math.round(SEA_LEVEL - front[i] * RANGE_H);
      const slope = front[Math.min(W, i + 5)] - front[Math.max(0, i - 5)];
      const light = clamp(0.66 - slope * 3.4, 0.3, 0.98);
      const from = was < 0 ? y : Math.min(y, was);
      const rim = Math.max(y, was) + K;
      was = y;
      for (let yy = Math.max(SKY_TOP, from); yy < SEA_LEVEL; yy++) {
        const up = SEA_LEVEL - yy;
        const color = clamp(Math.floor(8 + (47 * up) / RANGE_H / ZERO_HEIGHT), 8, RED_INDEX);
        pixels[yy * PX_W + i] = yy <= rim ? NIGHT[0][Math.min(RED_INDEX, color + 3)]
          : up % ledge < K && up > K ? NIGHT[2][color] : dither(i, yy) < light ? NIGHT[0][color] : NIGHT[3][color];
      }
    }

    // The water: under it, the shape and depth of what the master chain holds back.
    const deep = Math.min(24 * K, held * 2.3 * K);
    const ripple = (0.5 + 3 * wind + Math.min(2, top * 2)) * K;
    const glint = Math.floor(now / 128);
    const glint2 = Math.floor(now / 256);
    for (let y = 0; y < 25 * K; y++) {
      const yy = SEA_LEVEL + y;
      if (yy >= PX_H) break;
      const shift = Math.round(Math.sin(y * 0.33 - now * 0.0045 * (1 + 2 * wind)) * ripple * (0.3 + y / (25 * K)));
      for (let i = 0; i <= W; i++) {
        const at = yy * PX_W + i;
        if (y < K) {
          pixels[at] = SEA[(i * 3 + glint) % 97 < 9 ? 0 : 2];
          continue;
        }
        const share = front[clamp(i + shift, 0, W)] / top;
        const depth = deep * share * share;
        if (y < depth && (y >> 1) % 3 !== 2) {
          pixels[at] = dither(i, yy) < 0.86 - (0.55 * y) / depth ? (held > 9 ? BLOOD[y < depth * 0.4 ? 0 : 1] : SEA[y < depth * 0.35 ? 0 : 1]) : SEA[3];
        } else if (((y >> 1) * 7 + (i >> 2) + glint2) % 53 < 2 && dither(i, yy) < 0.5) pixels[at] = SEA[3];
      }
    }
  }

  /** The moon fills through the 16 steps, glows with loudness and turns red when the mix goes past 0 dB. */
  private drawMoon(dt: number, filled: number, averageDb: number, hot: boolean): void {
    this.moonHeat += ((hot ? 1 : 0) - this.moonHeat) * Math.min(1, dt * (hot ? 14 : 1.6));
    const colors = this.moonHeat > 0.35 ? BLOOD : MOON;
    const radius = 13 * K;
    const glow = clamp((averageDb + 36) / 26, 0, 1);
    for (let y = -26 * K; y <= 26 * K; y++) {
      const py = 41 * K + y;
      if (py < SKY_TOP) continue;
      for (let x = -26 * K; x <= 26 * K; x++) {
        const px = 262 * K + x;
        if (px >= PX_W) continue;
        const away = Math.hypot(x, y);
        const grain = dither(px, py);
        if (away < radius) {
          const lit = x > Math.sqrt(radius * radius - y * y) * (1 - 2 * filled);
          const crater = (x + 5 * K) ** 2 + (y + 4 * K) ** 2 < 14 * K * K || (x - 4 * K) ** 2 + (y - 5 * K) ** 2 < 9 * K * K || (x - 5 * K) ** 2 + (y + 6 * K) ** 2 < 5 * K * K;
          this.pixels[py * PX_W + px] = lit ? colors[crater && grain < 0.6 ? 1 : 0] : colors[grain < 0.35 ? 2 : 3];
        } else if ((1 - (away - radius) / (13 * K)) * (0.22 + 0.5 * glow) > grain) this.pixels[py * PX_W + px] = colors[away < radius + 4 * K ? 2 : 3];
      }
    }
  }

  private drawGravity({ now, dt, held, wind, tilt }: MstView): void {
    const { pixels, skyline, well, rowHeights, pull } = this;
    const lean = (34 + 50 * tilt) * K;
    const full = (122 - 34 - 50 * tilt) * K;
    const base = 140 * K;
    skyline.fill(PX_H);
    const squeezed = smooth(clamp((now - this.hitAt - 45) / 100, 0, 1));
    const aim = Math.min(24 * K, held * 2.6 * K);
    well.depth += (aim - well.depth) * Math.min(1, dt * (aim > well.depth ? 9 : 2.4));
    well.x += (well.toX - well.x) * Math.min(1, dt * 5);
    well.row += (well.toRow - well.row) * Math.min(1, dt * 5);
    const strength = well.depth / (24 * K);
    this.rings = this.rings.filter((ring) => now - ring.at < 1500);
    for (let i = 0; i <= W; i++) pull[i] = Math.exp(-((i - well.x) ** 2) / (2 * (46 * K) ** 2));
    const hills = this.players.map((player) => ({
      depth: player.depth,
      x: player.x + (well.x - player.x) * 0.42 * strength * Math.exp(-(((player.depth - well.row) / 70) ** 2)),
      spread: (8.5 + 15 * player.width) * K,
      height: player.heard + (player.wanted - player.heard) * (1 - squeezed),
    }));

    for (const ghost of this.ghosts) {
      const age = Math.floor((now - ghost.at) / 55);
      if (age > 16) continue;
      const shift = Math.round((71 * K * ghost.depth) / D);
      const ground = base - (ghost.depth / D) * lean + well.depth * 0.6;
      for (let k = ghost.count; k >= 1; k--) {
        if (age < k - 1 || age > 8 + k) continue;
        const color = (age > 6 ? OUTSIDE : LIT)[ghostColor(k, age)];
        const spread = ghost.spread * (1 + 0.17 * k);
        let was = -1;
        for (let i = Math.round(ghost.x - 2.6 * spread); i <= ghost.x + 2.6 * spread; i++) {
          const x = shift + i;
          if (x < 0 || x >= PX_W) continue;
          const e = (i - ghost.x) / spread;
          const y = Math.round(ground - (ghost.height * full + k * 4.6 * K) * Math.exp(-0.42 * (e * e) ** 1.25));
          const from = was < 0 ? y : Math.min(y, was);
          const to = Math.max(y, was);
          was = y;
          if (ground - y < 5 * K) continue;
          for (let yy = Math.max(SKY_TOP, from); yy <= to + 1 && yy < PX_H; yy++) if (k < 3 || ((x >> 1) + (yy >> 1)) % k !== 0) pixels[yy * PX_W + x] = color;
        }
      }
    }

    for (let r = 0; r <= D; r += 2) {
      const shift = Math.round((71 * K * r) / D);
      const ground = base - (r / D) * lean;
      const sink = well.depth * Math.exp(-((r - well.row) ** 2) / 1800);
      let low = W + 1;
      let high = -1;
      for (const hill of hills) {
        const away = (r - hill.depth) / 7;
        if (hill.height < 0.02 || Math.abs(away) > 3) continue;
        const from = Math.max(0, Math.round(hill.x - 3 * hill.spread));
        const to = Math.min(W, Math.round(hill.x + 3 * hill.spread));
        if (high < 0) rowHeights.fill(0);
        low = Math.min(low, from);
        high = Math.max(high, to);
        for (let i = from; i <= to; i++) {
          const e = (i - hill.x) / hill.spread;
          const height = (hill.height * Math.exp(-0.42 * (e * e + away * away) ** 1.25) - 0.05) * 1.0667;
          if (height > rowHeights[i]) rowHeights[i] = height;
        }
      }
      const net = r % 6 === 0;
      if (!net && high < 0) continue;
      for (let i = net ? 0 : low, to = net ? W : high; i <= to; i++) {
        let floor = (0.5 + 0.5 * Math.sin((i * 0.024) / K + this.phase + r * 0.05)) * K * (1 + 3.2 * wind * Math.sin(i * 0.011 + now * 0.004 + r * 0.09) ** 2);
        floor -= sink * pull[i];
        for (const ring of this.rings) {
          const age = now - ring.at;
          if (age < 0) continue;
          const reach = Math.hypot(i - ring.x, (r - ring.depth) * 3.4) - age * 0.27 * K;
          if (reach > -60 && reach < 60) floor += ring.size * Math.cos(reach * 0.052) * Math.exp((-reach * reach) / 900) * (1 - age / 1500);
        }
        const share = high >= 0 && i >= low && i <= high ? rowHeights[i] : 0;
        const onHill = share > 0.012;
        const x = shift + i;
        const y = Math.max(0, Math.round(ground - floor - (onHill ? share * full : 0)));
        const horizon = skyline[x];
        if (y >= horizon) continue;
        skyline[x] = y;
        if (!onHill) {
          if (!net) continue;
          const color = LIT[clamp(Math.floor(9 + Math.abs(floor - K) * 1.1), 9, 30)];
          pixels[y * PX_W + x] = color;
          if (floor < -3 * K && y + 1 < horizon) pixels[(y + 1) * PX_W + x] = color;
          continue;
        }
        const bottom = Math.min(horizon - 1, Math.round(ground - floor) + 3, PX_H - 1);
        const light = clamp(0.8 + ((i < W ? rowHeights[i + 1] : 0) - rowHeights[i]) * 9, 0.5, 0.97);
        for (let yy = y; yy <= bottom; yy++) {
          const up = (ground - floor - yy) / full;
          const over = up > ZERO_HEIGHT + 0.004;
          pixels[yy * PX_W + x] = dither(x, yy) < (over ? 0.97 : light)
            ? LIT[over ? WHITE_INDEX : clamp(Math.floor(8 + (47 * up) / ZERO_HEIGHT), 8, RED_INDEX)] : INK;
        }
      }
    }
  }
}

/** After-images for this many dB past 0: 1 to 6. */
const imageCount = (over: number): number => Math.min(6, 1 + Math.round(over / 1.6));
const ghostColor = (k: number, age: number): number => GHOST_INDEX[Math.min(6, k + (age > 5 ? 2 : age > 3 ? 1 : 0))];
