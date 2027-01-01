/**
 * SP-M8x Hybrid Music Production Suite
 * trackerBridge.ts — Connects Tracker Playhead Steps to Sampler Audio Triggers
 */

import { mergeMixerFx, mergeSendFx, mixerFxCommands, sendFxCommands, type MixerFxChange, type SendFxChange } from '../fx/sendDelay';
import { toHex } from '../components/hex';
import { audioEngine, type VoiceModulation } from '../audio/audioEngine';
import { instrumentIdToPadId } from '../sampler/padIds';
import { rangeFromPercent } from '../sampler/sampleRange';
import { sliceRange } from '../sampler/gridSlices';
import { noteSliceNumber, sliceIfPresent } from '../sampler/sliceMapping';
import { applySampleCommands, samplerCommands } from './samplerCommands';
import {
  projectController,
  type TableStep,
  type TrackerStepItem,
  type Pattern,
  type PhraseTrack,
} from '../project/projectController';
import { FREE_TABLE_BASE, freeTableNumber, resolveModulators, type InstrumentTable } from '../project/instruments';
import {
  SUBTICKS_PER_STEP,
  buildInstrumentTableModulation,
  mergeVoiceModulation,
  noteWindowSeconds,
  tableRowToModulation,
  soundOffsets,
  type SoundOffsets,
  tablePslTicks,
  modCommands,
  toNoteCommand,
  toPunchInCommand,
  toVoiceFxCommand,
  firstLaneOnly,
  movesDone,
  phraseTic,
  runningTableChanges,
  startTable,
  phraseTho,
  type Playheads,
  type TableHit,
  TBX_TIC,
  type NoteCommand,
  type RunningTable,
  type TableVisit,
} from './tableModulation';
import type { PlyMode, TriggerMode } from '../types';
import { isVoiceCommand } from './commandRegistry';
import { feelBpm } from './halfTime';
import { clampMttToRow, M8_TICKS_PER_STEP, MTT_PER_STEP, RMX_EIGHTHS_PER_STEP, tickSeconds as tickSecondsOf } from './timingGrid';
import { GROOVE_COUNT } from './grooves';
import { clearTableRuns, livePadHits, freeTableKey, padTableKey, recordTableRun, recordTableVisits, soundTableKey } from './tablePlayhead';
import {
  applyRandomLeft,
  applyRandomReplay,
  applyRepeat,
  defaultPatternSeed,
  firstLaneRandomLeft,
  gatedLanes,
  phraseGates,
  seededRandom,
  seededUnit,
  trackSeed,
  withoutLanes,
  noteRepeats,
  rampValue,
  type LaneMemory,
  type LaneRamp,
  type LaneRepeat,
} from './variation';
import { modCommandsToSlots } from '../audio/modulation';
import { noteName } from '../sampler/sliceMapping';

export type PadPlaybackMode = 'one-shot' | 'gate' | 'loop' | string;

export interface RmxScope {
  stepIndex: number;
  firstTrack: number;
  lastTrack: number;
  /** Each track's own grabbed row (HOP and RMX move a track off the others' rows). */
  trackSteps?: readonly number[];
  /** T2c tick modes: ticks (0-7) where the grabbed step re-fires in this step; unset = once on the step. */
  hitTicks?: readonly number[];
  /** Seconds of fade on the previous repeat when each hit cuts it (same index as hitTicks). */
  hitTails?: readonly number[];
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
  pull?: number;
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

const TRACKS = 8;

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

const toInstrumentNumberOrNull = (raw: number | string | null | undefined): number | null => {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
};

// Preserve full -8..+8 signed offset even at loop boundaries so -8 never collapses to 0.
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
  if (sliceIndex !== undefined && Array.isArray(settings.sliceMarkers)) {
    return sliceRange(settings.sliceMarkers, sliceIndex, buffer.length);
  }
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
  const startPct = typeof settings.startPct === 'number' && Number.isFinite(settings.startPct) ? settings.startPct : 0;
  const endPct = typeof settings.endPct === 'number' && Number.isFinite(settings.endPct) ? settings.endPct : 100;
  return rangeFromPercent(startPct, endPct, buffer.length);
}

/**
 * Finds the table a TBL number points at (Stage 4.4d-4): 0-127 are the sounds' own tables,
 * 128-255 the free tables. Returns undefined for no TBL or a table that is empty or missing.
 */
function resolveTblTable(ref: number | null | undefined): { table: InstrumentTable; key: string } | undefined {
  if (ref === null || ref === undefined || !Number.isInteger(ref)) return undefined;
  if (ref < FREE_TABLE_BASE) {
    const ownerPad = instrumentIdToPadId(ref);
    if (!ownerPad) return undefined;
    const table = projectController.getPadInstrument(ownerPad).table;
    return table ? { table, key: padTableKey(ownerPad) } : undefined;
  }
  const free = projectController.getTables().find((item) => freeTableNumber(item.id) === ref);
  if (!free) return undefined;
  return {
    table: { start: 'trig', steps: free.steps, ...(free.length === undefined ? {} : { length: free.length }) },
    key: freeTableKey(free.id),
  };
}

/** A free table by its number, if it is there. */
const freeTable = (id: unknown) => projectController.getState().tracker.tables?.find((item) => item.id === id && Array.isArray(item.steps));

/** The FX cells a hit of a stack or a recorded hit holds itself. */
const ownCells = (event: BridgeStepEvent) => ({
  ...(event.fx ? { fx: event.fx, fxValue: event.fxValue } : {}), ...(event.fx2 ? { fx2: event.fx2, fx2Value: event.fx2Value } : {}), ...(event.fx3 ? { fx3: event.fx3, fx3Value: event.fx3Value } : {}),
});

/** TIC on a phrase row. */
const stepTic = (step: TrackerStepItem): number | undefined => phraseTic([[step.fx, step.fxValue], [step.fx2, step.fx2Value], [step.fx3, step.fx3Value]]);

/** THO on a phrase row. */
const stepTho = (step: TrackerStepItem): number | undefined => phraseTho([[step.fx, step.fxValue], [step.fx2, step.fx2Value], [step.fx3, step.fx3Value]]);

/** Keeps a TBX table's rolls apart from its row's own (a salt for `seededUnit`). */
const TBX_ROLLS = 0x7b;

/** What a hit's sound was before the phrase's own commands (`moved`), so a ramp counts from the sound itself. */
interface HitSound { readonly volume: number; readonly pan: number; readonly lowpassHz: number; readonly highpassHz: number; readonly resonance: number; readonly moved: SoundOffsets }

/** `offsets` as voice settings. */
const soundSettings = (base: HitSound, offsets: SoundOffsets) => ({
  volume: Math.max(0, Math.min(1, base.volume + (offsets.volume ?? 0))),
  pan: Math.max(-1, Math.min(1, base.pan + (offsets.pan ?? 0))),
  lowpassHz: Math.max(80, Math.min(20000, base.lowpassHz * 2 ** (offsets.lowpassOctaves ?? 0))),
  highpassHz: Math.max(20, Math.min(8000, base.highpassHz * 2 ** (offsets.highpassOctaves ?? 0))),
  resonance: Math.max(0, Math.min(1, base.resonance + (offsets.resonance ?? 0))),
});

/** The change that brings a ringing voice from what its hit set to `offsets`, counted from the sound itself. */
function soundFrom(base: HitSound, offsets: SoundOffsets): SoundOffsets {
  const from = soundSettings(base, base.moved);
  const to = soundSettings(base, offsets);
  return {
    ...(offsets.volume === undefined ? {} : { volume: to.volume - from.volume }),
    ...(offsets.pan === undefined ? {} : { pan: to.pan - from.pan }),
    ...(offsets.lowpassOctaves === undefined ? {} : { lowpassOctaves: Math.log2(to.lowpassHz / from.lowpassHz) }),
    ...(offsets.highpassOctaves === undefined ? {} : { highpassOctaves: Math.log2(to.highpassHz / from.highpassHz) }),
    ...(offsets.resonance === undefined ? {} : { resonance: to.resonance - from.resonance }),
    ...(offsets.semitones === undefined ? {} : { semitones: offsets.semitones - (base.moved.semitones ?? 0) }),
    ...(offsets.cents === undefined ? {} : { cents: offsets.cents - (base.moved.cents ?? 0) }),
  };
}

/** A track's TBX (owner 2026-12-31): the free table, the tick it started on, and how far it is. */
interface HeldTable { readonly id: number; readonly start: number; running: RunningTable }

/** What a track plays: a phrase and the block it is kept in. `id` = the track (0-7), `tsp` = the chain's transpose in semitones. */
export interface PlayedPhrase { id: number; pattern: Pattern; track: PhraseTrack; tsp: number }

/** One scheduled hit: when it starts, and the voices it plays (the hit and its RET re-hits). */
export interface ScheduledHit {
  when: number;
  voices: string[];
}

/** See TrackerBridge.saveStepMemory. */
export interface StepMemory {
  lanes: [number, LaneMemory][];
  repeats: [number, (LaneRepeat | undefined)[]][];
  tables: [number, HeldTable][];
  hits: [string, Playheads][];
}

export class TrackerBridge {
  private provider: PadSettingsProvider | null = null;
  /** The phrase each track is on while a song, a chain or a phrase plays (step 2); null = all eight tracks of one block. */
  private phrases: ((trackIndex: number) => PlayedPhrase | null) | null = null;
  /** The transpose of the row being played. */
  private transpose = 0;

  setPhrases(phrases: ((trackIndex: number) => PlayedPhrase | null) | null): void {
    this.phrases = phrases;
  }

  private phraseOn(patternIndex: number, trackIndex: number): PlayedPhrase | null {
    if (this.phrases) return this.phrases(trackIndex);
    const pattern = projectController.getState().tracker.patterns[patternIndex];
    const track = pattern?.tracks.find(({ id }) => id === trackIndex);
    return track ? { id: trackIndex, pattern, track, tsp: 0 } : null;
  }

  private activeGateVoices = new Map<string, (time?: number) => void>();
  /** The last note each track played, for FX-only steps and note-only bends (Stage 4.7). */
  /** T2c: voices started by the latest RMX repeat on each track, faded out by the next repeat. */
  private readonly rmxRepeatVoices = new Map<number, string[]>();
  /** Set while an RMX repeat fires: the voices it starts are collected here. */
  private rmxCapture: string[] | null = null;
  /** Set while an RMX repeat fires: the hit lands exactly on its tick (the step's SUB is ignored). */
  private rmxOnGrid = false;

  /** T2c: forget RMX repeat voices once tick repeats stop; they ring out naturally. */
  private clearRmxRepeats(): void {
    this.rmxRepeatVoices.forEach((voices) => { voices.length = 0; });
  }

  private lastHits = new Map<number, { voiceId: string; padId: string; tuning: number; gateKey: string; legato: boolean; options: Parameters<typeof audioEngine.triggerPad>[1]; ownTable: VoiceModulation[] | undefined; tableHit: TableHit; window: number; when: number; sound: HitSound }>();

  /**
   * FX-only steps and note-only bends (Stage 4.7). A step without a pad moves the note still
   * ringing on its track: OFF / KIL end it, sound commands move it from where it started, BND
   * bends it, ECH throws it into its echo, RET re-hits it until the next step, and a bare note
   * re-pitches it (instant, or gliding over PSL ticks from the step or from row 1 of the pad's
   * sound table). BC, mod and sampler commands need a note and do nothing here.
   */
  /** Glide ticks for a bend or legato note: the step's PSL, else PSL in row 1 of the pad's sound table. */
  private glideSeconds(cells: readonly (readonly [unknown, unknown])[], padId: string, tickSeconds: number, stepDuration: number): number {
    const stepPsl = cells.find(([code]) => code === 'PSL');
    if (stepPsl) return (typeof stepPsl[1] === 'number' && Number.isFinite(stepPsl[1]) ? Math.max(0, stepPsl[1]) : 0) * tickSeconds;
    // A sound table's PSL counts the table's ticks.
    return (tablePslTicks(projectController.getPadInstrument(padId).table) ?? 0) * this.tableTickFor(stepDuration);
  }

  private actOnRinging(step: TrackerStepItem, time: number, trackIndex: number, stepDuration: number): void {
    let last = this.lastHits.get(trackIndex);
    if (!last || !audioEngine.hasVoice(last.voiceId)) return;
    const cells: [unknown, unknown][] = [[step.fx, step.fxValue], [step.fx2, step.fx2Value], [step.fx3, step.fx3Value]];
    const note = typeof step.note === 'string' ? step.note.trim() : '';
    // A bare OFF releases the ringing note (and its GATE / LEGATO hold).
    if (note.toUpperCase() === 'OFF') {
      const offAt = Number.isFinite(time) ? time + this.mttShift(step.subTickOffset, stepDuration) : time;
      if (this.replayFrom !== null && offAt < this.replayFrom) return;
      this.stopGateVoice(last.gateKey, offAt);
      audioEngine.releaseVoiceAt(last.voiceId, offAt);
      return;
    }
    const isNote = /^[A-G][-#]\d$/i.test(note);
    const hasFx = cells.some(([code]) => typeof code === 'string' && code !== '' && code !== 'OFF');
    if (!isNote && !hasFx) return;
    const ctx = audioEngine.getContext();
    const when = Number.isFinite(time) ? time + this.mttShift(step.subTickOffset, stepDuration) : (ctx?.currentTime ?? 0);
    if (this.replayFrom !== null && when < this.replayFrom) return;
    const tickSeconds = this.tickSecondsFor(stepDuration);
    const cellValue = (code: string): number | undefined => {
      const cell = cells.find(([cellCode]) => cellCode === code);
      if (!cell) return undefined;
      return typeof cell[1] === 'number' && Number.isFinite(cell[1]) ? cell[1] : 0;
    };
    const change: Parameters<typeof audioEngine.changeVoiceAt>[2] = {};
    // A command typed here moves the note from where its hit started; a REP goes on from the sound itself.
    const sound = soundOffsets(cells.filter((_, lane) => !this.ramps[lane]));
    const ramped = soundOffsets(cells.filter((_, lane) => this.ramps[lane]));
    if (sound || ramped) change.sound = { ...(ramped && soundFrom(last.sound, ramped)), ...sound };
    if (isNote) {
      change.pitchTo = { semitones: last.tuning + noteToSemitoneOffset(note) + this.transpose, glide: this.glideSeconds(cells, last.padId, tickSeconds, stepDuration) };
    }
    const bend = toVoiceFxCommand(cells.find(([code]) => code === 'BND')?.[0], cellValue('BND'));
    if (bend?.value !== undefined) change.bendBy = { semitones: bend.value, glide: Math.max(tickSeconds, stepDuration / 2) };
    const echo = toVoiceFxCommand(cells.find(([code]) => code === 'ECH')?.[0], cellValue('ECH'));
    if (echo) change.echo = echo;
    audioEngine.changeVoiceAt(last.voiceId, when, change);
    // RET XY re-hits the ringing note until the next step (Y ticks apart); KIL / OFF end it.
    const retrigger = toNoteCommand('RET', cellValue('RET'));
    if (cellValue('RET') !== undefined && retrigger && last.options && retrigger.value !== 0) {
      // Y = 0 (M8 single retrig): one re-hit X ticks after the step.
      const every = retrigger.value & 15;
      const single = every === 0;
      const gap = single ? retrigger.value >> 4 : every;
      let previous = last.voiceId;
      const tableTick = this.tableTickFor(stepDuration);
      if (ramped) {
        // The re-hits start where the ramp is.
        const moved = { ...last.sound.moved, ...ramped };
        const { volume, pan, lowpassHz, highpassHz, resonance } = soundSettings(last.sound, moved);
        last = {
          ...last, sound: { ...last.sound, moved },
          options: {
            ...last.options, volume, pan, lowpassHz, highpassHz, resonance,
            semitoneOffset: (last.options?.semitoneOffset ?? 0) + (moved.semitones ?? 0) - (last.sound.moved.semitones ?? 0),
            fineTuneCents: (last.options?.fineTuneCents ?? 0) + (moved.cents ?? 0) - (last.sound.moved.cents ?? 0),
          },
        };
      }
      for (let hit = single ? 1 : 0; hit < (single ? 2 : 64) && hit * gap * tickSeconds < stepDuration - 1e-9; hit++) {
        const at = when + hit * gap * tickSeconds;
        audioEngine.killVoiceAt(previous, at);
        const again = audioEngine.triggerPad(last.padId, { ...last.options, scheduledTime: at, modulation: mergeVoiceModulation(last.ownTable, this.trackTableAt(hit * gap * tickSeconds, tableTick, last.window, last.tableHit)) });
        if (!again) break;
        previous = again;
      }
      this.lastHits.set(trackIndex, { ...last, voiceId: previous });
    }
    const kill = cellValue('KIL');
    const release = cellValue('NOFF');
    const current = this.lastHits.get(trackIndex)?.voiceId ?? last.voiceId;
    if (kill !== undefined) audioEngine.killVoiceAt(current, when + kill * tickSeconds);
    else if (release !== undefined) audioEngine.releaseVoiceAt(current, when + release * tickSeconds);
  }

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
    /** Seeded rolls for table RND (Stage 4.4e-6c); live and test calls may leave it out. */
    random?: () => number,
    /** POCKET's PULL: seconds back for a hit rounded up a whole step, and the furthest any may go. */
    pull?: { readonly reach: number; readonly limit: number },
  ): void {
    const note = event?.note ?? step.note;
    const rawInstrumentId = toInstrumentNumberOrNull(event?.instrumentId ?? event?.padId ?? step.instrumentId);
    if (!note || note === '---' || rawInstrumentId === null) {
      // Stage 4.7: a step with no pad acts on the note still ringing on this track.
      if (!event) this.actOnRinging(step, time, trackIndex, stepDuration);
      return;
    }

    const padId = instrumentIdToPadId(rawInstrumentId);
    if (!padId) return;

    const ctx = audioEngine.getContext();
    const safeDuration = Math.max(0.001, stepDuration);
    // MTT (step 3c; part 2: fixed 1/8 ticks, one step of this row either way).
    const mttSeconds = this.rmxOnGrid ? 0 : this.mttShift(event?.subTickOffset ?? step.subTickOffset, stepDuration);
    const pulled = pull ? Math.min(pull.limit, ((event ? event.pull : step.pull) ?? 0) * pull.reach) : 0;
    const baseTime = (Number.isFinite(time) ? time : (ctx?.currentTime ?? 0)) - pulled;
    // Voice scope (Stage 4.4e-2): the step's own FX belong to its first event only; other stacked
    // pads use only their own FX. Track-scope commands never reach a voice.
    const primary = !event || event === step.events?.[0];
    const voiceCode = (eventCode: string | undefined, stepCode: string | undefined): string | undefined => {
      const code = eventCode ?? (primary ? stepCode : undefined);
      return isVoiceCommand(code) ? code : undefined;
    };
    // Note commands (Stage 4.4e-3) in any FX cell: OFF, KIL, DEL, RET.
    const tickSeconds = this.tickSecondsFor(safeDuration);
    const noteCommands = [
      toNoteCommand(voiceCode(event?.fx, step.fx), event?.fxValue ?? (primary ? step.fxValue : undefined)),
      toNoteCommand(voiceCode(event?.fx2, step.fx2), event?.fx2Value ?? (primary ? step.fx2Value : undefined)),
      toNoteCommand(voiceCode(event?.fx3, step.fx3), event?.fx3Value ?? (primary ? step.fx3Value : undefined)),
    ].filter((command): command is NoteCommand => command !== undefined);
    const noteCommand = (code: NoteCommand['code']) => noteCommands.find((command) => command.code === code);
    // Sound commands (Stage 4.4e-4): the step's VOL/PIT/FIN/PAN/LPF/HPF/RES add to the sound's values;
    // table rows add on top (the Stack rule).
    const phraseSound = soundOffsets([
      [voiceCode(event?.fx, step.fx), event?.fxValue ?? (primary ? step.fxValue : undefined)],
      [voiceCode(event?.fx2, step.fx2), event?.fx2Value ?? (primary ? step.fx2Value : undefined)],
      [voiceCode(event?.fx3, step.fx3), event?.fx3Value ?? (primary ? step.fx3Value : undefined)],
    ]);
    // Mod commands (Stage 4.4e-5): the step's EA/LA add to the slot amounts for this hit.
    const phraseMod = modCommands([
      [voiceCode(event?.fx, step.fx), event?.fxValue ?? (primary ? step.fxValue : undefined)],
      [voiceCode(event?.fx2, step.fx2), event?.fx2Value ?? (primary ? step.fx2Value : undefined)],
      [voiceCode(event?.fx3, step.fx3), event?.fx3Value ?? (primary ? step.fx3Value : undefined)],
    ], tickSeconds).flatMap((command) => (command.amount !== undefined
      ? [{ slot: command.slot, kind: command.kind, amount: command.amount }]
      : []));
    // Sampler commands (Stage 4.5c): SLI, STA, LEN, LOP, PLY for this hit.
    const sampleCmd = samplerCommands([
      [voiceCode(event?.fx, step.fx), event?.fxValue ?? (primary ? step.fxValue : undefined)],
      [voiceCode(event?.fx2, step.fx2), event?.fx2Value ?? (primary ? step.fx2Value : undefined)],
      [voiceCode(event?.fx3, step.fx3), event?.fx3Value ?? (primary ? step.fx3Value : undefined)],
    ]);
    const delayTicks = noteCommand('DEL')?.value ?? 0;
    const shiftedTime = baseTime + mttSeconds + delayTicks * tickSeconds;

    if (this.replayFrom !== null && shiftedTime < this.replayFrom) {
      // Already heard, but it moved the tables that go on by hits (TIC 00).
      if (note !== 'OFF' && audioEngine.getPadBuffer(padId)) this.hitTables(step, event, primary, padId, trackIndex, safeDuration, tickSeconds, random);
      return;
    }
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

    // SLICE NOTES (Stage 4.5b): the note picks a slice (C-1 = 1) and plays it at its own pitch;
    // a note past the last slice plays nothing. A step's own slice number still wins.
    // An SLI command picks the slice for this hit; past the last slice it plays nothing (Stage 4.5c).
    const commandSlice = sampleCmd.sli;
    if (commandSlice !== undefined) {
      const markers = settings?.sliceMarkers;
      const sliceCount = Array.isArray(markers) && markers.length >= 2 ? markers.length - 1 : 0;
      if (sliceIfPresent(commandSlice, sliceCount) === null) return;
    }
    const explicitSlice = commandSlice ?? event?.sliceIndex ?? (primary ? step.sliceIndex : undefined);
    let noteSlice: number | undefined;
    const noteMarkers = settings?.sliceMarkers;
    const noteSliceCount = Array.isArray(noteMarkers) && noteMarkers.length >= 2 ? noteMarkers.length - 1 : 0;
    // SLICE NOTES only counts on a pad that has slices; with none, notes play the whole sample as usual.
    const noteOffset = noteToSemitoneOffset(note);
    if (projectController.getState().sampler.pads[padId]?.sliceNotes && noteSliceCount >= 1 &&
        explicitSlice === undefined && /^[A-G][-#]\d$/i.test(note.trim())) {
      const slice = sliceIfPresent(noteSliceNumber(noteOffset), noteSliceCount);
      if (slice === null) return;
      noteSlice = slice;
    }
    const sliceIndex = explicitSlice ?? noteSlice;
    // A chain's transpose moves the note, not which slice plays.
    const semitoneOffset = noteSlice !== undefined ? 0 : noteToSemitoneOffset(note) + this.transpose;
    const legacyMode = event?.playMode ?? settings?.playbackMode ?? 'one-shot';
    const isReversed = Boolean(event?.isReversed);
    const triggerMode = event?.triggerMode ??
      (event?.playMode !== undefined
        ? legacyMode === 'gate' ? 'gate' : 'one-shot'
        : settings?.triggerMode ?? (legacyMode === 'gate' ? 'gate' : 'one-shot'));
    const plyMode = sampleCmd.ply ?? event?.plyMode ?? (event?.playMode === undefined ? settings?.plyMode : undefined) ??
      (legacyMode === 'loop'
        ? isReversed ? 'rev-loop' : 'fwd-loop'
        : legacyMode === 'reverse' || isReversed ? 'rev' : 'fwd');
    const velocityNorm =
      typeof event?.velocity === 'number' && Number.isFinite(event.velocity)
        ? Math.max(0, Math.min(1, event.velocity / 127))
        : typeof step.velocity === 'number' && Number.isFinite(step.velocity)
          ? Math.max(0, Math.min(1, step.velocity / 127))
          : 1;

    const range = resolveEventRange(settings ?? {}, buffer, event, sliceIndex);
    if (!range) return;

    const sampleRate = buffer.sampleRate || ctx.sampleRate || 44100;
    const baseStart = Math.max(0, Math.min(buffer.length - 1, range.start));
    const baseEnd = Math.max(baseStart + 1, Math.min(buffer.length, range.end));
    // STA / LEN / LOP move the start, length and loop point inside the hit (Stage 4.5c).
    const trimmed = applySampleCommands(baseStart, baseEnd, sampleCmd);
    const startFrame = trimmed.start;
    const endFrame = trimmed.end;

    const padData = projectController.getState().sampler.pads[padId];
    const instrument = projectController.getPadInstrument(padId);
    const gateKey = `${routedTrack}:${padId}`;
    const sustained = triggerMode === 'gate' || triggerMode === 'legato';
    const lastOnTrack = this.lastHits.get(trackIndex);
    // LEGATO (Stage 4.7b): a new note on the same pad while it still holds moves the ringing note
    // (gliding by PSL) instead of re-hitting it; the step's sound commands move it too.
    if (triggerMode === 'legato' && lastOnTrack && lastOnTrack.padId === padId && lastOnTrack.legato &&
        this.activeGateVoices.has(gateKey) && audioEngine.hasVoice(lastOnTrack.voiceId)) {
      const cells: [unknown, unknown][] = [
        [voiceCode(event?.fx, step.fx), event?.fxValue ?? (primary ? step.fxValue : undefined)],
        [voiceCode(event?.fx2, step.fx2), event?.fx2Value ?? (primary ? step.fx2Value : undefined)],
        [voiceCode(event?.fx3, step.fx3), event?.fx3Value ?? (primary ? step.fx3Value : undefined)],
      ];
      const { semitones: phrasePitch, cents: phraseCents, ...phraseRest } = phraseSound ?? {};
      audioEngine.changeVoiceAt(lastOnTrack.voiceId, when, {
        pitchTo: {
          semitones: (settings?.pitch ?? 0) + instrument.fineTune / 100 + semitoneOffset + (phrasePitch ?? 0) + (phraseCents ?? 0) / 100,
          glide: this.glideSeconds(cells, padId, tickSeconds, safeDuration),
        },
        ...(Object.keys(phraseRest).length > 0 ? { sound: phraseRest } : {}),
      });
      return;
    }
    // A different pad on this track ends a LEGATO hold, so the track stays one line.
    if (lastOnTrack?.legato && lastOnTrack.padId !== padId) {
      this.stopGateVoice(lastOnTrack.gateKey, when);
      audioEngine.releaseVoiceAt(lastOnTrack.voiceId, when);
    }
    if (sustained) this.stopGateVoice(gateKey, when);

    const fx = toVoiceFxCommand(voiceCode(event?.fx, step.fx), event?.fxValue ?? (primary ? step.fxValue : undefined));
    const fx2 = firstLaneOnly(fx, toVoiceFxCommand(voiceCode(event?.fx2, step.fx2), event?.fx2Value ?? (primary ? step.fx2Value : undefined)));
    const bendFx = fx?.code === 'PS' ? fx : fx2?.code === 'PS' ? fx2 : undefined;
    const bend = bendFx ? { semitones: bendFx.value ?? 0, glide: Math.max(tickSeconds, safeDuration / 2) } : undefined;
    const punchIn = toPunchInCommand(voiceCode(event?.fx3, step.fx3), event?.fx3Value ?? (primary ? step.fx3Value : undefined));
    // The instrument's own table starts with the note (Stage 4.4b).
    const noteSemitones = (settings?.pitch ?? 0) + semitoneOffset;
    const window = noteWindowSeconds(
      (endFrame - startFrame) / sampleRate,
      noteSemitones,
      plyMode.endsWith('-loop') || sustained,
    );
    // A hit played without a transport step starts its TBX itself.
    const alone = !this.trackTable && typeof step.tableId === 'number' && step.tableId !== 0;
    if (alone) {
      const held: HeldTable = { id: step.tableId ?? 0, start: 0, running: startTable(stepTic(step) ?? TBX_TIC, 0, freeTable(step.tableId), stepTho(step)) };
      this.trackTable = { held, tick: 0, starts: true, before: held.running.at, row: stepTho(step) };
    }
    const { ownTic, tblTable, tableTick, tableHit, visits, trackTable, instrumentTable } = this.hitTables(step, event, primary, padId, trackIndex, safeDuration, window, random);
    const modulation = mergeVoiceModulation(instrumentTable, trackTable);

    const triggerOptions = {
      sliceStart: startFrame / sampleRate,
      sliceEnd: endFrame / sampleRate,
      volume: Math.max(0, Math.min(1, velocityNorm + (phraseSound?.volume ?? 0))),
      semitoneOffset: (settings?.pitch ?? 0) + semitoneOffset + (phraseSound?.semitones ?? 0),
      plyMode,
      loopStartFrame: trimmed.loopStart ?? (sliceIndex !== undefined || sampleCmd.sta !== undefined
        ? startFrame
        : event ? event.loopStartFrame : settings?.loopStartFrame),
      loop: plyMode.endsWith('-loop'),
      reverse: plyMode.startsWith('rev'),
      scheduledTime: when,
      modulation,
      fx,
      fx2,
      bend,
      punchIn,
      trackIndex: routedTrack,
      gated: sustained,
      padVolume: instrument.volume,
      fineTuneCents: instrument.fineTune + (phraseSound?.cents ?? 0),
      pan: Math.max(-1, Math.min(1, instrument.pan + (phraseSound?.pan ?? 0))),
      envelope: instrument.adsr,
      lowpassHz: Math.max(80, Math.min(20000, instrument.lowpassHz * 2 ** (phraseSound?.lowpassOctaves ?? 0))),
      highpassHz: Math.max(20, Math.min(8000, instrument.highpassHz * 2 ** (phraseSound?.highpassOctaves ?? 0))),
      resonance: Math.max(0, Math.min(1, instrument.resonance + (phraseSound?.resonance ?? 0))),
      // EA/LA name the sound's nth envelope / LFO slot (M8 alignment).
      modulators: resolveModulators(instrument, feelBpm(projectController.getState().settings), undefined, modCommandsToSlots(phraseMod,
        instrument.modSlots.map((slot, index) => (slot.type === 'off' ? {} : { slot: index, kind: slot.type === 'lfo' ? 'lfo' : 'env' })))),
      chokeGroup: padData?.chokeGroup ?? null,
    };
    const voiceId = audioEngine.triggerPad(padId, triggerOptions);
    if (voiceId) {
      this.rmxCapture?.push(voiceId);
      this.lastHits.set(trackIndex, {
        voiceId, padId, gateKey, legato: triggerMode === 'legato',
        tuning: (settings?.pitch ?? 0) + instrument.fineTune / 100, options: triggerOptions, ownTable: instrumentTable, tableHit, window, when,
        sound: { volume: velocityNorm, pan: instrument.pan, lowpassHz: instrument.lowpassHz, highpassHz: instrument.highpassHz, resonance: instrument.resonance, moved: phraseSound ?? {} },
      });
    }

    if (voiceId) {
      // RET XY: re-hit every Y ticks until the next step, each hit cutting the last; X ramps the
      // volume (1-7 quieter, 9-F louder, 0/8 steady). Y = 0: one re-hit after X ticks.
      const voices = [voiceId];
      this.scheduledHits.push({ when, voices });
      const retrigger = noteCommand('RET');
      if (retrigger) {
        const rampDigit = retrigger.value >> 4;
        const every = retrigger.value & 15;
        const times: number[] = [];
        if (every === 0) {
          if (rampDigit > 0 && rampDigit * tickSeconds < safeDuration) times.push(when + rampDigit * tickSeconds);
        } else {
          for (let hit = 1; hit < 64 && hit * every * tickSeconds < safeDuration - 1e-9; hit++) times.push(when + hit * every * tickSeconds);
        }
        const ramp = every === 0 || rampDigit === 0 || rampDigit === 8 ? 1 : rampDigit < 8 ? 1 - rampDigit / 16 : 1 + (rampDigit - 8) / 16;
        let volume = velocityNorm;
        for (const time of times) {
          volume = Math.max(0, Math.min(1, volume * ramp));
          audioEngine.killVoiceAt(voices[voices.length - 1], time);
          // The sound's own table starts again with each re-hit; the TBX table goes on.
          const again = audioEngine.triggerPad(padId, { ...triggerOptions, scheduledTime: time, volume, modulation: mergeVoiceModulation(instrumentTable, this.trackTableAt(time - when, tableTick, window, tableHit)) });
          if (again) voices.push(again);
        }
      }
      // OFF / KIL XX end the hit (and its re-hits) XX ticks after it starts.
      const kill = noteCommand('KIL');
      const release = noteCommand('NOFF');
      for (const id of voices) {
        if (kill) audioEngine.killVoiceAt(id, when + kill.value * tickSeconds);
        else if (release) audioEngine.releaseVoiceAt(id, when + release.value * tickSeconds);
      }
      // Show the table playheads in the table window (Stage 4.4d-3b); display only.
      // PLAYING VIA (Stage 4.6d) names the pad and step driving each table.
      // The tick the tables above were built with, so the playheads show the row you hear.
      const via = `${padId} · STEP ${toHex(stepIndex)}`;
      if (tblTable) recordTableRun(tblTable.key, tblTable.table, ownTic, when, tableTick, window, `${via} · TBL`, tableHit);
      else recordTableRun(soundTableKey(padId, projectController.getPadLinkOwner(padId)), instrument.table, ownTic, when, tableTick, window, via, tableHit);
      if (this.trackTable) recordTableVisits(freeTableKey(this.trackTable.held.id), visits, when, tableTick, window, `${via} · TBX`);
    }

    if (alone) this.trackTable = null;

    if (voiceId && sustained) {
      this.activeGateVoices.set(gateKey, (releaseTime) => {
        audioEngine.releaseGatedVoice(voiceId, releaseTime ?? audioEngine.getContext()?.currentTime ?? when);
      });
    }
  }

  /**
   * What a hit's tables do to it. TBX runs on every hit of the track, both hits of a stacked step included (owner
   * 2026-12-24); TBL replaces the sound's own table for the step's first hit only (Stage 4.4d-4).
   */
  private hitTables(step: TrackerStepItem, event: BridgeStepEvent | undefined, primary: boolean, padId: string, trackIndex: number, duration: number, window: number, random?: () => number) {
    const instrument = projectController.getPadInstrument(padId);
    // A TIC or THO on the step is its TBX's, else for this hit's own table.
    const cells: [unknown, unknown][] = event && !primary
      ? [[event.fx, event.fxValue], [event.fx2, event.fx2Value], [event.fx3, event.fx3Value]]
      : [[event?.fx ?? step.fx, event?.fxValue ?? step.fxValue], [event?.fx2 ?? step.fx2, event?.fx2Value ?? step.fx2Value], [event?.fx3 ?? step.fx3, event?.fx3Value ?? step.fx3Value]];
    const forTbx = primary && this.trackTable?.starts === true;
    const ownTic = (forTbx ? undefined : phraseTic(cells)) ?? instrument.tableTic;
    const ownRow = forTbx ? undefined : phraseTho(cells);
    const tblTable = primary ? resolveTblTable(step.tbl) : undefined;
    const tableTick = this.tableTickFor(duration);
    // The phrase note with the chain's transpose, for the octave and note modes; C-0 = 0.
    const note = 48 + noteToSemitoneOffset(event?.note ?? step.note ?? 'C-4') + this.transpose;
    const velocity = [event?.velocity, step.velocity].find((value): value is number => typeof value === 'number' && Number.isFinite(value)) ?? 127;
    // TIC 00 goes on per track, sound and table; the hits of one step are on the same row.
    const key = `${trackIndex}:${instrument.id}:${tblTable?.key ?? 'own'}`;
    const found = this.stepHits?.has(key) ? this.stepHits.get(key) : this.tableHits.get(key);
    this.stepHits?.set(key, found);
    const tableHit: TableHit = { note, velocity, ...(ownRow === undefined ? {} : { row: ownRow }), before: found };
    const visits: TableVisit[] = [];
    const trackTable = this.trackTableAt(0, tableTick, window, tableHit, (visit) => { if (visits.length < 4096) visits.push(visit); });
    const instrumentTable = buildInstrumentTableModulation(
      { tableTic: ownTic, table: tblTable ? tblTable.table : instrument.table }, tableTick, window, random, tableHit, (after) => this.tableHits.set(key, after),
    );
    return { ownTic, tblTable, tableTick, tableHit, visits, trackTable, instrumentTable };
  }

  /** TIC 00: where each sound's table is after its last hit on a track; cleared when the transport starts. */
  private tableHits = new Map<string, Playheads>();
  /** The same as the step being played found it; null for a hit played without a step. */
  private stepHits: Map<string, Playheads | undefined> | null = null;

  stopGateVoice(key: string, time?: number): void {
    const stop = this.activeGateVoices.get(key);
    if (!stop) return;
    this.activeGateVoices.delete(key);
    stop(time);
  }

  stopAllGateVoices(): void {
    for (const stop of this.activeGateVoices.values()) stop();
    this.activeGateVoices.clear();
    this.lastHits.clear();
  }

  cancelPending(): void {
    this.stopAllGateVoices();
    // STOP and PAUSE silence every sound, so no table row is playing any more.
    clearTableRuns();
  }

  /** Plays a step's hits (its stacked events, or the step itself) at `time`. */
  /** TBX per track: the free table that runs on beside its hits' own tables until TBX 00 or another TBX. */
  private heldTbx = new Map<number, HeldTable>();
  /** The TBX table of the step being played: where it is on that step, and whether its TBX is on this very step. */
  private trackTable: { readonly held: HeldTable; readonly tick: number; readonly starts: boolean; /** Where the step found it, for TIC 00. */ readonly before: Playheads; /** THO beside the TBX. */ readonly row?: number } | null = null;

  /**
   * The table ticks since PLAY: `tick` at `time`, `seconds` apart from there. The transport moves it on a resume and
   * a tempo change, so a table running since long before goes on from the row it was on.
   */
  private tableClock = { time: 0, tick: 0, seconds: 0 };

  private tableTicksAt(time: number, seconds: number): number {
    const clock = this.tableClock;
    // Hits a float error apart are on one tick.
    return Math.round((clock.tick + (time - clock.time) / (clock.seconds || seconds)) * 1e6) / 1e6;
  }

  /** What was due at `from` is due at `to`, at the tempo set by now. */
  moveTableClock(from: number, to: number): void {
    const seconds = this.straightStepSeconds === null ? 0 : this.tableTickFor(0);
    this.tableClock = { time: to, tick: this.tableTicksAt(from, seconds || 1), seconds };
  }

  /** What the step's TBX table does to a voice that starts `later` seconds into its hit. */
  private trackTableAt(later: number, tickSeconds: number, window: number, hit: TableHit, onVisit?: (visit: TableVisit) => void): VoiceModulation[] | undefined {
    if (!this.trackTable) return undefined;
    const { held, tick, starts, before, row } = this.trackTable;
    const table = freeTable(held.id);
    if (!table || table.steps.length === 0) return undefined;
    const { changes, next } = runningTableChanges(held.running, table, tick + later / tickSeconds, tickSeconds, window, onVisit,
      { note: hit.note, velocity: hit.velocity, before, ...(starts && row !== undefined ? { row } : {}) });
    if (later === 0) held.running = movesDone(next);
    return changes.length > 0 ? changes : undefined;
  }

  /** Puts the step's table on for the hits played at `time`. */
  private runTrackTable(held: HeldTable | undefined, time: number, duration: number, starts: boolean, row?: number): void {
    this.stepHits = new Map();
    this.trackTable = held ? { held, before: held.running.at, row, tick: starts ? 0 : Math.max(0, this.tableTicksAt(time, this.tableTickFor(duration)) - held.start), starts } : null;
  }

  /**
   * Groove parity A (owner 2026-12-18): the length of a straight (06) step at the transport's tempo.
   * Every tick value (DEL, KIL, OFF, RET, PSL, table ticks) uses this fixed tick, so a swung 07 row
   * gets 7 ticks of the same length instead of 6 stretched ones. Null (no transport tempo yet, or a
   * direct call) falls back to the step's own length, which is the same thing on a straight step.
   */
  private straightStepSeconds: number | null = null;

  /** The transport's tempo, for the fixed tick (null clears it). */
  setTempo(bpm: number | null): void {
    this.straightStepSeconds = bpm !== null && Number.isFinite(bpm) && bpm > 0 ? 60 / bpm / 4 : null;
  }

  /** Seconds per M8 tick: fixed at the transport tempo, else from this step's own length. */
  private tickSecondsFor(stepDuration: number): number {
    return tickSecondsOf(this.straightStepSeconds ?? Math.max(0.001, stepDuration));
  }

  /**
   * Seconds per table tick (owner 2026-12-31, as on the M8): fixed at the tempo, so a table runs just as fast on a
   * swung, POCKET or LOOPER step as on a straight one. HALF leaves it at the tempo the beat is felt at.
   */
  private tableTickFor(stepDuration: number): number {
    const half = this.straightStepSeconds !== null && projectController.getState().settings.halfTime;
    return this.tickSecondsFor(stepDuration) * (half ? 2 : 1);
  }
  /**
   * Seconds a hit's MTT moves it on a row `stepDuration` long (groove parity A2): MTT counts 1/8 ticks,
   * a fixed time while the transport plays, up to one step of the row either way. With no transport
   * tempo (direct calls) the row counts as straight: 48ths of it, as before.
   */
  private mttShift(raw: unknown, stepDuration: number): number {
    const row = Math.max(0.001, stepDuration);
    const unit = (this.straightStepSeconds ?? row) / MTT_PER_STEP;
    const rowUnits = stepDuration > 0 ? row / unit : 0;
    return clampMttToRow(raw, rowUnits) * unit;
  }

  /** RMX played on the latest step(s), left to right, until the transport takes them (step 3b-2). */
  private remixes: { track: number; x: number; y: number }[] = [];

  /** The RMX of this moment that have not taken effect yet. */
  waitingRemixes(): readonly { track: number; x: number; y: number }[] {
    return this.remixes;
  }

  takeRemixes(): { track: number; x: number; y: number }[] {
    const taken = this.remixes;
    this.remixes = [];
    return taken;
  }

  /** RND (M8 alignment): the last command each lane of a track played; cleared when the transport starts. */
  private laneMemories = new Map<number, LaneMemory>();

  private laneMemoryFor(trackId: number): LaneMemory {
    let memory = this.laneMemories.get(trackId);
    if (!memory) {
      memory = [];
      this.laneMemories.set(trackId, memory);
    }
    return memory;
  }

  /** REP: how each lane of a track goes on; cleared when the transport starts. */
  private laneRepeats = new Map<number, (LaneRepeat | undefined)[]>();
  /** The lanes REP moves on the row being played. */
  private ramps: readonly (LaneRamp | undefined)[] = [];

  private laneRepeatsFor(trackId: number): (LaneRepeat | undefined)[] {
    let repeats = this.laneRepeats.get(trackId);
    if (!repeats) {
      repeats = [];
      this.laneRepeats.set(trackId, repeats);
    }
    return repeats;
  }

  /** REP between two rows: the sound the row left ringing, the delay and the mixer move a bit on every tick. */
  private glideRamps(trackId: number, time: number, length: number): void {
    if (!this.ramps.some((ramp) => ramp && rampValue(ramp, 0) !== undefined)) return;
    const last = this.lastHits.get(trackId);
    const ringing = last && audioEngine.hasVoice(last.voiceId) ? last : undefined;
    for (let tick = 1; tick < M8_TICKS_PER_STEP; tick++) {
      const at = time + (tick * length) / M8_TICKS_PER_STEP;
      if (this.replayFrom !== null && at < this.replayFrom) continue;
      const cells = this.ramps.flatMap((ramp): [string, number][] => {
        const value = ramp && rampValue(ramp, tick / M8_TICKS_PER_STEP);
        return ramp && value !== undefined && value !== rampValue(ramp, (tick - 1) / M8_TICKS_PER_STEP) ? [[ramp.code, value]] : [];
      });
      const sound = soundOffsets(cells);
      if (sound && ringing && at > ringing.when) audioEngine.changeVoiceAt(ringing.voiceId, at, { sound: soundFrom(ringing.sound, sound) });
      const sendFx = sendFxCommands(cells);
      if (sendFx) audioEngine.scheduleSendDelayChange(sendFx, at);
      const mixerFx = mixerFxCommands(cells);
      if (mixerFx) audioEngine.scheduleMixerChange(mixerFx, at);
    }
  }

  /** The hits scheduled since the transport last asked: when each one starts, with its re-hits' voices. */
  private scheduledHits: ScheduledHit[] = [];

  takeScheduledHits(): ScheduledHit[] {
    const hits = this.scheduledHits;
    this.scheduledHits = [];
    return hits;
  }

  /** While the transport replays steps (resume, tempo change): anything before this was already heard. */
  private replayFrom: number | null = null;

  setReplayFrom(time: number | null): void {
    this.replayFrom = time;
  }

  /** What earlier steps left behind for later ones (RND's last commands, held TBX tables). */
  saveStepMemory(): StepMemory {
    return {
      lanes: [...this.laneMemories].map(([track, memory]) => [track, [...memory] as LaneMemory]),
      repeats: [...this.laneRepeats].map(([track, repeats]) => [track, [...repeats]]),
      tables: [...this.heldTbx].map(([track, held]) => [track, { ...held }]),
      hits: [...this.tableHits],
    };
  }

  restoreStepMemory(memory: StepMemory): void {
    this.laneMemories = new Map(memory.lanes.map(([track, lanes]) => [track, [...lanes] as LaneMemory]));
    this.laneRepeats = new Map(memory.repeats.map(([track, repeats]) => [track, [...repeats]]));
    this.heldTbx = new Map(memory.tables.map(([track, held]) => [track, { ...held }]));
    this.tableHits = new Map(memory.hits);
  }

  /** Forgets what RND would re-play and held TBX tables; the transport calls this on PLAY. */
  resetVariationMemory(): void {
    this.laneMemories.clear();
    this.laneRepeats.clear();
    this.ramps = [];
    this.heldTbx.clear();
    this.tableHits.clear();
    this.stepHits = null;
    livePadHits.clear();
    this.trackTable = null;
    this.tableClock = { time: 0, tick: 0, seconds: this.straightStepSeconds === null ? 0 : this.tableTickFor(0) };
    this.remixes = [];
  }

  /**
   * RNL in FX1 randomises the hit: Y moves the note by up to +/-Y semitones, X picks a pad up to
   * X away in the same bank (only pads with a sample; stacked hits keep their own pad).
   */
  private randomisedHit<T extends { note?: string; instrumentId?: unknown }>(cells: T, xy: number, random: () => number, movePad: boolean): T {
    const x = xy >> 4;
    const y = xy & 15;
    let next = cells;
    if (y > 0 && typeof cells.note === 'string' && /^[A-G][-#]\d$/i.test(cells.note.trim())) {
      const offset = Math.max(-48, Math.min(59, noteToSemitoneOffset(cells.note) + Math.round((random() * 2 - 1) * y)));
      next = { ...next, note: noteName(offset) };
    }
    const id = cells.instrumentId;
    if (movePad && x > 0 && typeof id === 'number' && Number.isInteger(id)) {
      const bank = Math.floor(id / 16) * 16;
      const candidate = bank + ((((id - bank) + Math.round((random() * 2 - 1) * x)) % 16) + 16) % 16;
      const padId = instrumentIdToPadId(candidate);
      if (padId && audioEngine.getPadBuffer(padId)) next = { ...next, instrumentId: candidate };
    }
    return next;
  }

  private fireStep(
    step: TrackerStepItem,
    events: readonly unknown[] | undefined,
    time: number,
    trackId: number,
    duration: number,
    boundary: boolean,
    stepIndex: number,
    random: () => number,
    pull?: { readonly reach: number; readonly limit: number },
  ): void {
    if (Array.isArray(events) && events.length > 0) {
      for (const ev of events) this.triggerEvent(step, time, trackId, ev as BridgeStepEvent, duration, boundary, stepIndex, random, pull);
    } else {
      this.triggerEvent(step, time, trackId, undefined, duration, boundary, stepIndex, random, pull);
    }
  }

  /**
   * A row as it plays this time round: CHA / NTH decide its hit and lanes, RND and RNL fill theirs. The rolls
   * are seeded, so reading a row twice gives the same answer; `memory` is what RND re-plays, `repeats` what REP goes on from.
   */
  private playedRow(pattern: Pattern, track: PhraseTrack, row: number, pass: number, memory: LaneMemory, repeats: (LaneRepeat | undefined)[]) {
    const stored = track.steps[row % track.steps.length];
    if (!stored) return null;
    // Variation (Stage 4.4e-6c; M8 forms since the M8 alignment): seeded per track, rolled per loop and step.
    const seed = trackSeed(track.steps, track.seed ?? pattern.seed ?? defaultPatternSeed(projectController.getState().tracker.patterns.indexOf(pattern)), track.id);
    const random = seededRandom(seed, pass, track.id, row);
    // CHA / NTH: X lets the hit and the lanes to the left through, Y the lanes to the right.
    const { hit, lanes } = gatedLanes(phraseGates(stored, pass, (salt) => seededUnit(seed, pass, track.id, row, salt)));
    let step: TrackerStepItem = withoutLanes(stored, lanes);
    let events: unknown[] | undefined = Array.isArray(step.events)
      ? step.events.map((ev) => applyRandomLeft(withoutLanes(ev as BridgeStepEvent, lanes), random))
      : step.events;
    if (!hit) {
      // The hit sits this loop out; lanes to the right still act on the ringing note.
      step = { ...step, note: '---', instrumentId: null, events: undefined };
      events = undefined;
    }
    // RND re-plays its lane's last command; RNL randomises the cell to its left (FX1: the hit).
    // REP first: it goes on with the lane's last command, and its value counts as typed on this row.
    const first = events?.[0] as BridgeStepEvent | undefined;
    const typed = first ? { ...step, ...ownCells(first) } : step;
    const { cells, ramps } = applyRepeat(typed, repeats);
    if (cells !== typed) {
      // Only the lanes REP and RTO wrote, on the row and on the hit that reads it.
      const written = Object.fromEntries((['fx', 'fxValue', 'fx2', 'fx2Value', 'fx3', 'fx3Value'] as const)
        .filter((key) => cells[key] !== typed[key]).map((key) => [key, cells[key]])) as Partial<TrackerStepItem>;
      step = { ...step, ...written };
      if (first && events) events = [{ ...first, ...written }, ...events.slice(1)];
    }
    step = applyRandomLeft(applyRandomReplay(step, memory, random), random);
    noteRepeats(events?.[0] ? { ...step, ...ownCells(events[0] as BridgeStepEvent) } : step, ramps, repeats);
    return { stored, random, seed, hit, lanes, step, events, ramps };
  }

  /**
   * The GGR and GRV on rows about to play, so a groove starts on its own row (owner 2026-12-25): the row that holds
   * it is already the new groove's. GGR: FX1 and the first track win. GRV is read after RND / RNL.
   */
  readGrooves(patternIndex: number, tracks: ReadonlySet<number>, rows: readonly number[], passes: readonly number[]): { song?: number; tracks: Map<number, number> } {
    const found: { song?: number; tracks: Map<number, number> } = { tracks: new Map() };
    const groove = (raw: unknown) => (typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(GROOVE_COUNT - 1, Math.round(raw))) : 0);
    for (const id of tracks) {
      const on = this.phraseOn(patternIndex, id);
      if (!on || on.track.steps.length === 0) continue;
      const { pattern, track } = on;
      const row = rows[id] % track.steps.length;
      const cells = track.steps[row];
      if (!cells || !([cells.fx, cells.fx2, cells.fx3] as unknown[]).some((code) => code === 'GRV' || code === 'GGR' || code === 'RND' || code === 'RNL')) continue;
      const played = this.playedRow(pattern, track, row, passes[id], [...this.laneMemoryFor(id)] as LaneMemory, [...this.laneRepeatsFor(id)]);
      if (!played) continue;
      const { stored, lanes, step } = played;
      const lane = ([stored.fx, stored.fx2, stored.fx3] as unknown[]).indexOf('GGR');
      if (found.song === undefined && lane >= 0 && lanes[lane]) found.song = groove([stored.fxValue, stored.fx2Value, stored.fx3Value][lane]);
      const codes: unknown[] = [step.fx, step.fx2, step.fx3];
      const own = codes.indexOf('GRV');
      if (own >= 0) found.tracks.set(id, groove([step.fxValue, step.fx2Value, step.fx3Value][own]));
    }
    return found;
  }

  /** The HOP a track is about to come to on pass `pass` (FF = stop), when CHA / NTH let it through; it changes nothing. */
  readHop(patternIndex: number, trackIndex: number, row: number, pass: number): number | undefined {
    const on = this.phraseOn(patternIndex, trackIndex);
    const cells = on?.track.steps[row];
    if (!on || !cells) return undefined;
    const lane = ([cells.fx, cells.fx2, cells.fx3] as unknown[]).indexOf('HOP');
    if (lane < 0) return undefined;
    const played = this.playedRow(on.pattern, on.track, row, pass, [...(this.laneMemories.get(trackIndex) ?? [])] as LaneMemory, [...(this.laneRepeats.get(trackIndex) ?? [])]);
    if (!played?.lanes[lane]) return undefined;
    const raw = [cells.fxValue, cells.fx2Value, cells.fx3Value][lane];
    return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(255, Math.round(raw))) : 0;
  }

  /** A row of the phrase in `slot` as track `trackIndex` plays it on pass `pass`, for the nudge lane; it changes nothing the transport uses. */
  peekRow(patternIndex: number, slot: number, row: number, pass: number, trackIndex = slot): { hit: boolean; lanes: readonly boolean[]; step: TrackerStepItem } | null {
    const pattern = projectController.getState().tracker.patterns[patternIndex];
    const track = pattern?.tracks[slot];
    if (!pattern || !track) return null;
    const played = this.playedRow(pattern, track, row, pass, [...(this.laneMemories.get(trackIndex) ?? [])] as LaneMemory, [...(this.laneRepeats.get(trackIndex) ?? [])]);
    return played && { hit: played.hit, lanes: played.lanes, step: played.step };
  }

  scheduleStep(
    stepIndex: number,
    stepTime: number,
    duration: number,
    rmxScope: RmxScope | undefined,
    patternIndex: number,
    boundary: boolean,
    allowedTracks: ReadonlySet<number>,
    /** Which loop of the phrase this is, from 0 (Stage 4.4e-6c: CHA, NTH, RND). */
    pass = 0,
    /** M8 alignment: each track's own row and loop (phrase HOP moves them); unset = stepIndex / pass. */
    trackRows?: readonly number[],
    trackPasses?: readonly number[],
    /** A track on its own groove clock (GRV): DJFX LOOPER repeats on the song clock keep going. */
    ownClock = false,
    /** Each track's own start and length for this step, and PULL's way back (POCKET); unset = the step's. Mixer and delay moves stay on the step. */
    feel?: { readonly times: readonly number[]; readonly lengths: readonly number[]; readonly pulls: readonly { readonly reach: number; readonly limit: number }[] },
  ): void {
    const state = projectController.getState();
    const block = state.tracker.patterns[patternIndex] ? patternIndex : state.settings.activePatternIndex;

    const effectiveDuration =
      typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : 0.125;
    // T2c: no tick repeats this step (RMX let go, a step mode, or stopped): drop the repeat voices.
    if (!rmxScope?.hitTicks && !ownClock) this.clearRmxRepeats();

    // T3b: delay commands on this step, across tracks; the first track wins per setting.
    let stepSendFx: SendFxChange | undefined;
    let stepMixerFx: MixerFxChange | undefined;

    for (let id = 0; id < TRACKS; id++) {
      const on = allowedTracks.has(id) ? this.phraseOn(block, id) : null;
      if (!on) continue;
      const { pattern, track } = on;
      this.transpose = on.tsp;

      const inRmxRange =
        rmxScope !== undefined && id >= rmxScope.firstTrack && id <= rmxScope.lastTrack;
      const effectiveStepIdx = inRmxRange ? rmxScope.trackSteps?.[id] ?? rmxScope.stepIndex : trackRows?.[id] ?? stepIndex;
      const trackPass = trackPasses?.[id] ?? pass;
      if (!track.steps || track.steps.length === 0) continue;
      const repeats = this.laneRepeatsFor(id);
      const played = this.playedRow(pattern, track, effectiveStepIdx, trackPass, this.laneMemoryFor(id), inRmxRange ? [...repeats] : repeats);
      // Under the LOOPER a REP goes on along the track's own rows, so it is where it would have been afterwards.
      if (inRmxRange) this.playedRow(pattern, track, trackRows?.[id] ?? stepIndex, trackPass, [...this.laneMemoryFor(id)] as LaneMemory, repeats);
      if (!played) continue;
      const { stored, hit, lanes, random, seed } = played;
      this.ramps = played.ramps;
      let { step, events } = played;
      // TBX (owner 2026-12-31): a table starts on the track here and runs on across its hits until TBX 00 (table id 0)
      // or another TBX; PLAY starts with none. TBX 00 stops it even when the row's chance fails.
      const tbx = typeof stored.tableId === 'number' && (hit || stored.tableId === 0) ? stored.tableId : undefined;
      let started: HeldTable | undefined;
      if (tbx) {
        const tic = stepTic(step) ?? TBX_TIC;
        started = { id: tbx, start: this.tableTicksAt(stepTime, this.tableTickFor(effectiveDuration)), running: startTable(tic, Math.floor(seededUnit(seed, trackPass, id, effectiveStepIdx, TBX_ROLLS) * 0x100000000), freeTable(tbx), stepTho(step)) };
      }
      if (!inRmxRange) {
        if (tbx === 0) this.heldTbx.delete(id);
        else if (started) this.heldTbx.set(id, started);
      }
      // The LOOPER repeats a step with the TBX on it from its top; the track's own table goes on meanwhile.
      const running = started ?? (tbx === 0 ? undefined : this.heldTbx.get(id));
      // RMX (step 3b-2) reads the cells after RND / RNL, so a random restart row works.
      if (!inRmxRange) {
        const cells: readonly [unknown, unknown][] = [[step.fx, step.fxValue], [step.fx2, step.fx2Value], [step.fx3, step.fx3Value]];
        const byte = (raw: unknown) => (typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(255, Math.round(raw))) : 0);
        const rmxCell = cells.find(([code]) => code === 'RMX');
        if (rmxCell) {
          const value = byte(rmxCell[1]);
          this.remixes.push({ track: id, x: value >> 4, y: value & 0x0f });
        }
      }
      const hitRandom = firstLaneRandomLeft(step);
      if (hitRandom !== undefined && hit) {
        step = this.randomisedHit(step, hitRandom, random, true);
        events = events?.map((ev) => this.randomisedHit(ev as BridgeStepEvent, hitRandom, random, false));
      }
      const sendFx = sendFxCommands([[step.fx, step.fxValue], [step.fx2, step.fx2Value], [step.fx3, step.fx3Value]]);
      if (sendFx) {
        if (stepSendFx) mergeSendFx(stepSendFx, sendFx);
        else stepSendFx = sendFx;
      }
      const mixerFx = mixerFxCommands([[step.fx, step.fxValue], [step.fx2, step.fx2Value], [step.fx3, step.fx3Value]]);
      if (mixerFx) {
        if (stepMixerFx) mergeMixerFx(stepMixerFx, mixerFx);
        else stepMixerFx = mixerFx;
      }

      const hitTicks = inRmxRange ? rmxScope.hitTicks : undefined;
      if (hitTicks && hitTicks.length > 0) {
        // T2c: re-fire the grabbed step on each tick; each repeat fades the previous one out over a
        // short tail, so at most two repeats sound per track.
        const tickSeconds = effectiveDuration / RMX_EIGHTHS_PER_STEP;
        let voices = this.rmxRepeatVoices.get(id);
        if (!voices) {
          voices = [];
          this.rmxRepeatVoices.set(id, voices);
        }
        for (let hit = 0; hit < hitTicks.length; hit++) {
          const hitTime = stepTime + hitTicks[hit] * tickSeconds;
          const tail = rmxScope?.hitTails?.[hit] ?? 0.006;
          for (const voiceId of voices) audioEngine.stopVoiceAt(voiceId, hitTime, tail, false, false);
          voices.length = 0;
          this.rmxCapture = voices;
          this.rmxOnGrid = true;
          this.runTrackTable(running, hitTime, effectiveDuration, started !== undefined, stepTho(step));
          try {
            this.fireStep(step, events, hitTime, id, effectiveDuration, boundary, effectiveStepIdx, random);
          } finally {
            this.rmxCapture = null;
            this.rmxOnGrid = false;
          }
        }
        continue;
      }
      this.runTrackTable(running, stepTime, effectiveDuration, started !== undefined, stepTho(step));
      this.fireStep(step, events, feel?.times[id] ?? stepTime, id, feel?.lengths[id] ?? effectiveDuration, boundary, effectiveStepIdx, random, feel?.pulls[id]);
      this.glideRamps(id, feel?.times[id] ?? stepTime, feel?.lengths[id] ?? effectiveDuration);
    }
    this.transpose = 0;
    this.ramps = [];
    this.trackTable = null;
    this.stepHits = null;
    // A replayed step's delay and mixer moves already happened.
    if (this.replayFrom !== null && stepTime < this.replayFrom) return;
    if (stepSendFx) audioEngine.scheduleSendDelayChange(stepSendFx, stepTime);
    if (stepMixerFx) audioEngine.scheduleMixerChange(stepMixerFx, stepTime);
  }
}

export const trackerBridge = new TrackerBridge();
export default trackerBridge;