/**
 * Instrument modulation (Stage 4.3a): pure curve maths, no Web Audio nodes.
 *
 * A modulator is resolved to seconds by the caller (from tempo-synced ticks) and
 * applied per voice as a scheduled curve on that voice's own parameters, so it
 * costs no extra nodes per note. Several modulators on one destination combine:
 * volume multiplies, pitch / cutoff / pan add.
 */

export type ModDestination = 'volume' | 'pitch' | 'lowpass' | 'highpass' | 'pan';
export const MOD_DESTINATIONS: readonly ModDestination[] = ['volume', 'pitch', 'lowpass', 'highpass', 'pan'];

/** Pitch range at 100% amount, in cents (one octave). */
export const PITCH_MOD_CENTS = 1200;
/** Filter cutoff range at 100% amount, in cents (five octaves). */
export const CUTOFF_MOD_CENTS = 6000;
/** Curve resolution: points per second, with sensible bounds. */
const CURVE_POINTS_PER_SECOND = 200;
const MIN_CURVE_POINTS = 8;
const MAX_CURVE_POINTS = 1024;

/** One AHD modulator in seconds. amount is -1..+1. */
export interface ResolvedModulator {
  destination: ModDestination;
  amount: number;
  attack: number;
  hold: number;
  decay: number;
}

/** AHD envelope value 0..1 at time t (seconds since the note started). */
export function ahdValue(t: number, attack: number, hold: number, decay: number): number {
  if (!(t >= 0)) return 0;
  if (t < attack) return attack > 0 ? t / attack : 1;
  if (t < attack + hold) return 1;
  const intoDecay = t - attack - hold;
  if (intoDecay < decay) return decay > 0 ? 1 - intoDecay / decay : 0;
  return 0;
}

export function modulatorLength(mod: ResolvedModulator): number {
  return mod.attack + mod.hold + mod.decay;
}

/**
 * Volume multiplier for one modulator at envelope value env.
 * Positive amount shapes the note (it rises to full and falls back to 1 - amount);
 * negative amount ducks it at the envelope peak.
 */
export function volumeFactor(amount: number, env: number): number {
  const depth = Math.min(1, Math.abs(amount));
  return amount >= 0 ? 1 - depth * (1 - env) : 1 - depth * env;
}

export interface ModCurve {
  destination: ModDestination;
  /** Values to schedule with setValueCurveAtTime, starting at the note start. */
  values: Float32Array;
  duration: number;
}

/**
 * Builds one curve per destination that has at least one active modulator.
 * Pitch and cutoff curves are in cents (for a detune param); volume is a gain
 * multiplier; pan is the absolute pan value starting from basePan.
 */
export function buildModCurves(mods: readonly ResolvedModulator[], basePan = 0): ModCurve[] {
  const curves: ModCurve[] = [];
  for (const destination of MOD_DESTINATIONS) {
    const active = mods.filter((mod) => mod.destination === destination && mod.amount !== 0);
    if (active.length === 0) continue;
    const duration = Math.max(...active.map(modulatorLength));
    if (!(duration > 0)) continue;
    const points = Math.max(MIN_CURVE_POINTS, Math.min(MAX_CURVE_POINTS, Math.ceil(duration * CURVE_POINTS_PER_SECOND) + 1));
    const values = new Float32Array(points);
    for (let i = 0; i < points; i++) {
      const t = (i / (points - 1)) * duration;
      values[i] = valueAt(destination, active, t, basePan);
    }
    curves.push({ destination, values, duration });
  }
  return curves;
}

function valueAt(destination: ModDestination, mods: readonly ResolvedModulator[], t: number, basePan: number): number {
  if (destination === 'volume') {
    return mods.reduce((product, mod) => product * volumeFactor(mod.amount, ahdValue(t, mod.attack, mod.hold, mod.decay)), 1);
  }
  const sum = mods.reduce((total, mod) => total + mod.amount * ahdValue(t, mod.attack, mod.hold, mod.decay), 0);
  if (destination === 'pitch') return sum * PITCH_MOD_CENTS;
  if (destination === 'pan') return Math.max(-1, Math.min(1, basePan + sum));
  return sum * CUTOFF_MOD_CENTS;
}

/** Filter resonance 0..1 mapped to a biquad Q (0 = 0.707, flat; 1 = 18, strong peak). */
export function resonanceToQ(resonance: number): number {
  const amount = Math.max(0, Math.min(1, Number.isFinite(resonance) ? resonance : 0));
  return 0.707 * (18 / 0.707) ** amount;
}
