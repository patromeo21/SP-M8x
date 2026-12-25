/**
 * The delay as weather over the MST picture (CSS step 4g): its mix is light rain, its feedback is wind (soft
 * swirls when low, a storm at FF). Both follow the echoes that are really sounding, not only the settings.
 */
import { toDb } from './lcdMath';
import { K } from './lcdText';
import { clamp } from './waveScene';

const TOP = 29;
const HEIGHT = 141;
/** Nothing near crosses the numbers on the right. */
const NEAR_W = 338;
const FAR_W = 512;

interface Drop { x: number; y: number; z: number; on: boolean }
interface Gust { t: number; near: boolean; on: boolean; force: number; speed: number; x: number; y: number; length: number; curl: number; twist: number; turn: 1 | -1 }

export class Weather {
  public rain = 0;
  public wind = 0;
  private readonly drops: Drop[] = Array.from({ length: 190 }, () => ({ x: Math.random() * 560, y: Math.random() * HEIGHT, z: Math.random(), on: false }));
  private readonly gusts: Gust[] = Array.from({ length: 26 }, (_, i) => ({ t: -Math.random() * 2, near: i % 2 === 1, on: false, force: 0, speed: 1, x: 0, y: 0, length: 0, curl: 0, twist: 0, turn: 1 }));
  private splashes: { x: number; y: number; t: number }[] = [];

  public clear(): void {
    this.rain = this.wind = 0;
    this.splashes = [];
    for (const drop of this.drops) drop.on = false;
    for (const gust of this.gusts) {
      gust.on = false;
      gust.t = -Math.random();
    }
  }

  /** `echoPeak`: the echoes' own peak (0-1). `mix` and `feedback`: the delay's settings, 0-255. */
  public follow(dt: number, echoPeak: number, mix: number, feedback: number): void {
    const echo = mix > 0 ? clamp((toDb(echoPeak) + 46) / 34, 0, 1) : 0;
    const rain = echo * (0.3 + (0.7 * mix) / 255);
    const wind = echo * (feedback / 255);
    this.rain += (rain - this.rain) * Math.min(1, dt * (rain > this.rain ? 9 : 3));
    this.wind += (wind - this.wind) * Math.min(1, dt * (wind > this.wind ? 5 : 1.6));
  }

  /** Far weather is drawn before the picture (behind the hills), near weather after it. */
  public draw(g: CanvasRenderingContext2D, now: number, dt: number, near: boolean): void {
    const wide = near ? NEAR_W : FAR_W;
    const blow = this.wind * (0.8 + 0.3 * Math.sin(now * 0.0021) + 0.15 * Math.sin(now * 0.0067));
    const slant = blow * 1.5 - 0.13;
    g.save();
    g.beginPath();
    g.rect(0, TOP * K, wide * K, HEIGHT * K);
    g.clip();
    if (!near) g.globalCompositeOperation = 'lighten';
    this.drops.forEach((drop, index) => {
      if (drop.z > 0.55 !== near) return;
      const speed = (210 + 190 * drop.z) * dt;
      drop.y += speed;
      drop.x += speed * slant;
      if (drop.x > 520) drop.x -= 524;
      if (drop.y > HEIGHT * (0.62 + 0.38 * drop.z)) {
        if (drop.on && drop.z > 0.3 && this.splashes.length < 40) this.splashes.push({ x: drop.x, y: drop.y, t: 0 });
        drop.y = -8;
        drop.x = Math.random() * (560 + blow * 160) - blow * 160;
        drop.on = index < this.rain * this.drops.length;
      }
      if (!drop.on) return;
      g.fillStyle = near ? 'rgba(139,200,253,.95)' : 'rgba(110,135,190,.9)';
      const width = drop.z > 0.8 ? K : K / 2;
      for (let k = 0; k < Math.floor(5 + 7 * drop.z); k += 2) g.fillRect(Math.round((drop.x - k * slant) * K), Math.round((TOP + drop.y - k) * K), width, 2 * K);
    });
    this.drawGusts(g, dt, near, wide);
    if (near) {
      g.fillStyle = 'rgba(139,190,253,.8)';
      this.splashes = this.splashes.filter((splash) => (splash.t += dt) <= 0.16);
      for (const splash of this.splashes) {
        const out = Math.floor(1 + splash.t * 22);
        for (const side of [-out, out]) g.fillRect(Math.round(splash.x + side) * K, Math.round(TOP + splash.y - 1) * K, K, K);
      }
    }
    g.restore();
  }

  /** A gust is a ribbon of pixels: it curls when the wind is soft and stretches flat when it storms. */
  private drawGusts(g: CanvasRenderingContext2D, dt: number, near: boolean, wide: number): void {
    const force = this.wind;
    const wanted = force < 0.04 ? 0 : Math.round(3 + 23 * force * force);
    this.gusts.forEach((gust, index) => {
      if (gust.near !== near) return;
      gust.t += dt * (gust.on ? gust.speed : 1);
      if (!gust.on) {
        if (gust.t <= 0 || index >= wanted) return;
        Object.assign(gust, {
          on: true, t: 0, force, speed: ((80 + 600 * force ** 1.5) * (0.75 + Math.random() * 0.5)) / 100,
          x: -40 - Math.random() * 60, y: 12 + Math.random() * (force > 0.6 ? 108 : 78), length: (74 + 60 * force) * (0.7 + Math.random() * 0.6),
          curl: (9 + 4 * Math.random()) * (1 - force) ** 0.8 + 1.6, twist: 0.055 + 0.02 * Math.random(), turn: Math.random() < 0.5 ? 1 : -1,
        });
        return;
      }
      const head = gust.t * 100;
      const count = Math.round(gust.length);
      let alive = false;
      for (let k = 0; k < count; k++) {
        const u = head - k;
        if (u < 0) continue;
        const swell = Math.min(1, u / 50);
        const angle = u * gust.twist * (1.1 + 0.8 * (1 - gust.force));
        const x = gust.x + u * (0.72 + 0.28 * gust.force) - gust.curl * 1.25 * Math.sin(angle) * swell;
        const y = gust.y + gust.turn * gust.curl * Math.cos(angle) * swell - gust.force * 8 * Math.sin(u * 0.012);
        if (x < 560) alive = true;
        if (x < 0 || x > wide - 1 || y < 0 || y > 140) continue;
        const light = (1 - k / count) * (0.72 + 0.28 * gust.force) * (near ? 1 : 0.55);
        if (light < 0.1 || (k % 3 === 2 && light < 0.25)) continue;
        g.fillStyle = light > 0.6 ? 'rgba(222,214,250,.95)' : light > 0.33 ? 'rgba(160,146,206,.85)' : 'rgba(98,92,146,.8)';
        g.fillRect(Math.round(x) * K, Math.round(TOP + y) * K, K * (gust.force > 0.7 && light > 0.5 ? 2 : 1), K);
      }
      if (!alive && head > count) {
        gust.on = false;
        gust.t = -Math.random() * (1.6 - 1.45 * gust.force);
      }
    });
  }
}
