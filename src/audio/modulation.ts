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

/**
 * Changes a table makes to one modulator during a note (Stage 4.4e-5), in seconds since the
 * note start: EA/LA rows set a new amount from `at` on; ET/LT rows restart it at `restarts`.
 */
export interface ModulatorChanges {
  /** The instrument's mod slot (0-3), so table rows can find it. */
  slot?: number;
  amountChanges?: readonly { at: number; amount: number }[];
  restarts?: readonly number[];
  /** LT (M8 alignment): where in its cycle (0-1) an LFO restarts, one per restart; absent = the top. */
  restartPhases?: readonly number[];
}

/** One AHD modulator in seconds. amount is -1..+1. */
export interface ResolvedModulator extends ModulatorChanges {
  kind?: 'ahd';
  destination: ModDestination;
  amount: number;
  attack: number;
  hold: number;
  decay: number;
  /** Level the decay falls to and holds at, 0..1 (Stage 4.4e-5; 0 = classic AHD). */
  sustain?: number;
  /** Seconds to fall from sustain to nothing once the note is released. */
  release?: number;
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
export interface ResolvedLfo extends ModulatorChanges {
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

/**
 * AHD(S) envelope value 0..1 at time t (seconds since the note started). The decay falls to
 * `sustain` and holds there (Stage 4.4e-5); with sustain 0 it is the classic AHD.
 */
export function ahdValue(t: number, attack: number, hold: number, decay: number, sustain = 0): number {
  if (!(t >= 0)) return 0;
  const level = Math.max(0, Math.min(1, Number.isFinite(sustain) ? sustain : 0));
  if (t < attack) return attack > 0 ? t / attack : 1;
  if (t < attack + hold) return 1;
  const intoDecay = t - attack - hold;
  if (intoDecay < decay) return decay > 0 ? 1 - (1 - level) * (intoDecay / decay) : level;
  return level;
}

/** How long one envelope keeps moving, counting its last ET restart. */
export function modulatorLength(mod: ResolvedModulator): number {
  const lastRestart = mod.restarts && mod.restarts.length > 0 ? Math.max(0, ...mod.restarts) : 0;
  return lastRestart + mod.attack + mod.hold + mod.decay;
}

/** The modulator's amount at time t: the latest EA/LA change at or before t, else its own. */
export function amountAt(mod: AnyResolvedModulator, t: number): number {
  let amount = mod.amount;
  let latest = -Infinity;
  for (const change of mod.amountChanges ?? []) {
    if (change.at <= t + 1e-9 && change.at >= latest) {
      latest = change.at;
      amount = change.amount;
    }
  }
  return amount;
}

/** Seconds since the last ET/LT restart at or before t and the cycle phase it restarted at, or null. */
function sinceRestart(mod: AnyResolvedModulator, t: number): { since: number; phase: number } | null {
  let latest: number | null = null;
  let phase = 0;
  (mod.restarts ?? []).forEach((at, index) => {
    if (at <= t + 1e-9 && (latest === null || at >= latest)) {
      latest = at;
      phase = mod.restartPhases?.[index] ?? 0;
    }
  });
  return latest === null ? null : { since: Math.max(0, t - latest), phase };
}

function hasAmount(mod: AnyResolvedModulator): boolean {
  return mod.amount !== 0 || (mod.amountChanges ?? []).some((change) => change.amount !== 0);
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
    const active = mods.filter((mod) => mod.destination === destination && hasAmount(mod));
    if (active.length === 0) continue;
    const lfos = active.filter(isLfo);
    const envelopes = active.filter((mod): mod is ResolvedModulator => !isLfo(mod));
    // A sustaining envelope keeps reading EA rows, so the curve runs to the last amount change.
    const lastAmountChange = Math.max(0, ...envelopes
      .filter((mod) => (mod.sustain ?? 0) > 0)
      .flatMap((mod) => (mod.amountChanges ?? []).map((change) => change.at + 0.005)));
    const longestEnvelope = envelopes.length > 0
      ? Math.min(MAX_LFO_WINDOW_SECONDS, Math.max(lastAmountChange, ...envelopes.map(modulatorLength)))
      : 0;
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

/** One mod command from a table row (Stage 4.4e-5): EA/LA set an amount, ET/LT restart. */
export interface ModRowCommand {
  slot: number;
  kind: 'env' | 'lfo';
  /** EA/LA: percent added to the slot's amount from this row on (rows in between keep it). */
  amount?: number;
  /** ET/LT: restart this many seconds after the row. */
  restartAfter?: number;
  /** LT: where in its cycle (0-1) the LFO restarts. */
  phase?: number;
}

/**
 * EA/LA/ET/LT name the sound's nth envelope or LFO slot (M8 alignment): turns that count into the
 * MOD slot number among `mods` (one per active slot, in slot order). Commands with no such slot drop.
 */
export function modCommandsToSlots<T extends { slot: number; kind: 'env' | 'lfo' }>(
  commands: readonly T[],
  mods: readonly { slot?: number; kind?: string }[],
): T[] {
  const byKind = { env: [] as number[], lfo: [] as number[] };
  for (const mod of mods) {
    if (mod.slot === undefined) continue;
    byKind[mod.kind === 'lfo' ? 'lfo' : 'env'].push(mod.slot);
  }
  const mapped: T[] = [];
  for (const command of commands) {
    const slot = byKind[command.kind][command.slot];
    if (slot !== undefined) mapped.push({ ...command, slot });
  }
  return mapped;
}

/**
 * Folds table EA/LA/ET/LT rows into the note's modulators before the note starts (Stage 4.4e-5),
 * so each destination is still one curve. A table amount adds to the phrase-adjusted amount
 * (the Stack rule) and lasts until another row for that slot changes it.
 */
export function applyModRowCommands(
  mods: readonly AnyResolvedModulator[],
  rows: readonly { offset: number; mod?: readonly ModRowCommand[] }[],
): AnyResolvedModulator[] {
  const ordered = rows
    .filter((row) => row.mod && row.mod.length > 0 && Number.isFinite(row.offset) && row.offset >= 0)
    .sort((a, b) => a.offset - b.offset);
  if (ordered.length === 0) return [...mods];
  return mods.map((mod) => {
    if (mod.slot === undefined) return mod;
    const kind = isLfo(mod) ? 'lfo' : 'env';
    const amountChanges: { at: number; amount: number }[] = [];
    const restarts: number[] = [];
    const restartPhases: number[] = [];
    for (const row of ordered) {
      const mine = (row.mod ?? []).filter((command) => command.slot === mod.slot && command.kind === kind);
      const amounts = mine.filter((command) => command.amount !== undefined && Number.isFinite(command.amount));
      if (amounts.length > 0) {
        const offset = amounts.reduce((total, command) => total + (command.amount as number), 0) / 100;
        amountChanges.push({ at: row.offset, amount: clamp(mod.amount + offset, -1, 1) });
      }
      for (const command of mine) {
        if (command.restartAfter !== undefined && Number.isFinite(command.restartAfter)) {
          restarts.push(row.offset + Math.max(0, command.restartAfter));
          restartPhases.push(command.phase !== undefined && Number.isFinite(command.phase) ? Math.max(0, Math.min(1, command.phase)) : 0);
        }
      }
    }
    if (amountChanges.length === 0 && restarts.length === 0) return mod;
    return {
      ...mod,
      ...(amountChanges.length > 0 ? { amountChanges } : {}),
      ...(restarts.length > 0 ? { restarts } : {}),
      ...(restartPhases.some((phase) => phase > 0) ? { restartPhases } : {}),
    };
  });
}

/** Shortest mod release, so RE 0 still lands without a click. */
export const MIN_MOD_RELEASE_SECONDS = 0.004;

export interface ModReleaseCurve extends ModCurve {
  /** Earliest the release may start: when this destination's main curve has finished. */
  notBefore: number;
}

/**
 * Release curves for sustaining envelopes (Stage 4.4e-5), one per destination. On let-go or OFF
 * each envelope falls from its sustain to nothing over its RE time. The main curve can't be cut
 * on Safari, so the release waits for it to finish (`notBefore`, seconds after the note start).
 * Destinations with an LFO keep their long LFO curve and get no release.
 */
export function buildModReleaseCurves(
  mods: readonly AnyResolvedModulator[],
  mainCurves: readonly ModCurve[],
  basePan = 0,
): ModReleaseCurve[] {
  const releases: ModReleaseCurve[] = [];
  for (const curve of mainCurves) {
    const active = mods.filter((mod) => mod.destination === curve.destination && hasAmount(mod));
    if (active.some(isLfo)) continue;
    const envelopes = active as ResolvedModulator[];
    if (!envelopes.some((mod) => (mod.sustain ?? 0) > 0)) continue;
    const end = curve.duration;
    const duration = Math.max(MIN_MOD_RELEASE_SECONDS, ...envelopes.map((mod) => mod.release ?? 0));
    const points = clamp(Math.ceil(duration * CURVE_POINTS_PER_SECOND) + 1, MIN_CURVE_POINTS, MAX_CURVE_POINTS);
    const values = new Float32Array(points);
    const shape = (mod: AnyResolvedModulator, t: number) => {
      const env = mod as ResolvedModulator;
      const level = Math.max(0, Math.min(1, env.sustain ?? 0));
      const release = Math.max(MIN_MOD_RELEASE_SECONDS, env.release ?? 0);
      return level * Math.max(0, 1 - t / release);
    };
    const amountOf = (mod: AnyResolvedModulator) => amountAt(mod, end);
    for (let i = 0; i < points; i++) {
      const t = (i / (points - 1)) * duration;
      values[i] = valueAt(curve.destination, envelopes, t, basePan, 0, shape, amountOf);
    }
    releases.push({ destination: curve.destination, values, duration, notBefore: end });
  }
  return releases;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Modulator shape value at t; an ET/LT restart starts it again from that moment (Stage 4.4e-5). */
function modValue(mod: AnyResolvedModulator, t: number, noteStart: number): number {
  const restarted = sinceRestart(mod, t);
  if (isLfo(mod)) {
    if (restarted === null) return lfoValue(mod, t, noteStart);
    const trigger = mod.trigger === 'once' ? 'once' : 'retrig';
    return lfoValue({ ...mod, trigger }, restarted.since + restarted.phase * mod.period, noteStart);
  }
  return ahdValue(restarted?.since ?? t, mod.attack, mod.hold, mod.decay, mod.sustain ?? 0);
}

function valueAt(
  destination: ModDestination,
  mods: readonly AnyResolvedModulator[],
  t: number,
  basePan: number,
  noteStart: number,
  shape: (mod: AnyResolvedModulator, t: number) => number = (mod, at) => modValue(mod, at, noteStart),
  amountOf: (mod: AnyResolvedModulator, t: number) => number = amountAt,
): number {
  if (destination === 'volume') {
    return mods.reduce((product, mod) => {
      const value = shape(mod, t);
      return product * volumeFactor(amountOf(mod, t), isLfo(mod) ? (value + 1) / 2 : value);
    }, 1);
  }
  const sum = mods.reduce((total, mod) => total + amountOf(mod, t) * shape(mod, t), 0);
  if (destination === 'pitch') return sum * PITCH_MOD_CENTS;
  if (destination === 'pan') return Math.max(-1, Math.min(1, basePan + sum));
  return sum * CUTOFF_MOD_CENTS;
}

/** Filter resonance 0..1 mapped to a biquad Q (0 = 0.707, flat; 1 = 18, strong peak). */
export function resonanceToQ(resonance: number): number {
  const amount = Math.max(0, Math.min(1, Number.isFinite(resonance) ? resonance : 0));
  return 0.707 * (18 / 0.707) ** amount;
}
