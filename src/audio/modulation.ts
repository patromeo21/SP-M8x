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
/** LFO curve resolution: 16 points per cycle of the fastest LFO, within these bounds. */
const MIN_LFO_POINTS_PER_SECOND = 50;
const MAX_LFO_POINTS_PER_SECOND = 1000;

/** One AHD modulator in seconds. amount is -1..+1. */
export interface ResolvedModulator {
  kind?: 'ahd';
  destination: ModDestination;
  amount: number;
  attack: number;
  hold: number;
  decay: number;
}

/** LFO shapes (Stage 4.3b), named after the M8's: TRI, SIN, RAMP UP/DN, SQU UP/DN, RANDOM. */
export type LfoShape = 'tri' | 'sin' | 'ramp-up' | 'ramp-down' | 'square-up' | 'square-down' | 'random';
export const LFO_SHAPES: readonly LfoShape[] = ['tri', 'sin', 'ramp-up', 'ramp-down', 'square-up', 'square-down', 'random'];
/**
 * LFO triggers, as on the M8: FREE runs on the audio clock and never resets; RETRIG
 * restarts on every note; HOLD samples the free-running value at the note start and
 * holds it; ONCE plays one cycle from the note start and stays on its last value.
 */
export type LfoTrigger = 'free' | 'retrig' | 'hold' | 'once';
export const LFO_TRIGGERS: readonly LfoTrigger[] = ['free', 'retrig', 'hold', 'once'];

/** One LFO in seconds (Stage 4.3b). amount is -1..+1; period is one cycle in seconds. */
export interface ResolvedLfo {
  kind: 'lfo';
  destination: ModDestination;
  amount: number;
  shape: LfoShape;
  trigger: LfoTrigger;
  period: number;
  /** Seed for the RANDOM shape, so each note gets its own steps. */
  seed: number;
}

export type AnyResolvedModulator = ResolvedModulator | ResolvedLfo;

/** Longest stretch an LFO is scheduled for on one note (held gates, loops). */
export const MAX_LFO_WINDOW_SECONDS = 60;
const MAX_LFO_CURVE_POINTS = 16384;

/** Deterministic value in -1..1 for one RANDOM step. */
function randomStep(seed: number, cycle: number): number {
  let x = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(cycle | 0, 0x85ebca6b)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return ((x >>> 0) / 0xffffffff) * 2 - 1;
}

/** Bipolar LFO shape value (-1..1) at a phase measured in cycles (cycle index + fraction). */
export function lfoShapeValue(shape: LfoShape, cycles: number, seed = 0): number {
  const cycle = Math.floor(cycles);
  const p = cycles - cycle;
  switch (shape) {
    case 'tri': return p < 0.25 ? 4 * p : p < 0.75 ? 2 - 4 * p : 4 * p - 4;
    case 'sin': return Math.sin(2 * Math.PI * p);
    case 'ramp-up': return 2 * p - 1;
    case 'ramp-down': return 1 - 2 * p;
    case 'square-up': return p < 0.5 ? 1 : -1;
    case 'square-down': return p < 0.5 ? -1 : 1;
    case 'random': return randomStep(seed, cycle);
  }
}

/** LFO value (-1..1) t seconds after a note that started at audio-clock time noteStart. */
export function lfoValue(lfo: ResolvedLfo, t: number, noteStart: number): number {
  if (!(lfo.period > 0)) return 0;
  const freeCycles = noteStart / lfo.period;
  switch (lfo.trigger) {
    case 'free': return lfoShapeValue(lfo.shape, freeCycles + t / lfo.period, lfo.seed);
    case 'hold': return lfoShapeValue(lfo.shape, freeCycles, lfo.seed);
    case 'retrig': return lfoShapeValue(lfo.shape, t / lfo.period, lfo.seed);
    case 'once': {
      const cycles = Math.min(t / lfo.period, 1 - 1e-9);
      return lfoShapeValue(lfo.shape, cycles, lfo.seed);
    }
  }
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

export function isLfo(mod: AnyResolvedModulator): mod is ResolvedLfo {
  return mod.kind === 'lfo';
}

/** Where the note starts on the audio clock, and how long its LFOs are scheduled for. */
export interface ModCurveTiming {
  noteStart: number;
  lfoWindow: number;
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
export function buildModCurves(
  mods: readonly AnyResolvedModulator[],
  basePan = 0,
  timing: ModCurveTiming = { noteStart: 0, lfoWindow: MAX_LFO_WINDOW_SECONDS },
): ModCurve[] {
  const lfoWindow = clamp(timing.lfoWindow, 0, MAX_LFO_WINDOW_SECONDS);
  const curves: ModCurve[] = [];
  for (const destination of MOD_DESTINATIONS) {
    const active = mods.filter((mod) => mod.destination === destination && mod.amount !== 0);
    if (active.length === 0) continue;
    const lfos = active.filter(isLfo);
    const envelopes = active.filter((mod): mod is ResolvedModulator => !isLfo(mod));
    const longestEnvelope = envelopes.length > 0 ? Math.max(...envelopes.map(modulatorLength)) : 0;
    let duration = lfos.length > 0 ? Math.max(lfoWindow, longestEnvelope) : longestEnvelope;
    if (!(duration > 0)) continue;
    let pointsPerSecond = CURVE_POINTS_PER_SECOND;
    let maxPoints = MAX_CURVE_POINTS;
    if (lfos.length > 0) {
      const shortestPeriod = Math.min(...lfos.map((lfo) => lfo.period));
      pointsPerSecond = clamp(16 / shortestPeriod, MIN_LFO_POINTS_PER_SECOND, MAX_LFO_POINTS_PER_SECOND);
      maxPoints = MAX_LFO_CURVE_POINTS;
      duration = Math.min(duration, (maxPoints - 1) / pointsPerSecond);
    }
    const points = clamp(Math.ceil(duration * pointsPerSecond) + 1, MIN_CURVE_POINTS, maxPoints);
    const values = new Float32Array(points);
    for (let i = 0; i < points; i++) {
      const t = (i / (points - 1)) * duration;
      values[i] = valueAt(destination, active, t, basePan, timing.noteStart);
    }
    curves.push({ destination, values, duration });
  }
  return curves;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function modValue(mod: AnyResolvedModulator, t: number, noteStart: number): number {
  return isLfo(mod) ? lfoValue(mod, t, noteStart) : ahdValue(t, mod.attack, mod.hold, mod.decay);
}

function valueAt(
  destination: ModDestination,
  mods: readonly AnyResolvedModulator[],
  t: number,
  basePan: number,
  noteStart: number,
): number {
  if (destination === 'volume') {
    return mods.reduce((product, mod) => {
      const value = modValue(mod, t, noteStart);
      return product * volumeFactor(mod.amount, isLfo(mod) ? (value + 1) / 2 : value);
    }, 1);
  }
  const sum = mods.reduce((total, mod) => total + mod.amount * modValue(mod, t, noteStart), 0);
  if (destination === 'pitch') return sum * PITCH_MOD_CENTS;
  if (destination === 'pan') return Math.max(-1, Math.min(1, basePan + sum));
  return sum * CUTOFF_MOD_CENTS;
}

/** Filter resonance 0..1 mapped to a biquad Q (0 = 0.707, flat; 1 = 18, strong peak). */
export function resonanceToQ(resonance: number): number {
  const amount = Math.max(0, Math.min(1, Number.isFinite(resonance) ? resonance : 0));
  return 0.707 * (18 / 0.707) ** amount;
}
