/**
 * SP-M8x Hybrid Music Production Suite
 * fx/fxEngine.ts — Master bus ('A' | 'B' | 'MST'), MST live-only recording guard,
 * and clean live-only FX release restoration
 */

import { TICKS_PER_STEP } from '../tracker/timingGrid';
import { holdAudioParam } from './VoiceFxPool';

export type FxBus = 'A' | 'B' | 'MST';
export type RmxBus = FxBus;
export type RmxLength = 1 | 2 | 4;
/**
 * RMX modes (T2c, owner decision 2026-12-10). 1 / 2 / 4 loop whole steps; T4 / T3 / T2 re-fire the
 * grabbed step every 4 / 3 / 2 ticks (8 ticks per step, T3 flows across steps); 5+3 is a long-short
 * shuffle on ticks 0 and 5. Stage 6's RET ratchet will share rmxHitTicks.
 */
export type RmxMode = RmxLength | 'T4' | 'T3' | 'T2' | '5+3';
export const RMX_MODES: readonly RmxMode[] = [1, 2, 4, 'T4', 'T3', 'T2', '5+3'];
/** Ticks per step for RMX tick modes (shared timing grid, Stage 6 step 2). */
export const RMX_TICKS_PER_STEP = TICKS_PER_STEP;
/** Tail on the repeat being cut: half the gap to the next hit, kept within 6-40 ms. */
export const RMX_TAIL_MIN_SECONDS = 0.006;
export const RMX_TAIL_MAX_SECONDS = 0.04;
/**
 * Punch-in effects. 'filterDrive' is the DJ FILTER since 2026-12-13 (owner decision: the drive is
 * parked for the DSP stage's master tube amp); the key keeps its old name so saved CTRL values load.
 */
export type MacroFx = 'filterDrive' | 'lofi' | 'chorus' | 'mute';
export type MacroFxAmounts = Partial<Record<MacroFx, number>>;
export type MacroFxControl = 1 | 2 | 3;
export type MacroFxControls = {
  filterDrive: [number, number, number];
  lofi: [number, number, number];
  chorus: [number, number, number];
};
export type PunchInOpcode = 'PM' | 'LOF' | 'BC' | 'OFF';
/** Live-only bus effects; never written to a phrase. SDL (sync delay) dropped 2026-12-13: the MIXER delay covers it. */
export type LiveOnlyFxCode = 'subsonic' | 'djfxLooper' | 'tapeStop';
export type GestureMode = 'live-only' | 'recordable';

export const DEFAULT_MACRO_FX_CONTROLS: MacroFxControls = {
  // DJ FILTER: RES, GLIDE, TYPE (00 LP/HP).
  filterDrive: [0.25, 0, 0],
  lofi: [0.5, 0.5, 0.5],
  chorus: [0.5, 0.5, 0.5],
};

export function normalizeMacroAmount(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function mapMacroFxAmount(clientX: number, left: number, width: number): number {
  if (!Number.isFinite(clientX) || !Number.isFinite(left) || !Number.isFinite(width) || width <= 0) return 0;
  return normalizeMacroAmount(((clientX - left) / width) * 255);
}

export function latestMacroFxPointer<T extends { order: number }>(pointers: readonly T[]): T | undefined {
  return pointers.reduce<T | undefined>(
    (latest, pointer) => !latest || pointer.order > latest.order ? pointer : latest,
    undefined,
  );
}

/** Moves held punch-ins to another bus; RMX and a running TAPE STOP stay where they started. */
export function moveMacroFxPointers<T extends { bus: FxBus; effect: MacroFx | 'rmx' | 'tape' }>(
  pointers: Iterable<T>,
  target: FxBus,
): void {
  for (const pointer of pointers) {
    if (pointer.effect !== 'rmx' && pointer.effect !== 'tape') pointer.bus = target;
  }
}

export function createMacroFxFrameScheduler(
  requestFrame: (callback: () => void) => number,
  cancelFrame: (frame: number) => void,
  apply: (activeDuration: number) => void,
): { schedule: (activeDuration?: number) => void; cancel: () => void } {
  let frame: number | null = null;
  let generation = 0;
  let activeDuration = 0.01;
  return {
    schedule(nextDuration = 0.01) {
      activeDuration = nextDuration;
      if (frame !== null) return;
      const token = ++generation;
      frame = requestFrame(() => {
        if (token !== generation) return;
        frame = null;
        generation++;
        apply(activeDuration);
      });
    },
    cancel() {
      generation++;
      if (frame !== null) cancelFrame(frame);
      frame = null;
    },
  };
}

/** The DJ filter's resting position: 80 = off (M8 DJ filter). */
export const DJ_FILTER_OFF = 0x80;
/** DJ filter types, M8 order: 0 LP/HP, 1 LP/band-stop, 2 band-stop/HP. */
export type DjFilterType = 0 | 1 | 2;
export const DJ_FILTER_TYPE_LABELS: readonly string[] = ['LP/HP', 'LP/BS', 'BS/HP'];
const DJ_LOW_END_HZ = 50;
const DJ_HIGH_END_HZ = 8000;
const DJ_GLIDE_MAX_SECONDS = 1;

/** CTRL TYPE (0-1) to a DJ filter type; DJT 00 / 01 / 02 map to 0, 0.5 and 1. */
export function djFilterType(control: number): DjFilterType {
  const step = Math.round(controlValue(control) * 2);
  return step <= 0 ? 0 : step === 1 ? 1 : 2;
}

/**
 * Where a DJ filter position (00-FF) puts the filter, M8 style: 80 is off, below 80 the low side
 * (low-pass or band-stop) sweeps 20 kHz down to 50 Hz at 00, above 80 the high side sweeps 20 Hz up
 * to 8 kHz at FF.
 */
export function djFilterCutoff(position: number): { side: 'off' | 'low' | 'high'; hz: number } {
  const p = normalizeMacroAmount(position);
  if (p < DJ_FILTER_OFF) {
    const depth = (DJ_FILTER_OFF - p) / DJ_FILTER_OFF;
    return { side: 'low', hz: 20000 * (DJ_LOW_END_HZ / 20000) ** depth };
  }
  if (p > DJ_FILTER_OFF) {
    const depth = (p - DJ_FILTER_OFF) / (255 - DJ_FILTER_OFF);
    return { side: 'high', hz: 20 * (DJ_HIGH_END_HZ / 20) ** depth };
  }
  return { side: 'off', hz: 20000 };
}

/** CTRL GLIDE (0-1): how long the filter takes to reach a new position, 0 to 1 s. */
export function djFilterGlide(control: number): number {
  return controlValue(control) ** 2 * DJ_GLIDE_MAX_SECONDS;
}

/** Band-stop width from RES: low RES is a wide cut, high RES a narrower notch. */
export function djNotchQ(resonance: number): number {
  return 0.35 + controlValue(resonance) * 1.65;
}

/** Tape stop / back spin (2026-12-13): finger left of centre = tape stop, right = back spin. */
export function tapeGesture(intensity: number): { kind: 'stop'; seconds: number } | { kind: 'spin'; reverseRate: number } {
  const x = controlValue(intensity);
  if (x < 0.5) return { kind: 'stop', seconds: 2 - (x / 0.5) * 1.6 };
  return { kind: 'spin', reverseRate: 1.5 + ((x - 0.5) / 0.5) * 1.5 };
}

const TAPE_CURVE_POINTS = 96;
const SPIN_BRAKE_SECONDS = 0.08;
const SPIN_SECONDS = 0.6;
export const LIVE_DELAY_MAX_SECONDS = 3;

/**
 * The delay-time path that warps the bus: playback rate = 1 - (rise of the delay time per second).
 * Tape stop: the rate falls evenly from 1 to 0 over `seconds`. Back spin: a short brake, then the
 * audio runs backwards at `reverseRate`. Returns the curve and how long it runs.
 */
export function tapeDelayCurve(gesture: ReturnType<typeof tapeGesture>): { curve: Float32Array<ArrayBuffer>; seconds: number } {
  const curve = new Float32Array(new ArrayBuffer(TAPE_CURVE_POINTS * Float32Array.BYTES_PER_ELEMENT));
  if (gesture.kind === 'stop') {
    const total = gesture.seconds;
    for (let i = 0; i < curve.length; i++) {
      const t = (i / (curve.length - 1)) * total;
      curve[i] = (t * t) / (2 * total);
    }
    return { curve, seconds: total };
  }
  const slope = 1 + gesture.reverseRate;
  const total = SPIN_BRAKE_SECONDS + SPIN_SECONDS;
  const brakeEnd = (slope * SPIN_BRAKE_SECONDS) / 2;
  for (let i = 0; i < curve.length; i++) {
    const t = (i / (curve.length - 1)) * total;
    curve[i] = t <= SPIN_BRAKE_SECONDS
      ? (slope * t * t) / (2 * SPIN_BRAKE_SECONDS)
      : Math.min(LIVE_DELAY_MAX_SECONDS - 0.01, brakeEnd + slope * (t - SPIN_BRAKE_SECONDS));
  }
  return { curve, seconds: total };
}

export function macroFilterQ(resonance: number): number {
  return 0.7 + Math.max(0, Math.min(1, Number.isFinite(resonance) ? resonance : 0)) * 5.3;
}

export function macroLofiBits(bitsControl: number): 4 | 6 | 8 | 12 {
  const value = Math.max(0, Math.min(1, Number.isFinite(bitsControl) ? bitsControl : 0));
  return ([4, 6, 8, 12] as const)[Math.round(value * 3)];
}

function lofiCurve(bits: number): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(4096 * Float32Array.BYTES_PER_ELEMENT));
  const levels = 2 ** bits - 1;
  for (let i = 0; i < curve.length; i++) {
    const sample = (2 * i) / (curve.length - 1) - 1;
    curve[i] = Math.round(sample * levels) / levels;
  }
  return curve;
}

function controlValue(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

function rampParam(param: AudioParam, value: number, time: number, duration: number, exponential = false): void {
  holdAudioParam(param, time);
  if (exponential && value > 0) param.exponentialRampToValueAtTime(value, time + duration);
  else param.linearRampToValueAtTime(value, time + duration);
}

export interface RmxBusState {
  bus: RmxBus;
  mode: RmxMode;
  anchor: number;
}

export interface PunchInGestureContext {
  activeBus: FxBus;
  opcode: PunchInOpcode;
  value?: number;
  isRecordArmed: boolean;
  mode?: GestureMode;
}

export interface LiveFxBaselineSnapshot {
  liveLayerGain: number;
  delayTimeSec?: number;
  feedbackGain?: number;
  playbackRate?: number;
}

export function normalizeRmxBus(raw: unknown): RmxBus {
  if (raw === 'A' || raw === 'B' || raw === 'MST') return raw;
  return 'MST';
}

export function getBusTrackRange(bus: RmxBus): { firstTrack: number; lastTrack: number } | null {
  if (bus === 'A') return { firstTrack: 0, lastTrack: 3 };
  if (bus === 'B') return { firstTrack: 4, lastTrack: 7 };
  return null;
}

/**
 * Enforces the MST Live-Only Rule:
 * Punch-in FX never write to Phrase steps while MST is active or when tagged 'live-only'.
 */
export function resolveGestureMode(activeBus: FxBus, requestedMode?: GestureMode): GestureMode {
  if (activeBus === 'MST') return 'live-only';
  return requestedMode ?? 'recordable';
}

export function canRecordPunchInToStep(ctx: PunchInGestureContext): boolean {
  const effectiveMode = resolveGestureMode(ctx.activeBus, ctx.mode);
  return ctx.isRecordArmed && ctx.activeBus !== 'MST' && effectiveMode === 'recordable';
}

export function sanitizePunchInOpcode(raw: unknown): PunchInOpcode {
  if (raw === 'LF') return 'LOF';
  if (raw === 'PM' || raw === 'LOF' || raw === 'BC' || raw === 'OFF') return raw;
  return 'OFF';
}

export function isRmxTickMode(mode: RmxMode): mode is 'T4' | 'T3' | 'T2' | '5+3' {
  return typeof mode === 'string';
}

/** Steps looped by a mode: tick modes repeat the grabbed step only. */
export function rmxLoopLength(mode: RmxMode): RmxLength {
  return isRmxTickMode(mode) ? 1 : mode;
}

export interface RmxHits {
  /** Ticks (0-7) inside the step where a repeat fires. */
  readonly ticks: readonly number[];
  /** Ticks from each hit to the one after it (which may be in the next step). */
  readonly gaps: readonly number[];
}

// Built once; nothing is allocated while RMX plays.
const RMX_STEP_HITS: RmxHits = { ticks: [0], gaps: [RMX_TICKS_PER_STEP] };
const RMX_T4_HITS: RmxHits = { ticks: [0, 4], gaps: [4, 4] };
const RMX_T2_HITS: RmxHits = { ticks: [0, 2, 4, 6], gaps: [2, 2, 2, 2] };
const RMX_SHUFFLE_HITS: RmxHits = { ticks: [0, 5], gaps: [5, 3] };
const RMX_T3_HITS: readonly RmxHits[] = [
  { ticks: [0, 3, 6], gaps: [3, 3, 3] },
  { ticks: [1, 4, 7], gaps: [3, 3, 3] },
  { ticks: [2, 5], gaps: [3, 3] },
];

/**
 * Where the repeats fire in a step, counted from the step RMX grabbed. For T<n> a tick t fires when
 * (stepsSinceGrab x 8 + t) mod n = 0, so T3 flows across steps: 0 3 6 | 1 4 7 | 2 5 | 0 3 6 ...
 */
export function rmxHitTicks(mode: RmxMode, stepsSinceGrab: number): RmxHits {
  if (mode === 'T4') return RMX_T4_HITS;
  if (mode === 'T2') return RMX_T2_HITS;
  if (mode === '5+3') return RMX_SHUFFLE_HITS;
  if (mode === 'T3') {
    const whole = Number.isFinite(stepsSinceGrab) ? Math.trunc(stepsSinceGrab) : 0;
    return RMX_T3_HITS[((whole % 3) + 3) % 3];
  }
  return RMX_STEP_HITS;
}

/** Fade on the repeat being cut by the next one: half the gap to the hit after, 6-40 ms. */
export function rmxTailSeconds(gapTicks: number, tickSeconds: number): number {
  const half = (Math.max(0, gapTicks) * Math.max(0, tickSeconds)) / 2;
  if (!Number.isFinite(half)) return RMX_TAIL_MIN_SECONDS;
  return Math.min(RMX_TAIL_MAX_SECONDS, Math.max(RMX_TAIL_MIN_SECONDS, half));
}

export function rmxStepIndex(
  stepIndex: number,
  anchorStep: number,
  totalPhraseSteps: number,
  length: RmxLength,
): number {
  const offset = (((stepIndex - anchorStep) % length) + length) % length;
  return (((anchorStep + offset) % totalPhraseSteps) + totalPhraseSteps) % totalPhraseSteps;
}

export class MacroFxBus {
  public readonly input: GainNode;
  public readonly filterLow: BiquadFilterNode;
  public readonly filterHigh: BiquadFilterNode;
  public readonly filterSum: GainNode;
  public readonly filterDryGain: GainNode;
  public readonly filterWetGain: GainNode;
  public readonly filterLowGain: GainNode;
  public readonly filterHighGain: GainNode;
  public readonly lofiShapers: [WaveShaperNode, WaveShaperNode, WaveShaperNode, WaveShaperNode];
  public readonly lofiDryGain: GainNode;
  public readonly lofiWetGains: [GainNode, GainNode];
  public readonly lofiWetBranches: [GainNode, GainNode, GainNode, GainNode];
  public readonly lofiTone: BiquadFilterNode;
  public readonly lofiSum: GainNode;
  public readonly chorusDelays: [DelayNode, DelayNode];
  public readonly chorusOscillators: [OscillatorNode, OscillatorNode];
  public readonly chorusDepthGains: [GainNode, GainNode];
  public readonly chorusPanners: [StereoPannerNode, StereoPannerNode];
  public readonly chorusDryGain: GainNode;
  public readonly chorusWetGains: [GainNode, GainNode];
  public readonly chorusSum: GainNode;
  public readonly liveLayerGain: GainNode;
  public readonly liveSum: GainNode;
  public readonly muteGain: GainNode;
  private readonly liveDelay: DelayNode;
  private readonly liveDelayFeedback: GainNode;
  private readonly liveDelayWet: GainNode;
  private readonly subsonicFilter: BiquadFilterNode;
  private readonly subsonicWet: GainNode;
  private controls: MacroFxControls = {
    filterDrive: [...DEFAULT_MACRO_FX_CONTROLS.filterDrive],
    lofi: [...DEFAULT_MACRO_FX_CONTROLS.lofi],
    chorus: [...DEFAULT_MACRO_FX_CONTROLS.chorus],
  };
  private readonly lofiCurves: Record<4 | 6 | 8 | 12, Float32Array<ArrayBuffer>>;
  private amounts: MacroFxAmounts = {};
  private activeLofiShaper = 0;
  private activeLiveFx: LiveOnlyFxCode | null = null;
  /** Where the DJ filter rests when its punch-in is not held (MST: the MIXER CUT or a DJC command). */
  private restCut = DJ_FILTER_OFF;
  private baselineSnapshot: LiveFxBaselineSnapshot | null = null;

  constructor(private readonly context: AudioContext, output: AudioNode) {
    this.input = context.createGain();
    this.filterDryGain = context.createGain();
    this.filterWetGain = context.createGain();
    this.filterLowGain = context.createGain();
    this.filterHighGain = context.createGain();
    this.filterLow = context.createBiquadFilter();
    this.filterLow.type = 'lowpass';
    this.filterLow.frequency.value = 20000;
    this.filterLow.Q.value = 0.7;
    this.filterHigh = context.createBiquadFilter();
    this.filterHigh.type = 'highpass';
    this.filterHigh.frequency.value = 20;
    this.filterHigh.Q.value = 0.7;
    this.filterSum = context.createGain();

    this.lofiShapers = [
      context.createWaveShaper(),
      context.createWaveShaper(),
      context.createWaveShaper(),
      context.createWaveShaper(),
    ];
    this.lofiCurves = { 4: lofiCurve(4), 6: lofiCurve(6), 8: lofiCurve(8), 12: lofiCurve(12) };
    const lofiBits = [4, 6, 8, 12] as const;
    this.lofiShapers.forEach((shaper, index) => {
      shaper.curve = this.lofiCurves[lofiBits[index]];
      shaper.oversample = 'none';
    });
    this.lofiDryGain = context.createGain();
    this.lofiWetBranches = [context.createGain(), context.createGain(), context.createGain(), context.createGain()];
    this.lofiWetGains = [this.lofiWetBranches[0], this.lofiWetBranches[1]];
    this.lofiTone = context.createBiquadFilter();
    this.lofiTone.type = 'lowpass';
    this.lofiTone.frequency.value = 20000;

    this.chorusDelays = [context.createDelay(0.05), context.createDelay(0.05)];
    this.chorusOscillators = [context.createOscillator(), context.createOscillator()];
    this.chorusDepthGains = [context.createGain(), context.createGain()];
    this.chorusPanners = [context.createStereoPanner(), context.createStereoPanner()];
    this.chorusDryGain = context.createGain();
    this.chorusWetGains = [context.createGain(), context.createGain()];
    this.chorusDelays.forEach((delay, index) => {
      delay.delayTime.value = 0.015;
      this.chorusOscillators[index].frequency.value = index === 0 ? 0.8 : 0.856;
      this.chorusDepthGains[index].gain.value = 0;
      this.chorusOscillators[index].connect(this.chorusDepthGains[index]).connect(delay.delayTime);
      this.chorusPanners[index].pan.value = index === 0 ? -0.5 : 0.5;
      this.chorusOscillators[index].start();
    });

    // Live-only deck/MST bus nodes with hard feedback/safety ceilings
    // Also the tape stop / back spin path, so it holds up to 3 s.
    this.liveDelay = context.createDelay(LIVE_DELAY_MAX_SECONDS);
    this.liveDelay.delayTime.value = 0.25;
    this.liveDelayFeedback = context.createGain();
    this.liveDelayFeedback.gain.value = 0;
    this.liveDelayWet = context.createGain();
    this.liveDelayWet.gain.value = 0;
    this.liveDelay.connect(this.liveDelayFeedback).connect(this.liveDelay);

    this.subsonicFilter = context.createBiquadFilter();
    this.subsonicFilter.type = 'lowpass';
    this.subsonicFilter.frequency.value = 90;
    this.subsonicWet = context.createGain();
    this.subsonicWet.gain.value = 0;

    this.liveLayerGain = context.createGain();
    this.liveLayerGain.gain.value = 1;
    this.liveSum = context.createGain();
    this.muteGain = context.createGain();
    this.muteGain.gain.value = 1;

    this.filterDryGain.gain.value = 1;
    this.filterWetGain.gain.value = 0;
    this.filterLowGain.gain.value = 1;
    this.filterHighGain.gain.value = 0;
    this.lofiDryGain.gain.value = 1;
    this.lofiWetBranches.forEach((gain) => { gain.gain.value = 0; });
    this.lofiTone.frequency.value = 20000;
    this.chorusDryGain.gain.value = 1;
    this.chorusWetGains[0].gain.value = 0;
    this.chorusWetGains[1].gain.value = 0;

    this.input.connect(this.filterDryGain).connect(this.filterSum);
    this.input.connect(this.filterLow).connect(this.filterLowGain).connect(this.filterWetGain).connect(this.filterSum);
    this.input.connect(this.filterHigh).connect(this.filterHighGain).connect(this.filterWetGain);
    this.filterSum.connect(this.lofiDryGain);
    this.lofiShapers.forEach((shaper) => this.filterSum.connect(shaper));
    this.lofiShapers.forEach((shaper, index) => shaper.connect(this.lofiWetBranches[index]).connect(this.lofiTone));

    this.lofiSum = context.createGain();
    this.lofiDryGain.connect(this.lofiSum);
    this.lofiTone.connect(this.lofiSum);
    this.lofiSum.connect(this.chorusDryGain);
    this.chorusDelays.forEach((delay, index) => {
      this.lofiSum.connect(delay);
      delay.connect(this.chorusPanners[index]).connect(this.chorusWetGains[index]);
    });

    this.chorusSum = context.createGain();
    this.chorusDryGain.connect(this.chorusSum);
    this.chorusWetGains.forEach((gain) => gain.connect(this.chorusSum));
    this.chorusSum.connect(this.liveLayerGain).connect(this.liveSum);
    // The live delay takes the processed bus, so a tape stop carries any punch-ins held with it.
    this.chorusSum.connect(this.liveDelay).connect(this.liveDelayWet).connect(this.liveSum);
    this.input.connect(this.subsonicFilter).connect(this.subsonicWet).connect(this.liveSum);
    this.liveSum.connect(this.muteGain).connect(output);
  }

  public setEffects(
    amounts: MacroFxAmounts,
    activeDuration = 0.01,
    releaseDuration = 0.05,
    time = this.context.currentTime,
  ): void {
    const previous = this.amounts;
    const next: MacroFxAmounts = {};
    for (const effect of ['filterDrive', 'lofi', 'chorus', 'mute'] as const) {
      const amount = amounts[effect];
      if (typeof amount === 'number' && Number.isFinite(amount)) next[effect] = normalizeMacroAmount(amount);
      if (previous[effect] !== next[effect]) {
        this.applyEffect(effect, next[effect], next[effect] === undefined ? releaseDuration : activeDuration, time);
      }
    }
    this.amounts = next;
  }

  public setControl(effect: Exclude<MacroFx, 'mute'>, control: MacroFxControl, value: number, time = this.context.currentTime): void {
    const normalized = controlValue(value);
    if (this.controls[effect][control - 1] === normalized) return;
    this.controls[effect][control - 1] = normalized;
    if (effect === 'lofi' && control === 2) return;
    const engaged = this.amounts[effect] !== undefined || (effect === 'filterDrive' && this.restCut !== DJ_FILTER_OFF);
    if (engaged) this.applyEffect(effect, this.amounts[effect], 0.01, time);
  }

  /** Moves the DJ filter's resting position (00-FF, 80 = off); a held punch-in keeps priority. */
  public setFilterRest(position: number, time = this.context.currentTime): void {
    const next = normalizeMacroAmount(position);
    if (next === this.restCut) return;
    this.restCut = next;
    if (this.amounts.filterDrive === undefined) this.applyEffect('filterDrive', undefined, 0.01, time);
  }

  public getFilterRest(): number {
    return this.restCut;
  }

  public getControls(): MacroFxControls {
    return {
      filterDrive: [...this.controls.filterDrive],
      lofi: [...this.controls.lofi],
      chorus: [...this.controls.chorus],
    };
  }

  private applyEffect(effect: MacroFx, amount: number | undefined, duration: number, time: number): void {
    const active = amount !== undefined;
    const normalized = active ? amount / 255 : 0;
    if (effect === 'filterDrive') {
      // DJ FILTER: a held punch-in sets the position; otherwise it sits at its rest (80 = off).
      const { side, hz } = djFilterCutoff(amount ?? this.restCut);
      const type = djFilterType(this.controls.filterDrive[2]);
      const resonance = this.controls.filterDrive[0];
      const ramp = Math.max(duration, djFilterGlide(this.controls.filterDrive[1]));
      this.filterLow.type = type === 2 ? 'notch' : 'lowpass';
      this.filterHigh.type = type === 1 ? 'notch' : 'highpass';
      rampParam(this.filterLow.frequency, side === 'low' ? hz : 20000, time, ramp, true);
      rampParam(this.filterHigh.frequency, side === 'high' ? hz : 20, time, ramp, true);
      rampParam(this.filterLow.Q, type === 2 ? djNotchQ(resonance) : macroFilterQ(resonance), time, ramp);
      rampParam(this.filterHigh.Q, type === 1 ? djNotchQ(resonance) : macroFilterQ(resonance), time, ramp);
      rampParam(this.filterLowGain.gain, side === 'low' ? 1 : 0, time, ramp);
      rampParam(this.filterHighGain.gain, side === 'high' ? 1 : 0, time, ramp);
      rampParam(this.filterDryGain.gain, side === 'off' ? 1 : 0, time, ramp);
      rampParam(this.filterWetGain.gain, side === 'off' ? 0 : 1, time, ramp);
      return;
    }

    if (effect === 'lofi') {
      const bits = macroLofiBits(this.controls.lofi[0]);
      rampParam(this.lofiDryGain.gain, 1 - normalized, time, duration);
      const selectedBits = [4, 6, 8, 12].indexOf(bits);
      this.activeLofiShaper = selectedBits;
      this.lofiWetBranches.forEach((gain, index) => {
        rampParam(gain.gain, active && index === selectedBits ? normalized : 0, time, duration);
      });
      const tone = active ? 20000 * 0.01 ** this.controls.lofi[2] : 20000;
      rampParam(this.lofiTone.frequency, tone, time, duration, true);
      return;
    }

    if (effect === 'chorus') {
      const wet = active ? normalized * this.controls.chorus[1] : 0;
      const depth = active ? normalized * (0.001 + this.controls.chorus[2] * 0.005) : 0;
      const rate = 0.1 + this.controls.chorus[0] * 4.9;
      rampParam(this.chorusDryGain.gain, 1 - wet, time, duration);
      rampParam(this.chorusWetGains[0].gain, wet * 0.5, time, duration);
      rampParam(this.chorusWetGains[1].gain, wet * 0.5, time, duration);
      rampParam(this.chorusDepthGains[0].gain, depth, time, duration);
      rampParam(this.chorusDepthGains[1].gain, -depth, time, duration);
      rampParam(this.chorusOscillators[0].frequency, rate, time, duration);
      rampParam(this.chorusOscillators[1].frequency, rate * 1.07, time, duration);
      const width = this.controls.chorus[2];
      rampParam(this.chorusPanners[0].pan, -width, time, duration);
      rampParam(this.chorusPanners[1].pan, width, time, duration);
      return;
    }

    rampParam(this.muteGain.gain, active && amount > 0 ? 0 : 1, time, duration);
  }

  /**
   * Layers a live-only FX gesture over active bus state without mutating grid steps.
   */
  public engageLiveFx(
    fx: LiveOnlyFxCode,
    intensity: number = 0.5,
    time: number = this.context.currentTime,
  ): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(intensity) ? intensity : 0.5));
    if (!this.baselineSnapshot) {
      this.baselineSnapshot = {
        liveLayerGain: this.liveLayerGain.gain.value,
        delayTimeSec: this.liveDelay.delayTime.value,
        feedbackGain: this.liveDelayFeedback.gain.value,
      };
    }

    this.activeLiveFx = fx;
    holdAudioParam(this.liveDelay.delayTime, time);
    holdAudioParam(this.liveDelayFeedback.gain, time);
    holdAudioParam(this.liveDelayWet.gain, time);
    holdAudioParam(this.subsonicFilter.frequency, time);
    holdAudioParam(this.subsonicWet.gain, time);
    holdAudioParam(this.liveLayerGain.gain, time);

    if (fx === 'subsonic') {
      this.subsonicFilter.frequency.setTargetAtTime(55 + clamped * 55, time, 0.008);
      this.subsonicWet.gain.setTargetAtTime(0.25 + clamped * 0.5, time, 0.008);
      return;
    }

    if (fx === 'djfxLooper') {
      this.liveDelay.delayTime.setValueAtTime(Math.max(0.03, 0.25 - clamped * 0.18), time);
      this.liveDelayFeedback.gain.setTargetAtTime(Math.min(0.72, 0.55 + clamped * 0.17), time, 0.004);
      this.liveDelayWet.gain.setTargetAtTime(0.55 + clamped * 0.35, time, 0.004);
      this.liveLayerGain.gain.setTargetAtTime(Math.max(0.2, 1 - clamped * 0.6), time, 0.004);
      return;
    }

    if (fx === 'tapeStop') {
      // The bus plays through the live delay while its delay time rises: rising slower than 1 s/s
      // slows the tape down, faster than 1 s/s plays it backwards (back spin). It ends in silence
      // until the punch-in is released.
      const { curve, seconds } = tapeDelayCurve(tapeGesture(clamped));
      this.liveDelayFeedback.gain.setValueAtTime(0, time);
      this.liveDelay.delayTime.cancelScheduledValues(time);
      this.liveDelay.delayTime.setValueCurveAtTime(curve, time, seconds);
      this.liveDelayWet.gain.setTargetAtTime(1, time, 0.002);
      this.liveDelayWet.gain.setValueAtTime(1, time + seconds * 0.8);
      this.liveDelayWet.gain.linearRampToValueAtTime(0, time + seconds);
      this.liveLayerGain.gain.setTargetAtTime(0, time, 0.002);
    }
  }

  /**
   * Cleanly releases the live-only FX layer and restores the captured bus baseline
   * without shifting sequencer clock timing.
   */
  public releaseLiveFx(time: number = this.context.currentTime): void {
    const snap = this.baselineSnapshot;
    const wasTape = this.activeLiveFx === 'tapeStop';
    this.activeLiveFx = null;
    this.baselineSnapshot = null;

    for (const param of [
      this.liveLayerGain.gain,
      this.liveDelay.delayTime,
      this.liveDelayFeedback.gain,
      this.liveDelayWet.gain,
      this.subsonicWet.gain,
    ]) {
      holdAudioParam(param, time);
    }

    this.liveDelayFeedback.gain.setTargetAtTime(0, time, 0.006);
    this.liveDelayWet.gain.setTargetAtTime(0, time, 0.006);
    this.subsonicWet.gain.setTargetAtTime(0, time, 0.006);

    if (snap) {
      this.liveLayerGain.gain.setTargetAtTime(snap.liveLayerGain, time, 0.008);
      if (typeof snap.delayTimeSec === 'number') {
        // After a tape stop the delay time jumps back only once the tape layer is silent (no zip).
        if (wasTape) this.liveDelay.delayTime.setValueAtTime(snap.delayTimeSec, time + 0.05);
        else this.liveDelay.delayTime.setTargetAtTime(snap.delayTimeSec, time, 0.008);
      }
    } else {
      this.liveLayerGain.gain.setTargetAtTime(1, time, 0.008);
    }
  }

  public getActiveLiveFx(): LiveOnlyFxCode | null {
    return this.activeLiveFx;
  }
}