/**
 * SP-M8x Hybrid Music Production Suite
 * audioEngine.ts — Single Web Audio API authority, polyphonic voice manager, and scheduled playback
 */

import { TrackMeters, type TrackMeter } from './trackMeters';
import { MasterMeters, type MasterMeter } from './masterMeters';
import {
  duckEnd, duckValueAt, fillReleaseCurve, freshSidechain, isSidechainSource, isSidechainTarget, normalizeSidechain,
  sidechainAmount, sidechainTiming, type DuckTrigger, type SidechainSettings, type SidechainTiming,
} from '../fx/sidechain';
import { DEFAULT_SEND_DELAY, SendDelay, normalizeSendDelay, sendLevelGain, type MixerFxChange, type SendDelaySettings, type SendFxChange } from '../fx/sendDelay';
import { audioCache } from './audioCache';
import { sanitizeNormalizeGain } from './normalize';
import {
  MAX_LFO_WINDOW_SECONDS,
  applyModRowCommands,
  buildModCurves,
  modCommandsToSlots,
  buildModReleaseCurves,
  resonanceToQ,
  type AnyResolvedModulator,
  type ModRowCommand,
} from './modulation';
import { createVoiceColour, type VoiceColour } from './voiceColour';
import { holdAudioParam, VoiceFxPool, type VoiceFxCommand, type VoiceFxSlot } from '../fx/VoiceFxPool';
import {
  DEFAULT_MACRO_FX_CONTROLS,
  MacroFxBus,
  type FxBus,
  type MacroFx,
  type MacroFxAmounts,
  type MacroFxControl,
  type MacroFxControls,
} from '../fx/fxEngine';
import { compressorMakeupDb, makeSafetyClampCurve, makeTapePeakCurve } from '../fx/dspMath';
import { createDefaultAHDSRParams, normalizeAHDSR, pinEnvelopeLevel, scheduleAHDSR, validateAHDSR, type AHDSRParams } from './ahdsr';
import type { PlyMode } from '../types';
import type { PunchInSlotFxCode } from '../project/projectController';
import { emptyPerformanceMutes, isHeard, type PerformanceMutes } from './performanceMutes';

declare global {
  interface Window {
    webkitAudioContext?: typeof AudioContext;
  }
}

export interface PunchInCommand {
  code: PunchInSlotFxCode;
  value?: number;
}

export interface ActiveVoice {
  source: AudioBufferSourceNode;
  gainNode: GainNode;
  panner?: StereoPannerNode;
  padId: string;
  startTime: number;
  offset: number;
  end: number;
  loop: boolean;
  playbackRate: number;
  rateChanges?: { time: number; rate: number; linear?: boolean }[];
  gainChanges?: { time: number; gain: number }[];
  stopTime?: number;
  slot: VoiceFxSlot;
  generationId: number;
  trackIndex: number;
  gated: boolean;
  chokeGroup: number | null;
  envelope?: AHDSRParams;
  /** Mod envelope releases waiting for let-go or OFF (Stage 4.4e-5). */
  modRelease?: { param: AudioParam; values: Float32Array; duration: number; notBefore: number }[];
  /** Where the note started, for FX-only steps and note-only bends to move it from (Stage 4.7). */
  live?: LiveVoiceBase;
  playbackPosition?: {
    originalBuffer: AudioBuffer;
    direction: 1 | -1;
    start: number;
    end: number;
    loopStart: number;
    introDuration: number;
    loopDuration: number;
  };
}

/** Sound command offsets: VOL, PIT, FIN, PAN, LPF, HPF, RES (Stage 4.4e-4). */
export interface SoundOffsets {
  semitones?: number; cents?: number; volume?: number; pan?: number;
  lowpassOctaves?: number; highpassOctaves?: number; resonance?: number;
}

/** A note's starting point, kept so later steps can move it while it rings (Stage 4.7). */
export interface LiveVoiceBase {
  /** Total pitch in semitones (note + pad tuning + fine). */
  semitones: number;
  volume: number;
  pan: number;
  lowpassHz: number;
  highpassHz: number;
  resonance: number;
  /** The pitch the voice was last moved to, for the next glide to start from. */
  currentSemitones: number;
}

/**
 * A change to a ringing note from a later step (Stage 4.7). Sound offsets replace the ones the
 * note started with and last until the next note; pitch moves glide over `glide` seconds (0 = jump).
 */
export interface LiveVoiceChange {
  sound?: SoundOffsets;
  /** Move to this total pitch (note-only bends). */
  pitchTo?: { semitones: number; glide: number };
  /** Bend by this many semitones from where it is (BND). */
  bendBy?: { semitones: number; glide: number };
  /** Echo throw on the ringing note (ECH). */
  echo?: VoiceFxCommand;
}

export interface VoiceModulation {
  offset: number;
  semitoneOffset?: number;
  volume?: number;
  fx?: VoiceFxCommand;
  fx2?: VoiceFxCommand;
  punchIn?: PunchInCommand;
  /** Release the note this many seconds after `offset` (table OFF, Stage 4.4e-3). */
  noteOffAfter?: number;
  /** Cut the note this many seconds after `offset` (table KIL, Stage 4.4e-3). */
  killAfter?: number;
  /** Sound commands from a table row, added to the voice's base (Stage 4.4e-4). They last until changed. */
  sound?: SoundOffsets;
  /** Table RET (Stage 4.4e-4): re-hit every `every` s within `within` s; ramp 1-7 quieter, 9-15 louder. */
  retrigger?: { every: number; ramp: number; within: number; count?: number };
  /** Table EA/LA/ET/LT rows (Stage 4.4e-5): folded into the mod curves before the note starts. */
  mod?: ModRowCommand[];
  /** Table VDE / XDF / XDT / XDL / XDR rows (Stage 5 T3b): the shared delay at that row. */
  sendFx?: SendFxChange;
  /** Table DJC / DJR / DJT / VT1-VT8 rows (2026-12-13): the MIXER at that row. */
  mixerFx?: MixerFxChange;
}

const normalizePadKey = (padId: string | number): string => String(padId);
const clamp = (value: number, min: number, max: number): number =>
  Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : min;

/** Modulation curves start one sample-ish after the note start (Stage 4.3). */
const MOD_CURVE_START_OFFSET = 0.0001;

const MASTER_GLUE_THRESHOLD_DB = -12;
const MASTER_GLUE_RATIO = 4;
/** Cancels the compressor's automatic makeup gain, so the glue adds no level. */
export const MASTER_GLUE_MAKEUP_TRIM = 10 ** (-compressorMakeupDb(MASTER_GLUE_THRESHOLD_DB, MASTER_GLUE_RATIO) / 20);
/** Input level into the master character stage (Stage 3.6). */
const MASTER_CHARACTER_INPUT_TRIM = 0.8;

class AudioEngine {
  private ctx: AudioContext | null = null;
  /** Fixed input trim into the character stage; buses and metronome feed this. */
  private masterInput: GainNode | null = null;
  /** Master volume, after the character stage so volume never changes the colour (Stage 3.6). */
  private masterGain: GainNode | null = null;
  private tubeWarmthGain: GainNode | null = null;
  private tubeWarmthPercent = 0;
  private metronomeOscillator: OscillatorNode | null = null;
  private metronomeGain: GainNode | null = null;
  private masterOutput: AudioNode | null = null;
  private outputMeters: [AnalyserNode, AnalyserNode] | null = null;
  private meterSamples = new Float32Array(2048);
  private masterVolume = 0.8;
  private padNormalization = new Map<string, number>();
  private activeVoices = new Map<string, ActiveVoice>();
  private reversedBuffers = new WeakMap<AudioBuffer, AudioBuffer>();
  private reverseLoopBufferCache = new Map<string, { buffer: AudioBuffer; bytes: number }>();
  private reverseLoopBufferBytes = 0;
  private reverseLoopBufferIds = new WeakMap<AudioBuffer, number>();
  private nextReverseLoopBufferId = 1;
  private readonly maxReverseLoopBufferBytes = 32 * 1024 * 1024;
  private voiceListeners = new Set<() => void>();
  private overloadListeners = new Set<(message: string) => void>();
  private fxPool: VoiceFxPool | null = null;
  private macroBuses: Record<FxBus, MacroFxBus> | null = null;
  /** Stage 5 T3: the shared delay send and each pad's DEL send (0-255). */
  private sendDelay: SendDelay | null = null;
  private sendDelaySettings: SendDelaySettings = { ...DEFAULT_SEND_DELAY };
  /** T3b: the delay as phrase/table commands have left it; back to the MIXER values on STOP. */
  private liveSendDelay: SendDelaySettings = { ...DEFAULT_SEND_DELAY };
  private sendDelayBpm = 120;
  private readonly padDelaySends = new Map<string, number>();
  /** Stage 5 T5: sidechain bus 1 (settings, recent and upcoming hits, a reused release curve). */
  private sidechain: SidechainSettings = freshSidechain();
  private sidechainBpm = 120;
  private duckTriggers: (DuckTrigger & { track: number; voiceId: string | null })[] = [];
  private readonly duckCurve = new Float32Array(32);
  private macroFxControls: MacroFxControls = {
    filterDrive: [...DEFAULT_MACRO_FX_CONTROLS.filterDrive],
    lofi: [...DEFAULT_MACRO_FX_CONTROLS.lofi],
    chorus: [...DEFAULT_MACRO_FX_CONTROLS.chorus],
  };
  private slotOwners = new Map<VoiceFxSlot, string>();
  private nextSlotIndex = 0;
  /** CSS step 4d: which track each voice slot last played for, and the LCD's read-only track meter. */
  private readonly slotTracks = new Map<VoiceFxSlot, number>();
  private trackMeters: TrackMeters | null = null;
  private masterMeters: MasterMeters | null = null;
  private masterGlue: DynamicsCompressorNode | null = null;
  /** Track volumes as playing now (VT commands move them); `mixerTrackVolumes` are the MIXER faders. */
  private trackVolumes = Array.from({ length: 8 }, () => 1);
  private mixerTrackVolumes = Array.from({ length: 8 }, () => 1);
  private readonly liveTrackVolumeListeners = new Set<(volumes: readonly number[]) => void>();
  /** Step 8: live MUTE / SOLO for tracks and pads (performance only, never saved). */
  private performanceMutes: PerformanceMutes = emptyPerformanceMutes();
  private readonly performanceMuteListeners = new Set<(state: PerformanceMutes) => void>();
  /** MIXER DJ filter CUT and where DJC commands have left it (80 = off). */
  private djFilterCut = 0x80;
  private liveDjFilterCut = 0x80;
  private voiceFilters = new Map<string, { hpf: BiquadFilterNode; lpf: BiquadFilterNode; colour?: AudioNode[] }>();

  /** Lazily create the one app AudioContext and request resume after user interaction. */
  private readonly contextCreatedListeners = new Set<(context: AudioContext) => void>();

  /** S3: called once when the AudioContext is first created (and at once if it already exists). */
  public onContextCreated(listener: (context: AudioContext) => void): () => void {
    this.contextCreatedListeners.add(listener);
    if (this.ctx) listener(this.ctx);
    return () => { this.contextCreatedListeners.delete(listener); };
  }

  public async initialize(): Promise<AudioContext> {
    if (!this.ctx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) {
        throw new Error('Web Audio API is not supported in this browser.');
      }

      const created = new AudioContextClass({ latencyHint: 'interactive' });
      this.ctx = created;
      // S3: let the app attach lifecycle handling (resume after the background) to the new context.
      this.contextCreatedListeners.forEach((listener) => listener(created));
      this.masterInput = this.ctx.createGain();
      // 0.8 = the old default master volume, so the character stage keeps today's colour.
      this.masterInput.gain.setValueAtTime(MASTER_CHARACTER_INPUT_TRIM, this.ctx.currentTime);
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.setValueAtTime(this.masterVolume, this.ctx.currentTime);
      this.tubeWarmthGain = this.ctx.createGain();
      this.tubeWarmthGain.gain.setValueAtTime(
        this.computeTubeWarmthGain(this.tubeWarmthPercent),
        this.ctx.currentTime,
      );
      this.metronomeOscillator = this.ctx.createOscillator();
      this.metronomeOscillator.type = 'square';
      this.metronomeOscillator.frequency.setValueAtTime(880, this.ctx.currentTime);
      this.metronomeGain = this.ctx.createGain();
      this.metronomeGain.gain.setValueAtTime(0, this.ctx.currentTime);
      this.metronomeOscillator.connect(this.metronomeGain).connect(this.masterInput);
      this.metronomeOscillator.start();

      // SP-M8x master chain (neutral since the master headroom step, owner 2026-12-15):
      // masterInput -> tubeWarmthGain -> glue compressor -> makeup trim -> light peak tape
      //   -> fast peak compressor -> masterGain (volume) -> safety clamp -> out
      // (meters and capture read the true output). Quiet material passes at unity.
      const { glue, limiter } = createMasterCharacter(this.ctx);
      this.masterGlue = glue;
      this.masterInput.connect(this.tubeWarmthGain).connect(glue);
      const safetyShaper = createSafetySaturationNode(this.ctx);
      limiter.connect(this.masterGain).connect(safetyShaper);
      safetyShaper.connect(this.ctx.destination);
      this.masterOutput = safetyShaper;
      const splitter = this.ctx.createChannelSplitter(2);
      const left = this.ctx.createAnalyser();
      const right = this.ctx.createAnalyser();
      left.fftSize = right.fftSize = this.meterSamples.length;
      safetyShaper.connect(splitter);
      splitter.connect(left, 0);
      splitter.connect(right, 1);
      this.outputMeters = [left, right];
    }

    if (!this.fxPool) {
      if (!this.masterInput) throw new Error('Audio output is unavailable.');
      const master = new MacroFxBus(this.ctx, this.masterInput);
      const macroBuses: Record<FxBus, MacroFxBus> = {
        A: new MacroFxBus(this.ctx, master.input),
        B: new MacroFxBus(this.ctx, master.input),
        MST: master,
      };
      this.macroBuses = macroBuses;
      master.setFilterRest(this.liveDjFilterCut);
      for (const effect of ['filterDrive', 'lofi', 'chorus'] as const) {
        this.macroFxControls[effect].forEach((value, index) => {
          for (const bus of Object.values(macroBuses)) {
            bus.setControl(effect, (index + 1) as MacroFxControl, value);
          }
        });
      }
      // T3: one shared delay send; its return joins MST before MST's punch-ins.
      this.sendDelay = new SendDelay(this.ctx, master.input);
      this.liveSendDelay = { ...this.sendDelaySettings };
      this.sendDelay.apply(this.liveSendDelay, this.sendDelayBpm, this.ctx.currentTime, true);
      this.fxPool = new VoiceFxPool(this.ctx, [
        this.macroBuses.A.input,
        this.macroBuses.B.input,
      ], this.sendDelay.input, () => this.sendDelayBpm);
    }

    const state: string = this.ctx.state;
    if (state === 'suspended' || state === 'interrupted') {
      await this.ctx.resume();
    }
    if (this.ctx.state !== 'running') {
      throw new Error(`AudioContext is ${this.ctx.state}; audio playback is unavailable.`);
    }

    return this.ctx;
  }

  private computeTubeWarmthGain(warmthPercent: number): number {
    const normalized = clamp(warmthPercent, 0, 100) / 100;
    return 1 + normalized * 0.25;
  }

  public setTubeWarmth(warmthPercent: number): void {
    const clamped = Math.round(clamp(warmthPercent, 0, 100));
    this.tubeWarmthPercent = clamped;
    if (!this.ctx || !this.tubeWarmthGain) return;
    const now = this.ctx.currentTime;
    holdAudioParam(this.tubeWarmthGain.gain, now);
    this.tubeWarmthGain.gain.setTargetAtTime(this.computeTubeWarmthGain(clamped), now, 0.015);
  }

  public getTubeWarmth(): number {
    return this.tubeWarmthPercent;
  }

  public getContext(): AudioContext | null {
    return this.ctx;
  }

  /** Live low-pass change for a pad's sounding voices; new notes take it from the instrument. */
  public setPadLowpass(padId: string | number, hz: number): void {
    const key = normalizePadKey(padId);
    const clampedHz = clamp(hz, 80, 20000);
    const now = this.ctx?.currentTime;
    if (now === undefined) return;
    for (const [voiceId, voice] of this.activeVoices) {
      if (voice.padId !== key) continue;
      const pair = this.voiceFilters.get(voiceId);
      if (pair) {
        holdAudioParam(pair.lpf.frequency, now);
        pair.lpf.frequency.setTargetAtTime(clampedHz, now, 0.01);
      }
    }
  }

  /** Live high-pass change for a pad's sounding voices; new notes take it from the instrument. */
  public setPadHighpass(padId: string | number, hz: number): void {
    const key = normalizePadKey(padId);
    const clampedHz = clamp(hz, 20, 8000);
    const now = this.ctx?.currentTime;
    if (now === undefined) return;
    for (const [voiceId, voice] of this.activeVoices) {
      if (voice.padId !== key) continue;
      const pair = this.voiceFilters.get(voiceId);
      if (pair) {
        holdAudioParam(pair.hpf.frequency, now);
        pair.hpf.frequency.setTargetAtTime(clampedHz, now, 0.01);
      }
    }
  }

  public scheduleMetronomeClick(time: number, volume: number, downbeat = false): void {
    const context = this.ctx;
    const oscillator = this.metronomeOscillator;
    const gain = this.metronomeGain;
    if (!context || context.state !== 'running' || !oscillator || !gain) return;
    const clickTime = Math.max(context.currentTime, time);
    oscillator.frequency.setValueAtTime(downbeat ? 1200 : 880, clickTime);
    gain.gain.setValueAtTime(clamp(volume, 0, 1) * (downbeat ? 0.5 : 0.25), clickTime);
    gain.gain.setValueAtTime(0, clickTime + 0.02);
  }

  /** Takes back the clicks from `from` on, or every click still to come. */
  public cancelMetronomeClicks(from = 0): void {
    const context = this.ctx;
    const gain = this.metronomeGain;
    if (!context || !gain) return;
    const time = Math.max(context.currentTime, from);
    gain.gain.cancelScheduledValues(time);
    gain.gain.setValueAtTime(0, time);
  }

  public connectMasterCapture(node: AudioNode): () => void {
    if (!this.masterOutput) throw new Error('Audio output is unavailable.');
    const output = this.masterOutput;
    output.connect(node);
    return () => output.disconnect(node);
  }

  /**
   * RESAMPLE (Stage 6 step 10): taps MST (as heard) or bus A / B after its punch-in FX and
   * PUNCH-MUTE, before MST's own FX. Live track / pad MUTE and SOLO already silence voices
   * upstream, so a muted track or pad is never in the capture.
   */
  public connectCapture(source: FxBus, node: AudioNode): () => void {
    if (source === 'MST') return this.connectMasterCapture(node);
    const bus = this.macroBuses?.[source];
    if (!bus) throw new Error('Audio output is unavailable.');
    bus.muteGain.connect(node);
    return () => bus.muteGain.disconnect(node);
  }

  /**
   * RESAMPLE preview: loops a captured buffer straight to the output (it was captured as heard).
   * `startTime` is the context time the loop starts, for the playhead.
   */
  public playCapturePreview(buffer: AudioBuffer): { startTime: number; stop: () => void } {
    const context = this.ctx;
    if (!context) throw new Error('Audio output is unavailable.');
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.connect(context.destination);
    const startTime = context.currentTime + 0.02;
    source.start(startTime);
    return {
      startTime,
      stop: () => {
        try { source.stop(); } catch { /* already stopped */ }
        source.disconnect();
      },
    };
  }

  public getActiveVoiceCount(): number {
    const now = this.ctx?.currentTime ?? 0;
    return [...this.activeVoices.values()].filter(
      (voice) => voice.stopTime === undefined || voice.stopTime > now,
    ).length;
  }

  public subscribeVoiceChanges(listener: () => void): () => void {
    this.voiceListeners.add(listener);
    return () => {
      this.voiceListeners.delete(listener);
    };
  }

  public subscribeOverload(listener: (message: string) => void): () => void {
    this.overloadListeners.add(listener);
    return () => {
      this.overloadListeners.delete(listener);
    };
  }

  public hasPadVoices(padId: string, buffer: AudioBuffer): boolean {
    for (const voice of this.activeVoices.values()) {
      if (
        voice.padId === padId &&
          (voice.playbackPosition?.originalBuffer === buffer || voice.source.buffer === buffer) &&
        (voice.stopTime === undefined || voice.stopTime > (this.ctx?.currentTime ?? 0))
      ) {
        return true;
      }
    }
    return false;
  }

  public hasVoice(voiceId: string): boolean {
    const voice = this.activeVoices.get(voiceId);
    return Boolean(
      voice && (voice.stopTime === undefined || voice.stopTime > (this.ctx?.currentTime ?? 0)),
    );
  }

  public isVoiceSounding(voiceId: string): boolean {
    const voice = this.activeVoices.get(voiceId);
    const context = this.ctx;
    return Boolean(
      voice &&
        context?.state === 'running' &&
        this.voicePosition(voice, context.currentTime) !== null,
    );
  }

  /**
   * CSS step 4d: the LCD's meter, pointed at one track (after its volume, pan and duck, before the buses).
   * Built the first time the LCD asks; null until audio has started.
   */
  public meterTrack(trackIndex: number): TrackMeter | null {
    if (!this.ctx || this.ctx.state !== 'running' || !this.fxPool) return null;
    if (!this.trackMeters) {
      this.trackMeters = new TrackMeters(this.ctx);
      for (const [slot, track] of this.slotTracks) this.trackMeters.route(slot, track);
    }
    this.trackMeters.follow(trackIndex);
    return this.trackMeters.meter;
  }

  /**
   * CSS step 4g: the whole mix for the LCD's MST view, before and after the master chain, with the delay's
   * echoes. Built the first time MST is shown; null until audio has started.
   */
  public meterMaster(): MasterMeter | null {
    if (!this.ctx || this.ctx.state !== 'running' || !this.sendDelay || !this.tubeWarmthGain || !this.masterOutput || !this.masterGlue) return null;
    this.masterMeters ??= new MasterMeters(this.ctx,
      { into: this.tubeWarmthGain, out: this.masterOutput, echo: this.sendDelay.returnGain, glue: this.masterGlue },
      (context) => {
        const { glue, limiter } = createMasterCharacter(context);
        const safety = createSafetySaturationNode(context);
        limiter.connect(safety);
        return { input: glue, output: safety };
      });
    return this.masterMeters.meter;
  }

  /** Every track on its own (GRAVITY), or null to let those taps rest. */
  public meterAllTracks(on: boolean): readonly (readonly [AnalyserNode, AnalyserNode])[] | null {
    if (!on) {
      this.trackMeters?.restAll();
      return null;
    }
    return this.trackMeters && this.ctx?.state === 'running' ? this.trackMeters.listenToAll() : null;
  }

  public getMasterVolume(): number {
    return this.masterVolume;
  }

  /** The delay as it is sounding now, commands included. */
  public getLiveSendDelay(): Readonly<SendDelaySettings> {
    return this.liveSendDelay;
  }

  /** The newest voice sounding now on a track, or of a pad: which pad, which track, and where it is (seconds). */
  public getLatestVoice(match: { trackIndex?: number; padId?: string }): { padId: string; trackIndex: number; position: number } | null {
    const now = this.ctx?.currentTime;
    if (now === undefined || this.ctx?.state !== 'running') return null;
    let found: { padId: string; trackIndex: number; position: number } | null = null;
    let started = -1;
    for (const voice of this.activeVoices.values()) {
      if ((match.trackIndex !== undefined && voice.trackIndex !== match.trackIndex)
        || (match.padId !== undefined && voice.padId !== match.padId) || voice.startTime < started) continue;
      const position = this.voicePosition(voice, now);
      if (position === null) continue;
      started = voice.startTime;
      found = { padId: voice.padId, trackIndex: voice.trackIndex, position };
    }
    return found;
  }

  /** Position of the most recently triggered sounding voice for this exact buffer. */
  public getPadPlaybackPosition(padId: string, buffer: AudioBuffer): number | null {
    const context = this.ctx;
    if (!context || context.state !== 'running') return null;
    let position: number | null = null;
    for (const voice of this.activeVoices.values()) {
      if (voice.padId !== padId ||
          (voice.playbackPosition?.originalBuffer !== buffer && voice.source.buffer !== buffer)) continue;
      const current = this.voicePosition(voice, context.currentTime);
      if (current !== null) position = current;
    }
    return position;
  }

  private voicePosition(voice: ActiveVoice, now: number): number | null {
    if (now < voice.startTime || (voice.stopTime !== undefined && now >= voice.stopTime)) {
      return null;
    }
    let elapsed = 0;
    let cursor = voice.startTime;
    let rate = voice.playbackRate;
    for (const change of voice.rateChanges ?? []) {
      if (change.linear) {
        const rampEnd = Math.min(now, change.time);
        const rampDuration = change.time - cursor;
        const progress = rampDuration > 0 ? (rampEnd - cursor) / rampDuration : 1;
        const endRate = rate + (change.rate - rate) * progress;
        elapsed += ((rate + endRate) / 2) * Math.max(0, rampEnd - cursor);
        cursor = rampEnd;
        if (change.time > now) {
          rate = endRate;
          break;
        }
        rate = change.rate;
      } else {
        if (change.time > now) break;
        elapsed += (change.time - cursor) * rate;
        cursor = change.time;
        rate = change.rate;
      }
    }
    elapsed += (now - cursor) * rate;
    if (voice.playbackPosition) {
      const position = voice.playbackPosition;
      const positionElapsed = Math.max(0, elapsed);
      if (!voice.loop && positionElapsed >= position.introDuration) return null;
      if (position.direction > 0) {
        if (voice.loop && position.loopStart > position.start && positionElapsed >= position.introDuration) {
          return position.loopStart + ((positionElapsed - position.introDuration) % position.loopDuration);
        }
        if (voice.loop && position.loopStart === position.start) {
          return position.start + (positionElapsed % position.loopDuration);
        }
        return position.start + positionElapsed;
      }
      if (voice.loop && position.loopStart > position.start && positionElapsed >= position.introDuration) {
        return position.end - ((positionElapsed - position.introDuration) % position.loopDuration);
      }
      if (voice.loop && position.loopStart === position.start) {
        return position.end - (positionElapsed % position.loopDuration);
      }
      return position.end - positionElapsed;
    }
    const length = voice.end - voice.offset;
    if (length <= 0 || (!voice.loop && elapsed >= length)) return null;
    return voice.offset + (voice.loop ? elapsed % length : elapsed);
  }

  public async decodeAudioData(arrayBuffer: ArrayBuffer): Promise<AudioBuffer> {
    const context = await this.initialize();
    return context.decodeAudioData(arrayBuffer.slice(0));
  }

  /**
   * Registers a pad's audio. normalizeGain (Stage 3.5) is the pad's stored
   * import normalization; when omitted the pad keeps its current value.
   */
  public setPadBuffer(padId: string | number, buffer: AudioBuffer, normalizeGain?: number): void {
    const key = normalizePadKey(padId);
    audioCache.set(key, buffer);
    if (normalizeGain !== undefined) this.padNormalization.set(key, sanitizeNormalizeGain(normalizeGain));
  }

  public clearPadBuffer(padId: string | number): void {
    const key = normalizePadKey(padId);
    audioCache.remove(key);
    this.padNormalization.delete(key);
  }

  public getPadNormalization(padId: string | number): number {
    return this.padNormalization.get(normalizePadKey(padId)) ?? 1;
  }

  public getPadBuffer(padId: string | number): AudioBuffer | undefined {
    return audioCache.get(normalizePadKey(padId));
  }

  private getReversedBuffer(buffer: AudioBuffer): AudioBuffer {
    const cached = this.reversedBuffers.get(buffer);
    if (cached) return cached;
    if (!this.ctx) throw new Error('AudioContext is unavailable.');
    const reversed = this.ctx.createBuffer(
      buffer.numberOfChannels,
      buffer.length,
      buffer.sampleRate,
    );
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const source = buffer.getChannelData(channel);
      const destination = reversed.getChannelData(channel);
      for (let i = 0, last = source.length - 1; i < source.length; i++, last--) {
        destination[i] = source[last];
      }
    }
    this.reversedBuffers.set(buffer, reversed);
    return reversed;
  }

  private getReverseIntroLoopBuffer(
    buffer: AudioBuffer,
    startFrame: number,
    endFrame: number,
    loopStartFrame: number,
  ): AudioBuffer {
    let bufferId = this.reverseLoopBufferIds.get(buffer);
    if (bufferId === undefined) {
      bufferId = this.nextReverseLoopBufferId++;
      this.reverseLoopBufferIds.set(buffer, bufferId);
    }
    const cacheKey = `${bufferId}:${startFrame}:${endFrame}:${loopStartFrame}`;
    const cached = this.reverseLoopBufferCache.get(cacheKey);
    if (cached) {
      this.reverseLoopBufferCache.delete(cacheKey);
      this.reverseLoopBufferCache.set(cacheKey, cached);
      return cached.buffer;
    }

    const introFrames = endFrame - startFrame;
    const loopFrames = endFrame - loopStartFrame;
    const totalFrames = introFrames + loopFrames;
    const bytes = totalFrames * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
    const context = this.ctx;
    if (!context) throw new Error('AudioContext is unavailable.');
    const prepared = context.createBuffer(buffer.numberOfChannels, totalFrames, buffer.sampleRate);
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const source = buffer.getChannelData(channel);
      const destination = prepared.getChannelData(channel);
      for (let index = 0; index < introFrames; index++) {
        destination[index] = source[endFrame - 1 - index];
      }
      for (let index = 0; index < loopFrames; index++) {
        destination[introFrames + index] = source[endFrame - 1 - index];
      }
    }

    if (bytes <= this.maxReverseLoopBufferBytes) {
      while (this.reverseLoopBufferBytes + bytes > this.maxReverseLoopBufferBytes) {
        const oldestKey = this.reverseLoopBufferCache.keys().next().value as string | undefined;
        if (oldestKey === undefined) break;
        const oldest = this.reverseLoopBufferCache.get(oldestKey);
        if (oldest) this.reverseLoopBufferBytes -= oldest.bytes;
        this.reverseLoopBufferCache.delete(oldestKey);
      }
      this.reverseLoopBufferCache.set(cacheKey, { buffer: prepared, bytes });
      this.reverseLoopBufferBytes += bytes;
    }
    return prepared;
  }

  /**
   * Punch-in gain factor for the event stage. undefined = no change.
   * OFF restores 1 (no punch-in). BC degrades the sound instead of changing its level
   * (Stage 4.4e-6b), so it leaves the gain alone. (PM was retired in step 6b.)
   */
  private punchInFactor(punchIn: PunchInCommand | undefined): number | undefined {
    if (!punchIn) return undefined;
    if (punchIn.code === 'OFF') return 1;
    return undefined;
  }

  public triggerPad(
    padId: string | number,
    options: {
      sliceStart?: number;
      sliceEnd?: number;
      plyMode?: PlyMode;
      loopStartFrame?: number;
      volume?: number;
      semitoneOffset?: number;
      loop?: boolean;
      reverse?: boolean;
      scheduledTime?: number;
      modulation?: VoiceModulation[];
      fx?: VoiceFxCommand;
      fx2?: VoiceFxCommand;
      bend?: { semitones: number; glide: number };
      punchIn?: PunchInCommand;
      trackIndex?: number;
      gated?: boolean;
      padVolume?: number;
      /** Instrument fine tune in cents (Stage 4.1a). */
      fineTuneCents?: number;
      /** Instrument pan, -1 to +1 (Stage 4.1a). */
      pan?: number;
      /** Instrument filter cutoffs in Hz (Stage 4.2). */
      lowpassHz?: number;
      highpassHz?: number;
      /** Instrument low-pass resonance 0-1 (Stage 4.3). */
      resonance?: number;
      /** Instrument modulators, already in seconds (Stage 4.3; LFOs from 4.3b). */
      modulators?: readonly AnyResolvedModulator[];
      chokeGroup?: number | null;
      chokeTrackRange?: { firstTrack: number; lastTrack: number };
      envelope?: AHDSRParams;
    } = {},
  ): string | null {
    const context = this.ctx;
    const buffer = this.getPadBuffer(padId);
    if (!context || context.state !== 'running' || !buffer || !this.masterGain || !this.fxPool) {
      return null;
    }
    if (options.bend && (!Number.isFinite(options.bend.semitones) || !Number.isFinite(options.bend.glide) || options.bend.glide <= 0)) {
      throw new Error('Invalid note-start bend.');
    }

    const sliceStart = clamp(options.sliceStart ?? 0, 0, buffer.duration);
    const sliceEnd = clamp(options.sliceEnd ?? buffer.duration, 0, buffer.duration);
    if (sliceEnd <= sliceStart) return null;
    const hasPlyMode = options.plyMode !== undefined;
    const plyMode = options.plyMode;
    const sampleRate = buffer.sampleRate || context.sampleRate || 44100;
    const bufferLength = Number.isSafeInteger(buffer.length) && buffer.length > 0
      ? buffer.length
      : Math.max(1, Math.round(buffer.duration * sampleRate));
    const playbackStartFrame = Math.max(0, Math.min(bufferLength - 1, Math.round(sliceStart * sampleRate)));
    const playbackEndFrame = Math.max(playbackStartFrame + 1, Math.min(bufferLength, Math.round(sliceEnd * sampleRate)));
    const loopStartFrame = options.loopStartFrame === undefined
      ? playbackStartFrame
      : Math.max(playbackStartFrame, Math.min(playbackEndFrame - 1,
        Number.isFinite(options.loopStartFrame) ? Math.round(options.loopStartFrame) : playbackStartFrame));
    const sourceLoop = hasPlyMode ? Boolean(plyMode?.endsWith('-loop')) : options.loop ?? false;
    const reverse = hasPlyMode ? Boolean(plyMode?.startsWith('rev')) : Boolean(options.reverse);
    const playbackPosition = hasPlyMode ? {
      originalBuffer: buffer,
      direction: reverse ? -1 as const : 1 as const,
      start: playbackStartFrame / sampleRate,
      end: playbackEndFrame / sampleRate,
      loopStart: loopStartFrame / sampleRate,
      introDuration: (playbackEndFrame - playbackStartFrame) / sampleRate,
      loopDuration: (playbackEndFrame - loopStartFrame) / sampleRate,
    } : undefined;
    const reverseIntroLoop = plyMode === 'rev-loop' && loopStartFrame > playbackStartFrame;
    const trackIndex = options.trackIndex ?? 0;
    if (!Number.isInteger(trackIndex) || trackIndex < 0 || trackIndex >= 8) {
      throw new Error('Track must be between 1 and 8.');
    }

    let targetGainTime = Math.max(options.scheduledTime ?? context.currentTime, context.currentTime);
    const chokeGroup = options.chokeGroup ?? null;
    if (chokeGroup !== null) {
      for (const [voiceId, voice] of this.activeVoices) {
        if (
          voice.chokeGroup === chokeGroup &&
          (!options.chokeTrackRange ||
            (voice.trackIndex >= options.chokeTrackRange.firstTrack &&
              voice.trackIndex <= options.chokeTrackRange.lastTrack)) &&
          voice.startTime <= targetGainTime &&
          voice.slot.generationId === voice.generationId &&
          (voice.stopTime === undefined || voice.stopTime > targetGainTime)
        ) {
          this.stopVoiceAt(voiceId, targetGainTime, 0.004, true);
        }
      }
    }
    // Round-robin over free slots, so a slot's echo tail can finish before it is reused.
    const slotCount = this.fxPool.slots.length;
    let slot: VoiceFxSlot | undefined;
    for (let offset = 0; offset < slotCount; offset++) {
      const candidate = this.fxPool.slots[(this.nextSlotIndex + offset) % slotCount];
      if (!this.slotOwners.has(candidate)) {
        slot = candidate;
        this.nextSlotIndex = (this.nextSlotIndex + offset + 1) % slotCount;
        break;
      }
    }
    if (!slot) {
      if (options.scheduledTime !== undefined) {
        this.reportOverload('Voice pool full — scheduled note dropped.');
        return null;
      }
      const oldest = [...this.slotOwners.entries()]
        .map(([candidate, id]) => ({ candidate, id, voice: this.activeVoices.get(id) }))
        .filter(
          (entry): entry is { candidate: VoiceFxSlot; id: string; voice: ActiveVoice } =>
            Boolean(entry.voice),
        )
        .filter((entry) => entry.voice.startTime <= context.currentTime)
        .sort((a, b) => a.voice.startTime - b.voice.startTime)[0];
      if (!oldest) {
        this.reportOverload('Voice pool reserved — live note dropped.');
        return null;
      }
      targetGainTime = Math.max(targetGainTime, context.currentTime + 0.006);
      this.stopVoiceAt(oldest.id, targetGainTime - 0.006, 0.006, false, false);
      slot = oldest.candidate;
    }
    this.fxPool.prepare(slot, targetGainTime, normalizePadKey(padId));
    holdAudioParam(slot.trackGain.gain, targetGainTime);
    slot.trackGain.gain.setValueAtTime(this.trackVolumes[trackIndex] * this.heardFactor(trackIndex, normalizePadKey(padId)), targetGainTime);
    slot.padGain.gain.setValueAtTime(
      clamp(options.padVolume ?? 1, 0, 1) * this.getPadNormalization(padId),
      targetGainTime,
    );
    this.setSlotBus(slot, trackIndex, targetGainTime);
    this.slotTracks.set(slot, trackIndex);
    this.trackMeters?.route(slot, trackIndex);
    // T5: a reused slot starts un-ducked; sidechainOnTrigger dips it if needed.
    holdAudioParam(slot.duckGain.gain, targetGainTime);
    slot.duckGain.gain.setValueAtTime(1, targetGainTime);
    holdAudioParam(slot.sendGain.gain, targetGainTime);
    slot.sendGain.gain.setValueAtTime(sendLevelGain(this.padDelaySends.get(normalizePadKey(padId)) ?? 0), targetGainTime);
    slot.panner.pan.setValueAtTime(clamp(options.pan ?? 0, -1, 1), targetGainTime);
    const source = context.createBufferSource();
    const composedReverse = reverseIntroLoop
      ? this.getReverseIntroLoopBuffer(buffer, playbackStartFrame, playbackEndFrame, loopStartFrame)
      : null;
    source.buffer = composedReverse ?? (reverse ? this.getReversedBuffer(buffer) : buffer);
    source.loop = sourceLoop;

    const frameStartSeconds = playbackStartFrame / sampleRate;
    const frameEndSeconds = playbackEndFrame / sampleRate;
    const duration = frameEndSeconds - frameStartSeconds;
    const reverseOffset = buffer.duration - frameEndSeconds;
    let playbackOffset = reverse ? reverseOffset : frameStartSeconds;
    if (source.loop && hasPlyMode && !reverse) {
      source.loopStart = loopStartFrame / sampleRate;
      source.loopEnd = frameEndSeconds;
    } else if (source.loop && hasPlyMode && reverse && composedReverse) {
      source.loopStart = duration;
      source.loopEnd = duration + (playbackEndFrame - loopStartFrame) / sampleRate;
      playbackOffset = 0;
    } else if (source.loop) {
      source.loopStart = reverse ? reverseOffset : frameStartSeconds;
      source.loopEnd = reverse
        ? buffer.duration - (hasPlyMode ? loopStartFrame / sampleRate : frameStartSeconds)
        : frameEndSeconds;
    }

    // Fine tune shifts the base pitch, so table and slide pitch moves follow it too.
    const semitones = clamp((options.semitoneOffset ?? 0) + (options.fineTuneCents ?? 0) / 100, -48, 48);
    const baseRate = Math.pow(2, semitones / 12);
    source.playbackRate.value = baseRate;

    const padKey = normalizePadKey(padId);
    // Gain ownership (Stage 3.3): voiceGain = envelope only (peak 1);
    // eventGain = velocity x Table V x punch-in, so none overwrites another.
    const voiceGain = slot.voiceGain;
    const eventGain = slot.eventGain;
    const volume = clamp(options.volume ?? 1, 0, 1);
    // One envelope format (Stage 4.1c): the caller passes the instrument's envelope.
    const ahdsrEnvelope: AHDSRParams = normalizeAHDSR(options.envelope ?? createDefaultAHDSRParams());
    validateAHDSR(ahdsrEnvelope);
    scheduleAHDSR(voiceGain.gain, targetGainTime, 1, ahdsrEnvelope);
    let tableVolume = 1;
    let punchFactor = this.punchInFactor(options.punchIn) ?? 1;
    // Sound commands from table rows (Stage 4.4e-4): each value lasts until a later row changes it,
    // and adds to the voice's base (which already holds the phrase's own commands).
    let columnPitch = 0;
    const cmd = { semitones: 0, cents: 0, volume: 0, pan: 0, lowpassOctaves: 0, highpassOctaves: 0, resonance: 0 };
    const filterChanges: { time: number; pan?: number; lowpass?: number; highpass?: number; resonance?: number }[] = [];
    const eventGainValue = () => clamp(clamp(volume + cmd.volume, 0, 1) * tableVolume * punchFactor, 0, 1);
    eventGain.gain.setValueAtTime(eventGainValue(), targetGainTime);
    const gainChanges = [{ time: targetGainTime, gain: eventGainValue() }];
    const rateChanges: { time: number; rate: number; linear?: boolean }[] = [];
    if (options.fx) this.fxPool.applyTableOpcode(slot, options.fx, targetGainTime);
    if (options.fx2 && options.fx2.code !== options.fx?.code) {
      this.fxPool.applyTableOpcode(slot, options.fx2, targetGainTime);
    }
    const modulation = [...(options.modulation ?? [])].sort((a, b) => a.offset - b.offset);
    // T3b: table delay commands move the shared delay at their row (song-wide, not this voice).
    for (const change of modulation) {
      if (change.sendFx && Number.isFinite(change.offset) && change.offset >= 0) {
        this.scheduleSendDelayChange(change.sendFx, targetGainTime + change.offset);
      }
      if (change.mixerFx && Number.isFinite(change.offset) && change.offset >= 0) {
        this.scheduleMixerChange(change.mixerFx, targetGainTime + change.offset);
      }
    }
    if (options.bend) {
      const pitchChange = modulation.find((change) =>
        Number.isFinite(change.offset) && change.offset >= 0 &&
        (change.semitoneOffset !== undefined || change.sound?.semitones !== undefined ||
          change.fx?.code === 'PS'),
      );
      if (!pitchChange || pitchChange.offset > 0) {
        const glide = options.bend.glide;
        const endOffset = Math.min(glide, pitchChange?.offset ?? glide);
        const target = clamp(semitones + clamp(options.bend.semitones, -24, 24), -48, 48);
        const targetRate = Math.pow(2, target / 12);
        const endRate = baseRate + (targetRate - baseRate) * (endOffset / glide);
        source.playbackRate.setValueAtTime(baseRate, targetGainTime);
        source.playbackRate.linearRampToValueAtTime(endRate, targetGainTime + endOffset);
        rateChanges.push({ time: targetGainTime, rate: baseRate });
        rateChanges.push({ time: targetGainTime + endOffset, rate: endRate, linear: true });
      }
    }
    for (let index = 0; index < modulation.length; index++) {
      const change = modulation[index];
      if (!Number.isFinite(change.offset) || change.offset < 0) continue;
      const time = targetGainTime + change.offset;
      if (change.fx) this.fxPool.applyTableOpcode(slot, change.fx, time);
      if (change.fx2 && change.fx2.code !== change.fx?.code) {
        this.fxPool.applyTableOpcode(slot, change.fx2, time);
      }
      if (change.fx?.code === 'PS') {
        const slideSemitones = clamp(change.fx.value ?? 0, -24, 24);
        const startSemitone = clamp(semitones + (change.semitoneOffset ?? 0), -48, 48);
        const startRate = Math.pow(2, startSemitone / 12);
        const slideRate = Math.pow(2, clamp(startSemitone + slideSemitones, -48, 48) / 12);
        source.playbackRate.setValueAtTime(startRate, time);
        rateChanges.push({ time, rate: startRate });
        const nextChange = modulation[index + 1];
        if (nextChange && Number.isFinite(nextChange.offset) && nextChange.offset > change.offset) {
          const nextTime = targetGainTime + nextChange.offset;
          source.playbackRate.linearRampToValueAtTime(slideRate, nextTime);
          rateChanges.push({ time: nextTime, rate: slideRate, linear: true });
        } else {
          const fallbackEndTime = Math.min(targetGainTime + duration, time + 0.125);
          if (fallbackEndTime > time) {
            source.playbackRate.linearRampToValueAtTime(slideRate, fallbackEndTime);
            rateChanges.push({ time: fallbackEndTime, rate: slideRate, linear: true });
          } else {
            source.playbackRate.setValueAtTime(slideRate, time);
            rateChanges.push({ time, rate: slideRate });
          }
        }
      }
      const sound = change.sound;
      if (sound) {
        for (const key of Object.keys(cmd) as (keyof typeof cmd)[]) {
          const value = sound[key];
          if (value !== undefined && Number.isFinite(value)) cmd[key] = value;
        }
        const pending: (typeof filterChanges)[number] = { time };
        if (sound.pan !== undefined) pending.pan = clamp((options.pan ?? 0) + cmd.pan, -1, 1);
        if (sound.lowpassOctaves !== undefined) pending.lowpass = clamp((options.lowpassHz ?? 20000) * 2 ** cmd.lowpassOctaves, 80, 20000);
        if (sound.highpassOctaves !== undefined) pending.highpass = clamp((options.highpassHz ?? 20) * 2 ** cmd.highpassOctaves, 20, 8000);
        if (sound.resonance !== undefined) pending.resonance = clamp((options.resonance ?? 0) + cmd.resonance, 0, 1);
        if (Object.keys(pending).length > 1) filterChanges.push(pending);
      }
      const pitchChanged = (change.semitoneOffset !== undefined && Number.isFinite(change.semitoneOffset)) ||
        sound?.semitones !== undefined || sound?.cents !== undefined;
      if (change.semitoneOffset !== undefined && Number.isFinite(change.semitoneOffset)) columnPitch = change.semitoneOffset;
      if (change.fx?.code !== 'PS' && pitchChanged) {
        const rate = Math.pow(2, clamp(semitones + columnPitch + cmd.semitones + cmd.cents / 100, -48, 48) / 12);
        source.playbackRate.setValueAtTime(rate, time);
        rateChanges.push({ time, rate });
      }
      const changedPunch = this.punchInFactor(change.punchIn);
      const changedVolume = change.volume !== undefined && Number.isFinite(change.volume);
      if (changedVolume) tableVolume = clamp(change.volume as number, 0, 1);
      if (changedPunch !== undefined) punchFactor = changedPunch;
      if (changedVolume || changedPunch !== undefined || sound?.volume !== undefined) {
        const gain = eventGainValue();
        eventGain.gain.setValueAtTime(gain, time);
        gainChanges.push({ time, gain });
      }
    }

    const hpfNode = context.createBiquadFilter();
    hpfNode.type = 'highpass';
    hpfNode.frequency.setValueAtTime(clamp(options.highpassHz ?? 20, 20, 8000), targetGainTime);
    hpfNode.Q.setValueAtTime(0.707, targetGainTime);

    const lpfNode = context.createBiquadFilter();
    lpfNode.type = 'lowpass';
    lpfNode.frequency.setValueAtTime(clamp(options.lowpassHz ?? 20000, 80, 20000), targetGainTime);
    lpfNode.Q.setValueAtTime(resonanceToQ(options.resonance ?? 0), targetGainTime);
    // Table PAN / LPF / HPF / RES rows (Stage 4.4e-4), now that this voice's filters exist.
    for (const change of filterChanges) {
      if (change.pan !== undefined) slot.panner.pan.setValueAtTime(change.pan, change.time);
      if (change.lowpass !== undefined) lpfNode.frequency.setValueAtTime(change.lowpass, change.time);
      if (change.highpass !== undefined) hpfNode.frequency.setValueAtTime(change.highpass, change.time);
      if (change.resonance !== undefined) lpfNode.Q.setValueAtTime(resonanceToQ(change.resonance), change.time);
    }

    source.connect(hpfNode);
    hpfNode.connect(lpfNode);
    // BC degrade (Stage 4.4e-6b; step 6b): only a hit that uses it gets the colour block.
    const isColour = (punchIn: PunchInCommand | undefined) => punchIn?.code === 'BC';
    let colour: VoiceColour | null = null;
    if (isColour(options.punchIn) || modulation.some((change) => isColour(change.punchIn))) {
      colour = createVoiceColour(context, targetGainTime);
      const applyPunch = (punchIn: PunchInCommand | undefined, time: number) => {
        if (!punchIn) return;
        // BC is typed 00-FF since the 00-FF stretch (2026-12-13); the colour block reads 0-127.
        if (punchIn.code === 'OFF') colour?.setDegrade(0, time);
        else if (punchIn.code === 'BC') colour?.setDegrade(((punchIn.value ?? 128) * 127) / 255, time);
      };
      applyPunch(options.punchIn, targetGainTime);
      for (const change of modulation) {
        if (Number.isFinite(change.offset) && change.offset >= 0) applyPunch(change.punchIn, targetGainTime + change.offset);
      }
      lpfNode.connect(colour.input);
      colour.output.connect(voiceGain);
    } else {
      lpfNode.connect(voiceGain);
    }
    // LFOs run for the note's play length, or up to the cap for loops and held gates.
    const lfoWindow = source.loop || options.gated
      ? MAX_LFO_WINDOW_SECONDS
      : Math.min(MAX_LFO_WINDOW_SECONDS, duration / Math.max(0.01, baseRate));
    // Table EA/LA/ET/LT name the sound's nth envelope / LFO (M8 alignment): find their MOD slots first.
    const modulators = options.modulators
      ? applyModRowCommands(options.modulators, modulation.map((change) => (change.mod
        ? { ...change, mod: modCommandsToSlots(change.mod, options.modulators ?? []) }
        : change)))
      : undefined;
    const modRelease = this.scheduleModulators(modulators, clamp(options.pan ?? 0, -1, 1), targetGainTime, lfoWindow, {
      volume: slot.modGain.gain,
      pitch: source.detune,
      lowpass: lpfNode.detune,
      highpass: hpfNode.detune,
      pan: slot.panner.pan,
    });

    const voiceId = this.startVoice(
      source,
      voiceGain,
      padKey,
      playbackOffset,
      duration,
      source.loop,
      targetGainTime,
      undefined,
      rateChanges,
      baseRate,
      gainChanges,
      slot,
      trackIndex,
      options.gated ?? false,
      chokeGroup,
      playbackPosition,
    );
    if (voiceId) {
      this.voiceFilters.set(voiceId, { hpf: hpfNode, lpf: lpfNode, ...(colour ? { colour: colour.nodes } : {}) });
      const voice = this.activeVoices.get(voiceId);
      if (voice) this.sidechainOnTrigger(voiceId, voice, volume);
      if (voice) {
        voice.envelope = ahdsrEnvelope;
        voice.live = {
          semitones,
          volume,
          pan: clamp(options.pan ?? 0, -1, 1),
          lowpassHz: clamp(options.lowpassHz ?? 20000, 80, 20000),
          highpassHz: clamp(options.highpassHz ?? 20, 20, 8000),
          resonance: clamp(options.resonance ?? 0, 0, 1),
          currentSemitones: semitones,
        };
        if (modRelease.length > 0) voice.modRelease = modRelease;
      }
      // Table RET rows re-hit within their row (Stage 4.4e-4); the table carries on in each re-hit.
      let lastVoice = voiceId;
      let retriggerVolume = clamp(options.volume ?? 1, 0, 1);
      for (const change of modulation) {
        const retrigger = change.retrigger;
        if (!retrigger || !(retrigger.every > 0) || !Number.isFinite(change.offset)) continue;
        const ramp = retrigger.ramp === 0 || retrigger.ramp === 8 ? 1 : retrigger.ramp < 8 ? 1 - retrigger.ramp / 16 : 1 + (retrigger.ramp - 8) / 16;
        // count 1: the M8 single retrig (RET X0), one re-hit X ticks in.
        const hits = Math.min(63, retrigger.count ?? 63);
        for (let hit = 1; hit <= hits && hit * retrigger.every < retrigger.within - 1e-9; hit++) {
          const at = change.offset + hit * retrigger.every;
          retriggerVolume = clamp(retriggerVolume * ramp, 0, 1);
          this.killVoiceAt(lastVoice, targetGainTime + at);
          const rest = modulation
            .filter((item) => !item.retrigger && item.offset >= at)
            .map((item) => ({ ...item, offset: item.offset - at }));
          const again = this.triggerPad(padId, { ...options, scheduledTime: targetGainTime + at, volume: retriggerVolume, modulation: rest });
          if (again) lastVoice = again;
        }
      }
      // Table OFF / KIL rows end this note (Stage 4.4e-3); the earliest end wins.
      for (const change of modulation) {
        if (!Number.isFinite(change.offset) || change.offset < 0) continue;
        if (change.killAfter !== undefined && Number.isFinite(change.killAfter)) {
          this.killVoiceAt(voiceId, targetGainTime + change.offset + Math.max(0, change.killAfter));
        } else if (change.noteOffAfter !== undefined && Number.isFinite(change.noteOffAfter)) {
          this.releaseVoiceAt(voiceId, targetGainTime + change.offset + Math.max(0, change.noteOffAfter));
        }
      }
    } else {
      source.disconnect();
      hpfNode.disconnect();
      lpfNode.disconnect();
      colour?.nodes.forEach((node) => node.disconnect());
    }
    return voiceId;
  }

  /** Legacy named-voice entry point; each call creates an independently tracked voice. */
  public async triggerVoice(padId: string | number, buffer?: AudioBuffer, pan = 0): Promise<void> {
    const context = await this.initialize();
    if (buffer) this.setPadBuffer(padId, buffer);
    if (!this.getPadBuffer(padId)) {
      const fallback = context.createBuffer(1, context.sampleRate * 0.1, context.sampleRate);
      const data = fallback.getChannelData(0);
      for (let i = 0; i < data.length; i++) {
        data[i] = Math.sin(i * 0.2) * Math.exp(-i / (context.sampleRate * 0.02));
      }
      this.setPadBuffer(padId, fallback);
    }
    const id = this.triggerPad(padId);
    const voice = id ? this.activeVoices.get(id) : undefined;
    if (voice) voice.slot.panner.pan.setValueAtTime(clamp(pan, -1, 1), voice.startTime);
  }

  public resetPadFxAt(
    padId: string,
    time: number,
    trackRange?: { firstTrack: number; lastTrack: number },
  ): void {
    if (!this.fxPool) return;
    for (const voice of this.activeVoices.values()) {
      if (
        voice.padId === padId &&
        (!trackRange ||
          (voice.trackIndex >= trackRange.firstTrack && voice.trackIndex <= trackRange.lastTrack)) &&
        voice.slot.generationId === voice.generationId &&
        voice.startTime <= time &&
        (voice.stopTime === undefined || voice.stopTime > time)
      ) {
        this.fxPool.reset(voice.slot, time);
      }
    }
  }

  /** Stop a returned voice ID, or all active voices belonging to the supplied pad ID. */
  public stopVoice(target: string | number): void {
    const key = normalizePadKey(target);
    const exactVoice = this.activeVoices.get(key);
    if (exactVoice) {
      this.releaseVoice(key, exactVoice);
      return;
    }

    for (const [voiceId, voice] of this.activeVoices) {
      if (voice.padId === key) this.releaseVoice(voiceId, voice);
    }
  }

  public stopVoiceAt(
    voiceId: string,
    time: number,
    fadeSeconds = 0.01,
    exponential = false,
    useAdsrRelease = true,
  ): void {
    const voice = this.activeVoices.get(voiceId);
    const context = this.ctx;
    if (!voice || !context) return;
    const stopTime = Math.max(context.currentTime, time);
    if (voice.stopTime !== undefined && voice.stopTime <= stopTime) return;
    if (voice.slot.generationId !== voice.generationId) return;
    // Envelope release: the instrument's release time, linear to silence (Stage 4.1c).
    const fade = !useAdsrRelease
      ? clamp(fadeSeconds, 0.001, 0.05)
      : voice.envelope
        ? clamp(voice.envelope.releaseTime, 0.001, 5)
        : clamp(fadeSeconds, 0.001, 0.05);
    // Sustaining mod envelopes fall over their RE (Stage 4.4e-5), once their main curve is done.
    if (useAdsrRelease && voice.modRelease) {
      for (const release of voice.modRelease) {
        try {
          release.param.setValueCurveAtTime(release.values, Math.max(stopTime, release.notBefore) + 0.0005, release.duration);
        } catch (error) {
          console.warn('[SP-M8x AudioEngine] Skipped a mod release for this note:', error);
        }
      }
      voice.modRelease = undefined;
    }
    this.pinVoiceLevel(voice, stopTime);
    if (voice.envelope || !useAdsrRelease) {
      voice.gainNode.gain.linearRampToValueAtTime(0, stopTime + fade);
    } else if (exponential) {
      if (voice.gainNode.gain.value <= 0) voice.gainNode.gain.setValueAtTime(0.0001, stopTime);
      voice.gainNode.gain.exponentialRampToValueAtTime(0.0001, stopTime + fade);
    } else {
      voice.gainNode.gain.linearRampToValueAtTime(0.0001, stopTime + fade);
    }
    voice.stopTime = stopTime;
    try {
      voice.source.stop(stopTime + fade);
    } catch (error) {
      console.warn('[SP-M8x AudioEngine] Could not schedule voice stop:', error);
      this.releaseVoice(voiceId, voice);
    }
  }

  /**
   * Pins a voice's envelope level at `time` before a release fade (fix 2026-12-15). Holding "the
   * current level" only works while an envelope ramp is running; on a note sitting at full level the
   * fade started from the end of the attack instead, so the whole note faded and went quiet about half
   * a step before its OFF / KIL. The level is worked out from the envelope itself and set exactly.
   */
  private pinVoiceLevel(voice: ActiveVoice, time: number): void {
    const gain = voice.gainNode.gain;
    if (!voice.envelope) {
      holdAudioParam(gain, time);
      return;
    }
    pinEnvelopeLevel(gain, voice.envelope, voice.startTime, time);
  }

  public stopPadVoicesAt(padId: string, time: number, fadeSeconds = 0.01): void {
    for (const [voiceId, voice] of this.activeVoices) {
      if (voice.padId === padId) this.stopVoiceAt(voiceId, time, fadeSeconds);
    }
  }

  /** Note off (Stage 4.4e-3): the sound's release fades the voice from `time`. */
  /**
   * Moves a ringing note from a later step (Stage 4.7: FX-only steps and note-only bends).
   * Where a mod curve or table is already moving the same control, that part is skipped rather
   * than breaking the note; later table rows on the same control still win.
   */
  public changeVoiceAt(voiceId: string, time: number, change: LiveVoiceChange): boolean {
    const voice = this.activeVoices.get(voiceId);
    const live = voice?.live;
    if (!voice || !live || (voice.stopTime !== undefined && voice.stopTime <= time)) return false;
    const attempt = (what: string, apply: () => void) => {
      try {
        apply();
      } catch (error) {
        console.warn(`[SP-M8x AudioEngine] Skipped a live ${what} change:`, error);
      }
    };
    const filters = this.voiceFilters.get(voiceId);
    const sound = change.sound;
    if (sound) {
      const { volume, pan, lowpassOctaves, highpassOctaves, resonance, semitones, cents } = sound;
      if (volume !== undefined) attempt('volume', () => voice.slot.eventGain.gain.setValueAtTime(clamp(live.volume + volume, 0, 1), time));
      if (pan !== undefined) attempt('pan', () => voice.slot.panner.pan.setValueAtTime(clamp(live.pan + pan, -1, 1), time));
      if (filters && lowpassOctaves !== undefined) {
        attempt('low-pass', () => filters.lpf.frequency.setValueAtTime(clamp(live.lowpassHz * 2 ** lowpassOctaves, 80, 20000), time));
      }
      if (filters && highpassOctaves !== undefined) {
        attempt('high-pass', () => filters.hpf.frequency.setValueAtTime(clamp(live.highpassHz * 2 ** highpassOctaves, 20, 8000), time));
      }
      if (filters && resonance !== undefined) {
        attempt('resonance', () => filters.lpf.Q.setValueAtTime(resonanceToQ(clamp(live.resonance + resonance, 0, 1)), time));
      }
      if (semitones !== undefined || cents !== undefined) {
        this.moveVoicePitch(voice, live, time, live.semitones + (semitones ?? 0) + (cents ?? 0) / 100, 0);
      }
    }
    if (change.pitchTo) this.moveVoicePitch(voice, live, time, change.pitchTo.semitones, change.pitchTo.glide);
    if (change.bendBy) this.moveVoicePitch(voice, live, time, live.currentSemitones + change.bendBy.semitones, change.bendBy.glide);
    const pool = this.fxPool;
    const echo = change.echo;
    if (echo && pool) attempt('echo', () => pool.applyTableOpcode(voice.slot, echo, time));
    return true;
  }

  private moveVoicePitch(voice: ActiveVoice, live: LiveVoiceBase, time: number, semitones: number, glide: number): void {
    const target = clamp(semitones, -48, 48);
    const from = 2 ** (live.currentSemitones / 12);
    const to = 2 ** (target / 12);
    try {
      voice.source.playbackRate.setValueAtTime(from, time);
      if (glide > 0) voice.source.playbackRate.linearRampToValueAtTime(to, time + glide);
      else voice.source.playbackRate.setValueAtTime(to, time);
      const changes = voice.rateChanges ?? (voice.rateChanges = []);
      changes.push({ time, rate: from });
      changes.push(glide > 0 ? { time: time + glide, rate: to, linear: true } : { time, rate: to });
      changes.sort((a, b) => a.time - b.time);
      live.currentSemitones = target;
    } catch (error) {
      console.warn('[SP-M8x AudioEngine] Skipped a live pitch change:', error);
    }
  }

  public releaseVoiceAt(voiceId: string, time: number): void {
    this.stopVoiceAt(voiceId, time, 0.004, true, true);
  }

  /** Kill (Stage 4.4e-3): cuts the voice at `time` with a 4 ms fade, ignoring the release. */
  public killVoiceAt(voiceId: string, time: number): void {
    this.stopVoiceAt(voiceId, time, 0.004, false, false);
  }

  public releaseGatedVoice(voiceId: string, time: number, useAdsrRelease = true): void {
    const voice = this.activeVoices.get(voiceId);
    if (!voice || !voice.gated) return;
    if (time < voice.startTime) {
      this.stopVoice(voiceId);
      return;
    }
    this.stopVoiceAt(voiceId, time, 0.004, true, useAdsrRelease);
  }

  public releaseTrackGatedVoicesAt(padId: string, trackIndex: number, time: number): void {
    for (const [voiceId, voice] of this.activeVoices) {
      if (
        voice.padId === padId &&
        voice.trackIndex === trackIndex &&
        voice.gated &&
        voice.startTime <= time
      ) {
        this.releaseGatedVoice(voiceId, time);
      }
    }
  }

  public stopGatedVoices(): void {
    const now = this.ctx?.currentTime ?? 0;
    for (const [voiceId, voice] of this.activeVoices) {
      if (voice.gated && voice.slot.generationId === voice.generationId) {
        this.releaseGatedVoice(voiceId, now);
      }
    }
  }

  public stopAllVoices(): void {
    for (const [voiceId, voice] of this.activeVoices) {
      this.releaseVoice(voiceId, voice);
    }
  }

  public setMasterVolume(volume: number): void {
    this.masterVolume = clamp(volume, 0, 1);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.01);
    }
  }

  public setTrackVolume(trackIndex: number, volume: number): void {
    if (
      !Number.isInteger(trackIndex) ||
      trackIndex < 0 ||
      trackIndex >= 8 ||
      !Number.isFinite(volume)
    ) {
      throw new Error('Invalid track volume.');
    }
    const value = clamp(volume, 0, 1);
    // A MIXER fader move sets the track now, over any VT command in force.
    this.mixerTrackVolumes[trackIndex] = value;
    this.applyTrackVolume(trackIndex, value, this.ctx?.currentTime);
    this.emitLiveTrackVolumes();
  }

  private applyTrackVolume(trackIndex: number, value: number, at: number | undefined): void {
    this.trackVolumes[trackIndex] = value;
    const now = this.ctx?.currentTime;
    if (now === undefined || at === undefined) return;
    for (const voice of this.activeVoices.values()) {
      if (voice.trackIndex !== trackIndex || voice.slot.generationId !== voice.generationId) {
        continue;
      }
      const time = Math.max(now, at, voice.startTime);
      holdAudioParam(voice.slot.trackGain.gain, time);
      voice.slot.trackGain.gain.setTargetAtTime(value * this.heardFactor(trackIndex, voice.padId), time, 0.005);
    }
  }

  /** Step 8: 1 when a hit on this track and pad is heard under the live mutes / solos, else 0. */
  private heardFactor(trackIndex: number, padId: string): number {
    return isHeard(this.performanceMutes, trackIndex, padId) ? 1 : 0;
  }

  public getPerformanceMutes(): PerformanceMutes {
    return this.performanceMutes;
  }

  /** Step 8: new live mutes / solos; ringing voices follow at once with a 5 ms fade (no click). */
  public setPerformanceMutes(next: PerformanceMutes): void {
    this.performanceMutes = next;
    const now = this.ctx?.currentTime;
    if (now !== undefined) {
      for (const voice of this.activeVoices.values()) {
        if (voice.slot.generationId !== voice.generationId) continue;
        const time = Math.max(now, voice.startTime);
        holdAudioParam(voice.slot.trackGain.gain, time);
        voice.slot.trackGain.gain.setTargetAtTime(
          this.trackVolumes[voice.trackIndex] * this.heardFactor(voice.trackIndex, voice.padId), time, 0.005);
      }
    }
    for (const listener of this.performanceMuteListeners) listener(next);
  }

  public subscribePerformanceMutes(listener: (state: PerformanceMutes) => void): () => void {
    this.performanceMuteListeners.add(listener);
    return () => { this.performanceMuteListeners.delete(listener); };
  }

  /** Track volumes as they play now (MIXER faders moved by VT commands). */
  public getLiveTrackVolumes(): readonly number[] {
    return [...this.trackVolumes];
  }

  public subscribeLiveTrackVolumes(listener: (volumes: readonly number[]) => void): () => void {
    this.liveTrackVolumeListeners.add(listener);
    return () => { this.liveTrackVolumeListeners.delete(listener); };
  }

  private emitLiveTrackVolumes(): void {
    if (this.liveTrackVolumeListeners.size === 0) return;
    const volumes = [...this.trackVolumes];
    for (const listener of this.liveTrackVolumeListeners) listener(volumes);
  }

  /** MIXER DJ filter CUT (00-FF, 80 = off): where MST's DJ filter rests. An edit moves it now. */
  public setDjFilterCut(position: number): void {
    if (!Number.isFinite(position)) throw new RangeError('DJ filter CUT must be finite.');
    this.djFilterCut = Math.max(0, Math.min(255, Math.round(position)));
    this.liveDjFilterCut = this.djFilterCut;
    this.macroBuses?.MST.setFilterRest(this.liveDjFilterCut);
  }

  public getLiveDjFilterCut(): number {
    return this.liveDjFilterCut;
  }

  /**
   * MIXER commands from a phrase or table row, at that row's time (2026-12-13): DJC moves MST's DJ
   * filter, DJR / DJT the DJ filter's RES / TYPE on every bus (not saved), VTn track n's volume.
   */
  public scheduleMixerChange(change: MixerFxChange, time: number): void {
    const now = this.ctx?.currentTime;
    const at = now === undefined ? time : Math.max(time, now);
    if (change.djCut !== undefined && Number.isFinite(change.djCut)) {
      this.liveDjFilterCut = Math.max(0, Math.min(255, Math.round(change.djCut)));
      if (now !== undefined) this.macroBuses?.MST.setFilterRest(this.liveDjFilterCut, at);
    }
    for (const bus of Object.values(this.macroBuses ?? {})) {
      if (now === undefined) break;
      if (change.djRes !== undefined && Number.isFinite(change.djRes)) bus.setControl('filterDrive', 1, change.djRes / 255, at);
      if (change.djType !== undefined && Number.isFinite(change.djType)) bus.setControl('filterDrive', 3, Math.min(2, change.djType) / 2, at);
    }
    if (change.tracks) {
      for (const [key, value] of Object.entries(change.tracks)) {
        const track = Number(key);
        if (!Number.isInteger(track) || track < 0 || track >= 8 || value === undefined || !Number.isFinite(value)) continue;
        this.applyTrackVolume(track, Math.max(0, Math.min(255, value)) / 255, at);
      }
      this.emitLiveTrackVolumes();
    }
  }

  /** STOP: the DJ filter and track volumes go back to the MIXER and saved CTRL values. */
  public resetMixerCommands(): void {
    this.liveDjFilterCut = this.djFilterCut;
    this.macroBuses?.MST.setFilterRest(this.liveDjFilterCut);
    for (const bus of Object.values(this.macroBuses ?? {})) {
      bus.setControl('filterDrive', 1, this.macroFxControls.filterDrive[0]);
      bus.setControl('filterDrive', 3, this.macroFxControls.filterDrive[2]);
    }
    const now = this.ctx?.currentTime;
    this.mixerTrackVolumes.forEach((value, track) => this.applyTrackVolume(track, value, now));
    this.emitLiveTrackVolumes();
  }

  /** TAPE STOP / BACK SPIN punch-in (live-only, 2026-12-13): intensity < 0.5 tape stop, above back spin. */
  public engageTapeStop(bus: FxBus, intensity: number): void {
    if (!this.macroBuses) throw new Error('Audio engine is not initialized.');
    this.macroBuses[bus].engageLiveFx('tapeStop', intensity);
  }

  public releaseTapeStop(bus: FxBus): void {
    const target = this.macroBuses?.[bus];
    if (target?.getActiveLiveFx() === 'tapeStop') target.releaseLiveFx();
  }

  public setPadVolume(padId: string, volume: number): void {
    if (!Number.isFinite(volume)) throw new Error('Invalid pad volume.');
    const value = clamp(volume, 0, 1) * this.getPadNormalization(padId);
    const now = this.ctx?.currentTime;
    if (now === undefined) return;
    for (const voice of this.activeVoices.values()) {
      if (voice.padId !== padId || voice.slot.generationId !== voice.generationId) continue;
      const time = Math.max(now, voice.startTime);
      holdAudioParam(voice.slot.padGain.gain, time);
      voice.slot.padGain.gain.setTargetAtTime(value, time, 0.005);
    }
  }

  /**
   * Schedules instrument modulators (Stage 4.3) as curves on this voice's own params.
   * Curves start just after the note start, so they never collide with the start-time
   * values; a destination that already has later automation (e.g. a table PAN opcode)
   * is skipped for this note instead of failing the note.
   */
  private scheduleModulators(
    modulators: readonly AnyResolvedModulator[] | undefined,
    basePan: number,
    startTime: number,
    lfoWindow: number,
    params: Record<AnyResolvedModulator['destination'], AudioParam | undefined>,
  ): NonNullable<ActiveVoice['modRelease']> {
    const releases: NonNullable<ActiveVoice['modRelease']> = [];
    if (!modulators || modulators.length === 0) return releases;
    const curveStart = startTime + MOD_CURVE_START_OFFSET;
    const curves = buildModCurves(modulators, basePan, { noteStart: startTime, lfoWindow });
    const scheduled = curves.filter((curve) => {
      const param = params[curve.destination];
      if (!param || typeof param.setValueCurveAtTime !== 'function') return false;
      try {
        param.setValueCurveAtTime(curve.values, curveStart, curve.duration);
        return true;
      } catch (error) {
        console.warn(`[SP-M8x AudioEngine] Skipped ${curve.destination} modulation for this note:`, error);
        return false;
      }
    });
    // Releases are built now and scheduled on let-go or OFF (Stage 4.4e-5).
    for (const release of buildModReleaseCurves(modulators, scheduled, basePan)) {
      const param = params[release.destination];
      if (!param) continue;
      releases.push({ param, values: release.values, duration: release.duration, notBefore: curveStart + release.notBefore });
    }
    return releases;
  }

  /** Live resonance change for a pad's sounding voices; new notes take it from the instrument. */
  public setPadResonance(padId: string | number, resonance: number): void {
    if (!Number.isFinite(resonance)) throw new Error('Invalid resonance.');
    const key = normalizePadKey(padId);
    const q = resonanceToQ(resonance);
    const now = this.ctx?.currentTime;
    if (now === undefined) return;
    for (const [voiceId, voice] of this.activeVoices) {
      if (voice.padId !== key) continue;
      const pair = this.voiceFilters.get(voiceId);
      if (pair) {
        holdAudioParam(pair.lpf.Q, now);
        pair.lpf.Q.setTargetAtTime(q, now, 0.01);
      }
    }
  }

  /** Live pan change for a pad's sounding voices; new notes take it from the instrument. */
  /** T3: a pad's DEL send (0-255); notes already ringing glide to it. */
  public setPadDelaySend(padId: string, send: number): void {
    if (!Number.isFinite(send)) throw new Error('Invalid DEL send.');
    const key = normalizePadKey(padId);
    const value = Math.max(0, Math.min(255, Math.round(send)));
    if (this.padDelaySends.get(key) === value) return;
    this.padDelaySends.set(key, value);
    const now = this.ctx?.currentTime;
    if (now === undefined) return;
    for (const voice of this.activeVoices.values()) {
      if (voice.padId !== key || voice.slot.generationId !== voice.generationId) continue;
      const time = Math.max(now, voice.startTime);
      holdAudioParam(voice.slot.sendGain.gain, time);
      voice.slot.sendGain.gain.setTargetAtTime(sendLevelGain(value), time, 0.005);
    }
  }

  /** T3: the shared delay's TIME L:R, FEEDBACK and RETURN, at this tempo. */
  public setSendDelay(settings: SendDelaySettings, bpm: number): void {
    const previous = this.sendDelaySettings;
    this.sendDelaySettings = normalizeSendDelay(settings);
    if (Number.isFinite(bpm) && bpm > 0) this.sendDelayBpm = bpm;
    // A MIXER edit moves those settings now; settings commands changed and the MIXER did not stay.
    for (const key of ['timeL', 'timeR', 'feedback', 'ret'] as const) {
      if (this.sendDelaySettings[key] !== previous[key]) this.liveSendDelay[key] = this.sendDelaySettings[key];
    }
    if (this.sendDelay && this.ctx) this.sendDelay.apply(this.liveSendDelay, this.sendDelayBpm, this.ctx.currentTime);
  }

  /** T5: sidechain settings and tempo (HOLD / RELEASE / OFFSET are in ticks). */
  public setSidechain(settings: SidechainSettings, bpm: number): void {
    this.sidechain = normalizeSidechain(settings);
    if (Number.isFinite(bpm) && bpm > 0) this.sidechainBpm = bpm;
    if (this.sidechain.sourceKind === 'off') this.duckTriggers = [];
  }

  /** T5: the duck level now (1 = untouched), for the pop-up meter. */
  public getSidechainLevel(): number {
    const now = this.ctx?.currentTime;
    if (now === undefined || this.duckTriggers.length === 0) return 1;
    const timing = sidechainTiming(this.sidechain, this.sidechainBpm);
    let level = 1;
    for (const trigger of this.duckTriggers) level = Math.min(level, duckValueAt(trigger, timing, this.sidechain.shape, now));
    return level;
  }

  /** T5: dip one voice's duck gain for one hit. */
  private applyDuck(voice: ActiveVoice, trigger: DuckTrigger, timing: SidechainTiming, now: number): void {
    const param = voice.slot.duckGain.gain;
    const start = Math.max(trigger.time, now);
    const floor = Math.max(0.0001, 1 - trigger.amount);
    const bottom = start + timing.attack;
    const releaseStart = bottom + timing.hold;
    holdAudioParam(param, start);
    param.linearRampToValueAtTime(floor, bottom);
    param.setValueAtTime(floor, releaseStart);
    try {
      param.setValueCurveAtTime(fillReleaseCurve(this.duckCurve, floor, this.sidechain.shape), releaseStart, timing.release);
    } catch {
      param.linearRampToValueAtTime(1, releaseStart + timing.release);
    }
  }

  /** T5: after a voice starts, register it as a sidechain hit or duck it if it is a target. */
  private sidechainOnTrigger(voiceId: string, voice: ActiveVoice, velocity: number): void {
    const settings = this.sidechain;
    const now = this.ctx?.currentTime;
    if (settings.sourceKind === 'off' || now === undefined) return;
    const timing = sidechainTiming(settings, this.sidechainBpm);
    this.duckTriggers = this.duckTriggers.filter((trigger) => duckEnd(trigger, timing) > now);
    if (isSidechainSource(settings, voice.padId, voice.trackIndex)) {
      const amount = sidechainAmount(settings, velocity);
      if (amount <= 0) return;
      const trigger = { time: Math.max(now, voice.startTime + timing.offset), amount, track: voice.trackIndex, voiceId };
      if (this.duckTriggers.length >= 16) this.duckTriggers.shift();
      this.duckTriggers.push(trigger);
      for (const [id, target] of this.activeVoices) {
        if (id === voiceId || target.slot.generationId !== target.generationId) continue;
        if (!isSidechainTarget(settings, target.trackIndex, trigger.track)) continue;
        if (target.stopTime !== undefined && target.stopTime <= trigger.time) continue;
        this.applyDuck(target, trigger, timing, now);
      }
      return;
    }
    // A target note starting inside a dip starts ducked, then follows the dips still to come.
    const param = voice.slot.duckGain.gain;
    const start = voice.startTime;
    let level = 1;
    let deepest: DuckTrigger | null = null;
    for (const trigger of this.duckTriggers) {
      if (!isSidechainTarget(settings, voice.trackIndex, trigger.track) || trigger.time > start) continue;
      const value = duckValueAt(trigger, timing, settings.shape, start);
      if (value < level) { level = value; deepest = trigger; }
    }
    if (deepest) {
      holdAudioParam(param, start);
      param.setValueAtTime(level, start);
      param.linearRampToValueAtTime(1, Math.max(start + 0.001, duckEnd(deepest, timing)));
    }
    for (const trigger of this.duckTriggers) {
      if (trigger.time > start && isSidechainTarget(settings, voice.trackIndex, trigger.track)) this.applyDuck(voice, trigger, timing, now);
    }
  }

  /** T3b: VDE / XDF / XDT / XDL / XDR from a phrase or table row, at that row's time. */
  public scheduleSendDelayChange(change: SendFxChange, time: number): void {
    for (const key of ['timeL', 'timeR', 'feedback', 'ret'] as const) {
      const value = change[key];
      if (value !== undefined && Number.isFinite(value)) this.liveSendDelay[key] = Math.max(0, Math.min(255, Math.round(value)));
    }
    if (!this.sendDelay || !this.ctx) return;
    this.sendDelay.apply(this.liveSendDelay, this.sendDelayBpm, Math.max(time, this.ctx.currentTime));
  }

  /** T3b: STOP returns the delay to the MIXER values. */
  public resetSendDelay(): void {
    this.liveSendDelay = { ...this.sendDelaySettings };
    if (this.sendDelay && this.ctx) this.sendDelay.apply(this.liveSendDelay, this.sendDelayBpm, this.ctx.currentTime);
  }

  public setPadPan(padId: string, pan: number): void {
    if (!Number.isFinite(pan)) throw new Error('Invalid pad pan.');
    const value = clamp(pan, -1, 1);
    const now = this.ctx?.currentTime;
    if (now === undefined) return;
    for (const voice of this.activeVoices.values()) {
      if (voice.padId !== padId || voice.slot.generationId !== voice.generationId) continue;
      const time = Math.max(now, voice.startTime);
      holdAudioParam(voice.slot.panner.pan, time);
      voice.slot.panner.pan.setTargetAtTime(value, time, 0.005);
    }
  }

  public setVoiceTrack(voiceId: string, trackIndex: number): void {
    if (!Number.isInteger(trackIndex) || trackIndex < 0 || trackIndex >= 8) {
      throw new Error('Invalid voice track.');
    }
    const voice = this.activeVoices.get(voiceId);
    if (!voice || !this.ctx || voice.slot.generationId !== voice.generationId) return;
    voice.trackIndex = trackIndex;
    const time = Math.max(this.ctx.currentTime, voice.startTime);
    holdAudioParam(voice.slot.trackGain.gain, time);
    voice.slot.trackGain.gain.setValueAtTime(this.trackVolumes[trackIndex] * this.heardFactor(trackIndex, voice.padId), time);
    this.setSlotBus(voice.slot, trackIndex, time);
  }

  private setSlotBus(slot: VoiceFxSlot, trackIndex: number, time: number): void {
    slot.busGains.forEach((gain, index) => {
      holdAudioParam(gain.gain, time);
      gain.gain.setValueAtTime(index === (trackIndex < 4 ? 0 : 1) ? 1 : 0, time);
    });
  }

  public setMacroFx(bus: FxBus, amounts: MacroFxAmounts, activeDuration = 0.01): void {
    if (!this.macroBuses) throw new Error('Audio engine is not initialized.');
    this.macroBuses[bus].setEffects(amounts, activeDuration);
  }

  public setMacroFxControl(effect: Exclude<MacroFx, 'mute'>, control: MacroFxControl, value: number): void {
    if (!Number.isFinite(value)) throw new RangeError('Macro FX control must be finite.');
    const normalized = Math.max(0, Math.min(1, value));
    this.macroFxControls[effect][control - 1] = normalized;
    for (const bus of Object.values(this.macroBuses ?? {})) {
      bus.setControl(effect, control, normalized);
    }
  }

  public getMacroFxControls(): MacroFxControls {
    return {
      filterDrive: [...this.macroFxControls.filterDrive],
      lofi: [...this.macroFxControls.lofi],
      chorus: [...this.macroFxControls.chorus],
    };
  }

  /** Latest analyser window only; short peaks between reads can be missed. */
  public getOutputPeak(): number {
    if (!this.outputMeters || this.ctx?.state !== 'running') return 0;
    let peak = 0;
    for (const meter of this.outputMeters) {
      meter.getFloatTimeDomainData(this.meterSamples);
      for (let i = 0; i < this.meterSamples.length; i++) {
        peak = Math.max(peak, Math.abs(this.meterSamples[i]));
      }
    }
    return peak;
  }

  private startVoice(
    source: AudioBufferSourceNode,
    gainNode: GainNode,
    padId: string,
    offset: number,
    duration: number | undefined,
    loop: boolean,
    scheduledTime?: number,
    panner?: StereoPannerNode,
    rateChanges?: { time: number; rate: number }[],
    baseRate?: number,
    gainChanges?: { time: number; gain: number }[],
    slot?: VoiceFxSlot,
    trackIndex = 0,
    gated = false,
    chokeGroup: number | null = null,
    playbackPosition?: ActiveVoice['playbackPosition'],
  ): string | null {
    const context = this.ctx;
    if (!context || !slot) return null;

    const voiceId = `spm8x_${padId}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    const startTime =
      scheduledTime !== undefined ? Math.max(context.currentTime, scheduledTime) : context.currentTime;
    const voice: ActiveVoice = {
      source,
      gainNode,
      panner,
      padId,
      startTime,
      offset,
      end: duration === undefined ? (source.buffer?.duration ?? offset) : offset + duration,
      loop,
      playbackRate: baseRate ?? source.playbackRate.value,
      rateChanges,
      gainChanges,
      slot,
      generationId: slot.generationId,
      trackIndex,
      gated,
      chokeGroup,
      playbackPosition,
    };
    this.activeVoices.set(voiceId, voice);
    this.slotOwners.set(slot, voiceId);

    source.onended = () => this.disposeVoice(voiceId, voice);

    try {
      if (loop || duration === undefined) {
        source.start(startTime, offset);
      } else {
        source.start(startTime, offset, duration);
      }
      this.notifyVoiceChanges();
      return voiceId;
    } catch (error) {
      this.activeVoices.delete(voiceId);
      if (this.slotOwners.get(slot) === voiceId) this.slotOwners.delete(slot);
      source.disconnect();
      console.error('[SP-M8x AudioEngine] Could not start voice:', error);
      return null;
    }
  }

  /** Disconnects a finished voice and frees its filters and slot (Stage 3.9). */
  private disposeVoice(voiceId: string, voice: ActiveVoice): void {
    voice.source.disconnect();
    const filterPair = this.voiceFilters.get(voiceId);
    if (filterPair) {
      filterPair.hpf.disconnect();
      filterPair.lpf.disconnect();
      filterPair.colour?.forEach((node) => node.disconnect());
      this.voiceFilters.delete(voiceId);
    }
    const slot = voice.slot;
    if (slot.generationId === voice.generationId && this.slotOwners.get(slot) === voiceId) {
      this.slotOwners.delete(slot);
      slot.padId = null;
    }
    if (this.activeVoices.delete(voiceId)) this.notifyVoiceChanges();
  }

  private releaseVoice(voiceId: string, voice: ActiveVoice): void {
    if (voice.stopTime !== undefined && voice.stopTime <= (this.ctx?.currentTime ?? 0)) return;
    try {
      if (this.ctx) {
        const now = this.ctx.currentTime;
        if (voice.startTime > now) {
          voice.stopTime = now;
          this.notifyVoiceChanges();
          voice.source.stop(now);
          return;
        }
        if (voice.slot.generationId !== voice.generationId) {
          voice.stopTime = now;
          this.notifyVoiceChanges();
          voice.source.stop(now);
          return;
        }
        const fade = voice.envelope ? clamp(voice.envelope.releaseTime, 0.001, 5) : 0.01;
        voice.stopTime = now;
        this.notifyVoiceChanges();
        this.pinVoiceLevel(voice, now);
        voice.gainNode.gain.linearRampToValueAtTime(0, now + fade);
        voice.source.stop(now + fade);
        return;
      } else {
        voice.source.stop();
      }
    } catch (error) {
      console.warn('[SP-M8x AudioEngine] Could not stop voice:', error);
      this.disposeVoice(voiceId, voice);
    }
  }

  private notifyVoiceChanges(): void {
    for (const listener of this.voiceListeners) {
      try {
        listener();
      } catch (error) {
        console.error('[SP-M8x AudioEngine] Voice listener failed:', error);
      }
    }
  }

  private reportOverload(message: string): void {
    console.warn(`[SP-M8x AudioEngine] ${message}`);
    for (const listener of this.overloadListeners) listener(message);
  }
}

/** The master's character stage, joined up: glue compressor -> makeup trim -> light peak tape -> fast peak compressor. */
function createMasterCharacter(context: BaseAudioContext): { glue: DynamicsCompressorNode; limiter: DynamicsCompressorNode } {
  const glue = context.createDynamicsCompressor();
  glue.threshold.value = MASTER_GLUE_THRESHOLD_DB;
  glue.knee.value = 6;
  glue.ratio.value = MASTER_GLUE_RATIO;
  glue.attack.value = 0.003;
  glue.release.value = 0.15;
  // Web Audio adds automatic makeup gain to every compressor; this trim takes it back out.
  const trim = context.createGain();
  trim.gain.setValueAtTime(MASTER_GLUE_MAKEUP_TRIM, context.currentTime);
  const tape = context.createWaveShaper();
  tape.curve = makeTapePeakCurve();
  tape.oversample = '2x';
  const limiter = createMasterLimiterNode(context);
  glue.connect(trim).connect(tape).connect(limiter);
  return { glue, limiter };
}

/**
 * Fast peak compressor at the end of the character stage (not a true brickwall:
 * DynamicsCompressor has no guaranteed ceiling). The safety clamp after master
 * volume catches what passes. Threshold -0.5 dBFS, hard knee, 20:1, 3ms/50ms.
 */
export function createMasterLimiterNode(audioCtx: BaseAudioContext): DynamicsCompressorNode {
  const limiter = audioCtx.createDynamicsCompressor();

  limiter.threshold.setValueAtTime(-0.5, audioCtx.currentTime);
  limiter.knee.setValueAtTime(0.0, audioCtx.currentTime);
  limiter.ratio.setValueAtTime(20.0, audioCtx.currentTime);
  limiter.attack.setValueAtTime(0.003, audioCtx.currentTime);
  limiter.release.setValueAtTime(0.050, audioCtx.currentTime);

  return limiter;
}

/**
 * Sigmoid soft-clip / feedback safety clamp stage (< 0.92).
 * Protects against runaway resonance in voice filter / FX feedback loops.
 * 4x oversampling for linear interpolation accuracy.
 */
export function createSafetySaturationNode(audioCtx: BaseAudioContext): WaveShaperNode {
  const shaper = audioCtx.createWaveShaper();
  shaper.curve = makeSafetyClampCurve();
  shaper.oversample = '4x';
  return shaper;
}

export const audioEngine = new AudioEngine();
export default audioEngine;