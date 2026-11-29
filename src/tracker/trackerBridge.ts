import { audioEngine } from '../audio/audioEngine';
import { instrumentIdToPadId } from '../sampler/padIds';
import { rangeFromPercent } from '../sampler/sampleRange';
import { sliceRange } from '../sampler/gridSlices';
import type { TrackerStepItem } from '../project/projectController';

export type PadPlaybackMode = 'one-shot' | 'gate' | 'loop' | string;

export interface BridgeStepEvent {
  note?: string;
  instrumentId?: number | string | null;
  padId?: number | string | null;
  velocity?: number;
  subTickOffset?: number;
  playMode?: PadPlaybackMode;
  sliceIndex?: number;
  sliceStartFrame?: number;
  sliceEndFrame?: number;
  isReversed?: boolean;
}

export interface PadSettings {
  buffer?: AudioBuffer | null;
  startPct?: number;
  endPct?: number;
  pitch?: number;
  playbackMode?: PadPlaybackMode;
  sliceMarkers?: number[];
  targetTrack?: number;
}

export type PadSettingsProvider = (padId: string) => PadSettings | null | undefined;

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

function toInstrumentNumberOrNull(raw: number | string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function noteToSemitoneOffset(note: string): number {
  const trimmed = note.trim().toUpperCase();
  if (!trimmed || trimmed === '---' || trimmed === 'OFF') return 0;
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric)) return Math.round(numeric);
  const match = /^([A-G][#B]?)(-?\d+)$/.exec(trimmed);
  if (!match) return 0;
  const pitchClass = NOTE_SEMITONES[match[1]];
  const octave = Number(match[2]);
  if (pitchClass === undefined || !Number.isFinite(octave)) return 0;
  // C4 (octave 4, pitchClass 0) = 0 semitone offset
  return (octave - 4) * 12 + pitchClass;
}

function resolveEventRange(
  settings: PadSettings,
  buffer: AudioBuffer,
  event: BridgeStepEvent | undefined,
  sliceIndex?: number,
): { start: number; end: number } | null {
  if (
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

export class TrackerBridge {
  private provider: PadSettingsProvider | null = null;
  private activeGateVoices = new Map<string, () => void>();

  setPadSettingsProvider(provider: PadSettingsProvider | null): void {
    this.provider = provider;
    if (!provider) {
      this.stopAllGateVoices();
    }
  }

  triggerEvent(
    step: TrackerStepItem,
    time: number,
    trackIndex = 0,
    event?: BridgeStepEvent,
  ): void {
    const note = event?.note ?? step.note;
    const rawInstrumentId = toInstrumentNumberOrNull(
      event?.instrumentId ?? event?.padId ?? step.instrumentId,
    );
    if (!note || note === '---') return;
    if (rawInstrumentId === null) return;

    if (note === 'OFF') {
      const padId = instrumentIdToPadId(rawInstrumentId);
      if (padId) {
        this.stopGateVoice(`${trackIndex}:${padId}`);
      }
      return;
    }

    const padId = instrumentIdToPadId(rawInstrumentId);
    if (!padId) return;

    const settings = this.provider?.(padId);
    const buffer = settings?.buffer;
    if (!settings || !buffer) return;

    const semitoneOffset = noteToSemitoneOffset(note);
    const playMode = event?.playMode ?? settings.playbackMode ?? 'one-shot';
    const isReversed = Boolean(event?.isReversed);
    const velocity =
      typeof event?.velocity === 'number' && Number.isFinite(event.velocity)
        ? Math.max(0, Math.min(1, event.velocity / 127))
        : 1;
    const effectiveSliceIndex = step.sliceIndex ?? event?.sliceIndex;
    const range = resolveEventRange(settings, buffer, event, effectiveSliceIndex);
    if (!range) return;

    const routedTrack =
      typeof settings.targetTrack === 'number' && Number.isFinite(settings.targetTrack)
        ? Math.max(0, Math.floor(settings.targetTrack))
        : Math.max(0, Math.floor(trackIndex));
    const gateKey = `${routedTrack}:${padId}`;
    if (playMode === 'gate') {
      this.stopGateVoice(gateKey);
    }

    const totalSemitones = (settings.pitch ?? 0) + semitoneOffset;
    const playbackRate = Math.pow(2, totalSemitones / 12);
    const ctx = audioEngine.getContext();
    if (!ctx) return;

    const startFrame = Math.max(0, Math.min(buffer.length - 1, range.start));
    const endFrame = Math.max(startFrame + 1, Math.min(buffer.length, range.end));
    const frameCount = endFrame - startFrame;
    const sampleRate = buffer.sampleRate || ctx.sampleRate || 44100;
    const durationSec = Math.max(0.001, frameCount / (sampleRate * Math.max(0.05, playbackRate)));
    const when = Math.max(ctx.currentTime, Number.isFinite(time) ? time : ctx.currentTime);

    const sourceBuffer = ctx.createBuffer(buffer.numberOfChannels, frameCount, sampleRate);
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const srcData = buffer.getChannelData(ch);
      const dstData = sourceBuffer.getChannelData(ch);
      for (let i = 0; i < frameCount; i++) {
        dstData[i] = isReversed ? srcData[endFrame - 1 - i] : srcData[startFrame + i];
      }
    }

    const srcNode = ctx.createBufferSource();
    srcNode.buffer = sourceBuffer;
    srcNode.playbackRate.setValueAtTime(Math.max(0.05, playbackRate), when);
    srcNode.loop = playMode === 'loop';

    const gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(velocity, when);

    srcNode.connect(gainNode);
    gainNode.connect(ctx.destination);
    srcNode.start(when, 0, playMode === 'loop' ? undefined : durationSec);

    const stopFn = () => {
      try {
        srcNode.stop();
      } catch {
        // Ignore already-stopped nodes
      }
      try {
        srcNode.disconnect();
        gainNode.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    };

    srcNode.onended = () => {
      if (this.activeGateVoices.get(gateKey) === stopFn) {
        this.activeGateVoices.delete(gateKey);
      }
    };

    if (playMode === 'gate') {
      this.activeGateVoices.set(gateKey, stopFn);
    }
  }

  stopGateVoice(key: string): void {
    const stop = this.activeGateVoices.get(key);
    if (!stop) return;
    this.activeGateVoices.delete(key);
    stop();
  }

  stopAllGateVoices(): void {
    for (const stop of this.activeGateVoices.values()) {
      stop();
    }
    this.activeGateVoices.clear();
  }

  cancelPending(): void {
    this.stopAllGateVoices();
  }

  scheduleStep(
    stepOrIndex: TrackerStepItem | number,
    timeOrStep: number | TrackerStepItem,
    trackIndexOrTime = 0,
    eventOrTrackIndex?: BridgeStepEvent | number,
    stepIndexOrEvent?: number | BridgeStepEvent,
    subTickOrStepIndex?: number,
    subTickOffset?: number,
  ): void {
    let step: TrackerStepItem;
    let time: number;
    let trackIndex: number;
    let event: BridgeStepEvent | undefined;
    let resolvedOffset: number | undefined = subTickOffset;

    if (typeof stepOrIndex === 'number') {
      // Overload when trackerEngine passes (stepIndex, step, time, trackIndex, subTick, subTickOffset, event?)
      step = timeOrStep as TrackerStepItem;
      time = typeof trackIndexOrTime === 'number' ? trackIndexOrTime : 0;
      trackIndex = typeof eventOrTrackIndex === 'number' ? eventOrTrackIndex : 0;
      if (typeof stepIndexOrEvent === 'object' && stepIndexOrEvent !== null) {
        event = stepIndexOrEvent;
      }
      if (typeof subTickOrStepIndex === 'number' && resolvedOffset === undefined) {
        resolvedOffset = subTickOrStepIndex;
      }
    } else {
      step = stepOrIndex;
      time = typeof timeOrStep === 'number' ? timeOrStep : 0;
      trackIndex = typeof trackIndexOrTime === 'number' ? trackIndexOrTime : 0;
      event = typeof eventOrTrackIndex === 'object' ? eventOrTrackIndex : undefined;
      if (typeof stepIndexOrEvent === 'object' && stepIndexOrEvent !== null && !event) {
        event = stepIndexOrEvent;
      }
    }

    const resolvedEvent: BridgeStepEvent | undefined =
      event || resolvedOffset !== undefined
        ? {
            ...event,
            subTickOffset: resolvedOffset ?? event?.subTickOffset,
          }
        : undefined;

    this.triggerEvent(step, time, trackIndex, resolvedEvent);
  }
}

export const trackerBridge = new TrackerBridge();