/**
 * SP-M8x Hybrid Music Production Suite
 * trackerBridge.ts — Connects Tracker Playhead Steps to Sampler Audio Triggers
 */

import { audioEngine, type PunchInCommand, type VoiceModulation } from '../audio/audioEngine';
import { instrumentIdToPadId } from '../sampler/padIds';
import { rangeFromPercent } from '../sampler/sampleRange';
import { sliceRange } from '../sampler/gridSlices';
import {
  projectController,
  type PunchInSlotFxCode,
  type TableStep,
  type TrackerStepItem,
  type VoiceSlotFxCode,
} from '../project/projectController';
import type { VoiceFxCommand } from '../fx/VoiceFxPool';
import { resolveModulators } from '../project/instruments';
import type { PlyMode, TriggerMode } from '../types';

export type PadPlaybackMode = 'one-shot' | 'gate' | 'loop' | string;

export interface RmxScope {
  stepIndex: number;
  firstTrack: number;
  lastTrack: number;
}

export interface BridgeStepEvent {
  note?: string;
  instrumentId?: number | string | null;
  padId?: number | string | null;
  velocity?: number;
  subTickOffset?: number;
  playMode?: PadPlaybackMode;
  triggerMode?: TriggerMode;
  plyMode?: PlyMode;
  loopStartFrame?: number;
  sliceIndex?: number;
  sliceStartFrame?: number;
  sliceEndFrame?: number;
  isReversed?: boolean;
  followPadRange?: boolean;
  fx?: string;
  fxValue?: number;
  fx2?: string;
  fx2Value?: number;
  fx3?: string;
  fx3Value?: number;
}

export interface PadSettings {
  buffer?: AudioBuffer | null;
  startPct?: number;
  endPct?: number;
  pitch?: number;
  playbackMode?: PadPlaybackMode;
  triggerMode?: TriggerMode;
  plyMode?: PlyMode;
  loopStartFrame?: number;
  sliceMarkers?: number[];
  targetTrack?: number;
}

export type PadSettingsProvider = (padId: string) => PadSettings | null | undefined;

const SUBTICKS_PER_STEP = 8;
const VOICE_CODES = new Set<string>(['FL', 'DL', 'PS', 'OFF']);
const PUNCH_IN_CODES = new Set<string>(['PM', 'LF', 'BC', 'OFF']);

const NOTE_SEMITONES: Record<string, number> = {
  C: 0,
  'C#': 1,
  DB: 1,
  D: 2,
  'D#': 3,
  EB: 3,
  E: 4,
  F: 5,
  'F#': 6,
  GB: 6,
  G: 7,
  'G#': 8,
  AB: 8,
  A: 9,
  'A#': 10,
  BB: 10,
  B: 11,
};

const toInstrumentNumberOrNull = (raw: number | string | null | undefined): number | null => {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
};

// Preserve full -8..+8 signed offset even at loop boundaries so -8 never collapses to 0.
function clampSubTickOffset(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  return Math.max(-8, Math.min(8, Math.round(raw)));
}

const clampFxValue = (raw: unknown): number | undefined =>
  typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(127, Math.round(raw))) : undefined;

function normalizeVoiceFxCode(raw: unknown): VoiceSlotFxCode | undefined {
  if (typeof raw !== 'string' || raw === '' || raw === '00') return undefined;
  if (raw === 'DR') return 'OFF';
  return VOICE_CODES.has(raw) ? (raw as VoiceSlotFxCode) : undefined;
}

function normalizePunchInFxCode(raw: unknown): PunchInSlotFxCode | undefined {
  if (typeof raw !== 'string' || raw === '' || raw === '00') return undefined;
  return PUNCH_IN_CODES.has(raw) ? (raw as PunchInSlotFxCode) : undefined;
}

function toVoiceFxCommand(rawCode: unknown, rawValue: unknown): VoiceFxCommand | undefined {
  const code = normalizeVoiceFxCode(rawCode);
  if (!code) return undefined;
  const value = clampFxValue(rawValue);
  return value === undefined ? { code } : { code, value };
}

function toPunchInCommand(rawCode: unknown, rawValue: unknown): PunchInCommand | undefined {
  const code = normalizePunchInFxCode(rawCode);
  if (!code) return undefined;
  const value = clampFxValue(rawValue);
  return value === undefined ? { code } : { code, value };
}

export function getNormalizedTableStepIndex(currentStep: number): number {
  return Math.max(0, Math.floor(currentStep)) * SUBTICKS_PER_STEP;
}

export function noteToSemitoneOffset(note: string): number {
  if (typeof note !== 'string') return 0;
  const trimmed = note.trim().toUpperCase();
  if (!trimmed || trimmed === '---' || trimmed === 'OFF') return 0;

  const numeric = Number(trimmed);
  if (Number.isFinite(numeric)) {
    const rounded = Math.round(numeric);
    // Preserve existing numeric behavior: treat 49..127 as MIDI relative to C4 (60), otherwise keep as offset.
    return rounded > 48 && rounded <= 127 ? rounded - 60 : rounded;
  }

  // Natural-note hyphen '-' is an accidental placeholder; octave digits are non-negative.
  const match = /^([A-G])([#B-]?)(-?\d+)$/.exec(trimmed);
  if (!match) return 0;

  const [, letter, accidental, octaveStr] = match;
  const octave = Number(octaveStr);
  if (!Number.isFinite(octave) || octave < 0) return 0;

  let noteKey = letter;
  if (accidental === '#') {
    noteKey = `${letter}#`;
  } else if (accidental === 'B') {
    noteKey = `${letter}B`;
  }

  const pitchClass = NOTE_SEMITONES[noteKey];
  if (pitchClass === undefined) return 0;

  return (octave - 4) * 12 + pitchClass;
}

function resolveEventRange(
  settings: PadSettings,
  buffer: AudioBuffer,
  event: BridgeStepEvent | undefined,
  sliceIndex?: number,
): { start: number; end: number } | null {
  const followPadRange = event?.followPadRange !== false && sliceIndex === undefined;
  if (
    !followPadRange &&
    event &&
    typeof event.sliceStartFrame === 'number' &&
    typeof event.sliceEndFrame === 'number' &&
    Number.isFinite(event.sliceStartFrame) &&
    Number.isFinite(event.sliceEndFrame)
  ) {
    const start = Math.max(0, Math.min(buffer.length - 1, Math.round(event.sliceStartFrame)));
    const end = Math.max(start + 1, Math.min(buffer.length, Math.round(event.sliceEndFrame)));
    return { start, end };
  }
  if (sliceIndex !== undefined && Array.isArray(settings.sliceMarkers)) {
    return sliceRange(settings.sliceMarkers, sliceIndex, buffer.length);
  }
  const startPct = typeof settings.startPct === 'number' && Number.isFinite(settings.startPct) ? settings.startPct : 0;
  const endPct = typeof settings.endPct === 'number' && Number.isFinite(settings.endPct) ? settings.endPct : 100;
  return rangeFromPercent(startPct, endPct, buffer.length);
}

function buildTableModulation(
  tableId: number | null | undefined,
  stepIndex: number,
  stepDuration: number,
): VoiceModulation[] | undefined {
  if (tableId === null || tableId === undefined) return undefined;
  const tables = projectController.getState().tracker.tables;
  if (!Array.isArray(tables)) return undefined;
  const table = tables.find((item) => item.id === tableId);
  if (!table || !Array.isArray(table.steps) || table.steps.length === 0) return undefined;

  const baseTick = getNormalizedTableStepIndex(stepIndex);
  const subTickSec = Math.max(0.001, stepDuration / SUBTICKS_PER_STEP);
  const modulation: VoiceModulation[] = [];

  for (let sub = 0; sub < SUBTICKS_PER_STEP; sub++) {
    const rawIdx = (baseTick + sub) % table.steps.length;
    const row: TableStep | undefined = table.steps[rawIdx];
    if (!row) continue;

    const fx = toVoiceFxCommand(row.fx, row.fxValue);
    const fx2 = toVoiceFxCommand(row.fx2, row.fx2Value);
    const punchIn = toPunchInCommand(row.fx3, row.fx3Value);
    const semitoneOffset = typeof row.pitch === 'number' && Number.isFinite(row.pitch) ? row.pitch : undefined;
    const volume =
      typeof row.volume === 'number' && Number.isFinite(row.volume)
        ? Math.max(0, Math.min(1, row.volume / 127))
        : undefined;

    if (fx !== undefined || fx2 !== undefined || punchIn !== undefined || semitoneOffset !== undefined || volume !== undefined) {
      const tickOffset = clampSubTickOffset(row.subTickOffset);
      const offsetSec = Math.max(0, sub * subTickSec + (tickOffset * subTickSec) / SUBTICKS_PER_STEP);
      modulation.push({
        offset: offsetSec,
        ...(semitoneOffset !== undefined ? { semitoneOffset } : {}),
        ...(volume !== undefined ? { volume } : {}),
        ...(fx !== undefined ? { fx } : {}),
        ...(fx2 !== undefined ? { fx2 } : {}),
        ...(punchIn !== undefined ? { punchIn } : {}),
      });
    }
  }

  return modulation.length > 0 ? modulation : undefined;
}

export class TrackerBridge {
  private provider: PadSettingsProvider | null = null;
  private activeGateVoices = new Map<string, (time?: number) => void>();

  setPadSettingsProvider(provider: PadSettingsProvider | null): void {
    this.provider = provider;
    if (!provider) this.stopAllGateVoices();
  }

  triggerEvent(
    step: TrackerStepItem,
    time: number,
    trackIndex = 0,
    event?: BridgeStepEvent,
    stepDuration = 0.125,
    _boundary = false,
    stepIndex = 0,
  ): void {
    const note = event?.note ?? step.note;
    const rawInstrumentId = toInstrumentNumberOrNull(event?.instrumentId ?? event?.padId ?? step.instrumentId);
    if (!note || note === '---' || rawInstrumentId === null) return;

    const padId = instrumentIdToPadId(rawInstrumentId);
    if (!padId) return;

    const ctx = audioEngine.getContext();
    const safeDuration = Math.max(0.001, stepDuration);
    const clampedOffset = clampSubTickOffset(event?.subTickOffset ?? step.subTickOffset);
    const baseTime = Number.isFinite(time) ? time : (ctx?.currentTime ?? 0);
    const shiftedTime = baseTime + (clampedOffset * safeDuration) / SUBTICKS_PER_STEP;

    if (ctx && shiftedTime < ctx.currentTime - safeDuration) return;
    const when = ctx ? Math.max(ctx.currentTime, shiftedTime) : Math.max(0, shiftedTime);

    const settings = this.provider?.(padId);
    const routedTrack =
      typeof settings?.targetTrack === 'number' && Number.isFinite(settings.targetTrack)
        ? Math.max(0, Math.min(7, Math.floor(settings.targetTrack)))
        : Math.max(0, Math.min(7, Math.floor(trackIndex)));

    if (note === 'OFF') {
      audioEngine.releaseTrackGatedVoicesAt(padId, routedTrack, when);
      this.stopGateVoice(`${routedTrack}:${padId}`, when);
      return;
    }

    const buffer = settings?.buffer ?? audioEngine.getPadBuffer(padId);
    if (!buffer || !ctx) return;

    const semitoneOffset = noteToSemitoneOffset(note);
    const legacyMode = event?.playMode ?? settings?.playbackMode ?? 'one-shot';
    const isReversed = Boolean(event?.isReversed);
    const triggerMode = event?.triggerMode ??
      (event?.playMode !== undefined
        ? legacyMode === 'gate' ? 'gate' : 'one-shot'
        : settings?.triggerMode ?? (legacyMode === 'gate' ? 'gate' : 'one-shot'));
    const plyMode = event?.plyMode ?? (event?.playMode === undefined ? settings?.plyMode : undefined) ??
      (legacyMode === 'loop'
        ? isReversed ? 'rev-loop' : 'fwd-loop'
        : legacyMode === 'reverse' || isReversed ? 'rev' : 'fwd');
    const velocityNorm =
      typeof event?.velocity === 'number' && Number.isFinite(event.velocity)
        ? Math.max(0, Math.min(1, event.velocity / 127))
        : typeof step.velocity === 'number' && Number.isFinite(step.velocity)
          ? Math.max(0, Math.min(1, step.velocity / 127))
          : 1;

    const range = resolveEventRange(settings ?? {}, buffer, event, step.sliceIndex ?? event?.sliceIndex);
    if (!range) return;

    const sampleRate = buffer.sampleRate || ctx.sampleRate || 44100;
    const startFrame = Math.max(0, Math.min(buffer.length - 1, range.start));
    const endFrame = Math.max(startFrame + 1, Math.min(buffer.length, range.end));

    const padData = projectController.getState().sampler.pads[padId];
    const instrument = projectController.getPadInstrument(padId);
    const gateKey = `${routedTrack}:${padId}`;
    if (triggerMode === 'gate') this.stopGateVoice(gateKey, when);

    const fx = toVoiceFxCommand(event?.fx ?? step.fx, event?.fxValue ?? step.fxValue);
    const fx2 = toVoiceFxCommand(event?.fx2 ?? step.fx2, event?.fx2Value ?? step.fx2Value);
    const punchIn = toPunchInCommand(event?.fx3 ?? step.fx3, event?.fx3Value ?? step.fx3Value);
    const modulation = buildTableModulation(step.tableId, stepIndex, safeDuration);

    const voiceId = audioEngine.triggerPad(padId, {
      sliceStart: startFrame / sampleRate,
      sliceEnd: endFrame / sampleRate,
      volume: velocityNorm,
      semitoneOffset: (settings?.pitch ?? 0) + semitoneOffset,
      plyMode,
      loopStartFrame: step.sliceIndex !== undefined || event?.sliceIndex !== undefined
        ? startFrame
        : event ? event.loopStartFrame : settings?.loopStartFrame,
      loop: plyMode.endsWith('-loop'),
      reverse: plyMode.startsWith('rev'),
      scheduledTime: when,
      modulation,
      fx,
      fx2,
      punchIn,
      trackIndex: routedTrack,
      gated: triggerMode === 'gate',
      padVolume: instrument.volume,
      fineTuneCents: instrument.fineTune,
      pan: instrument.pan,
      envelope: instrument.adsr,
      lowpassHz: instrument.lowpassHz,
      highpassHz: instrument.highpassHz,
      resonance: instrument.resonance,
      modulators: resolveModulators(instrument, projectController.getState().settings.bpm),
      chokeGroup: padData?.chokeGroup ?? null,
    });

    if (voiceId && triggerMode === 'gate') {
      this.activeGateVoices.set(gateKey, (releaseTime) => {
        audioEngine.releaseGatedVoice(voiceId, releaseTime ?? audioEngine.getContext()?.currentTime ?? when);
      });
    }
  }

  stopGateVoice(key: string, time?: number): void {
    const stop = this.activeGateVoices.get(key);
    if (!stop) return;
    this.activeGateVoices.delete(key);
    stop(time);
  }

  stopAllGateVoices(): void {
    for (const stop of this.activeGateVoices.values()) stop();
    this.activeGateVoices.clear();
  }

  cancelPending(): void {
    this.stopAllGateVoices();
  }

  scheduleStep(
    stepIndex: number,
    stepTime: number,
    duration: number,
    rmxScope: RmxScope | undefined,
    patternIndex: number,
    boundary: boolean,
    allowedTracks: ReadonlySet<number>,
  ): void {
    const state = projectController.getState();
    const pattern =
      state.tracker.patterns[patternIndex] ?? state.tracker.patterns[state.settings.activePatternIndex];
    if (!pattern) return;

    const effectiveDuration =
      typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : 0.125;

    for (let trackIdx = 0; trackIdx < pattern.tracks.length; trackIdx++) {
      const track = pattern.tracks[trackIdx];
      if (!track || !allowedTracks.has(track.id)) continue;

      const inRmxRange =
        rmxScope !== undefined && track.id >= rmxScope.firstTrack && track.id <= rmxScope.lastTrack;
      const effectiveStepIdx = inRmxRange ? rmxScope.stepIndex : stepIndex;
      const steps = track.steps;
      if (!steps || steps.length === 0) continue;
      const step = steps[effectiveStepIdx % steps.length];
      if (!step) continue;

      if (Array.isArray(step.events) && step.events.length > 0) {
        for (const ev of step.events) {
          this.triggerEvent(step, stepTime, track.id, ev as BridgeStepEvent, effectiveDuration, boundary, effectiveStepIdx);
        }
      } else {
        this.triggerEvent(step, stepTime, track.id, undefined, effectiveDuration, boundary, effectiveStepIdx);
      }
    }
  }
}

export const trackerBridge = new TrackerBridge();
export default trackerBridge;