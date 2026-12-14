/**
 * Stage 5 T5 (owner decisions 2026-12-11): deterministic sidechain, bus 1.
 *
 * Note-triggered like the M8's TRIG ENVELOPE (a hit, not a level detector), organised per track:
 * a SOURCE (one pad, or every hit on one track) dips the voices on the TARGET tracks. Controls
 * follow MPC AIR Pumper: DEPTH, ATTACK, HOLD, RELEASE, release SHAPE and a trigger OFFSET, plus
 * VEL (the source hit's velocity scales the depth, so phrase velocity gives per-step depth).
 * HOLD, RELEASE and OFFSET are in M8 ticks (6 per step since Stage 6 step 3a), so they follow tempo. The source's own
 * track is never ducked. Only "bus 1" exists today; the shape leaves room for more.
 */

import { TICKS_PER_STEP } from '../tracker/timingGrid';

export type SidechainSourceKind = 'off' | 'pad' | 'track';

export interface SidechainSettings {
  sourceKind: SidechainSourceKind;
  /** Pad id when sourceKind is 'pad' (e.g. 'A1'). */
  sourcePad: string;
  /** Track 0-7 when sourceKind is 'track'. */
  sourceTrack: number;
  /** T1-T8 target toggles. */
  targets: boolean[];
  /** 00-FF: 00 no dip, FF silent at the bottom. */
  depth: number;
  /** 00-FF: 0-50 ms to reach the bottom. */
  attack: number;
  /** Ticks at the bottom (0-255, 6 ticks per step). */
  hold: number;
  /** Ticks to come back up (1-255). */
  release: number;
  /** Release curve 00-FF: 00 snappy, 80 straight, FF slow swell. */
  shape: number;
  /** Trigger offset in ticks, one step either way (-6..+6; negative dips before the hit). */
  offset: number;
  /** The source hit's velocity scales the depth. */
  vel: boolean;
}

export const SIDECHAIN_TRACKS = 8;
export const SIDECHAIN_MAX_ATTACK_SECONDS = 0.05;
/** Ticks per step for HOLD / RELEASE / OFFSET (shared timing grid, Stage 6 step 2). */
export const SIDECHAIN_TICKS_PER_STEP = TICKS_PER_STEP;

export const DEFAULT_SIDECHAIN: Readonly<SidechainSettings> = {
  sourceKind: 'off', sourcePad: 'A1', sourceTrack: 0, targets: Array.from({ length: SIDECHAIN_TRACKS }, () => false),
  depth: 0x80, attack: 0x10, hold: 0x00, release: 0x0C, shape: 0x40, offset: 0, vel: true,
};

const byte = (value: number): number => (Number.isFinite(value) ? Math.max(0, Math.min(255, Math.round(value))) : 0);

export function freshSidechain(): SidechainSettings {
  return { ...DEFAULT_SIDECHAIN, targets: [...DEFAULT_SIDECHAIN.targets] };
}

export function isSidechainSettings(value: unknown): value is SidechainSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const numbers = ['sourceTrack', 'depth', 'attack', 'hold', 'release', 'shape', 'offset'] as const;
  return (v.sourceKind === 'off' || v.sourceKind === 'pad' || v.sourceKind === 'track') &&
    typeof v.sourcePad === 'string' && typeof v.vel === 'boolean' &&
    Array.isArray(v.targets) && v.targets.length === SIDECHAIN_TRACKS && v.targets.every((t) => typeof t === 'boolean') &&
    numbers.every((key) => typeof v[key] === 'number' && Number.isFinite(v[key]));
}

/** Whole, in-range values; anything else is rounded and clamped. */
export function normalizeSidechain(value: SidechainSettings): SidechainSettings {
  return {
    sourceKind: value.sourceKind,
    sourcePad: /^[A-D](?:[1-9]|1[0-6])$/.test(value.sourcePad) ? value.sourcePad : 'A1',
    sourceTrack: Math.max(0, Math.min(SIDECHAIN_TRACKS - 1, Math.round(value.sourceTrack))),
    targets: [...value.targets],
    depth: byte(value.depth),
    attack: byte(value.attack),
    hold: byte(value.hold),
    release: Math.max(1, byte(value.release)),
    shape: byte(value.shape),
    offset: Math.max(-SIDECHAIN_TICKS_PER_STEP, Math.min(SIDECHAIN_TICKS_PER_STEP, Math.round(value.offset))),
    vel: value.vel,
  };
}

/** Seconds per tick (1/6 step, 16th-note steps) at a tempo. */
export function sidechainTickSeconds(bpm: number): number {
  const safe = Number.isFinite(bpm) && bpm > 0 ? bpm : 120;
  return 60 / safe / 4 / SIDECHAIN_TICKS_PER_STEP;
}

export interface SidechainTiming {
  attack: number;
  hold: number;
  release: number;
  offset: number;
}

export function sidechainTiming(settings: SidechainSettings, bpm: number): SidechainTiming {
  const tick = sidechainTickSeconds(bpm);
  return {
    attack: (byte(settings.attack) / 255) * SIDECHAIN_MAX_ATTACK_SECONDS,
    hold: byte(settings.hold) * tick,
    release: Math.max(1, byte(settings.release)) * tick,
    offset: Math.max(-SIDECHAIN_TICKS_PER_STEP, Math.min(SIDECHAIN_TICKS_PER_STEP, Math.round(settings.offset))) * tick,
  };
}

/** How far a hit dips the targets, 0-1. */
export function sidechainAmount(settings: SidechainSettings, velocity: number): number {
  const depth = byte(settings.depth) / 255;
  const scale = settings.vel ? (Number.isFinite(velocity) ? Math.max(0, Math.min(1, velocity)) : 1) : 1;
  return depth * scale;
}

/** Release curve position 0-1 -> 0-1: x^p with p from 1/4 (snappy) through 1 to 4 (swell). */
export function sidechainShape(x: number, shape: number): number {
  const clamped = Math.max(0, Math.min(1, x));
  const p = Math.pow(2, (byte(shape) - 128) / 64);
  return Math.pow(clamped, p);
}

export interface DuckTrigger {
  /** When the dip starts (the hit time plus OFFSET). */
  time: number;
  /** 0-1. */
  amount: number;
}

/** The duck gain at time t for one hit (1 = untouched). */
export function duckValueAt(trigger: DuckTrigger, timing: SidechainTiming, shape: number, t: number): number {
  const floor = 1 - trigger.amount;
  const since = t - trigger.time;
  if (since < 0) return 1;
  if (since < timing.attack) return 1 - (since / Math.max(timing.attack, 1e-6)) * trigger.amount;
  const releaseStart = timing.attack + timing.hold;
  if (since < releaseStart) return floor;
  const into = since - releaseStart;
  if (into >= timing.release) return 1;
  return floor + (1 - floor) * sidechainShape(into / timing.release, shape);
}

/** When one hit's dip is fully over. */
export function duckEnd(trigger: DuckTrigger, timing: SidechainTiming): number {
  return trigger.time + timing.attack + timing.hold + timing.release;
}

/** Fills `out` with the release curve from `floor` to 1 (the array is reused, so nothing allocates). */
export function fillReleaseCurve(out: Float32Array, floor: number, shape: number): Float32Array {
  const last = Math.max(1, out.length - 1);
  for (let i = 0; i < out.length; i++) out[i] = floor + (1 - floor) * sidechainShape(i / last, shape);
  return out;
}

/** Is a hit on this pad / track the sidechain source? */
export function isSidechainSource(settings: SidechainSettings, padId: string, trackIndex: number): boolean {
  if (settings.sourceKind === 'pad') return padId === settings.sourcePad;
  if (settings.sourceKind === 'track') return trackIndex === settings.sourceTrack;
  return false;
}

/** Is a voice on this track ducked by a hit from `sourceTrack`? The source's own track never is. */
export function isSidechainTarget(settings: SidechainSettings, trackIndex: number, sourceTrack: number): boolean {
  return settings.sourceKind !== 'off' && trackIndex !== sourceTrack && settings.targets[trackIndex] === true;
}
