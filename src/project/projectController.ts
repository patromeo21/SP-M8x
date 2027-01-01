/**
 * SP-M8x Hybrid Music Production Suite
 * projectController.ts — Single Source of Truth for Global State & Hybrid Persistence
 */

import { freshSidechain, isSidechainSettings, normalizeSidechain, type SidechainSettings } from '../fx/sidechain';
import { DEFAULT_SEND_DELAY, MIXER_FX_CODES, SEND_FX_CODES, isSendDelaySettings, normalizeSendDelay, type SendDelaySettings } from '../fx/sendDelay';
import { soundTableOf, UndoRedoStack, type UndoableProjectData } from './undoStack';
import { validateStepEvent, type StepEvent } from './stepModel';
import { renameFxCells } from './fxRenames';
import { condPercentToCha } from './condToCha';
import { GROOVE_COUNT, isValidGroove, normalizeGrooves } from '../tracker/grooves';
import { applyHalfTime } from '../tracker/halfTime';
import { holdTbxStops, migrateMttToTicks, migrateToEchXy, migrateToM8Commands, migrateToM8Ticks, migrateToMtt } from './m8CommandMigration';
import { clampMtt, PHRASE_STEPS } from '../tracker/timingGrid';
import { cloneSeed, defaultPatternSeed } from '../tracker/variation';
import { cleanPocket, cleanPull, type Pocket } from '../tracker/pocket';
import { cleanSavedMeter } from './savedMeter';
import {
  CHAIN_ROWS, chainPhrases, cleanSong, freeChain, freePhrase, freePhrases, isOpenTrack, LAST_NUMBER, MAX_TRANSPOSE, phraseNumber, phrasesAt, phraseSlot, songCell, SONG_ROWS, songFromPatterns,
  type Chain, type ChainPhrase,
} from '../tracker/songGrid';
import { splitPhrases } from './phraseMigration';
import { keepSlowTics } from './ticModes';
import { moveProjectFlow } from './tableFlow';
import { validateConditionalTrig, type ConditionalTrig } from '../tracker/stepTypes';
import { instrumentIdToPadId, padIdToInstrumentId } from '../sampler/padIds';
import {
  clearPadScope,
  clearTableScope,
  clearTrackScope,
  createInitialLivePadEraseState,
  erasePadAtStepAndSubtick,
  resolveAdsrOnPadEvent,
  setEraseHold,
  setLiveEraseTargetPad,
  setPadHold,
  syncLiveEraseTransport,
  type AdsrEnvelopeDefaults,
  type LivePadEraseState,
  type SequencerStepRecord,
  type TableRowRecord,
} from '../tracker/padEraseAndClear';
import { createDefaultAHDSRParams, normalizeAHDSR, type AHDSRParams } from '../audio/ahdsr';
import { DEFAULT_MACRO_FX_CONTROLS, type MacroFxControl, type MacroFxControls } from '../fx/fxEngine';
import {
  INSTRUMENT_COUNT,
  createInstrument,
  isValidInstrumentId,
  sanitizeInstrument,
  validateFineTune,
  validateHighpass,
  validateLowpass,
  validateModSlot,
  validatePan,
  validateResonance,
  validateDelaySend,
  migrateTableStart,
  validateTableLength,
  FREE_TABLE_BASE as POOL_FREE_TABLE_BASE,
  MAX_FREE_TABLES as POOL_MAX_FREE_TABLES,
  freeTableNumber as poolFreeTableNumber,
  freeTableLabel as poolFreeTableLabel,
  instrumentTableLength,
  DEFAULT_TABLE_LENGTH,
  TABLE_TIC_RANGE,
  validateTableTic,
  MAX_TABLE_ROWS,
  MOD_SLOT_COUNT,
  type Instrument,
  type InstrumentTable,
  type ModSlot,
  type TableStart,
} from './instruments';
import type { FxBus } from '../fx/fxEngine';

export type BankId = 'A' | 'B' | 'C' | 'D';
/** FX1/FX2 throw codes (Stage 4.4e-6a names): ECH echo throw, BND bend. FL folded into LPF. */
export type VoiceSlotFxCode = 'ECH' | 'BND' | 'OFF';
/** FX3 punch-in codes: BC degrade (step 6b: PM and LOF retired). */
export type PunchInSlotFxCode = 'BC' | 'OFF';
/**
 * Note commands (Stage 4.4e-3), allowed in any FX cell: NOFF (shown as OFF) releases the hit after
 * XX ticks, KIL cuts it, DEL starts it late, RET XY re-hits every Y ticks with volume ramp X.
 * NOFF is stored apart from 'OFF', which has always meant an empty cell.
 */
export type NoteCommandCode = 'NOFF' | 'KIL' | 'DEL' | 'RET' | 'PSL';
export const NOTE_COMMAND_CODES: ReadonlySet<string> = new Set<string>(['NOFF', 'KIL', 'DEL', 'RET', 'PSL']);
/** Sound commands (Stage 4.4e-4), allowed in any FX cell; they add to the sound's own value. */
export type SoundCommandCode = 'VOL' | 'PIT' | 'FIN' | 'PAN' | 'LPF' | 'HPF' | 'RES';
export const SOUND_COMMAND_RANGES: Readonly<Record<SoundCommandCode, readonly [number, number]>> = {
  VOL: [-127, 127], PIT: [-48, 48], FIN: [-100, 100], PAN: [-64, 64], LPF: [-127, 127], HPF: [-127, 127], RES: [-127, 127],
};
/** The three FX lanes of a step or a stacked hit. */
const FX_LANES = [
  { lane: 1, code: 'fx', value: 'fxValue' },
  { lane: 2, code: 'fx2', value: 'fx2Value' },
  { lane: 3, code: 'fx3', value: 'fx3Value' },
] as const;
const isSoundCommand = (code: unknown): code is SoundCommandCode => typeof code === 'string' && code in SOUND_COMMAND_RANGES;
/**
 * Mod commands (Stage 4.4e-5), allowed in any FX cell: EA1-4 / LA1-4 add -100..100 % to an
 * envelope / LFO slot's amount; ET1-4 / LT1-4 restart that envelope / LFO XX ticks after a table row.
 */
export type ModCommandCode = `${'EA' | 'LA' | 'ET' | 'LT'}${1 | 2 | 3 | 4}`;
const isModCommand = (code: unknown): code is ModCommandCode => typeof code === 'string' && /^(EA|LA|ET|LT)[1-4]$/.test(code);
const modCommandRange = (code: ModCommandCode): readonly [number, number] => (code[1] === 'A' ? [-100, 100] : [0, 255]);
/** Variation commands (Stage 4.4e-6c; RNL added in the M8 alignment), allowed in any FX cell, values 0-255. */
export type VariationCommandCode = 'CHA' | 'NTH' | 'RND' | 'RNL' | 'SED';
const isVariationCommand = (code: unknown): code is VariationCommandCode =>
  code === 'CHA' || code === 'NTH' || code === 'RND' || code === 'RNL' || code === 'SED';
/** Phrase HOP (M8): its row takes no time and plays nothing; the track goes on from row XX of its next pass. FF stops it. */
/** Phrase flow cells: HOP, GGR (song groove, step 3b-1), GRV (a track's groove) and RMX (M8 re-sync, step 3b-2). */
export type FlowCellCode = 'HOP' | 'GGR' | 'GRV' | 'RMX' | 'TIC' | 'THO' | 'REP' | 'RTO';
const isFlowCell = (code: unknown): code is FlowCellCode => code === 'HOP' || code === 'GGR' || code === 'GRV' || code === 'RMX' || code === 'TIC' || code === 'THO' || code === 'REP' || code === 'RTO';
/** Sampler commands (Stage 4.5c): SLI 1-128, STA 0-255, LEN 1-255, LOP 0-255, PLY 0-3. */
export type SamplerCommandCode = 'SLI' | 'STA' | 'LEN' | 'LOP' | 'PLY';
const SAMPLER_COMMAND_RANGES: Readonly<Record<SamplerCommandCode, readonly [number, number]>> = {
  SLI: [1, 128], STA: [0, 255], LEN: [1, 255], LOP: [0, 255], PLY: [0, 3],
};
const isSamplerCommand = (code: unknown): code is SamplerCommandCode => typeof code === 'string' && code in SAMPLER_COMMAND_RANGES;
/** T3b: the shared delay's commands (VDE, XDF, XDT, XDL, XDR), whole bytes 00-FF. */
export type SendCommandCode = 'VDE' | 'XDF' | 'XDT' | 'XDL' | 'XDR';
const isSendCommand = (code: unknown): code is SendCommandCode => typeof code === 'string' && SEND_FX_CODES.has(code);
/** MIXER commands (2026-12-13): DJ filter DJC / DJR / DJT and track volumes VT1-VT8, whole bytes 00-FF. */
export type MixerCommandCode = 'DJC' | 'DJR' | 'DJT' | `VT${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`;
const isMixerCommand = (code: unknown): code is MixerCommandCode => typeof code === 'string' && MIXER_FX_CODES.has(code);
/** Codes any FX cell may hold besides its own column's codes. */
const anyCellCode = (code: unknown): boolean =>
  typeof code === 'string' &&
  (NOTE_COMMAND_CODES.has(code) || isSoundCommand(code) || isModCommand(code) || isVariationCommand(code) ||
    isSamplerCommand(code) || isSendCommand(code) || isMixerCommand(code) || isFlowCell(code));
export type StepFxCode = VoiceSlotFxCode | PunchInSlotFxCode | '00' | string;
/** Phrase lengths in steps; 48 (3 bars) added in Stage 4.4e-6d. */
/** Rows in a phrase. */
export type PhraseLength = number;

export interface PadProjectData {
  id: string;
  bank: BankId;
  name: string;
  isPolyphonic: boolean;
  fileName: string | null;
  targetTrack: number;
  /** The owner chose this track (step 4h). Off = AUTO: the bank's first track, and the view stays put. */
  trackSet?: boolean;
  chokeGroup: number | null;
  sliActive: boolean;
  /** SLICE NOTES (Stage 4.5b): phrase notes and the keyboard play slices, C-1 = slice 1. */
  sliceNotes?: boolean;
  /** Legacy (before Stage 4.1a): moved into the pad's instrument on load. */
  volume?: number;
  /** Legacy (before Stage 4.1a): moved into the pad's instrument on load. */
  adsr?: AHDSRParams;
}

export interface TrackerStepItem {
  note: string;
  instrumentId: number | null;
  fx?: string;
  fxValue?: number;
  fx2?: VoiceSlotFxCode | NoteCommandCode | SoundCommandCode | ModCommandCode | VariationCommandCode | SamplerCommandCode | SendCommandCode | MixerCommandCode | FlowCellCode | '';
  fx2Value?: number;
  fx3?: PunchInSlotFxCode | NoteCommandCode | SoundCommandCode | ModCommandCode | VariationCommandCode | SamplerCommandCode | SendCommandCode | MixerCommandCode | FlowCellCode | '';
  fx3Value?: number;
  subTickOffset?: number;
  velocity?: number;
  /** TBX (Stage 4.4d-4): a free table that runs alongside the sound's own table, this hit only. */
  tableId?: number | null;
  /** TBL (Stage 4.4d-4): pool table number 0-255 that replaces the sound's own table for this hit only. */
  tbl?: number | null;
  sliceIndex?: number;
  /** How far EUCLID rounded the hit up to its step, 0 to 1 (POCKET's PULL). A stack's hits carry their own. */
  pull?: number;
  events?: StepEvent[];
  trig?: ConditionalTrig;
}

/**
 * A table flow command (Stage 4.4d), of the FLOW column that left the screen on 2026-12-31 (tableFlow.ts moves what it
 * held into the FX columns). TIC sets ticks per row from this row on (1-254);
 * THO jumps to a row number (1-512). Instrument tables only; GRID tables ignore them.
 */
export type TableFlowCode = 'TIC' | 'THO';
export interface TableFlow {
  code: TableFlowCode;
  value: number;
}

/**
 * A flow command in one FX column (Stage 4.4d-3). Each FX column has its own playhead:
 * TIC (1-254) sets that column's ticks per row; HOP sends only that column to row `value`
 * (1-512), `count` times per note (0 = every time); THO sends every column there, as on the M8.
 */
export type TableColumnFlowCode = 'TIC' | 'HOP' | 'THO';
export interface TableColumnFlow {
  code: TableColumnFlowCode;
  value: number;
  count?: number;
}
export const MAX_HOP_COUNT = 15;

export interface TableStep {
  pitch: number | null;
  volume: number | null;
  reset?: boolean;
  fx?: VoiceSlotFxCode | NoteCommandCode | SoundCommandCode | ModCommandCode | VariationCommandCode | SamplerCommandCode | SendCommandCode | MixerCommandCode | FlowCellCode;
  fxValue?: number;
  fx2?: VoiceSlotFxCode | NoteCommandCode | SoundCommandCode | ModCommandCode | VariationCommandCode | SamplerCommandCode | SendCommandCode | MixerCommandCode | FlowCellCode;
  fx2Value?: number;
  fx3?: PunchInSlotFxCode | NoteCommandCode | SoundCommandCode | ModCommandCode | VariationCommandCode | SamplerCommandCode | SendCommandCode | MixerCommandCode | FlowCellCode;
  fx3Value?: number;
  subTickOffset?: number;
  flow?: TableFlow;
  fx1Flow?: TableColumnFlow;
  fx2Flow?: TableColumnFlow;
  fx3Flow?: TableColumnFlow;
}

export interface TrackerTable {
  id: number;
  name: string;
  /** The track the table was made on. Kept for old saves only; tables are shared by all tracks (Stage 4.4d-2). */
  trackIndex: number;
  /** Where the first row plays (Stage 4.4a). Tables saved before 4.4 are GRID: locked to the song position. */
  start?: TableStart;
  steps: TableStep[];
  /** TRIG tables: rows that play before the wrap (Stage 4.4d-2). GRID tables always use all their rows. */
  length?: number;
}

/**
 * One table pool, numbered like the M8 (Stage 4.4d-2): tables 0-127 belong to the 128 sounds,
 * 128-255 are free tables. A free table's number is 127 + its stored id, so old saves keep their ids.
 */
export const FREE_TABLE_BASE = POOL_FREE_TABLE_BASE;
export const MAX_FREE_TABLES = POOL_MAX_FREE_TABLES;
export const freeTableNumber = poolFreeTableNumber;
export const freeTableLabel = poolFreeTableLabel;

export interface Pattern {
  id: number;
  name: string;
  /** Always 16 (owner 2026-12-30). */
  length: PhraseLength;
  tracks: PhraseTrack[];
  /** Random seed for CHA / NTH / RND (Stage 4.4e-6c); absent = the phrase's default seed. */
  seed?: number;
  /** This phrase's own groove (owner 2026-12-26). Missing = the song groove. */
  groove?: number;
}

export interface PhraseTrack {
  id: number;
  steps: TrackerStepItem[];
  /** POCKET (owner 2026-12-26): the track's feel in this phrase. Missing = none. */
  pocket?: Pocket;
  /** This phrase's own groove (step 2: per phrase of one track). Missing = the song groove. */
  groove?: number;
  /** RE-ROLL's seed for this phrase; missing = its block's. */
  seed?: number;
}

/** What a save's commands and phrases have been through, oldest first. */
const COMMAND_SETS = ['m8-v1', 'm8-v2', 'm8-v3', 'm8-v4', 'm8-v5', 'm8-v6', 'm8-v7'] as const;

export interface ProjectSettings {
  bpm: number;
  masterVolume: number;
  activePatternIndex: number;
  trackVolumes?: number[];
  padTrackDefaults?: 'bank-pairs-v1';
  /**
   * Commands saved in their M8 forms (M8 alignment, 2026-12-12); absent = convert once on load.
   * 'm8-v2' adds TBX held per track (old TBX steps get a TBX 00 after them); 'm8-v6' is 16-step phrases, 'm8-v7' the TIC modes.
   */
  commandSet?: (typeof COMMAND_SETS)[number];
  /** Groove parity part 2: phrase MTT counts fixed 1/8 ticks. Absent = 48ths of a step, converted once on load. */
  mttUnits?: 'ticks-v1';
  fxControls?: MacroFxControls;
  /** Shared delay send settings (Stage 5 T3); missing or malformed loads the defaults. */
  sendDelay?: SendDelaySettings;
  /** MIXER DJ filter CUT (2026-12-13): where MST's DJ filter rests, 00-FF, 80 = off. Missing = 80. */
  djFilterCut?: number;
  /** M8 grooves (Stage 6 step 3b-1): 32 lists of 1-16 rows of ticks (00 skips). Missing = all straight. */
  grooves?: number[][];
  /** The song groove: what every track plays until a GGR (00-1F). Missing = 00. */
  defaultGroove?: number;
  /** HALF (owner 2026-12-25): the clock runs at double BPM and the beat is felt at half of it (halfTime.ts). Missing = off. */
  halfTime?: true;
  /** Sidechain bus 1 (Stage 5 T5); missing or malformed loads the defaults (off). */
  sidechain?: SidechainSettings;
}

export interface ControlAll {
  padVolumeOffset?: number;
  trackVolumeOffset?: number;
}

export interface ProjectState {
  settings: ProjectSettings;
  sampler: {
    pads: Record<string, PadProjectData>;
    /** Stage 4.1a instrument pool: always INSTRUMENT_COUNT entries, index = instrument ID. */
    instruments: Instrument[];
    /** Which instrument each pad plays. Defaults to the pad's own index (A1 -> iA1). */
    padInstruments: Record<string, number>;
  };
  tracker: {
    /** Phrases, eight to a block (songGrid.ts): block 1 holds 01-08. */
    patterns: Pattern[];
    tables?: TrackerTable[];
    /** Chains by number, and the song's rows of chain numbers per track (step 2, owner 2026-12-30). */
    chains?: (Chain | null)[];
    song?: number[][];
  };
}

export type ProjectStateListener = (state: ProjectState) => void;

const STORAGE_KEY = 'SP_M8X_PROJECT_STATE_V1';
const MIGRATION_BACKUP_KEY = 'SP_M8X_PROJECT_STATE_BEFORE_8_TRACKS';
const PHRASE_LENGTH = PHRASE_STEPS;
const TRACK_COUNT = 8;
const TABLE_PAGE_TICKS = 128;
const TABLE_PAGES = 4;
/** Stage 6 step 5d (owner 2026-12-14/15): at most 2 hits per step, M8-style restraint (was 3). */
const MAX_RECORDED_EVENTS_PER_STEP = 2;

const VOICE_SLOT_CODES = new Set<string>(['ECH', 'BND', 'OFF']);
const PUNCH_IN_SLOT_CODES = new Set<string>(['BC', 'OFF']);

function isMacroFxControls(value: unknown): value is MacroFxControls {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const controls = value as Record<string, unknown>;
  const keys = Object.keys(controls);
  if (keys.length !== 3 || !(['filterDrive', 'lofi', 'chorus'] as const).every((key) => keys.includes(key))) {
    return false;
  }
  return (['filterDrive', 'lofi', 'chorus'] as const).every((effect) => {
    const values = controls[effect];
    return Array.isArray(values) && values.length === 3 && values.every((item) =>
      typeof item === 'number' && Number.isFinite(item));
  });
}

/** The lengths a phrase could have before 16-step phrases, and what its stored rows were padded to. */
function isPhraseLength(value: number): boolean {
  return value === 16 || value === 32 || value === 48 || value === 64;
}

function emptyStep(): TrackerStepItem {
  return { note: '---', instrumentId: null };
}

/**
 * Commands that steer the track or the song from their row (HOP, GRV, GGR, RMX, SED, VT1-VT8, the DJ filter, the
 * delay). They are not the hit's, so they stay when EUCLID takes a hit away or puts a new one there.
 */
const steersTrack = (code: unknown): boolean => (isFlowCell(code) && code !== 'TIC' && code !== 'THO') || isMixerCommand(code) || isSendCommand(code) || code === 'SED';

/**
 * A row without its hit (owner 2026-12-26, clean hits): MTT, VOL, slice, TBL and the hit's own FX go; commands that
 * steer the track and TBX stay. COND, CHA and NTH say when a row plays, so they stay only while it still does
 * something: one of those commands, or other pads' hits (`othersPlay`).
 */
function rowWithoutHit(step: TrackerStepItem, othersPlay = false): TrackerStepItem {
  const row = emptyStep();
  if (typeof step.tableId === 'number') row.tableId = step.tableId;
  const stillPlays = othersPlay || row.tableId !== undefined || FX_LANES.some(({ code }) => steersTrack(step[code]));
  if (stillPlays && step.trig) row.trig = step.trig;
  for (const { code, value } of FX_LANES) {
    const cell = step[code];
    // TIC and THO beside a TBX are that table's speed and row, so they stay with it.
    if (steersTrack(cell) || ((cell === 'TIC' || cell === 'THO') && row.tableId !== undefined) || (stillPlays && (cell === 'CHA' || cell === 'NTH'))) Object.assign(row, { [code]: cell, [value]: step[value] });
  }
  return row;
}

/** What a stacked step's row shows: its first hit. */
function rowOfHit(first: StepEvent): Pick<TrackerStepItem, 'note' | 'instrumentId' | 'velocity' | 'subTickOffset' | 'sliceIndex' | 'pull'> {
  return {
    note: first.note, instrumentId: first.instrumentId ?? first.padId, velocity: first.velocity,
    subTickOffset: first.subTickOffset, sliceIndex: first.sliceIndex, pull: first.pull,
  };
}

/** A step after EUCLID takes one pad off it. The hits left keep their own VOL, MTT and FX; the first names the row. */
function withoutPad(step: TrackerStepItem, instrumentId: number): TrackerStepItem {
  const stack = step.events ?? [];
  // No stack: the pad's typed hit, or its own let-go (OFF).
  if (stack.length === 0) return step.instrumentId === instrumentId ? rowWithoutHit(step) : step;
  const left = stack.filter((event) => event.padId !== instrumentId);
  if (left.length === stack.length) return step;
  if (left.length === 0) return rowWithoutHit(step);
  // The row's FX are its first hit's, so they stay with it or go with it.
  return left[0] === stack[0] ? { ...step, events: left } : rowForNext(step, left);
}

/** A stack whose first hit is gone: the next one names the row and brings its own FX. */
function rowForNext(step: TrackerStepItem, left: StepEvent[]): TrackerStepItem {
  const first = left[0];
  const row: TrackerStepItem = { ...rowWithoutHit(step, true), ...rowOfHit(first), events: left };
  for (const { code, value } of FX_LANES) if (!row[code] && first[code]) Object.assign(row, { [code]: first[code], [value]: first[value] });
  return row;
}

function createTracks(): PhraseTrack[] {
  return Array.from({ length: TRACK_COUNT }, (_, id) => ({
    id,
    steps: Array.from({ length: PHRASE_LENGTH }, emptyStep),
  }));
}

function validTrack(index: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < TRACK_COUNT;
}

function defaultTrackForBank(bank: BankId): number {
  return ['A', 'B', 'C', 'D'].indexOf(bank) * 2;
}

function validateVolume(volume: number): void {
  if (!Number.isFinite(volume) || volume < 0 || volume > 1) {
    throw new Error('Track volume must be between 0 and 1.');
  }
}

/**
 * FX values by command (Stage 4.4e-3): BND (was PS) -24..24, note commands and throws 0..255, others 0..127.
 * With no code known (a value-only edit) the widest range is kept and playback clamps per command.
 */
function sanitizeFxSlotValue(value: unknown, code?: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Invalid FX parameter value.');
  }
  const [min, max] = code === 'BND'
    ? [-24, 24]
    : code === 'REP'
    ? [-127, 127]
    : code === 'RTO'
    ? [-127, 255]
    : isSoundCommand(code)
      ? SOUND_COMMAND_RANGES[code]
      : isModCommand(code)
      ? modCommandRange(code)
      : isSamplerCommand(code)
      ? SAMPLER_COMMAND_RANGES[code]
      // Throws (ECH, PM, LOF, BC) are 00-FF since the 00-FF stretch (2026-12-13).
      : (typeof code === 'string' && (NOTE_COMMAND_CODES.has(code) || VOICE_SLOT_CODES.has(code) || PUNCH_IN_SLOT_CODES.has(code))) ||
        isVariationCommand(code) || isSendCommand(code) || isMixerCommand(code) || isFlowCell(code)
      ? [0, 255]
      : code === undefined || code === null
        ? [-127, 255]
        : [0, 127];
  return Math.max(min, Math.min(max, Math.round(value)));
}

type AnyCellCode = NoteCommandCode | SoundCommandCode | ModCommandCode | VariationCommandCode | SamplerCommandCode | SendCommandCode | MixerCommandCode | FlowCellCode;

function sanitizeVoiceSlotCode(code: unknown): VoiceSlotFxCode | AnyCellCode | '' | undefined {
  if (code === undefined) return undefined;
  if (typeof code !== 'string') throw new Error('Invalid FX1/FX2 opcode.');
  if (code === '' || code === '00') return '';
  if (code === 'DR') return 'OFF';
  if (anyCellCode(code)) return code as AnyCellCode;
  if (!VOICE_SLOT_CODES.has(code)) throw new Error(`Invalid FX1/FX2 opcode: ${code}`);
  return code as VoiceSlotFxCode;
}

function sanitizePunchInSlotCode(code: unknown): PunchInSlotFxCode | AnyCellCode | '' | undefined {
  if (code === undefined) return undefined;
  if (typeof code !== 'string') throw new Error('Invalid FX3 punch-in opcode.');
  if (code === '' || code === '00') return '';
  if (anyCellCode(code)) return code as AnyCellCode;
  if (!PUNCH_IN_SLOT_CODES.has(code)) throw new Error(`Invalid FX3 punch-in opcode: ${code}`);
  return code as PunchInSlotFxCode;
}

function migrateStep(value: unknown): TrackerStepItem {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid phrase step.');
  // Old FX names (DL, PS, LF, FL) take their Stage 4.4e-6a names, on the step and its stacked events.
  // Step 6b: LOF / PM cells are removed and COND % becomes CHA at the same odds.
  const renamed = condPercentToCha(renameFxCells(value as Record<string, unknown>));
  // Stage 6 step 5d: a step holds at most 2 hits; older saves with 3 drop the third on load.
  const step = Array.isArray(renamed.events)
    ? { ...renamed, events: (renamed.events as Record<string, unknown>[]).slice(0, MAX_RECORDED_EVENTS_PER_STEP).map((event) => renameFxCells(event)) }
    : renamed;
  if (typeof step.note !== 'string') throw new Error('Invalid phrase note.');
  if (
    step.sliceIndex !== undefined &&
    (!Number.isInteger(step.sliceIndex) || (step.sliceIndex as number) < 1 || (step.sliceIndex as number) > 128)
  ) {
    throw new Error('Invalid slice index.');
  }
  let instrumentId = step.instrumentId;
  if ('sampleId' in step) {
    if (typeof step.sampleId !== 'string') throw new Error('Invalid legacy sample ID.');
    const match = /^([A-D])([1-9]|1[0-6])$/.exec(step.sampleId);
    const converted =
      step.sampleId === '--' || step.sampleId === ''
        ? null
        : match
          ? (match[1].charCodeAt(0) - 65) * 16 + Number(match[2]) - 1
          : undefined;
    if (converted === undefined || (instrumentId !== undefined && instrumentId !== converted)) {
      throw new Error('Invalid or conflicting legacy sample ID.');
    }
    instrumentId = converted;
  }
  if (
    instrumentId !== null &&
    (typeof instrumentId !== 'number' || !Number.isInteger(instrumentId) || instrumentId < 0 || instrumentId > 63)
  ) {
    throw new Error('Invalid instrument ID.');
  }
  if (step.events !== undefined) {
    if (!Array.isArray(step.events)) throw new Error('Invalid polyphonic step events.');
    step.events.forEach((event) => validateStepEvent(event as StepEvent));
  }
  if (step.trig !== undefined && !validateConditionalTrig(step.trig)) {
    throw new Error('Invalid phrase step condition.');
  }
  if (step.tbl !== undefined && step.tbl !== null && (!Number.isInteger(step.tbl) || (step.tbl as number) < 0 || (step.tbl as number) > 255)) {
    throw new Error('TBL must be a table number 0 to 255.');
  }
  const fx1 = typeof step.fx === 'string' && step.fx === 'DR' ? 'OFF' : step.fx;
  const fx1Value = sanitizeFxSlotValue(step.fxValue, fx1);
  const fx2 = sanitizeVoiceSlotCode(step.fx2);
  const fx2Value = sanitizeFxSlotValue(step.fx2Value, fx2);
  const fx3 = sanitizePunchInSlotCode(step.fx3);
  const fx3Value = sanitizeFxSlotValue(step.fx3Value, fx3);
  const { sampleId: _sampleId, ...rest } = step;
  // A stack's row names its first hit. Until 2026-12-26 taking that pad off a stack left its name and VOL behind.
  const first = (step.events as StepEvent[] | undefined)?.[0];
  const misnamed = first !== undefined && instrumentId !== (first.instrumentId ?? first.padId);
  return {
    ...rest,
    note: step.note,
    instrumentId: instrumentId as number | null,
    ...(misnamed ? rowOfHit(first) : {}),
    ...(fx1 !== undefined ? { fx: fx1 as string } : {}),
    ...(fx1Value !== undefined ? { fxValue: fx1Value } : {}),
    ...(fx2 !== undefined ? { fx2 } : {}),
    ...(fx2Value !== undefined ? { fx2Value: fx2Value } : {}),
    ...(fx3 !== undefined ? { fx3 } : {}),
    ...(fx3Value !== undefined ? { fx3Value: fx3Value } : {}),
  };
}

/**
 * Stage 4.1a: builds or validates the instrument pool. On the first load of an
 * older project, each pad's volume and envelope move into its own instrument
 * (pad A1 -> iA1) and are removed from the pad, so the instrument is the only owner.
 */
function migrateInstruments(state: ProjectState): boolean {
  let changed = false;
  const pads = state.sampler.pads;
  const rawInstruments = (state.sampler as { instruments?: unknown }).instruments;
  if (rawInstruments === undefined) {
    const instruments = Array.from({ length: INSTRUMENT_COUNT }, (_, id) => createInstrument(id));
    for (const [padId, pad] of Object.entries(pads)) {
      const id = padIdToInstrumentId(padId);
      if (id === null) continue;
      instruments[id] = createInstrument(id, {
        name: pad.name,
        volume: pad.volume ?? 1,
        adsr: pad.adsr ?? createDefaultAHDSRParams(),
      });
    }
    state.sampler.instruments = instruments;
    changed = true;
  } else {
    if (!Array.isArray(rawInstruments) || rawInstruments.length !== INSTRUMENT_COUNT) {
      throw new Error('Invalid instrument pool.');
    }
    state.sampler.instruments = rawInstruments.map((raw, id) => sanitizeInstrument(raw, id));
  }
  for (const pad of Object.values(pads)) {
    if (pad.volume !== undefined || pad.adsr !== undefined) {
      delete pad.volume;
      delete pad.adsr;
      changed = true;
    }
  }
  const rawMap = (state.sampler as { padInstruments?: unknown }).padInstruments;
  if (rawMap !== undefined && (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap))) {
    throw new Error('Invalid pad instrument map.');
  }
  const map = (rawMap ?? {}) as Record<string, unknown>;
  if (rawMap === undefined) changed = true;
  const padInstruments: Record<string, number> = {};
  for (const padId of Object.keys(pads)) {
    const stored = map[padId];
    if (stored === undefined) {
      const own = padIdToInstrumentId(padId);
      if (own === null) throw new Error(`Invalid pad ${padId}.`);
      padInstruments[padId] = own;
      changed = true;
    } else if (!isValidInstrumentId(stored)) {
      throw new Error(`Invalid instrument for pad ${padId}.`);
    } else {
      padInstruments[padId] = stored;
    }
  }
  state.sampler.padInstruments = padInstruments;
  return changed;
}

function migrateProject(state: ProjectState): boolean {
  if (
    !state ||
    typeof state !== 'object' ||
    !state.settings ||
    !state.sampler ||
    !state.sampler.pads ||
    typeof state.sampler.pads !== 'object' ||
    Array.isArray(state.sampler.pads) ||
    !state.tracker ||
    !Array.isArray(state.tracker.patterns)
  ) {
    throw new Error('Invalid project state.');
  }
  let changed = false;
  // Stage 6 step 3a: tick values move to M8 ticks once ('m8-v3'). Done first, before the sidechain
  // is clamped to its new one-step OFFSET range, so an old OFFSET of 8 becomes 6, not 5.
  const { commandSet } = state.settings;
  const before = (marker: (typeof COMMAND_SETS)[number]) => commandSet === undefined || COMMAND_SETS.indexOf(commandSet) < COMMAND_SETS.indexOf(marker);
  if (before('m8-v3')) {
    if (migrateToM8Ticks(state)) changed = true;
  }
  // Stage 6 step 3c: phrase SUB eighths become MTT 48ths once ('m8-v4').
  if (before('m8-v4')) {
    if (migrateToMtt(state)) changed = true;
  }
  // Stage 6 step 3d: ECH becomes ECH XY once ('m8-v5').
  if (before('m8-v5')) {
    if (migrateToEchXy(state)) changed = true;
  }
  const sidechain = state.settings.sidechain;
  if (!isSidechainSettings(sidechain)) {
    state.settings.sidechain = freshSidechain();
    changed = true;
  } else {
    const normalized = normalizeSidechain(sidechain);
    if (JSON.stringify(normalized) !== JSON.stringify(sidechain)) changed = true;
    state.settings.sidechain = normalized;
  }
  const sendDelay = state.settings.sendDelay;
  if (!isSendDelaySettings(sendDelay)) {
    state.settings.sendDelay = { ...DEFAULT_SEND_DELAY };
    changed = true;
  } else {
    const normalized = normalizeSendDelay(sendDelay);
    if ((['timeL', 'timeR', 'feedback', 'ret'] as const).some((key) => normalized[key] !== sendDelay[key])) changed = true;
    state.settings.sendDelay = normalized;
  }
  if (state.settings.grooves !== undefined) {
    const grooves = normalizeGrooves(state.settings.grooves);
    if (JSON.stringify(grooves) !== JSON.stringify(state.settings.grooves)) changed = true;
    state.settings.grooves = grooves;
  }
  if (state.settings.halfTime !== undefined && state.settings.halfTime !== true) {
    delete state.settings.halfTime;
    changed = true;
  }
  const defaultGroove = state.settings.defaultGroove;
  if (defaultGroove !== undefined && (!Number.isInteger(defaultGroove) || defaultGroove < 0 || defaultGroove >= GROOVE_COUNT)) {
    delete state.settings.defaultGroove;
    changed = true;
  }
  // Groove parity part 2: MTT on swung song-groove rows moves to fixed 1/8 ticks once.
  if (state.settings.mttUnits !== 'ticks-v1') {
    migrateMttToTicks(state, normalizeGrooves(state.settings.grooves)[state.settings.defaultGroove ?? 0]);
    state.settings.mttUnits = 'ticks-v1';
    changed = true;
  }
  const djFilterCut = state.settings.djFilterCut;
  if (djFilterCut !== undefined && (!Number.isInteger(djFilterCut) || djFilterCut < 0 || djFilterCut > 255)) {
    delete state.settings.djFilterCut;
    changed = true;
  }
  const controls = state.settings.fxControls;
  const controlEffects = ['filterDrive', 'lofi', 'chorus'] as const;
  if (!isMacroFxControls(controls)) {
    state.settings.fxControls = {
      filterDrive: [...DEFAULT_MACRO_FX_CONTROLS.filterDrive],
      lofi: [...DEFAULT_MACRO_FX_CONTROLS.lofi],
      chorus: [...DEFAULT_MACRO_FX_CONTROLS.chorus],
    };
    changed = true;
  } else {
    for (const effect of controlEffects) {
      const values = controls[effect];
      for (let index = 0; index < values.length; index++) {
        const clamped = Math.max(0, Math.min(1, values[index]));
        if (clamped !== values[index]) changed = true;
        values[index] = clamped;
      }
    }
  }
  const migratePadTrackDefaults = state.settings.padTrackDefaults === undefined;
  if (!migratePadTrackDefaults && state.settings.padTrackDefaults !== 'bank-pairs-v1') {
    throw new Error('Invalid pad track defaults marker.');
  }
  if (state.settings.trackVolumes === undefined) {
    state.settings.trackVolumes = Array(TRACK_COUNT).fill(1);
    changed = true;
  } else {
    if (!Array.isArray(state.settings.trackVolumes) || state.settings.trackVolumes.length !== TRACK_COUNT) {
      throw new Error('Invalid track volumes.');
    }
    state.settings.trackVolumes.forEach(validateVolume);
  }
  for (const bank of ['A', 'B', 'C', 'D'] as BankId[]) {
    for (let i = 1; i <= 16; i++) {
      const id = `${bank}${i}`;
      const pad = state.sampler.pads[id];
      if (pad === undefined) {
        state.sampler.pads[id] = {
          id,
          bank,
          name: `EMPTY ${id}`,
          isPolyphonic: true,
          fileName: null,
          targetTrack: defaultTrackForBank(bank),
          chokeGroup: null,
          sliActive: false,
        };
        changed = true;
      } else {
        if (!pad || typeof pad !== 'object' || Array.isArray(pad)) throw new Error(`Invalid pad ${id}.`);
        if (pad.isPolyphonic === undefined) {
          pad.isPolyphonic = true;
          changed = true;
        } else if (typeof pad.isPolyphonic !== 'boolean') {
          throw new Error(`Invalid polyphonic state for ${id}.`);
        }
        if (pad.sliActive === undefined) {
          pad.sliActive = false;
          changed = true;
        } else if (typeof pad.sliActive !== 'boolean') {
          throw new Error(`Invalid SLI state for ${id}.`);
        }
        if (pad.sliceNotes !== undefined && typeof pad.sliceNotes !== 'boolean') {
          throw new Error(`Invalid SLICE NOTES state for ${id}.`);
        }
        if (pad.trackSet !== undefined && typeof pad.trackSet !== 'boolean') {
          throw new Error(`Invalid track choice for ${id}.`);
        }
        if (pad.targetTrack === undefined) {
          pad.targetTrack = defaultTrackForBank(bank);
          changed = true;
        } else if (!validTrack(pad.targetTrack)) {
          throw new Error(`Invalid target track for ${id}.`);
        } else if (migratePadTrackDefaults && bank !== 'A' && pad.targetTrack === 0) {
          pad.targetTrack = defaultTrackForBank(bank);
          changed = true;
        }
        if (pad.volume !== undefined) validateVolume(pad.volume);
        if (pad.chokeGroup === undefined) {
          pad.chokeGroup = null;
          changed = true;
        } else if (
          pad.chokeGroup !== null &&
          (!Number.isInteger(pad.chokeGroup) || pad.chokeGroup < 1 || pad.chokeGroup > 8)
        ) {
          throw new Error(`Invalid choke group for ${id}.`);
        }
        if (pad.adsr !== undefined) pad.adsr = normalizeAHDSR(pad.adsr);
      }
    }
  }
  if (migratePadTrackDefaults) {
    state.settings.padTrackDefaults = 'bank-pairs-v1';
    changed = true;
  }
  if (migrateInstruments(state)) changed = true;
  const patterns = state.tracker.patterns;
  if (!Number.isInteger(state.settings.activePatternIndex) || !patterns[state.settings.activePatternIndex]) {
    throw new Error('Invalid active pattern index.');
  }
  let nextId =
    patterns.reduce((max, pattern) => {
      if (
        !pattern ||
        typeof pattern !== 'object' ||
        !Number.isInteger(pattern.id) ||
        typeof pattern.name !== 'string'
      ) {
        throw new Error('Invalid pattern.');
      }
      return Math.max(max, pattern.id);
    }, 0) + 1;
  const continuations: Pattern[] = [];
  for (const pattern of patterns) {
    const legacy = pattern as Pattern & { steps?: unknown };
    if (legacy.steps !== undefined) {
      if (legacy.tracks !== undefined || !Array.isArray(legacy.steps) || legacy.steps.length === 0) {
        throw new Error('Invalid legacy phrase.');
      }
      const steps = legacy.steps.map(migrateStep);
      const chunks = Math.ceil(steps.length / PHRASE_LENGTH);
      for (let chunk = 0; chunk < chunks; chunk++) {
        const tracks = createTracks();
        const part = steps.slice(chunk * PHRASE_LENGTH, (chunk + 1) * PHRASE_LENGTH);
        part.forEach((step, index) => {
          tracks[0].steps[index] = step;
        });
        if (chunk === 0) {
          pattern.tracks = tracks;
          delete legacy.steps;
        } else {
          continuations.push({
            id: nextId++,
            name: `${pattern.name} (part ${chunk + 1})`,
            length: PHRASE_LENGTH,
            tracks,
          });
        }
      }
      pattern.length = PHRASE_LENGTH;
      changed = true;
    } else {
      if (!Array.isArray(pattern.tracks) || pattern.tracks.length !== TRACK_COUNT) {
        throw new Error('Invalid phrase tracks.');
      }
      if (pattern.length === undefined) {
        pattern.length = PHRASE_LENGTH;
        changed = true;
      }
      const saved: Omit<Pattern, 'length'> & { length: number; meter?: unknown } = pattern;
      if (saved.meter !== undefined && !cleanSavedMeter(saved)) changed = true;
      if (saved.meter === undefined && !isPhraseLength(pattern.length)) throw new Error('Invalid phrase length.');
      if (!before('m8-v6') && (saved.meter !== undefined || pattern.length !== PHRASE_LENGTH)) throw new Error('Invalid phrase length.');
      if (pattern.seed !== undefined && (!Number.isInteger(pattern.seed) || pattern.seed < 0 || pattern.seed > 0xffffffff)) {
        throw new Error('Invalid phrase seed.');
      }
      if (pattern.groove !== undefined && (!Number.isInteger(pattern.groove) || pattern.groove < 0 || pattern.groove >= GROOVE_COUNT)) {
        delete pattern.groove;
        changed = true;
      }
      const storedLength = pattern.tracks[0]?.steps?.length;
      if (!isPhraseLength(storedLength) || storedLength < pattern.length) {
        throw new Error('Invalid phrase track length.');
      }
      pattern.tracks.forEach((track, index) => {
        if (!track || track.id !== index || !Array.isArray(track.steps) || track.steps.length !== storedLength) {
          throw new Error('Invalid phrase track.');
        }
        const saved: PhraseTrack & { loop?: unknown } = track;
        if (saved.loop !== undefined && (!before('m8-v6') || typeof saved.loop !== 'number' || !Number.isInteger(saved.loop) || saved.loop < 1 || saved.loop > 63)) {
          delete saved.loop;
          changed = true;
        }
        if (track.groove !== undefined && (!Number.isInteger(track.groove) || track.groove < 0 || track.groove >= GROOVE_COUNT)) delete track.groove;
        if (track.seed !== undefined && (!Number.isInteger(track.seed) || track.seed < 0 || track.seed > 0xffffffff)) delete track.seed;
        if (track.pocket !== undefined) {
          const pocket = cleanPocket(track.pocket);
          if (pocket) track.pocket = pocket;
          else delete track.pocket;
        }
        track.steps.forEach((step, stepIdx) => {
          if ('sampleId' in (step ?? {})) throw new Error('Legacy sample ID in phrase track.');
          track.steps[stepIdx] = migrateStep(step);
          for (const hit of [track.steps[stepIdx], ...track.steps[stepIdx].events ?? []]) {
            if (hit.pull !== undefined && cleanPull(hit.pull) === undefined) delete hit.pull;
          }
        });
      });
    }
  }
  patterns.push(...continuations);
  const tablesChanged = normalizeTablePages(state);
  // M8 alignment (2026-12-12): saved commands take their M8 forms once.
  if (state.settings.commandSet === undefined) {
    const { notes } = migrateToM8Commands(state);
    if (notes.nthCapped + notes.etDelayDropped + notes.modUnmatched > 0) {
      console.info('[SP-M8x] Commands moved to M8 forms:', notes);
    }
    state.settings.commandSet = 'm8-v1';
    changed = true;
  }
  if (state.settings.commandSet === 'm8-v1') {
    holdTbxStops(state);
    state.settings.commandSet = 'm8-v2';
    changed = true;
  }
  if (state.settings.commandSet === 'm8-v2') {
    // Tick values were converted at the start of this migration.
    state.settings.commandSet = 'm8-v3';
    changed = true;
  }
  if (state.settings.commandSet === 'm8-v3') {
    // SUB was converted to MTT at the start of this migration.
    state.settings.commandSet = 'm8-v4';
    changed = true;
  }
  if (state.settings.commandSet === 'm8-v4') {
    // ECH was converted to ECH XY at the start of this migration.
    state.settings.commandSet = 'm8-v5';
    changed = true;
  }
  let loopPages: ReturnType<typeof splitPhrases> | undefined;
  if (state.settings.commandSet === 'm8-v5') {
    loopPages = splitPhrases(state);
    state.settings.commandSet = 'm8-v6';
    changed = true;
  }
  if (state.settings.commandSet === 'm8-v6') {
    keepSlowTics(state);
    state.settings.commandSet = 'm8-v7';
    changed = true;
  } else if (state.settings.commandSet !== 'm8-v7') {
    throw new Error('Invalid command set marker.');
  }
  // The song (step 2): a save without one gets it from its phrases.
  const song = cleanSong(state.tracker);
  if (!song) {
    moveGroovesToTracks(state.tracker.patterns);
    changed = true;
  }
  Object.assign(state.tracker, song ?? songFromPatterns(state.tracker.patterns, loopPages));
  // The FLOW column is gone (owner 2026-12-31): what it held moves into the FX columns.
  if (moveProjectFlow(state)) changed = true;
  return tablesChanged || changed;
}

/** A groove used to belong to all eight tracks of a phrase; now each of its phrases has it. */
function moveGroovesToTracks(patterns: readonly Pattern[]): void {
  for (const pattern of patterns) {
    if (pattern.groove === undefined) continue;
    for (const track of pattern.tracks) track.groove = pattern.groove;
    delete pattern.groove;
  }
}

function normalizeTablePages(state: ProjectState): boolean {
  const tables = state.tracker.tables ?? [];
  if (!Array.isArray(tables)) throw new Error('Invalid tables.');
  let changed = false;
  for (const table of tables) {
    if (
      !table ||
      !Array.isArray(table.steps) ||
      table.steps.length > TABLE_PAGE_TICKS * TABLE_PAGES ||
      table.steps.some((step) => !step || typeof step !== 'object' || Array.isArray(step))
    ) {
      throw new Error('Invalid table steps.');
    }
    if (table.trackIndex === undefined) {
      table.trackIndex = 0;
      changed = true;
    } else if (!validTrack(table.trackIndex)) {
      throw new Error('Invalid table track index.');
    }
    if (table.length !== undefined) validateTableLength(table.length);
    // GRID was removed 2026-12-08: old GRID tables, and tables saved before Stage 4.4, load as TRIG.
    const start = migrateTableStart((table as { start?: unknown }).start);
    if (table.start !== start) {
      table.start = start;
      changed = true;
    }
    // Old FX names (Stage 4.4e-6a) take their new names.
    table.steps.forEach((step, index) => {
      const renamed = renameFxCells(step);
      if (renamed !== step) {
        table.steps[index] = renamed;
        changed = true;
      }
    });
    if (table.steps.length === TABLE_PAGE_TICKS * TABLE_PAGES) {
      for (const step of table.steps) {
        if ((step.fx as string | undefined) === 'DR') {
          step.fx = 'OFF';
          changed = true;
        }
        if ((step.fx2 as string | undefined) === 'DR') {
          step.fx2 = 'OFF';
          changed = true;
        }
      }
      continue;
    }
    const previous = table.steps;
    const steps = Array.from({ length: TABLE_PAGE_TICKS * TABLE_PAGES }, (): TableStep => ({
      pitch: null,
      volume: null,
    }));
    if (previous.length === 16) {
      for (const page of [0, 1]) {
        for (let index = 0; index < previous.length; index++) {
          steps[page * TABLE_PAGE_TICKS + index] = { ...previous[index] };
        }
      }
    } else {
      for (let index = 0; index < Math.min(previous.length, steps.length); index++) {
        steps[index] = { ...previous[index] };
      }
    }
    table.steps = steps;
    changed = true;
  }
  let nextTableId = tables.reduce((max, table) => Math.max(max, table.id), 0) + 1;
  for (const table of [...tables]) {
    for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
      if (trackIndex === table.trackIndex) continue;
      const hasReference = state.tracker.patterns.some((pattern) =>
        pattern.tracks[trackIndex].steps.some((step) => step.tableId === table.id),
      );
      if (!hasReference) continue;
      const tableId = nextTableId++;
      tables.push({
        ...table,
        id: tableId,
        trackIndex,
        steps: table.steps.map((step) => ({ ...step })),
      });
      for (const pattern of state.tracker.patterns) {
        const track = pattern.tracks[trackIndex];
        for (const step of track.steps) {
          if (step.tableId === table.id) step.tableId = tableId;
        }
      }
      changed = true;
    }
  }
  return changed;
}

/** Validates and normalizes edits to one table row. Throws on an invalid value. */
/** Editing a row past LEN makes it play: LEN grows to the next 16 rows. */
function extendTableToRow(table: Pick<InstrumentTable, 'steps' | 'length'>, stepIndex: number): void {
  if (stepIndex >= instrumentTableLength(table)) {
    table.length = Math.min(MAX_TABLE_ROWS, Math.ceil((stepIndex + 1) / 16) * 16);
  }
}

function sanitizeTableStepChanges(rawChanges: Partial<TableStep>): Partial<TableStep> {
  const changes = renameFxCells(rawChanges);
  if (
    changes.pitch !== undefined &&
    changes.pitch !== null &&
    (!Number.isInteger(changes.pitch) || changes.pitch < -24 || changes.pitch > 24)
  ) {
    throw new Error('Table pitch must be -24 to 24.');
  }
  if (
    changes.volume !== undefined &&
    changes.volume !== null &&
    (!Number.isInteger(changes.volume) || changes.volume < 0 || changes.volume > 127)
  ) {
    throw new Error('Table volume must be 0 to 127.');
  }
  if (
    changes.subTickOffset !== undefined &&
    (!Number.isInteger(changes.subTickOffset) || changes.subTickOffset < -8 || changes.subTickOffset > 8)
  ) {
    throw new Error('Table microtiming must be -8 to 8.');
  }
  if (changes.flow !== undefined) {
    const flow = changes.flow as unknown as { code?: unknown; value?: unknown } | null;
    if (flow === null || typeof flow !== 'object') throw new Error('Table flow must be TIC or THO with a value.');
    const max = flow.code === 'TIC' ? TABLE_TIC_RANGE.max : flow.code === 'THO' ? MAX_TABLE_ROWS : 0;
    if (max === 0) throw new Error('Table flow must be TIC or THO.');
    if (!Number.isInteger(flow.value) || (flow.value as number) < (flow.code === 'TIC' ? TABLE_TIC_RANGE.min : 1) || (flow.value as number) > max) {
      throw new Error(`Table ${String(flow.code)} must be ${flow.code === 'TIC' ? TABLE_TIC_RANGE.min : 1} to ${max}.`);
    }
  }
  for (const key of ['fx1Flow', 'fx2Flow', 'fx3Flow'] as const) {
    if (changes[key] === undefined) continue;
    const flow = changes[key] as unknown as { code?: unknown; value?: unknown; count?: unknown } | null;
    if (flow === null || typeof flow !== 'object') throw new Error('Table column flow must be TIC, HOP or THO with a value.');
    const max = flow.code === 'TIC' ? TABLE_TIC_RANGE.max : flow.code === 'HOP' || flow.code === 'THO' ? MAX_TABLE_ROWS : 0;
    if (max === 0) throw new Error('Table column flow must be TIC, HOP or THO.');
    if (!Number.isInteger(flow.value) || (flow.value as number) < (flow.code === 'TIC' ? TABLE_TIC_RANGE.min : 1) || (flow.value as number) > max) {
      throw new Error(`Table ${String(flow.code)} must be ${flow.code === 'TIC' ? TABLE_TIC_RANGE.min : 1} to ${max}.`);
    }
    if (flow.count !== undefined && (flow.code !== 'HOP' || !Number.isInteger(flow.count) || (flow.count as number) < 0 || (flow.count as number) > MAX_HOP_COUNT)) {
      throw new Error(`Table HOP count must be 0 to ${MAX_HOP_COUNT}.`);
    }
  }
  const sanitizedChanges: Partial<TableStep> = { ...changes };
  if ((sanitizedChanges.fx as string | undefined) === 'DR') sanitizedChanges.fx = 'OFF';
  if ((sanitizedChanges.fx2 as string | undefined) === 'DR') sanitizedChanges.fx2 = 'OFF';
  const isCode = (set: ReadonlySet<string>, code: unknown) => typeof code === 'string' && (set.has(code) || anyCellCode(code));
  if (sanitizedChanges.fx !== undefined && sanitizedChanges.fx !== null && !isCode(VOICE_SLOT_CODES, sanitizedChanges.fx)) {
    throw new Error(`Invalid Table FX1 opcode: ${String(sanitizedChanges.fx)}`);
  }
  if (
    sanitizedChanges.fx2 !== undefined &&
    sanitizedChanges.fx2 !== null &&
    !isCode(VOICE_SLOT_CODES, sanitizedChanges.fx2)
  ) {
    throw new Error(`Invalid Table FX2 opcode: ${String(sanitizedChanges.fx2)}`);
  }
  if (
    sanitizedChanges.fx3 !== undefined &&
    sanitizedChanges.fx3 !== null &&
    !isCode(PUNCH_IN_SLOT_CODES, sanitizedChanges.fx3)
  ) {
    throw new Error(`Invalid Table FX3 punch-in opcode: ${String(sanitizedChanges.fx3)}`);
  }
  if (sanitizedChanges.fxValue !== undefined) sanitizedChanges.fxValue = sanitizeFxSlotValue(sanitizedChanges.fxValue, sanitizedChanges.fx);
  if (sanitizedChanges.fx2Value !== undefined) sanitizedChanges.fx2Value = sanitizeFxSlotValue(sanitizedChanges.fx2Value, sanitizedChanges.fx2);
  if (sanitizedChanges.fx3Value !== undefined) sanitizedChanges.fx3Value = sanitizeFxSlotValue(sanitizedChanges.fx3Value, sanitizedChanges.fx3);
  return sanitizedChanges;
}

class ProjectController {
  private state: ProjectState;
  private listeners: Set<ProjectStateListener> = new Set();
  private saveFailed = false;
  private readOnly = false;
  private migrationBackup: string | null = null;
  private undoStack = new UndoRedoStack(16);
  /**
   * Takes (Stage 6 step 5c, owner 2026-12-15): while recording, each loop pass is one take and one
   * undo step. Edits during an open take are gathered (no undo step each) until the pass is committed.
   */
  private takeOpen = false;
  /**
   * SNAPSHOT (Stage 6 step 9, owner 2026-12-15): one slot for this session only (not saved), holding
   * the arrangement: phrases, tables, grooves (and the song groove), BPM and the active phrase.
   */
  private snapshot: string | null = null;
  private slideOpen = false;
  private takeDirty = false;
  /** The newest undo step is a committed take, so DISCARD can remove exactly that pass. */
  private lastStepIsTake = false;
  private selectedTrackIndex = 0;
  /** Where the song, chain and phrase screens are: a song row, and a row in the selected track's chain there. Not saved. */
  private songRow = 0;
  private chainRow = 0;
  private liveEraseState: LivePadEraseState = createInitialLivePadEraseState('A');

  constructor() {
    this.state = this.getDefaultState();
    try {
      if (typeof window === 'undefined') return;
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === null) return;
      const loaded = JSON.parse(saved) as ProjectState;
      const migrated = migrateProject(loaded);
      this.state = loaded;
      if (migrated) {
        this.migrationBackup = saved;
        this.saveToLocalStorage();
      }
    } catch (e) {
      this.readOnly = true;
      this.saveFailed = true;
      this.freezeState(this.state);
      console.error('[ProjectController] Failed to load project; using read-only defaults:', e);
    } finally {
      this.undoStack.seed(this.state);
    }
  }

  private freezeState(value: object): void {
    for (const child of Object.values(value)) {
      if (child && typeof child === 'object') this.freezeState(child);
    }
    Object.freeze(value);
  }

  private assertWritable(): void {
    if (this.readOnly) throw new Error('Project is read-only after a load failure.');
  }

  private getDefaultState(): ProjectState {
    const initialPads: Record<string, PadProjectData> = {};
    const banks: BankId[] = ['A', 'B', 'C', 'D'];

    banks.forEach((bank) => {
      for (let i = 1; i <= 16; i++) {
        const padId = `${bank}${i}`;
        initialPads[padId] = {
          id: padId,
          bank,
          name: `EMPTY ${padId}`,
          isPolyphonic: true,
          fileName: null,
          targetTrack: defaultTrackForBank(bank),
          chokeGroup: null,
          sliActive: false,
        };
      }
    });
    const instruments = Array.from({ length: INSTRUMENT_COUNT }, (_, id) => createInstrument(id));
    const padInstruments: Record<string, number> = {};
    for (const padId of Object.keys(initialPads)) {
      const id = padIdToInstrumentId(padId);
      if (id === null) throw new Error(`Invalid pad ${padId}.`);
      padInstruments[padId] = id;
      instruments[id] = createInstrument(id, { name: initialPads[padId].name });
    }

    const patterns: Pattern[] = [{ id: 1, name: 'Pattern 01', length: PHRASE_LENGTH, tracks: createTracks() }];
    return {
      settings: {
        bpm: 120,
        masterVolume: 0.8,
        activePatternIndex: 0,
        trackVolumes: Array(TRACK_COUNT).fill(1),
        padTrackDefaults: 'bank-pairs-v1',
        commandSet: 'm8-v7',
        mttUnits: 'ticks-v1',
        fxControls: {
          filterDrive: [...DEFAULT_MACRO_FX_CONTROLS.filterDrive],
          lofi: [...DEFAULT_MACRO_FX_CONTROLS.lofi],
          chorus: [...DEFAULT_MACRO_FX_CONTROLS.chorus],
        },
        sendDelay: { ...DEFAULT_SEND_DELAY },
        sidechain: freshSidechain(),
      },
      sampler: { pads: initialPads, instruments, padInstruments },
      tracker: {
        patterns,
        // Song row 00: chains 01-08 on T1-T8, each with its own phrase, 01-08.
        ...songFromPatterns(patterns),
      },
    };
  }

  private saveToLocalStorage(): void {
    if (this.readOnly) return;
    try {
      if (typeof window === 'undefined') return;
      if (this.migrationBackup !== null) {
        let suffix = 0;
        while (true) {
          const key = suffix === 0 ? MIGRATION_BACKUP_KEY : `${MIGRATION_BACKUP_KEY}_${suffix}`;
          const existing = localStorage.getItem(key);
          if (existing === null) {
            localStorage.setItem(key, this.migrationBackup);
            break;
          }
          if (existing === this.migrationBackup) break;
          suffix++;
        }
        this.migrationBackup = null;
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
      this.saveFailed = false;
    } catch (e) {
      this.saveFailed = true;
      console.error('[ProjectController] Failed to save to localStorage:', e);
    }
  }

  public hasSaveError(): boolean { return this.saveFailed; }
  public isReadOnly(): boolean { return this.readOnly; }
  public getState(): ProjectState { return this.state; }
  public getSendDelay(): SendDelaySettings {
    return this.state.settings.sendDelay ?? { ...DEFAULT_SEND_DELAY };
  }

  /** T3: one shared delay setting (whole byte 0-255); not part of undo, like the CTRL knobs. */
  public setSendDelay(key: keyof SendDelaySettings, value: number): void {
    this.assertWritable();
    if (!(['timeL', 'timeR', 'feedback', 'ret'] as const).includes(key)) throw new Error('Invalid delay setting.');
    if (!Number.isInteger(value) || value < 0 || value > 255) throw new RangeError('Delay settings run 0-255.');
    const current = this.getSendDelay();
    if (current[key] === value) return;
    this.state.settings.sendDelay = { ...current, [key]: value };
    this.notify(false);
  }

  /** The song's 32 grooves (straight where none is saved). */
  public getGrooves(): number[][] {
    return normalizeGrooves(this.state.settings.grooves);
  }

  public getDefaultGroove(): number {
    return this.state.settings.defaultGroove ?? 0;
  }

  /** Sets one groove's rows (step 3b-1; groove 00 editable since 2026-12-18, M8). A groove needs a step that takes time. An undo step since HALF (2026-12-25), which undoes grooves with the rest. */
  public setGrooveRows(id: number, rows: number[]): void {
    this.assertWritable();
    if (!Number.isInteger(id) || id < 0 || id >= GROOVE_COUNT) throw new RangeError('Grooves run 00-1F.');
    if (!isValidGroove(rows)) throw new RangeError('A groove has 1-16 rows of 00-FF ticks, and at least one row above 00.');
    const grooves = this.getGrooves();
    grooves[id] = [...rows];
    this.state.settings.grooves = grooves;
    this.notify();
  }

  /** The song groove every track plays until a GGR. */
  public setDefaultGroove(id: number): void {
    this.assertWritable();
    if (!Number.isInteger(id) || id < 0 || id >= GROOVE_COUNT) throw new RangeError('Grooves run 00-1F.');
    if (this.getDefaultGroove() === id) return;
    this.state.settings.defaultGroove = id;
    this.notify();
  }

  /** The groove a phrase plays: its own, or the song's. Without `slot`, the block's (see setPhraseGroove). */
  public getPhraseGroove(patternIndex: number, slot?: number): number {
    const pattern = this.state.tracker.patterns[patternIndex];
    return (slot === undefined ? undefined : pattern?.tracks[slot]?.groove) ?? pattern?.groove ?? this.getDefaultGroove();
  }

  /** A phrase's own groove, or null to follow the song groove again. Without `slot` it is set for the whole block of eight. */
  public setPhraseGroove(patternIndex: number, id: number | null, slot?: number): void {
    this.assertWritable();
    const pattern = this.state.tracker.patterns[patternIndex];
    if (!pattern) throw new Error('Phrase is unavailable.');
    if (id !== null && (!Number.isInteger(id) || id < 0 || id >= GROOVE_COUNT)) throw new RangeError('Grooves run 00-1F.');
    if (slot !== undefined) {
      const track = this.getTrack(patternIndex, slot);
      if (id === null) delete track.groove;
      else track.groove = id;
      this.notify();
      return;
    }
    if (id === null) delete pattern.groove;
    else pattern.groove = id;
    this.notify();
  }

  /**
   * POCKET: a track's feel in one phrase; null puts it back to none. `done` false while a slide is still moving:
   * it is heard at once, and the whole slide is saved as one undo step when it ends.
   */
  public setTrackPocket(patternIndex: number, trackIndex: number, pocket: Pocket | null, done = true): void {
    this.assertWritable();
    const track = this.getTrack(patternIndex, trackIndex);
    const next = cleanPocket(pocket);
    if (next) track.pocket = next;
    else delete track.pocket;
    if (done) this.notify();
    else this.notifyListeners();
  }

  public getDjFilterCut(): number {
    return this.state.settings.djFilterCut ?? 0x80;
  }

  /** MIXER DJ filter CUT (00-FF, 80 = off); not part of undo, like the delay settings. */
  public setDjFilterCut(value: number): void {
    this.assertWritable();
    if (!Number.isInteger(value) || value < 0 || value > 255) throw new RangeError('DJ filter CUT runs 0-255.');
    if (this.getDjFilterCut() === value) return;
    this.state.settings.djFilterCut = value;
    this.notify(false);
  }

  public getSidechain(): SidechainSettings {
    const current = this.state.settings.sidechain;
    return current ? { ...current, targets: [...current.targets] } : freshSidechain();
  }

  /** T5: change sidechain settings (validated and clamped); not part of undo, like other sound settings. */
  public setSidechain(changes: Partial<SidechainSettings>): void {
    this.assertWritable();
    const next = { ...this.getSidechain(), ...changes };
    if (changes.targets) next.targets = [...changes.targets];
    if (!isSidechainSettings(next)) throw new Error('Invalid sidechain settings.');
    const normalized = normalizeSidechain(next);
    if (JSON.stringify(normalized) === JSON.stringify(this.state.settings.sidechain)) return;
    this.state.settings.sidechain = normalized;
    this.notify(false);
  }

  /** T3: a pad's DEL send (0-255) on its instrument; linked pads share it. */
  public setPadDelaySend(padId: string, send: number): void {
    this.assertWritable();
    if (!this.state.sampler.pads[padId]) throw new Error('Invalid pad ID.');
    validateDelaySend(send);
    const instrument = this.getPadInstrument(padId);
    if (instrument.delaySend === send) return;
    instrument.delaySend = send;
    // Sound settings are not undone (see restoreSnapshot), so this adds no undo step.
    this.notify(false);
  }

  public getMacroFxControls(): MacroFxControls {
    const controls = this.state.settings.fxControls;
    return controls ?? {
      filterDrive: [...DEFAULT_MACRO_FX_CONTROLS.filterDrive],
      lofi: [...DEFAULT_MACRO_FX_CONTROLS.lofi],
      chorus: [...DEFAULT_MACRO_FX_CONTROLS.chorus],
    };
  }

  public setMacroFxControl(effect: Exclude<keyof MacroFxControls, 'mute'>, control: MacroFxControl, value: number): void {
    this.assertWritable();
    if (!(['filterDrive', 'lofi', 'chorus'] as const).includes(effect)) {
      throw new Error('Invalid macro FX effect.');
    }
    if (control !== 1 && control !== 2 && control !== 3) {
      throw new RangeError('Macro FX control slot must be 1, 2, or 3.');
    }
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new RangeError('Macro FX control must be finite and between 0 and 1.');
    }
    const controls = this.getMacroFxControls();
    const index = control - 1;
    if (controls[effect][index] === value) return;
    const next: MacroFxControls = {
      filterDrive: [...controls.filterDrive],
      lofi: [...controls.lofi],
      chorus: [...controls.chorus],
    };
    next[effect][index] = value;
    this.state.settings.fxControls = next;
    this.notify(false);
  }
  public getSelectedTrackIndex(): number { return this.selectedTrackIndex; }

  public recordTrackForPad(padId: string): number {
    const pad = this.state.sampler.pads[padId];
    if (!pad || padIdToInstrumentId(padId) === null) throw new Error('Invalid pad ID.');
    if (!validTrack(pad.targetTrack)) throw new Error(`Invalid target track for ${padId}.`);
    return pad.targetTrack;
  }

  public setSelectedTrackIndex(trackIndex: number): void {
    if (!validTrack(trackIndex)) throw new Error('Invalid track index.');
    if (trackIndex === this.selectedTrackIndex) return;
    this.setView({ track: trackIndex });
  }

  public getLiveEraseState(): LivePadEraseState { return { ...this.liveEraseState }; }

  public setLiveEraseHold(isEraseHeld: boolean, targetPadId?: string | null): LivePadEraseState {
    this.liveEraseState = setEraseHold(this.liveEraseState, isEraseHeld, targetPadId);
    this.notifyListeners();
    return { ...this.liveEraseState };
  }

  public setLiveErasePadHold(isPadHeld: boolean, targetPadId?: string | null): LivePadEraseState {
    this.liveEraseState = setPadHold(this.liveEraseState, isPadHeld, targetPadId);
    this.notifyListeners();
    return { ...this.liveEraseState };
  }

  public setLiveEraseTargetPad(targetPadId: string | null): LivePadEraseState {
    this.liveEraseState = setLiveEraseTargetPad(this.liveEraseState, targetPadId);
    this.notifyListeners();
    return { ...this.liveEraseState };
  }

  public syncLiveEraseTransport(params: { isRecording?: boolean; activeBus?: FxBus }): LivePadEraseState {
    this.liveEraseState = syncLiveEraseTransport(this.liveEraseState, params);
    this.notifyListeners();
    return { ...this.liveEraseState };
  }

  /**
   * LINK (Stage 4.6a, sound only): the pad plays the target pad's sound (AHDSR, filters, mods,
   * table); its own sample, trim and slices stay its own. Links never chain: a pad linked to a
   * linked pad shares the same sound. A pad whose own sound other pads use can't be linked away.
   */
  public linkPad(padId: string, targetPadId: string): void {
    this.assertWritable();
    const map = this.state.sampler.padInstruments;
    if (!(padId in map) || !(targetPadId in map)) throw new Error('Invalid pad ID.');
    if (padId === targetPadId) throw new Error('Choose another pad to link to.');
    const target = map[targetPadId];
    if (map[padId] === target) return;
    const own = padIdToInstrumentId(padId);
    const borrowers = Object.keys(map).filter((id) => id !== padId && map[id] === own);
    if (borrowers.length > 0) throw new Error(`Unlink ${borrowers.join(', ')} first: they use ${padId}'s sound.`);
    map[padId] = target;
    this.notify();
  }

  /** UNLINK (Stage 4.6a): the pad gets its own sound back, starting as a copy of the shared one. */
  public unlinkPad(padId: string): void {
    this.assertWritable();
    const map = this.state.sampler.padInstruments;
    const own = padIdToInstrumentId(padId);
    if (own === null || !(padId in map)) throw new Error('Invalid pad ID.');
    const shared = map[padId];
    if (shared === own) return;
    const copy = structuredClone(this.state.sampler.instruments[shared]);
    this.state.sampler.instruments[own] = { ...copy, id: own, name: this.state.sampler.instruments[own].name };
    map[padId] = own;
    this.undoStack.newSounds([this.state.sampler.instruments[own]]);
    this.notify();
  }

  /** COPY (owner 2026-12-23): the new pad starts with the source's whole sound, as its own from then on. */
  public copyPadSound(sourceId: string, targetId: string): void {
    this.assertWritable();
    const map = this.state.sampler.padInstruments;
    const own = padIdToInstrumentId(targetId);
    if (own === null || !(sourceId in map) || !(targetId in map)) throw new Error('Invalid pad ID.');
    const copy = structuredClone(this.state.sampler.instruments[map[sourceId]]);
    this.state.sampler.instruments[own] = { ...copy, id: own, name: this.state.sampler.instruments[own].name };
    map[targetId] = own;
    // Its choke group and voices come too; its track stays its own.
    const { chokeGroup, isPolyphonic } = this.state.sampler.pads[sourceId];
    this.state.sampler.pads[targetId] = { ...this.state.sampler.pads[targetId], chokeGroup, isPolyphonic };
    this.undoStack.newSounds([this.state.sampler.instruments[own]]);
    this.notify();
  }

  /**
   * Deleting a pad's sample gives a fresh pad, SP-style (decision 2026-12-07): its whole sound goes back to
   * defaults, its link ends, and its hits are removed from every pattern. Pads linked to it keep the sound
   * as their own copy. Like deleting the sample itself, this is not undoable (no undo snapshot holds sounds).
   */
  public resetPadSound(padId: string): void {
    this.assertWritable();
    const map = this.state.sampler.padInstruments;
    const own = padIdToInstrumentId(padId);
    const pad = this.state.sampler.pads[padId];
    if (own === null || !(padId in map) || !pad) throw new Error('Invalid pad ID.');
    const instruments = this.state.sampler.instruments;
    const replaced = [own];
    for (const [otherId, shared] of Object.entries(map)) {
      const otherOwn = padIdToInstrumentId(otherId);
      if (otherId === padId || shared !== own || otherOwn === null) continue;
      instruments[otherOwn] = { ...structuredClone(instruments[own]), id: otherOwn, name: instruments[otherOwn].name };
      map[otherId] = otherOwn;
      replaced.push(otherOwn);
    }
    map[padId] = own;
    instruments[own] = createInstrument(own, { name: instruments[own].name });
    const freshPad = { ...pad, sliActive: false, chokeGroup: null, isPolyphonic: true };
    delete freshPad.sliceNotes;
    this.state.sampler.pads[padId] = freshPad;
    for (let index = 0; index < this.state.tracker.patterns.length; index++) this.removePadSteps(index, padId);
    this.undoStack.newSounds(replaced.map((id) => instruments[id]));
    this.notify(false);
  }

  /** The pad whose sound this pad plays when linked (e.g. 'A1'), or null when it plays its own. */
  public getPadLinkOwner(padId: string): string | null {
    const id = this.state.sampler.padInstruments[padId];
    const own = padIdToInstrumentId(padId);
    if (!isValidInstrumentId(id) || id === own) return null;
    return instrumentIdToPadId(id);
  }

  /** The instrument a pad plays (Stage 4.1a). */
  public getPadInstrumentId(padId: string): number {
    const id = this.state.sampler.padInstruments[padId];
    if (!isValidInstrumentId(id)) throw new Error('Invalid pad ID.');
    return id;
  }

  public getPadInstrument(padId: string): Instrument {
    return this.state.sampler.instruments[this.getPadInstrumentId(padId)];
  }

  public getInstrument(instrumentId: number): Instrument {
    if (!isValidInstrumentId(instrumentId)) throw new Error('Invalid instrument ID.');
    return this.state.sampler.instruments[instrumentId];
  }

  public getPadAdsr(padId: string): AHDSRParams {
    const id = this.state.sampler.padInstruments[padId];
    if (!isValidInstrumentId(id)) return createDefaultAHDSRParams();
    return normalizeAHDSR(this.state.sampler.instruments[id].adsr);
  }

  public setPadAdsr(padId: string, envelope: Partial<AHDSRParams>): AHDSRParams {
    this.assertWritable();
    const instrument = this.getPadInstrument(padId);
    const nextAdsr = normalizeAHDSR({ ...instrument.adsr, ...envelope });
    instrument.adsr = nextAdsr;
    this.notify();
    return nextAdsr;
  }

  public setPadFineTune(padId: string, cents: number): void {
    this.assertWritable();
    validateFineTune(cents);
    this.getPadInstrument(padId).fineTune = cents;
    this.notify();
  }

  public setPadPan(padId: string, pan: number): void {
    this.assertWritable();
    validatePan(pan);
    this.getPadInstrument(padId).pan = pan;
    this.notify();
  }

  /** Instrument filter (Stage 4.2): each instrument keeps its own cutoffs. */
  public setPadLowpass(padId: string, hz: number): void {
    this.assertWritable();
    validateLowpass(hz);
    this.getPadInstrument(padId).lowpassHz = hz;
    this.notify();
  }

  public setPadHighpass(padId: string, hz: number): void {
    this.assertWritable();
    validateHighpass(hz);
    this.getPadInstrument(padId).highpassHz = hz;
    this.notify();
  }

  public setPadResonance(padId: string, resonance: number): void {
    this.assertWritable();
    validateResonance(resonance);
    this.getPadInstrument(padId).resonance = resonance;
    this.notify();
  }

  /** Updates one of the pad instrument's four modulation slots (Stage 4.3). */
  public setPadModSlot(padId: string, slotIndex: number, patch: Partial<ModSlot>): ModSlot {
    this.assertWritable();
    if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= MOD_SLOT_COUNT) throw new Error('Invalid modulation slot.');
    const instrument = this.getPadInstrument(padId);
    const next = validateModSlot({ ...instrument.modSlots[slotIndex], ...patch });
    instrument.modSlots[slotIndex] = next;
    this.notify();
    return next;
  }

  /** Instrument table (Stage 4.4a): data only; the table plays from Stage 4.4b. */
  public getPadInstrumentTable(padId: string): InstrumentTable | null {
    return this.getPadInstrument(padId).table;
  }

  public setPadTableTic(padId: string, tic: number): void {
    this.assertWritable();
    validateTableTic(tic);
    this.getPadInstrument(padId).tableTic = tic;
    this.notify();
  }

  /**
   * Sets LEN, the rows that play before the table wraps; creates an empty TRIG table if
   * there is none. Shortening hides the rows past the end without deleting them.
   */
  public setPadTableLength(padId: string, length: number): void {
    this.assertWritable();
    validateTableLength(length);
    const instrument = this.getPadInstrument(padId);
    if (!instrument.table) instrument.table = { start: 'trig', steps: [], length };
    else instrument.table.length = length;
    this.notify();
  }

  /** Edits one row of the instrument table, creating the table (TRIG start) on first use. */
  public updatePadTableStep(padId: string, stepIndex: number, changes: Partial<TableStep>): void {
    this.assertWritable();
    if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= MAX_TABLE_ROWS) {
      throw new Error(`Table row must be 0 to ${MAX_TABLE_ROWS - 1}.`);
    }
    const sanitizedChanges = sanitizeTableStepChanges(changes);
    const instrument = this.getPadInstrument(padId);
    const table = instrument.table ?? (instrument.table = { start: 'trig', steps: [], length: DEFAULT_TABLE_LENGTH });
    while (table.steps.length <= stepIndex) table.steps.push({ pitch: null, volume: null });
    Object.assign(table.steps[stepIndex], sanitizedChanges);
    extendTableToRow(table, stepIndex);
    this.notify();
  }

  /** Replaces a whole row of the instrument table (paste and clear), creating the table on first use. */
  public setPadTableRow(padId: string, stepIndex: number, step: TableStep): void {
    this.assertWritable();
    if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= MAX_TABLE_ROWS) {
      throw new Error(`Table row must be 0 to ${MAX_TABLE_ROWS - 1}.`);
    }
    const row: TableStep = { pitch: null, volume: null, ...sanitizeTableStepChanges(step) };
    const instrument = this.getPadInstrument(padId);
    const table = instrument.table ?? (instrument.table = { start: 'trig', steps: [], length: DEFAULT_TABLE_LENGTH });
    while (table.steps.length <= stepIndex) table.steps.push({ pitch: null, volume: null });
    table.steps[stepIndex] = row;
    extendTableToRow(table, stepIndex);
    this.notify();
  }

  /** Inserts an empty row, pushing later rows down; a row pushed past row 512 is dropped. */
  public insertPadTableRow(padId: string, stepIndex: number): void {
    this.assertWritable();
    if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= MAX_TABLE_ROWS) {
      throw new Error(`Table row must be 0 to ${MAX_TABLE_ROWS - 1}.`);
    }
    const table = this.getPadInstrument(padId).table;
    if (!table || stepIndex >= table.steps.length) return;
    table.steps.splice(stepIndex, 0, { pitch: null, volume: null });
    if (table.steps.length > MAX_TABLE_ROWS) table.steps.length = MAX_TABLE_ROWS;
    this.notify();
  }

  /** Deletes a row, pulling later rows up. */
  public deletePadTableRow(padId: string, stepIndex: number): void {
    this.assertWritable();
    const table = this.getPadInstrument(padId).table;
    if (!table || !Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= table.steps.length) return;
    table.steps.splice(stepIndex, 1);
    this.notify();
  }

  public resetPadAdsr(
    padId: string,
    reason: 'pad-cleared' | 'sample-loaded' | 'manual-reset' = 'manual-reset',
    recordHistory = true,
  ): { adsr: AHDSRParams; resetApplied: boolean; defaults: AdsrEnvelopeDefaults } {
    const resolution = resolveAdsrOnPadEvent(reason);
    const nextAdsr = createDefaultAHDSRParams();
    // A linked pad (Stage 4.6a): clearing it ends the link; loading a sample keeps the shared sound.
    if (this.getPadLinkOwner(padId) !== null && !this.readOnly) {
      if (reason === 'sample-loaded') {
        return { adsr: this.getPadAdsr(padId), resetApplied: false, defaults: resolution.defaults };
      }
      if (reason === 'pad-cleared') {
        const own = padIdToInstrumentId(padId);
        if (own !== null) this.state.sampler.padInstruments[padId] = own;
      }
    }
    const instrumentId = this.state.sampler.padInstruments[padId];
    if (isValidInstrumentId(instrumentId) && !this.readOnly) {
      this.state.sampler.instruments[instrumentId].adsr = nextAdsr;
      if (recordHistory) {
        this.notify();
      } else {
        this.saveToLocalStorage();
        this.notifyListeners();
      }
    }
    return { adsr: nextAdsr, resetApplied: resolution.shouldReset, defaults: resolution.defaults };
  }

  public subscribe(listener: ProjectStateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notifyListeners(): void {
    this.listeners.forEach((listener) => listener(this.state));
  }

  private notify(recordHistory = true): void {
    if (recordHistory) {
      if (this.takeOpen) this.takeDirty = true;
      else if (!this.slideOpen) {
        this.undoStack.push(this.state);
        this.lastStepIsTake = false;
      }
    }
    this.saveToLocalStorage();
    this.notifyListeners();
  }

  private restoreSnapshot(snapshot: UndoableProjectData): void {
    const patterns = snapshot.tracker.patterns;
    const candidate: ProjectState = {
      ...this.state,
      settings: {
        ...this.state.settings,
        bpm: snapshot.settings.bpm,
        activePatternIndex: Math.max(0, Math.min(snapshot.settings.activePatternIndex, patterns.length - 1)),
        // HALF changes the tempo, the grooves and the hits together, so they undo together too.
        halfTime: snapshot.settings.halfTime,
        grooves: snapshot.settings.grooves,
        defaultGroove: snapshot.settings.defaultGroove,
      },
      tracker: { patterns, tables: snapshot.tracker.tables, chains: snapshot.tracker.chains, song: snapshot.tracker.song },
      // LINK / UNLINK (Stage 4.6a) undo with the pad-to-instrument map; sound settings are not undone.
      // A sound's own table undoes like a free one (owner 2026-12-31).
      sampler: snapshot.sampler
        ? {
            ...this.state.sampler, padInstruments: { ...snapshot.sampler.padInstruments },
            instruments: this.state.sampler.instruments.map((instrument) => ({ ...instrument, ...soundTableOf(snapshot.sampler?.soundTables[instrument.id]) })),
          }
        : this.state.sampler,
    };
    for (const key of ['halfTime', 'grooves', 'defaultGroove'] as const) if (candidate.settings[key] === undefined) delete candidate.settings[key];
    migrateProject(candidate);
    this.state = candidate;
  }

  /** SNAPSHOT: keeps the arrangement as it is now in the one session slot (replacing the last one). */
  public takeSnapshot(): void {
    const { settings, tracker } = this.state;
    this.snapshot = JSON.stringify({
      bpm: settings.bpm,
      activePatternIndex: settings.activePatternIndex,
      grooves: settings.grooves ?? null,
      defaultGroove: settings.defaultGroove ?? null,
      halfTime: settings.halfTime === true,
      patterns: tracker.patterns,
      tables: tracker.tables,
      chains: tracker.chains,
      song: tracker.song,
    });
    this.notifyListeners();
  }

  public hasSnapshot(): boolean {
    return this.snapshot !== null;
  }

  /** SNAP double-tap (owner 2026-12-20): drops the kept snapshot, so SNAP / SNAPSHOT go dark again. */
  public clearSnapshot(): void {
    if (this.snapshot === null) return;
    this.snapshot = null;
    this.notifyListeners();
  }

  /**
   * REVERT: the arrangement goes back to the SNAPSHOT as one undo step, so UNDO brings the edits
   * back. A take in progress is committed first (as UNDO does). False when there is no snapshot.
   */
  public revertToSnapshot(): boolean {
    if (this.readOnly || this.snapshot === null) return false;
    this.commitTake();
    const saved = JSON.parse(this.snapshot) as {
      bpm: number; activePatternIndex: number; grooves: number[][] | null; defaultGroove: number | null; halfTime?: boolean;
    } & ProjectState['tracker'];
    const settings: ProjectSettings = {
      ...this.state.settings,
      bpm: saved.bpm,
      activePatternIndex: Math.max(0, Math.min(saved.activePatternIndex, saved.patterns.length - 1)),
    };
    if (saved.grooves === null) delete settings.grooves;
    else settings.grooves = saved.grooves;
    if (saved.defaultGroove === null) delete settings.defaultGroove;
    else settings.defaultGroove = saved.defaultGroove;
    if (saved.halfTime) settings.halfTime = true;
    else delete settings.halfTime;
    const candidate: ProjectState = { ...this.state, settings, tracker: { ...this.state.tracker, patterns: saved.patterns, tables: saved.tables, chains: saved.chains, song: saved.song } };
    migrateProject(candidate);
    this.state = candidate;
    this.undoStack.push(this.state);
    this.lastStepIsTake = false;
    this.notify(false);
    return true;
  }

  /** Starts gathering recorded edits into one take (one loop pass). */
  public openTake(): void {
    if (this.readOnly) return;
    this.takeOpen = true;
    this.takeDirty = false;
  }

  /** Ends the current pass: anything recorded in it becomes one undo step. True if it held edits. */
  public commitTake(): boolean {
    if (!this.takeOpen || !this.takeDirty) return false;
    this.undoStack.push(this.state);
    this.takeDirty = false;
    this.lastStepIsTake = true;
    return true;
  }

  /** Commits the pass in progress and stops gathering (STOP, disarm). True if that pass held edits. */
  public closeTake(): boolean {
    const committed = this.commitTake();
    this.takeOpen = false;
    return committed;
  }

  /** ABORT: drops only the pass in progress (earlier passes stay) and stops gathering. */
  public abortTake(): boolean {
    const dirty = this.takeOpen && this.takeDirty;
    this.takeOpen = false;
    this.takeDirty = false;
    const snapshot = dirty ? this.undoStack.current() : null;
    if (!snapshot) return false;
    this.restoreSnapshot(snapshot);
    this.notify(false);
    return true;
  }

  /** DISCARD after STOP: removes only the last recorded pass, if it is still the newest change. */
  public discardLastTake(): boolean {
    if (!this.lastStepIsTake || !this.undo()) return false;
    this.lastStepIsTake = false;
    return true;
  }

  public isTakeOpen(): boolean { return this.takeOpen; }
  public lastChangeIsTake(): boolean { return this.lastStepIsTake; }

  /** A value is being slid: it is heard at every move, and all of them are one undo step once `endSlide` is called. */
  public beginSlide(): void {
    this.slideOpen = true;
  }

  public endSlide(): void {
    if (!this.slideOpen) return;
    this.slideOpen = false;
    this.notify();
  }

  public undo(): boolean {
    this.slideOpen = false;
    this.commitTake();
    if (this.readOnly || !this.undoStack.undo((snapshot) => this.restoreSnapshot(snapshot))) return false;
    this.lastStepIsTake = false;
    this.notify(false);
    return true;
  }

  public redo(): boolean {
    if (this.readOnly || !this.undoStack.redo((snapshot) => this.restoreSnapshot(snapshot))) return false;
    this.notify(false);
    return true;
  }

  public canUndo(): boolean { return !this.readOnly && this.undoStack.canUndo(); }
  public canRedo(): boolean { return !this.readOnly && this.undoStack.canRedo(); }

  public setBpm(bpm: number): void {
    this.assertWritable();
    if (!Number.isFinite(bpm)) throw new Error('Tempo must be finite.');
    const clampedBpm = Math.max(40, Math.min(300, bpm));
    if (clampedBpm === this.state.settings.bpm) return;
    this.state.settings.bpm = clampedBpm;
    this.notify();
  }

  /**
   * HALF on or off (owner 2026-12-25), as one undo step: BPM, grooves, MTT and the tick commands change
   * together, so the beat sounds the same. Returns how many values had no exact match.
   */
  public setHalfTime(on: boolean): number {
    this.assertWritable();
    this.commitTake();
    const lossy = applyHalfTime(this.state.settings, this.state.tracker.patterns, on);
    this.notify();
    return lossy;
  }

  public setMasterVolume(volume: number): void {
    this.assertWritable();
    this.state.settings.masterVolume = Math.max(0, Math.min(1, volume));
    this.notify();
  }

  public createPattern(): void {
    this.assertWritable();
    const patterns = this.state.tracker.patterns;
    const id = patterns.reduce((max, pattern) => Math.max(max, pattern.id), 0) + 1;
    patterns.push({
      id,
      name: `Pattern ${String(id).padStart(2, '0')}`,
      length: PHRASE_LENGTH,
      tracks: createTracks(),
    });
    this.state.settings.activePatternIndex = patterns.length - 1;
    this.notify();
  }

  // ---- SONG > CHAIN > PHRASE (step 2, owner 2026-12-30) ----

  /** Where the song, chain and phrase screens are. The row is also where PLAY starts the song (the yellow >). */
  public getView(): { row: number; chainRow: number; track: number } {
    return { row: this.songRow, chainRow: this.chainRow, track: this.selectedTrackIndex };
  }

  public setView({ row = this.songRow, chainRow = this.chainRow, track = this.selectedTrackIndex }: { row?: number; chainRow?: number; track?: number }): void {
    if (!validTrack(track) || !Number.isInteger(row) || row < 0 || row >= SONG_ROWS || !Number.isInteger(chainRow) || chainRow < 0 || chainRow >= CHAIN_ROWS) throw new RangeError('No such place in the song.');
    if (row === this.songRow && chainRow === this.chainRow && track === this.selectedTrackIndex) return;
    this.songRow = row;
    this.chainRow = chainRow;
    this.selectedTrackIndex = track;
    this.notifyListeners();
  }

  /** The phrase on screen for a track: the one at the view's place, or a shorter chain's last one. Null = no chain there. */
  public getViewedPhrase(track = this.selectedTrackIndex): { number: number; chainRow: number; patternIndex: number; slot: number } | null {
    const phrases = chainPhrases(this.state.tracker, songCell(this.state.tracker, this.songRow, track));
    const chainRow = Math.min(this.chainRow, phrases.length - 1);
    const at = phrases[chainRow];
    return at ? { number: at.phrase, chainRow, ...phraseSlot(at.phrase) } : null;
  }

  /** Makes room for phrases up to `number`, and gives back what lies empty past the last one in use. */
  private fitPhrases(number = 0): void {
    const { patterns, chains } = this.state.tracker;
    let nextId = patterns.reduce((most, { id }) => Math.max(most, id), 0) + 1;
    while (phraseNumber(patterns.length, 0) <= number) {
      patterns.push({ id: nextId, name: `Pattern ${String(nextId).padStart(2, '0')}`, length: PHRASE_LENGTH, tracks: createTracks() });
      nextId++;
    }
    const last = Math.max(number, ...(chains ?? []).flatMap((chain) => (chain ?? []).map((row) => row?.phrase ?? 0)), phraseNumber(this.state.settings.activePatternIndex, 0));
    const empty = JSON.stringify(createTracks());
    while (patterns.length > 1 && phraseNumber(patterns.length - 1, 0) > last && JSON.stringify(patterns[patterns.length - 1].tracks) === empty) patterns.pop();
  }

  /** Saves a song or chain edit; `done` false while a slide still moves (heard at once, one undo step when it ends). */
  private songEdited(done: boolean): void {
    if (done) this.notify();
    else this.notifyListeners();
  }

  /** The chain a track plays on a song row; 0 takes it out. */
  public setSongCell(row: number, track: number, chain: number, done = true): void {
    this.assertWritable();
    if (!Number.isInteger(row) || row < 0 || row >= SONG_ROWS || !validTrack(track)) throw new RangeError('No such cell in the song.');
    if (!Number.isInteger(chain) || chain < 0 || chain > LAST_NUMBER) throw new RangeError('Chains run 01-FF.');
    const song = this.state.tracker.song ??= [];
    while (song.length <= row) song.push(Array<number>(TRACK_COUNT).fill(0));
    song[row][track] = chain;
    this.songEdited(done);
  }

  /** One row of a chain: the phrase it plays and its transpose in semitones; null empties it. */
  public setChainRow(chain: number, row: number, value: ChainPhrase | null, done = true): void {
    this.assertWritable();
    if (!Number.isInteger(chain) || chain < 1 || !Number.isInteger(row) || row < 0 || row >= CHAIN_ROWS) throw new RangeError('No such row in the chain.');
    if (value && (!Number.isInteger(value.phrase) || value.phrase < 1 || value.phrase > LAST_NUMBER)) throw new RangeError('Phrases run 01-FF.');
    if (value && (!Number.isInteger(value.tsp) || Math.abs(value.tsp) > MAX_TRANSPOSE)) throw new RangeError(`Transpose runs -${MAX_TRANSPOSE} to +${MAX_TRANSPOSE}.`);
    const chains = this.state.tracker.chains ??= [null];
    while (chains.length <= chain) chains.push(null);
    const rows = chains[chain] ??= [];
    while (rows.length <= row) rows.push(null);
    rows[row] = value && { ...value };
    while (rows.length > 0 && rows[rows.length - 1] === null) rows.pop();
    if (done) this.fitPhrases(value?.phrase);
    this.songEdited(done);
  }

  /**
   * +PHR: a new empty phrase after the last one in the selected track's chain, and the view goes to it. Null = that chain
   * is full, there is none here, or every number is taken.
   */
  public addPhrase(): number | null {
    const track = this.selectedTrackIndex;
    const chain = songCell(this.state.tracker, this.songRow, track);
    const at = chainPhrases(this.state.tracker, chain).length;
    const phrase = freePhrase(this.state.tracker);
    if (!chain || at >= CHAIN_ROWS || phrase === null) return null;
    this.chainRow = at;
    this.setChainRow(chain, at, { phrase, tsp: 0 });
    return phrase;
  }

  /** A phrase's copy, sounding the same on any track: with its feel, its groove, and its seed for RND. */
  private copyPhrase(from: number, to: number): void {
    this.fitPhrases(to);
    const at = phraseSlot(from);
    const pattern = this.state.tracker.patterns[at.patternIndex];
    const { patternIndex, slot } = phraseSlot(to);
    if (!pattern) return;
    const track = pattern.tracks[at.slot];
    const groove = track.groove ?? pattern.groove;
    this.state.tracker.patterns[patternIndex].tracks[slot] = {
      ...structuredClone(track), id: slot, ...(groove === undefined ? {} : { groove }),
      seed: cloneSeed(track.seed ?? pattern.seed ?? defaultPatternSeed(at.patternIndex), at.slot, slot),
    };
  }

  /** CLONE on the chain screen (step 3, M8): this row plays a copy of its phrase, on an unused number. Null = none is left. */
  public clonePhrase(chain: number, row: number): number | null {
    this.assertWritable();
    const at = this.state.tracker.chains?.[chain]?.[row];
    if (!at) throw new RangeError('No phrase in that row.');
    const copy = freePhrase(this.state.tracker);
    if (copy === null) return null;
    this.copyPhrase(at.phrase, copy);
    this.setChainRow(chain, row, { phrase: copy, tsp: at.tsp });
    return copy;
  }

  /**
   * CLONE on the song screen (step 3, M8): this cell plays a copy of its chain, on an unused number, with the same phrases;
   * `deep` copies its phrases too, each one once, so a phrase that comes back still does. Null = the numbers ran out.
   */
  public cloneChain(row: number, track: number, deep = false): number | null {
    this.assertWritable();
    const { tracker } = this.state;
    const from = songCell(tracker, row, track);
    if (!from) throw new RangeError('No chain in that cell.');
    const rows = structuredClone(tracker.chains?.[from] ?? []);
    const phrases = deep ? [...new Set(rows.flatMap((at) => (at?.phrase ? [at.phrase] : [])))] : [];
    const chain = freeChain(tracker);
    const free = freePhrases(tracker, phrases.length);
    if (chain === null || free === null) return null;
    const chains = tracker.chains ??= [null];
    while (chains.length <= chain) chains.push(null);
    // In the song first, so no number is given back while the phrases are copied.
    chains[chain] = rows.map((at) => at && { ...at, phrase: deep ? free[phrases.indexOf(at.phrase)] : at.phrase });
    phrases.forEach((phrase, index) => this.copyPhrase(phrase, free[index]));
    this.setSongCell(row, track, chain);
    return chain;
  }

  /**
   * The first hit recorded on an open track (step 3, owner 2026-12-31): its chain and as many phrases as REC BARS says,
   * on unused numbers. A longer chain made by hand keeps its length. The hit that follows saves it, so both are one take.
   * `groove` = the groove the whole song is on, for the new phrases to be on too. Null = the numbers ran out.
   */
  public fillTrack(row: number, track: number, bars: number, groove?: number): { chain: number; bars: number } | null {
    this.assertWritable();
    const { tracker } = this.state;
    if (!isOpenTrack(tracker, row, track)) throw new Error('That track has something in it already.');
    const chain = songCell(tracker, row, track) || freeChain(tracker);
    const phrases = chainPhrases(tracker, songCell(tracker, row, track));
    const free = freePhrases(tracker, Math.max(0, Math.min(CHAIN_ROWS, Math.max(1, bars)) - phrases.length));
    if (chain === null || free === null) return null;
    const chains = tracker.chains ??= [null];
    while (chains.length <= chain) chains.push(null);
    chains[chain] = [...phrases, ...free.map((phrase) => ({ phrase, tsp: 0 }))];
    const song = tracker.song ??= [];
    while (song.length <= row) song.push(Array<number>(TRACK_COUNT).fill(0));
    song[row][track] = chain;
    this.fitPhrases(Math.max(0, ...free));
    for (const phrase of free) {
      const { patternIndex, slot } = phraseSlot(phrase);
      const own = tracker.patterns[patternIndex].tracks[slot];
      if (groove !== undefined) own.groove = groove;
    }
    return { chain, bars: phrases.length + free.length };
  }

  /** Clears a pad's hits out of the phrases all eight tracks play at the view's place. */
  public clearPadHere(padId: string): number {
    this.assertWritable();
    const here = new Set(phrasesAt(this.state.tracker, this.songRow, this.chainRow).flatMap((at) => (at ? [at.phrase] : [])));
    let cleared = 0;
    for (const number of here) {
      const { patternIndex, slot } = phraseSlot(number);
      if (this.state.tracker.patterns[patternIndex]) cleared += this.removePadSteps(patternIndex, padId, slot);
    }
    if (cleared > 0) {
      this.resetPadAdsr(padId, 'pad-cleared', false);
      this.notify();
    }
    return cleared;
  }

  public setActivePattern(index: number): void {
    this.assertWritable();
    if (!Number.isInteger(index) || !this.state.tracker.patterns[index]) return;
    this.state.settings.activePatternIndex = index;
    this.notify();
  }

  /** RE-ROLL (Stage 4.4e-6c): gives the phrase a new random seed, or a chosen one. */
  public setPatternSeed(patternIndex: number, seed: number = Math.floor(Math.random() * 0x100000000), slot?: number): number {
    this.assertWritable();
    const block = this.state.tracker.patterns[patternIndex];
    if (!block) throw new Error('Invalid pattern.');
    const pattern: { seed?: number } = slot === undefined ? block : this.getTrack(patternIndex, slot);
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('A seed must be a whole number from 0 to 4294967295.');
    pattern.seed = seed;
    this.notify();
    return seed;
  }

  public updatePadMetadata(padId: string, metadata: Partial<PadProjectData>): void {
    this.assertWritable();
    if (!this.state.sampler.pads[padId]) return;
    if ('targetTrack' in metadata && !validTrack(metadata.targetTrack as number)) throw new Error('Invalid target track.');
    const { volume, adsr, ...padFields } = metadata;
    if (volume !== undefined) validateVolume(volume);
    // Volume and envelope belong to the pad's instrument (Stage 4.1a).
    const instrument = this.getPadInstrument(padId);
    if (volume !== undefined) instrument.volume = volume;
    if (adsr !== undefined) instrument.adsr = normalizeAHDSR(adsr);
    this.state.sampler.pads[padId] = { ...this.state.sampler.pads[padId], ...padFields };
    this.notify();
  }

  public setPadTargetTrack(padId: string, track: number): void {
    this.assertWritable();
    if (!this.state.sampler.pads[padId]) throw new Error('Invalid pad ID.');
    if (!validTrack(track)) throw new Error('Invalid target track.');
    this.state.sampler.pads[padId].targetTrack = track;
    this.state.sampler.pads[padId].trackSet = true;
    this.notify();
  }

  /** AUTO: back on the bank's first track, with no track of its own chosen. */
  public setPadTrackAuto(padId: string): void {
    this.assertWritable();
    const pad = this.state.sampler.pads[padId];
    if (!pad) throw new Error('Invalid pad ID.');
    pad.targetTrack = defaultTrackForBank(pad.bank);
    pad.trackSet = false;
    this.notify();
  }

  /** The track chosen for a pad, or null on AUTO. A project from before AUTO counts a moved pad as chosen. */
  public assignedPadTrack(padId: string): number | null {
    const pad = this.state.sampler.pads[padId];
    if (!pad) return null;
    return pad.trackSet ?? pad.targetTrack !== defaultTrackForBank(pad.bank) ? pad.targetTrack : null;
  }

  public setPadVolume(padId: string, volume: number): void {
    this.assertWritable();
    if (!this.state.sampler.pads[padId]) throw new Error('Invalid pad ID.');
    validateVolume(volume);
    this.getPadInstrument(padId).volume = volume;
    this.notify();
  }

  public setPadChokeGroup(padId: string, chokeGroup: number | null): void {
    this.assertWritable();
    const pad = this.state.sampler.pads[padId];
    if (!pad) throw new Error('Invalid pad ID.');
    if (chokeGroup !== null && (!Number.isInteger(chokeGroup) || chokeGroup < 1 || chokeGroup > 8)) {
      throw new Error('Choke group must be 1 through 8 or none.');
    }
    pad.chokeGroup = chokeGroup;
    this.notify();
  }

  public setTrackVolume(trackIndex: number, volume: number): void {
    this.assertWritable();
    if (!validTrack(trackIndex)) throw new Error('Invalid track index.');
    validateVolume(volume);
    const volumes =
      this.state.settings.trackVolumes ?? (this.state.settings.trackVolumes = Array(TRACK_COUNT).fill(1));
    volumes[trackIndex] = volume;
    this.notify();
  }

  public setPadPolyphonic(padId: string, isPolyphonic: boolean): void {
    this.assertWritable();
    const pad = this.state.sampler.pads[padId];
    if (!pad) throw new Error('Invalid pad ID.');
    if (typeof isPolyphonic !== 'boolean') throw new Error('Polyphonic state must be a boolean.');
    if (pad.isPolyphonic === isPolyphonic) return;
    pad.isPolyphonic = isPolyphonic;
    this.notify();
  }

  public isPadPolyphonic(padId: string): boolean {
    const pad = this.state.sampler.pads[padId];
    if (!pad) throw new Error('Invalid pad ID.');
    return pad.isPolyphonic;
  }

  public applyControlAll(offsets: ControlAll): void {
    this.assertWritable();
    if (!offsets || typeof offsets !== 'object') throw new Error('Invalid control-all offsets.');
    const padOffset = offsets.padVolumeOffset ?? 0;
    const trackOffset = offsets.trackVolumeOffset ?? 0;
    if (!Number.isFinite(padOffset) || !Number.isFinite(trackOffset)) {
      throw new Error('Control-all offsets must be finite.');
    }
    let changed = false;
    // Each instrument played by a pad is adjusted once, even if several pads share it.
    const instrumentIds = new Set(Object.values(this.state.sampler.padInstruments));
    for (const id of instrumentIds) {
      const instrument = this.state.sampler.instruments[id];
      const volume = Math.max(0, Math.min(1, instrument.volume + padOffset));
      if (volume !== instrument.volume) {
        instrument.volume = volume;
        changed = true;
      }
    }
    if (trackOffset !== 0) {
      const volumes =
        this.state.settings.trackVolumes ?? (this.state.settings.trackVolumes = Array(TRACK_COUNT).fill(1));
      for (let index = 0; index < TRACK_COUNT; index++) {
        const volume = Math.max(0, Math.min(1, volumes[index] + trackOffset));
        if (volume !== volumes[index]) {
          volumes[index] = volume;
          changed = true;
        }
      }
    }
    if (changed) this.notify();
  }

  private getTrack(patternIndex: number, trackIndex: number): PhraseTrack {
    if (!Number.isInteger(patternIndex) || !this.state.tracker.patterns[patternIndex]) {
      throw new Error('Invalid pattern index.');
    }
    if (!validTrack(trackIndex)) throw new Error('Invalid track index.');
    return this.state.tracker.patterns[patternIndex].tracks[trackIndex];
  }

  private validateStepIndex(patternIndex: number, stepIndex: number): void {
    if (
      !Number.isInteger(stepIndex) ||
      stepIndex < 0 ||
      stepIndex >= this.state.tracker.patterns[patternIndex].length
    ) {
      throw new Error('Invalid step index.');
    }
  }

  public updateStep(
    patternIndex: number,
    stepIndex: number,
    stepData: Partial<TrackerStepItem>,
    trackIndex = 0,
  ): void {
    this.assertWritable();
    const track = this.getTrack(patternIndex, trackIndex);
    this.validateStepIndex(patternIndex, stepIndex);
    const previous = track.steps[stepIndex];
    // Stacking rules (2026-12-08): note, volume and offset edits change the primary hit and keep the
    // stack. Changing the pad or slice of a stacked step still clears the stack: the phrase editor adds
    // a different pad as a new stack entry instead (addStepEvent).
    const stack = previous.events;
    // A stack's first hit may hold its own copy of the row's FX. The lane edited last is the one that plays.
    const editedFx = FX_LANES.filter(({ code, value }) => code in stepData || value in stepData);
    const editsPrimary = Boolean(stack?.length) &&
      (stepData.note !== undefined || stepData.subTickOffset !== undefined || stepData.velocity !== undefined || editedFx.length > 0);
    const invalidatesRecordedEvents =
      Boolean(stack?.length) &&
      (stepData.note === '---' || stepData.note === 'OFF' ||
        (stepData.instrumentId !== undefined && stepData.instrumentId !== previous.instrumentId) ||
        (stepData.sliceIndex !== undefined && stepData.sliceIndex !== previous.sliceIndex));
    const primaryEdit = editsPrimary && !invalidatesRecordedEvents && stack
      ? (() => {
        const primary = {
          ...stack[0],
          ...(stepData.note !== undefined && stepData.note !== '---' && stepData.note !== 'OFF' ? { note: stepData.note } : {}),
          ...(stepData.velocity !== undefined && stepData.velocity !== null ? { velocity: stepData.velocity } : {}),
          ...(stepData.subTickOffset !== undefined && stepData.subTickOffset !== null ? { subTickOffset: stepData.subTickOffset } : {}),
        };
        for (const { lane, code, value } of editedFx) {
          if (primary.recordedSliceLane === lane) delete primary.recordedSliceLane;
          delete primary[code];
          delete primary[value];
        }
        return [primary, ...stack.slice(1)];
      })()
      : undefined;
    const updated = {
      ...previous,
      ...(previous.sliceIndex !== undefined &&
      stepData.instrumentId !== undefined &&
      stepData.instrumentId !== previous.instrumentId
        ? { sliceIndex: undefined }
        : {}),
      ...stepData,
      ...(invalidatesRecordedEvents ? { events: undefined } : {}),
      ...(primaryEdit ? { events: primaryEdit } : {}),
    };
    if ('sampleId' in updated) throw new Error('Legacy sample ID in phrase track.');
    track.steps[stepIndex] = migrateStep(updated);
    this.notify();
  }

  public clearStepNotes(patternIndex: number, stepIndices: readonly number[], trackIndex = 0): void {
    this.assertWritable();
    const track = this.getTrack(patternIndex, trackIndex);
    stepIndices.forEach((index) => this.validateStepIndex(patternIndex, index));
    let changed = false;
    for (const index of new Set(stepIndices)) {
      const step = track.steps[index];
      if ((!step.note || step.note === '---') && step.instrumentId === null && step.events === undefined) continue;
      track.steps[index] = {
        ...step,
        note: '---',
        instrumentId: null,
        subTickOffset: 0,
        velocity: undefined,
        tableId: null,
        sliceIndex: undefined,
        events: undefined,
      };
      changed = true;
    }
    if (changed) this.notify();
  }

  /**
   * S5 (owner request 2026-12-11): clearing a step clears its whole row: note, instrument, volume,
   * SUB, TBL/X, FX1-FX3 with their values, COND and any stacked hits. One undo step.
   */
  public clearStepRows(patternIndex: number, stepIndices: readonly number[], trackIndex = 0): void {
    this.assertWritable();
    const track = this.getTrack(patternIndex, trackIndex);
    stepIndices.forEach((index) => this.validateStepIndex(patternIndex, index));
    let changed = false;
    for (const index of new Set(stepIndices)) {
      const step = track.steps[index];
      const empty = step.note === '---' && step.instrumentId === null &&
        (Object.keys(step) as (keyof TrackerStepItem)[]).every((key) => key === 'note' || key === 'instrumentId' || step[key] === undefined);
      if (empty) continue;
      track.steps[index] = { note: '---', instrumentId: null };
      changed = true;
    }
    if (changed) this.notify();
  }

  public erasePadAtStep(
    patternIndex: number,
    stepIndex: number,
    padId: string,
    subtickIndex?: number,
    trackIndex?: number,
  ): boolean {
    this.assertWritable();
    const resolvedTrackIndex = trackIndex ?? this.recordTrackForPad(padId);
    const track = this.getTrack(patternIndex, resolvedTrackIndex);
    this.validateStepIndex(patternIndex, stepIndex);
    const targetInstrumentId = padIdToInstrumentId(padId);
    if (targetInstrumentId === null) return false;

    const step = track.steps[stepIndex];
    const records: SequencerStepRecord[] = [
      {
        stepIndex,
        trackIndex: resolvedTrackIndex,
        padId: instrumentIdToPadId(step.instrumentId),
        instrumentId: step.instrumentId !== null ? String(step.instrumentId) : null,
        note: step.note,
        events: step.events,
      },
    ];
    const eraseState: LivePadEraseState = {
      ...this.liveEraseState,
      targetPadId: padId,
      targetInstrumentId,
    };
    const res = erasePadAtStepAndSubtick(eraseState, records, stepIndex, subtickIndex);
    this.liveEraseState = {
      ...res.state,
      isEraseHeld: this.liveEraseState.isEraseHeld,
      isPadHeld: this.liveEraseState.isPadHeld,
      targetPadId: this.liveEraseState.targetPadId,
      targetInstrumentId: this.liveEraseState.targetInstrumentId,
    };
    if (!res.didErase) return false;

    // Clean hits (owner 2026-12-26): the erased hit takes its own FX along; a hit that stays keeps its own.
    const left = [...(res.steps[0].events ?? [])];
    track.steps[stepIndex] = left.length === 0 ? rowWithoutHit(step)
      : left[0] === step.events?.[0] ? { ...step, events: left } : rowForNext(step, left);
    this.notify();
    return true;
  }

  private syncRecordedSliceCommand(step: TrackerStepItem, oldPrimary?: StepEvent, newPrimary?: StepEvent): TrackerStepItem {
    const next = { ...step };
    if (oldPrimary !== newPrimary && oldPrimary?.recordedSliceLane) {
      const lane = oldPrimary.recordedSliceLane;
      if (lane === 1 && next.fx === 'SLI' && next.fxValue === oldPrimary.fxValue) {
        delete next.fx; delete next.fxValue;
      } else if (lane === 2 && next.fx2 === 'SLI' && next.fx2Value === oldPrimary.fx2Value) {
        delete next.fx2; delete next.fx2Value;
      } else if (lane === 3 && next.fx3 === 'SLI' && next.fx3Value === oldPrimary.fx3Value) {
        delete next.fx3; delete next.fx3Value;
      }
    }
    const free = (code: string | undefined) => code === undefined || code === '' || code === '---';
    if (newPrimary?.recordedSliceLane === 1 && newPrimary.fx === 'SLI' && free(next.fx)) {
      next.fx = 'SLI'; next.fxValue = newPrimary.fxValue;
    } else if (newPrimary?.recordedSliceLane === 2 && newPrimary.fx2 === 'SLI' && free(next.fx2)) {
      next.fx2 = 'SLI'; next.fx2Value = newPrimary.fx2Value;
    } else if (newPrimary?.recordedSliceLane === 3 && newPrimary.fx3 === 'SLI' && free(next.fx3)) {
      next.fx3 = 'SLI'; next.fx3Value = newPrimary.fx3Value;
    }
    return next;
  }

  public clearPadSteps(patternIndex: number, padId: string, trackIndex?: number): number {
    this.assertWritable();
    const totalCleared = this.removePadSteps(patternIndex, padId, trackIndex);
    if (totalCleared > 0) {
      this.resetPadAdsr(padId, 'pad-cleared', false);
      this.notify();
    }
    return totalCleared;
  }

  /** Removes a pad's hits from one pattern without saving or recording history. */
  private removePadSteps(patternIndex: number, padId: string, trackIndex?: number): number {
    const pattern = this.state.tracker.patterns[patternIndex];
    if (!pattern) throw new Error('Invalid pattern index.');
    const targetInstrumentId = padIdToInstrumentId(padId);
    if (targetInstrumentId === null) return 0;

    const tracksToScan = trackIndex === undefined ? pattern.tracks : [this.getTrack(patternIndex, trackIndex)];
    let totalCleared = 0;

    for (const track of tracksToScan) {
      const records: SequencerStepRecord[] = track.steps.map((step, idx) => ({
        stepIndex: idx,
        trackIndex: track.id,
        padId: instrumentIdToPadId(step.instrumentId),
        instrumentId: step.instrumentId !== null ? String(step.instrumentId) : null,
        note: step.note,
        events: step.events,
      }));
      const cleared = clearPadScope(records, padId);
      totalCleared += cleared.clearedCount;
      cleared.items.forEach((rec, idx) => {
        // Clean hits (owner 2026-12-26): CLR ONLY, CLR HITS and deleting a pad take the hit's own FX along, as EUCLID does.
        if (rec.padId === null || rec.events?.length !== track.steps[idx].events?.length) track.steps[idx] = withoutPad(track.steps[idx], targetInstrumentId);
      });
    }

    return totalCleared;
  }

  public clearTrackSteps(patternIndex: number, trackIndex: number, padIds?: readonly string[]): number {
    this.assertWritable();
    const track = this.getTrack(patternIndex, trackIndex);
    if (padIds && padIds.length > 0) {
      let scopedCleared = 0;
      for (const padId of padIds) {
        scopedCleared += this.clearPadSteps(patternIndex, padId, trackIndex);
      }
      return scopedCleared;
    }
    const records: SequencerStepRecord[] = track.steps.map((step, idx) => ({
      stepIndex: idx,
      trackIndex: track.id,
      padId: instrumentIdToPadId(step.instrumentId),
      instrumentId: step.instrumentId !== null ? String(step.instrumentId) : null,
      note: step.note,
      fx1: step.fx ?? null,
      fx2: step.fx2 ?? null,
      fx3: step.fx3 ?? null,
      events: step.events,
    }));
    const result = clearTrackScope(records, trackIndex);
    if (result.clearedCount > 0) {
      track.steps = track.steps.map(() => emptyStep());
      this.notify();
    }
    return result.clearedCount;
  }

  public clearAllTableSteps(tableId: number, trackIndex = this.selectedTrackIndex): number {
    this.assertWritable();
    if (!validTrack(trackIndex)) throw new Error('Invalid track index.');
    const table = this.getTables().find((item) => item.id === tableId);
    if (!table) return 0;
    const rows: TableRowRecord[] = table.steps.map((step, idx) => ({
      tableStep: idx,
      padId:
        step.pitch !== null || step.reset || step.fx || step.fx2 || step.fx3 || step.subTickOffset !== undefined
          ? String(idx)
          : null,
    }));
    const cleared = clearTableScope(rows);
    if (cleared.clearedCount > 0) {
      table.steps = table.steps.map((step) => ({
        pitch: null,
        volume: step.volume ?? null,
      }));
      this.notify();
    }
    return cleared.clearedCount;
  }

  public punchReplaceLane(
    patternIndex: number,
    stepIndex: number,
    trackIndex: number,
    stepData: TrackerStepItem,
  ): void {
    this.assertWritable();
    const track = this.getTrack(patternIndex, trackIndex);
    this.validateStepIndex(patternIndex, stepIndex);
    if (!stepData || typeof stepData !== 'object' || Array.isArray(stepData)) throw new Error('Invalid phrase step.');
    if ('sampleId' in stepData) throw new Error('Legacy sample ID in phrase track.');
    const replacement = migrateStep(stepData);
    track.steps[stepIndex] = {
      ...replacement,
      ...(replacement.events ? { events: [...replacement.events] } : {}),
    };
    this.notify();
  }

  public recordHit(
    patternIndex: number,
    stepIndex: number,
    preferredTrack: number,
    event: TrackerStepItem,
  ): number | null {
    this.assertWritable();
    this.getTrack(patternIndex, preferredTrack);
    this.validateStepIndex(patternIndex, stepIndex);
    const normalizedEvent = migrateStep(event);
    if ('sampleId' in event) throw new Error('Legacy sample ID in phrase track.');
    if (!normalizedEvent.note || normalizedEvent.note === '---' || normalizedEvent.instrumentId === null) {
      throw new Error('Invalid recorded note.');
    }
    const velocity = normalizedEvent.velocity ?? 127;
    if (!Number.isInteger(velocity) || velocity < 0 || velocity > 127) throw new Error('Invalid velocity.');
    const pattern = this.state.tracker.patterns[patternIndex];
    const track = pattern.tracks[preferredTrack];
    const step = track.steps[stepIndex];
    if (
      step.instrumentId === normalizedEvent.instrumentId &&
      step.note === normalizedEvent.note &&
      step.sliceIndex === normalizedEvent.sliceIndex &&
      (step.subTickOffset ?? 0) === (normalizedEvent.subTickOffset ?? 0)
    ) {
      // Played by hand now, so it is no longer EUCLID's.
      const { pull: _pull, ...played } = step;
      track.steps[stepIndex] = { ...played, velocity, events: undefined };
    } else {
      track.steps[stepIndex] = { ...normalizedEvent, velocity, events: undefined };
    }
    this.notify();
    return preferredTrack;
  }

  public recordLiveHit(
    patternIndex: number,
    stepIndex: number,
    trackIndex: number,
    event: TrackerStepItem,
    recordedEvent: StepEvent,
    seed?: StepEvent,
    replaceWithin = Infinity,
  ): number {
    this.assertWritable();
    const track = this.getTrack(patternIndex, trackIndex);
    this.validateStepIndex(patternIndex, stepIndex);
    validateStepEvent(recordedEvent);
    const normalizedEvent = migrateStep(event);
    if (!normalizedEvent.note || normalizedEvent.note === '---' || normalizedEvent.instrumentId === null) {
      throw new Error('Invalid recorded note.');
    }
    const velocity = normalizedEvent.velocity ?? recordedEvent.velocity;
    if (!Number.isInteger(velocity) || velocity < 0 || velocity > 127) throw new Error('Invalid velocity.');

    track.steps[stepIndex] = this.stackHit(track.steps[stepIndex], {
      ...recordedEvent,
      velocity,
      ...(recordedEvent.sliceIndex === undefined && normalizedEvent.sliceIndex !== undefined
        ? { sliceIndex: normalizedEvent.sliceIndex } : {}),
    }, seed, replaceWithin);
    this.notify();
    return trackIndex;
  }

  /**
   * Stacking rules (owner decision 2026-12-08): the first hit on a step is its primary and is what the
   * step row shows. A new hit joins the stack underneath, typed or live, in any order. A typed step
   * with no stack becomes the stack's first hit when `seed` (that typed hit, stamped from its pad) is
   * given. The same pad on the same note replaces its entry instead of doubling (a different note on
   * the same pad stacks, so one pad can still play a chord). A full stack (2 hits since step 5d) swaps
   * its second hit; live recording checks hasStackRoom first and spills instead (third-hit rule).
   * Each hit plays its own pad, so its MOD and sound table still apply.
   */
  private stackHit(previous: TrackerStepItem, event: StepEvent, seed: StepEvent | undefined, replaceWithin = Infinity): TrackerStepItem {
    const typedPrimary = !previous.events?.length && previous.instrumentId !== null &&
      Boolean(previous.note) && previous.note !== '---' && previous.note !== 'OFF';
    const events: StepEvent[] = previous.events?.length ? [...previous.events] : typedPrimary && seed ? [seed] : [];
    // M8 order (S2): FX1 wins when SLI is in more than one lane.
    const sliceOf = (item: StepEvent) =>
      item.fx === 'SLI' ? item.fxValue ?? 1 :
      item.fx2 === 'SLI' ? item.fx2Value ?? 1 :
      item.fx3 === 'SLI' ? item.fx3Value ?? 1 : item.sliceIndex;
    // Stage 6 step 5d: a recorded hit replaces the same pad only near its own MTT (replaceWithin);
    // further apart it stacks (a flam, ghost double or drag on one pad).
    const same = events.findIndex((item) =>
      item !== seed && item.padId === event.padId && item.note === event.note && sliceOf(item) === sliceOf(event) &&
      Math.abs((item.subTickOffset ?? 0) - (event.subTickOffset ?? 0)) <= replaceWithin);
    if (same >= 0) events[same] = event;
    else {
      if (events.length >= MAX_RECORDED_EVENTS_PER_STEP) events.splice(1, 1);
      events.push(event);
    }
    const primary = events[0];
    const primaryIsNew = primary === event;
    const updated: TrackerStepItem = {
      ...this.syncRecordedSliceCommand(previous, previous.events?.[0], primary),
      note: primary.note,
      instrumentId: primary.instrumentId ?? primary.padId,
      subTickOffset: primary.subTickOffset,
      velocity: primary.velocity,
      events,
    };
    if (primary.pull === undefined) delete updated.pull;
    else updated.pull = primary.pull;
    if (primaryIsNew) {
      if (event.sliceIndex === undefined) delete updated.sliceIndex;
      else updated.sliceIndex = event.sliceIndex;
    }
    return updated;
  }

  /**
   * Typing a different pad onto a filled step adds it under the primary instead of replacing it
   * (stacking rules, 2026-12-08). `seed` is the step's typed hit, stamped from its pad, for a step
   * that has no stack yet.
   */
  /**
   * Third-hit rule (Stage 6 step 5d, owner 2026-12-15): can this pad be recorded onto this step without
   * pushing anything out? True for an empty step (or an OFF row), a step with one hit, or a step that
   * already holds this pad (it replaces its own hit, MPC Replace style).
   */
  public hasStackRoom(patternIndex: number, stepIndex: number, trackIndex: number, padId: number, mtt = 0, replaceWithin = Infinity): boolean {
    const step = this.state.tracker.patterns[patternIndex]?.tracks[trackIndex]?.steps[stepIndex];
    if (!step) return false;
    if (step.events?.length) {
      return step.events.length < MAX_RECORDED_EVENTS_PER_STEP ||
        step.events.some((event) => event.padId === padId && Math.abs((event.subTickOffset ?? 0) - mtt) <= replaceWithin);
    }
    // A plain typed note counts as one hit; this pad replaces it if it is the same pad.
    return true;
  }

  /** Stage 6 step 5d: the other track of a pad bank's pair (T1-T2, T3-T4, T5-T6, T7-T8). */
  public spillTrackFor(trackIndex: number): number {
    return trackIndex ^ 1;
  }

  public addStepEvent(patternIndex: number, stepIndex: number, trackIndex: number, event: StepEvent, seed?: StepEvent): void {
    this.assertWritable();
    const track = this.getTrack(patternIndex, trackIndex);
    this.validateStepIndex(patternIndex, stepIndex);
    validateStepEvent(event);
    if (seed) validateStepEvent(seed);
    track.steps[stepIndex] = this.stackHit(track.steps[stepIndex], event, seed);
    this.notify();
  }

  /**
   * Stack editing (Stage 4.6c): change one pad's note, volume or FX inside a stacked step.
   * FX codes and values go through the same checks as a phrase step.
   */
  public updateStepEvent(
    patternIndex: number,
    stepIndex: number,
    trackIndex: number,
    eventIndex: number,
    patch: Partial<Pick<StepEvent, 'note' | 'velocity' | 'subTickOffset' | 'fx' | 'fxValue' | 'fx2' | 'fx2Value' | 'fx3' | 'fx3Value'>>,
  ): void {
    this.assertWritable();
    const track = this.getTrack(patternIndex, trackIndex);
    this.validateStepIndex(patternIndex, stepIndex);
    const step = track.steps[stepIndex];
    const event = step.events?.[eventIndex];
    if (!step.events || !event) throw new Error('No such pad in this stack.');
    const merged = { ...event, ...patch };
    // Reuse the phrase-step checks for the note and FX cells.
    const checked = migrateStep({
      note: merged.note, instrumentId: event.instrumentId ?? event.padId, velocity: merged.velocity,
      fx: merged.fx, fxValue: merged.fxValue, fx2: merged.fx2, fx2Value: merged.fx2Value, fx3: merged.fx3, fx3Value: merged.fx3Value,
    });
    const { fx: _fx, fxValue: _fxValue, fx2: _fx2, fx2Value: _fx2Value, fx3: _fx3, fx3Value: _fx3Value, ...base } = event;
    const cell = (code: string | undefined, value: number | undefined) =>
      code && code !== 'OFF' ? { code, ...(value === undefined ? {} : { value }) } : null;
    const c1 = cell(checked.fx, checked.fxValue);
    const c2 = cell(checked.fx2, checked.fx2Value);
    const c3 = cell(checked.fx3, checked.fx3Value);
    const next: StepEvent = {
      ...base,
      note: checked.note,
      velocity: merged.velocity,
      subTickOffset: clampMtt(merged.subTickOffset),
      ...(c1 ? { fx: c1.code, ...(c1.value === undefined ? {} : { fxValue: c1.value }) } : {}),
      ...(c2 ? { fx2: c2.code, ...(c2.value === undefined ? {} : { fx2Value: c2.value }) } : {}),
      ...(c3 ? { fx3: c3.code, ...(c3.value === undefined ? {} : { fx3Value: c3.value }) } : {}),
    };
    const editedRecordedSlice = event.recordedSliceLane === 1 ? ('fx' in patch || 'fxValue' in patch) :
      event.recordedSliceLane === 2 ? ('fx2' in patch || 'fx2Value' in patch) :
      event.recordedSliceLane === 3 ? ('fx3' in patch || 'fx3Value' in patch) : false;
    if (editedRecordedSlice) delete next.recordedSliceLane;
    validateStepEvent(next);
    const events = [...step.events];
    events[eventIndex] = next;
    // The first hit plays its own FX, or the row's where it has none. An FX edit here also moves the row's
    // command in that lane, so the row shows what plays and OFF is really off. An empty row lane stays empty.
    const rowFx: Partial<TrackerStepItem> = {};
    if (eventIndex === 0) for (const { code, value } of FX_LANES) {
      if (!(code in patch || value in patch) || !step[code] || step[code] === 'OFF') continue;
      Object.assign(rowFx, { [code]: checked[code] ?? 'OFF', [value]: checked[value] });
    }
    // The primary hit's offset is also the step's own SUB value, so keep the two in step.
    const primaryFields = eventIndex === 0 ? {
      ...rowFx,
      note: next.note,
      velocity: next.velocity,
      subTickOffset: next.subTickOffset,
      ...(editedRecordedSlice && event.recordedSliceLane === 1 ? { fx: next.fx, fxValue: next.fxValue } : {}),
      ...(editedRecordedSlice && event.recordedSliceLane === 2 ? { fx2: next.fx2, fx2Value: next.fx2Value } : {}),
      ...(editedRecordedSlice && event.recordedSliceLane === 3 ? { fx3: next.fx3, fx3Value: next.fx3Value } : {}),
    } : {};
    track.steps[stepIndex] = { ...step, events, ...primaryFields };
    this.notify();
  }

  /**
   * Stack editing (Stage 4.6c): take one pad out of a stacked step. The step's own note and pad
   * follow the first pad left; with one pad left the step is a plain step again.
   */
  public removeStepEvent(patternIndex: number, stepIndex: number, trackIndex: number, eventIndex: number): void {
    this.assertWritable();
    const track = this.getTrack(patternIndex, trackIndex);
    this.validateStepIndex(patternIndex, stepIndex);
    const step = track.steps[stepIndex];
    if (!step.events?.[eventIndex]) throw new Error('No such pad in this stack.');
    const events = step.events.filter((_, index) => index !== eventIndex);
    const first = events[0];
    if (!first) track.steps[stepIndex] = rowWithoutHit(step);
    else {
      const row = eventIndex === 0 ? rowForNext(step, events) : { ...step, events };
      // One plain hit left is an ordinary step again; a recorded slice stays with its hit.
      const keeps = events.length > 1 || first.sliceIndex !== undefined || FX_LANES.some(({ code }) => first[code] === 'SLI');
      track.steps[stepIndex] = keeps ? row : { ...row, events: undefined };
    }
    this.notify();
  }

  public recordPolyphonicHit(
    patternIndex: number,
    stepIndex: number,
    preferredTrack: number,
    event: StepEvent,
    seed?: StepEvent,
    replaceWithin = Infinity,
  ): number | null {
    this.assertWritable();
    this.getTrack(patternIndex, preferredTrack);
    this.validateStepIndex(patternIndex, stepIndex);
    validateStepEvent(event);
    const padId = `${String.fromCharCode(65 + Math.floor(event.padId / 16))}${(event.padId % 16) + 1}`;
    if (!this.isPadPolyphonic(padId)) throw new Error(`Pad ${padId} is not configured for polyphonic recording.`);
    const pattern = this.state.tracker.patterns[patternIndex];
    const track = pattern.tracks[preferredTrack];
    track.steps[stepIndex] = this.stackHit(track.steps[stepIndex], event, seed, replaceWithin);
    this.notify();
    return preferredTrack;
  }

  public recordPadHit(
    patternIndex: number,
    stepIndex: number,
    preferredTrack: number,
    event: StepEvent,
    seed?: StepEvent,
    replaceWithin = Infinity,
  ): number | null {
    validateStepEvent(event);
    const padId = `${String.fromCharCode(65 + Math.floor(event.padId / 16))}${(event.padId % 16) + 1}`;
    if (this.isPadPolyphonic(padId)) {
      return this.recordPolyphonicHit(patternIndex, stepIndex, preferredTrack, event, seed, replaceWithin);
    }
    this.getTrack(patternIndex, preferredTrack);
    return this.recordLiveHit(
      patternIndex,
      stepIndex,
      preferredTrack,
      {
        note: event.note,
        instrumentId: event.instrumentId ?? event.padId,
        subTickOffset: event.subTickOffset,
        velocity: event.velocity,
        fx: event.fx,
        fxValue: event.fxValue,
      },
      event,
      seed,
      replaceWithin,
    );
  }

  /**
   * EUCLID's APPLY: one pad's hits on the phrase's steps, as one undo step. Per pad (owner 2026-12-21): a
   * wanted step that plays the pad already keeps its hit (VOL, MTT, flam); another pad's step becomes a stack when
   * there is room, else it is left alone and counted in `full`; an unwanted step loses only this pad's hits.
   * Clean hits (owner 2026-12-26): a new hit is C-4 at 7F with nothing left over from its row, and a removed hit
   * takes its own FX along.
   */
  public applyEuclideanPattern(
    patternIndex: number,
    trackIndex: number,
    hits: readonly boolean[],
    instrumentId: number,
    stackFor?: (stepIndex: number, step: TrackerStepItem) => { added: StepEvent; seed?: StepEvent } | null,
    { pulls }: { pulls?: readonly number[] } = {},
  ): { placed: number; full: number } {
    this.assertWritable();
    const track = this.getTrack(patternIndex, trackIndex);
    if (hits.length > PHRASE_LENGTH || hits.some((hit) => typeof hit !== 'boolean')) {
      throw new Error('Euclidean pattern must contain no more steps than the active phrase.');
    }
    if (!Number.isInteger(instrumentId) || instrumentId < 0 || instrumentId > 63) {
      throw new Error('Invalid instrument ID for Euclidean pattern.');
    }
    const playable = (note: string | undefined) => Boolean(note) && note !== '---' && note !== 'OFF';
    const playsPad = (step: TrackerStepItem) => (step.events?.length
      ? step.events.some((event) => event.padId === instrumentId)
      : step.instrumentId === instrumentId && playable(step.note));
    let placed = 0;
    let full = 0;
    hits.forEach((wanted, index) => {
      const step = track.steps[index];
      if (!wanted) {
        track.steps[index] = withoutPad(step, instrumentId);
        return;
      }
      // PULL's distance goes on every hit of the pad the pattern wants, the ones that were there too.
      const pull = pulls ? { pull: cleanPull(pulls[index]) } : {};
      if (playsPad(step)) {
        const mine = !step.events?.length || step.events[0].padId === instrumentId;
        track.steps[index] = {
          ...step, ...(mine ? pull : {}),
          ...(step.events ? { events: step.events.map((event) => (event.padId === instrumentId ? { ...event, ...pull } : event)) } : {}),
        };
        return;
      }
      if (!step.events?.length && !playable(step.note)) {
        track.steps[index] = { ...rowWithoutHit(step), note: 'C-4', instrumentId, velocity: 127, ...pull };
        placed++;
        return;
      }
      const stack = (step.events?.length ?? 1) < MAX_RECORDED_EVENTS_PER_STEP ? stackFor?.(index, step) : null;
      if (!stack) {
        full++;
        return;
      }
      track.steps[index] = this.stackHit(step, { ...stack.added, ...pull }, stack.seed);
      placed++;
    });
    this.notify();
    return { placed, full };
  }

  /**
   * A drag in the nudge lane: one MTT for a step's hit, or for the stacked hits (`events`, 0 = the first) that sit
   * together there. One undo step.
   */
  public setHitMtt(patternIndex: number, stepIndex: number, trackIndex: number, events: readonly number[], mtt: number): void {
    this.assertWritable();
    const track = this.getTrack(patternIndex, trackIndex);
    this.validateStepIndex(patternIndex, stepIndex);
    const step = track.steps[stepIndex];
    const subTickOffset = clampMtt(mtt);
    track.steps[stepIndex] = {
      ...step,
      // The first hit's MTT is also the row's.
      ...(events.includes(0) ? { subTickOffset } : {}),
      ...(step.events ? { events: step.events.map((event, index) => (events.includes(index) ? { ...event, subTickOffset } : event)) } : {}),
    };
    this.notify();
  }

  public recordRelease(
    patternIndex: number,
    stepIndex: number,
    trackIndex: number,
    instrumentId: number,
    subTickOffset: number,
  ): boolean {
    this.assertWritable();
    const track = this.getTrack(patternIndex, trackIndex);
    this.validateStepIndex(patternIndex, stepIndex);
    const step = track.steps[stepIndex];
    const empty =
      step.note === '---' &&
      step.instrumentId === null &&
      Object.entries(step).every(
        ([key, value]) =>
          key === 'note' ||
          key === 'instrumentId' ||
          value == null ||
          (key === 'subTickOffset' && value === 0) ||
          (key === 'fx' && value === ''),
      );
    if (!empty) return false;
    track.steps[stepIndex] = migrateStep({ note: 'OFF', instrumentId, subTickOffset });
    this.notify();
    return true;
  }

  public getTables(trackIndex?: number): TrackerTable[] {
    const tables = this.state.tracker.tables ?? [];
    return trackIndex === undefined ? tables : tables.filter((table) => table.trackIndex === trackIndex);
  }

  public createTable(trackIndex = this.selectedTrackIndex): number {
    this.assertWritable();
    if (!validTrack(trackIndex)) throw new Error('Invalid track index.');
    const tables = this.state.tracker.tables ?? (this.state.tracker.tables = []);
    const id = tables.reduce((max, table) => Math.max(max, table.id), 0) + 1;
    if (id > MAX_FREE_TABLES) throw new Error(`The table pool holds ${MAX_FREE_TABLES} free tables.`);
    // New free tables start at the note, M8 style (Stage 4.4d-2); old ones stay GRID.
    tables.push({
      id,
      name: freeTableLabel(id),
      trackIndex,
      start: 'trig',
      length: DEFAULT_TABLE_LENGTH,
      steps: Array.from({ length: TABLE_PAGE_TICKS * TABLE_PAGES }, () => ({ pitch: null, volume: null })),
    });
    this.notify();
    return id;
  }

  private getFreeTable(tableId: number): TrackerTable {
    const table = this.getTables().find((item) => item.id === tableId);
    if (!table) throw new Error(`No table ${freeTableLabel(tableId)}.`);
    return table;
  }

  /** LEN of a free TRIG table; rows past it keep their data. */
  public setTableLength(tableId: number, length: number): void {
    this.assertWritable();
    validateTableLength(length);
    const table = this.getFreeTable(tableId);
    table.length = length;
    this.notify();
  }

  /** Replaces a whole row of a free table (paste and clear). */
  public setTableRow(tableId: number, stepIndex: number, step: TableStep): void {
    this.assertWritable();
    const table = this.getFreeTable(tableId);
    if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= table.steps.length) {
      throw new Error(`Table row must be 0 to ${table.steps.length - 1}.`);
    }
    table.steps[stepIndex] = { pitch: null, volume: null, ...sanitizeTableStepChanges(step) };
    extendTableToRow(table, stepIndex);
    this.notify();
  }

  /** Inserts an empty row in a free table; the last row drops off so the table keeps its size. */
  public insertTableRow(tableId: number, stepIndex: number): void {
    this.assertWritable();
    const table = this.getFreeTable(tableId);
    if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= table.steps.length) return;
    table.steps.splice(stepIndex, 0, { pitch: null, volume: null });
    table.steps.length -= 1;
    this.notify();
  }

  /** Deletes a row of a free table; an empty row fills in at the end. */
  public deleteTableRow(tableId: number, stepIndex: number): void {
    this.assertWritable();
    const table = this.getFreeTable(tableId);
    if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= table.steps.length) return;
    table.steps.splice(stepIndex, 1);
    table.steps.push({ pitch: null, volume: null });
    this.notify();
  }

  public updateTableStep(
    tableId: number,
    stepIndex: number,
    changes: Partial<TableStep>,
    trackIndex = this.selectedTrackIndex,
  ): void {
    this.assertWritable();
    if (!validTrack(trackIndex)) throw new Error('Invalid track index.');
    const table = this.getTables().find((item) => item.id === tableId);
    const step = table?.steps[stepIndex];
    if (!step) return;
    const sanitizedChanges = sanitizeTableStepChanges(changes);
    Object.assign(step, sanitizedChanges);
    if (table) extendTableToRow(table, stepIndex);
    this.notify();
  }

  /** Several rows of one table changed at once: a free table's as one undo step; a sound's own table, like the rest of the sound, is outside undo. */
  public editTableRows(target: { padId: string } | { tableId: number }, rows: readonly (readonly [number, Partial<TableStep>])[]): void {
    this.assertWritable();
    const clean = rows.map(([index, changes]) => [index, sanitizeTableStepChanges(changes)] as const);
    const table = 'padId' in target ? this.getPadInstrument(target.padId).table : this.getFreeTable(target.tableId);
    if (!table || clean.length === 0) return;
    if (clean.some(([index]) => !Number.isInteger(index) || !table.steps[index])) throw new Error('No such table row.');
    for (const [index, changes] of clean) {
      Object.assign(table.steps[index], changes);
      extendTableToRow(table, index);
    }
    this.notify();
  }

  public clearTableSteps(tableId: number, stepIndices: readonly number[], trackIndex = this.selectedTrackIndex): void {
    this.assertWritable();
    if (!validTrack(trackIndex)) throw new Error('Invalid track index.');
    const table = this.getTables().find((item) => item.id === tableId);
    if (!table) return;
    let changed = false;
    for (const index of new Set(stepIndices)) {
      const step = table.steps[index];
      if (!step || (step.pitch === null && !step.reset && !step.fx && !step.fx2 && !step.fx3 && step.subTickOffset === undefined)) {
        continue;
      }
      table.steps[index] = { pitch: null, volume: step.volume };
      changed = true;
    }
    if (changed) this.notify();
  }

  public exportProjectJson(): void {
    const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(this.state, null, 2));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute('href', dataStr);
    downloadAnchor.setAttribute('download', `sp-m8x-project-${Date.now()}.spm8x`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
  }

  public importProjectJson(jsonData: ProjectState): void {
    this.assertWritable();
    if (!jsonData || !jsonData.settings || !jsonData.sampler || !jsonData.tracker) {
      console.error('[ProjectController] Invalid project file format.');
      return;
    }
    const original = JSON.stringify(jsonData);
    const imported = JSON.parse(original) as ProjectState;
    const migrated = migrateProject(imported);
    if (migrated && this.migrationBackup !== null && this.migrationBackup !== original) {
      throw new Error('Pending migration backup must be saved before importing another legacy project.');
    }
    if (migrated && this.migrationBackup === null) this.migrationBackup = original;
    this.state = imported;
    this.songRow = 0;
    this.chainRow = 0;
    this.undoStack.seed(this.state);
    this.notify(false);
  }
}

export const projectController = new ProjectController();