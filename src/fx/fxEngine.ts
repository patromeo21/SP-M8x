/**
 * SP-M8x Hybrid Music Production Suite
 * fx/fxEngine.ts — Master bus ('A' | 'B' | 'MST'), MST live-only recording guard,
 * and clean live-only FX release restoration
 */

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
export const RMX_TICKS_PER_STEP = 8;
/** Tail on the repeat being cut: half the gap to the next hit, kept within 6-40 ms. */
export const RMX_TAIL_MIN_SECONDS = 0.006;
export const RMX_TAIL_MAX_SECONDS = 0.04;
export type MacroFx = 'filterDrive' | 'lofi' | 'chorus' | 'mute';
export type MacroFxAmounts = Partial<Record<MacroFx, number>>;
export type MacroFxControl = 1 | 2 | 3;
export type MacroFxControls = {
  filterDrive: [number, number, number];
  lofi: [number, number, number];
  chorus: [number, number, number];
};
export type PunchInOpcode = 'PM' | 'LOF' | 'BC' | 'OFF';
export type LiveOnlyFxCode = 'syncDelay' | 'subsonic' | 'djfxLooper' | 'tapeStop';
export type GestureMode = 'live-only' | 'recordable';

export const DEFAULT_MACRO_FX_CONTROLS: MacroFxControls = {
  filterDrive: [0.25, 0.5, 0],
  lofi: [0.5, 0.5, 0.5],
  chorus: [0.5, 0.5, 0.5],
};

const DRIVE_K_MIN = 0.5;
const DRIVE_K_MAX = 24;
const DRIVE_TRIM_POINTS = 64;
const DRIVE_REFERENCE_PEAK = 10 ** (-12 / 20);
const DRIVE_REFERENCE_SAMPLES = 4096;

function referenceSineRms(k: number): number {
  let sum = 0;
  for (let i = 0; i < DRIVE_REFERENCE_SAMPLES; i++) {
    const sample = DRIVE_REFERENCE_PEAK * Math.sin((2 * Math.PI * i) / DRIVE_REFERENCE_SAMPLES);
    const shaped = Math.tanh(k * sample);
    sum += shaped * shaped;
  }
  return Math.sqrt(sum / DRIVE_REFERENCE_SAMPLES);
}

const driveTrimTable = Array.from({ length: DRIVE_TRIM_POINTS }, (_, index) => {
  const k = DRIVE_K_MIN * (DRIVE_K_MAX / DRIVE_K_MIN) ** (index / (DRIVE_TRIM_POINTS - 1));
  return DRIVE_REFERENCE_PEAK / Math.SQRT2 / referenceSineRms(k);
});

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

export function moveMacroFxPointers<T extends { bus: FxBus; effect: MacroFx | 'rmx' }>(
  pointers: Iterable<T>,
  target: FxBus,
): void {
  for (const pointer of pointers) {
    if (pointer.effect !== 'rmx') pointer.bus = target;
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

export function macroFilterCutoff(amount: number, mode: number): number {
  const a = normalizeMacroAmount(amount) / 255;
  const clampedMode = controlValue(mode);
  const lowpass = 20000 * 0.01 ** a;
  const highpass = 20 * 100 ** a;
  return lowpass * (1 - clampedMode) + highpass * clampedMode;
}

export function macroFilterQ(resonance: number): number {
  return 0.7 + Math.max(0, Math.min(1, Number.isFinite(resonance) ? resonance : 0)) * 5.3;
}

export function macroDriveK(amount: number, character: number): number {
  const a = normalizeMacroAmount(amount) / 255;
  const normalizedCharacter = Math.max(0, Math.min(1, Number.isFinite(character) ? character : 0));
  const maximum = 6 + 18 * normalizedCharacter;
  return DRIVE_K_MIN + a * (maximum - DRIVE_K_MIN);
}

export function macroDriveTrim(k: number): number {
  const safeK = Math.max(DRIVE_K_MIN, Math.min(DRIVE_K_MAX, Number.isFinite(k) ? k : DRIVE_K_MIN));
  const position = Math.log(safeK / DRIVE_K_MIN) /
    Math.log(DRIVE_K_MAX / DRIVE_K_MIN) * (DRIVE_TRIM_POINTS - 1);
  const lower = Math.min(DRIVE_TRIM_POINTS - 2, Math.floor(position));
  const fraction = Math.max(0, Math.min(1, position - lower));
  return driveTrimTable[lower] + (driveTrimTable[lower + 1] - driveTrimTable[lower]) * fraction;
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
  public readonly driveShaper: WaveShaperNode;
  public readonly drivePreGain: GainNode;
  public readonly driveDryGain: GainNode;
  public readonly driveWetGain: GainNode;
  public readonly driveSum: GainNode;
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

    this.driveShaper = context.createWaveShaper();
    const driveCurve = new Float32Array(4096);
    for (let i = 0; i < driveCurve.length; i++) {
      const sample = (2 * i) / (driveCurve.length - 1) - 1;
      driveCurve[i] = Math.tanh(24 * sample);
    }
    this.driveShaper.curve = driveCurve;
    this.driveShaper.oversample = '2x';
    this.drivePreGain = context.createGain();
    this.driveDryGain = context.createGain();
    this.driveWetGain = context.createGain();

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
    this.liveDelay = context.createDelay(1.0);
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
    this.driveDryGain.gain.value = 1;
    this.drivePreGain.gain.value = DRIVE_K_MIN / 24;
    this.driveWetGain.gain.value = 0;
    this.lofiDryGain.gain.value = 1;
    this.lofiWetBranches.forEach((gain) => { gain.gain.value = 0; });
    this.lofiTone.frequency.value = 20000;
    this.chorusDryGain.gain.value = 1;
    this.chorusWetGains[0].gain.value = 0;
    this.chorusWetGains[1].gain.value = 0;

    this.input.connect(this.filterDryGain).connect(this.filterSum);
    this.input.connect(this.filterLow).connect(this.filterLowGain).connect(this.filterWetGain).connect(this.filterSum);
    this.input.connect(this.filterHigh).connect(this.filterHighGain).connect(this.filterWetGain);
    this.filterSum.connect(this.driveDryGain);
    this.filterSum.connect(this.drivePreGain);
    this.drivePreGain.connect(this.driveShaper).connect(this.driveWetGain);

    this.driveSum = context.createGain();
    this.driveDryGain.connect(this.driveSum);
    this.driveWetGain.connect(this.driveSum);
    this.driveSum.connect(this.lofiDryGain);
    this.lofiShapers.forEach((shaper) => this.driveSum.connect(shaper));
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
    this.input.connect(this.liveDelay).connect(this.liveDelayWet).connect(this.liveSum);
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
    if (this.amounts[effect] !== undefined) this.applyEffect(effect, this.amounts[effect], 0.01, time);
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
      const cutoff = active ? normalizeMacroAmount(amount) / 255 : 0;
      const lowpassCutoff = 20000 * 0.01 ** cutoff;
      const highpassCutoff = 20 * 100 ** cutoff;
      const filterMode = this.controls.filterDrive[2];
      rampParam(this.filterLow.frequency, lowpassCutoff, time, duration, true);
      rampParam(this.filterHigh.frequency, highpassCutoff, time, duration, true);
      const q = macroFilterQ(this.controls.filterDrive[0]);
      rampParam(this.filterLow.Q, q, time, duration);
      rampParam(this.filterHigh.Q, q, time, duration);
      rampParam(this.filterLowGain.gain, active ? 1 - filterMode : 1, time, duration);
      rampParam(this.filterHighGain.gain, active ? filterMode : 0, time, duration);
      rampParam(this.filterDryGain.gain, active ? 0 : 1, time, duration);
      rampParam(this.filterWetGain.gain, active ? 1 : 0, time, duration);

      const k = active ? macroDriveK(amount, this.controls.filterDrive[1]) : DRIVE_K_MIN;
      rampParam(this.drivePreGain.gain, k / 24, time, duration);
      rampParam(this.driveDryGain.gain, 1 - normalized, time, duration);
      rampParam(this.driveWetGain.gain, macroDriveTrim(k) * normalized, time, duration);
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

    if (fx === 'syncDelay') {
      const delaySec = Math.max(0.0625, Math.min(0.75, 0.125 + clamped * 0.375));
      const fb = Math.max(0, Math.min(0.72, 0.25 + clamped * 0.42));
      this.liveDelay.delayTime.setValueAtTime(delaySec, time);
      this.liveDelayFeedback.gain.setTargetAtTime(fb, time, 0.006);
      this.liveDelayWet.gain.setTargetAtTime(0.3 + clamped * 0.45, time, 0.006);
      return;
    }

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
      this.liveLayerGain.gain.setTargetAtTime(Math.max(0.02, 1 - clamped * 0.92), time, 0.015);
    }
  }

  /**
   * Cleanly releases the live-only FX layer and restores the captured bus baseline
   * without shifting sequencer clock timing.
   */
  public releaseLiveFx(time: number = this.context.currentTime): void {
    const snap = this.baselineSnapshot;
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
        this.liveDelay.delayTime.setTargetAtTime(snap.delayTimeSec, time, 0.008);
      }
    } else {
      this.liveLayerGain.gain.setTargetAtTime(1, time, 0.008);
    }
  }

  public getActiveLiveFx(): LiveOnlyFxCode | null {
    return this.activeLiveFx;
  }
}