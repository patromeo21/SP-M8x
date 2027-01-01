/**
 * SP-M8x instrument pool (Stage 4.1a).
 *
 * An instrument owns the sound: name, volume, envelope, fine tune and pan.
 * Pads own how the sound is played (target track, polyphony, choke group, SLI view)
 * and point at one instrument. By default pad N plays instrument N (A1 -> iA1).
 * Instruments are numbered 0-127 internally and labelled iA1-iH16 for display.
 */

import { TICKS_PER_STEP as GRID_TICKS_PER_STEP } from '../tracker/timingGrid';
import { renameFxCells } from './fxRenames';
import { createDefaultAHDSRParams, normalizeAHDSR, type AHDSRParams } from '../audio/ahdsr';
import {
  LFO_SHAPES, LFO_TRIGGERS, MOD_DESTINATIONS,
  type AnyResolvedModulator, type LfoShape, type LfoTrigger, type ModDestination,
} from '../audio/modulation';
import type { TableStep } from './projectController';

export const INSTRUMENT_COUNT = 128;
export const INSTRUMENTS_PER_BANK = 16;
export const INSTRUMENT_BANKS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const;
/** Fine tune range in cents (one semitone each way). */
export const FINE_TUNE_LIMIT_CENTS = 100;
/** Instrument filter ranges in Hz (Stage 4.2). Defaults leave the sound open. */
export const LOWPASS_RANGE_HZ = { min: 80, max: 20000 } as const;
export const HIGHPASS_RANGE_HZ = { min: 20, max: 8000 } as const;
/** Modulation slots per instrument (Stage 4.3), like the M8. */
export const MOD_SLOT_COUNT = 4;
/** Envelope times are tempo-synced ticks, 0-255 (M8 00-FF). */
export const MAX_MOD_TICKS = 255;
/** LFO rate is one cycle in whole ticks, at least one tick. */
export const MIN_LFO_PERIOD_TICKS = 1;
/** Ticks per 16th-note step for saved tick values (from the shared timing grid, Stage 6 step 2). */
export const TICKS_PER_STEP = GRID_TICKS_PER_STEP;

/** Longest table, in rows (4 pages of 128). */
export const MAX_TABLE_ROWS = 512;
/** Rows in a new instrument table; LEN extends it in steps of 16 up to MAX_TABLE_ROWS. */
export const DEFAULT_TABLE_LENGTH = 16;

/**
 * One table pool, numbered like the M8 (Stage 4.4d-2): tables 0-127 belong to the 128 sounds,
 * 128-255 are free tables. A free table's number is 127 + its stored id, so old saves keep their ids.
 */
export const FREE_TABLE_BASE = 128;
export const MAX_FREE_TABLES = 128;
export const freeTableNumber = (tableId: number): number => FREE_TABLE_BASE - 1 + tableId;
/** Its name on every screen: the number in hex, as on the M8 (80-FF, owner 2026-12-31). */
export const freeTableLabel = (tableId: number): string => freeTableNumber(tableId).toString(16).toUpperCase();
/** Table speed in ticks per row, as on the M8 (TIC 01-FE). 1 = a row every tick. */
export const TABLE_TIC_RANGE = { min: 0, max: 255 } as const;
/** A new sound's table moves a row every tick. */
export const DEFAULT_TABLE_TIC = 1;

/**
 * When a table's first row plays: TRIG, row 0 on every note (M8 style). GRID (locked to the
 * song position, for tables saved before Stage 4.4) was removed 2026-12-08; old GRID tables
 * load as TRIG (see migrateTableStart).
 */
export type TableStart = 'trig';
export const TABLE_STARTS: readonly TableStart[] = ['trig'];

/**
 * Loading: tables saved as GRID, or before Stage 4.4 with no start, become TRIG (owner decision
 * 2026-12-08). Anything else is not a table start.
 */
export function migrateTableStart(start: unknown): TableStart {
  if (start === undefined || start === 'grid' || start === 'trig') return 'trig';
  throw new Error('Table start must be TRIG.');
}

/**
 * An instrument's own table (Stage 4.4a). Rows beyond steps.length are empty.
 * length (LEN, Stage 4.4c) is how many rows play before the table wraps; rows past it
 * keep their data but stay silent, so lengthening again brings them back. A table saved
 * before LEN existed has no length and plays all of its rows.
 */
export interface InstrumentTable {
  start: TableStart;
  steps: TableStep[];
  length?: number;
}

/** Rows that play before the table wraps. */
export function instrumentTableLength(table: Pick<InstrumentTable, 'steps' | 'length'>): number {
  return table.length ?? (table.steps.length > 0 ? table.steps.length : DEFAULT_TABLE_LENGTH);
}

export function validateTableLength(length: unknown): asserts length is number {
  if (!Number.isInteger(length) || (length as number) < 1 || (length as number) > MAX_TABLE_ROWS) {
    throw new Error(`Table length must be 1 to ${MAX_TABLE_ROWS} rows.`);
  }
}

export type ModSlotType = 'off' | 'ahd' | 'lfo';

export interface ModSlot {
  type: ModSlotType;
  destination: ModDestination;
  /** -100 to +100 percent. */
  amount: number;
  attackTicks: number;
  holdTicks: number;
  decayTicks: number;
  /** Envelope sustain level, 0-100 percent (Stage 4.4e-5). 0 = the old AHD that decays to nothing. */
  sustain: number;
  /** Envelope release in ticks after the note is let go or gets OFF (Stage 4.4e-5). */
  releaseTicks: number;
  lfoShape: LfoShape;
  lfoTrigger: LfoTrigger;
  /** One LFO cycle in ticks. */
  lfoPeriodTicks: number;
}

export function createModSlot(): ModSlot {
  return {
    type: 'off', destination: 'volume', amount: 0, attackTicks: 0, holdTicks: 0, decayTicks: 12,
    sustain: 0, releaseTicks: 0,
    lfoShape: 'tri', lfoTrigger: 'retrig', lfoPeriodTicks: 24,
  };
}

export function validateModSlot(raw: unknown): ModSlot {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid modulation slot.');
  const slot = raw as Partial<ModSlot>;
  if (slot.type !== 'off' && slot.type !== 'ahd' && slot.type !== 'lfo') throw new Error('Invalid modulation type.');
  if (!MOD_DESTINATIONS.includes(slot.destination as ModDestination)) throw new Error('Invalid modulation destination.');
  const amount = slot.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || Math.abs(amount) > 100) {
    throw new Error('Modulation amount must be between -100 and 100.');
  }
  const ticks = [slot.attackTicks, slot.holdTicks, slot.decayTicks];
  if (!ticks.every((value) => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_MOD_TICKS)) {
    throw new Error(`Modulation times must be whole ticks from 0 to ${MAX_MOD_TICKS}.`);
  }
  // Slots saved before 4.3b have no LFO fields, and before 4.4e-5 no SU/RE; they take the defaults.
  const defaults = createModSlot();
  const sustain = slot.sustain ?? defaults.sustain;
  if (typeof sustain !== 'number' || !Number.isFinite(sustain) || sustain < 0 || sustain > 100) {
    throw new Error('Envelope sustain must be 0 to 100.');
  }
  const releaseTicks = slot.releaseTicks ?? defaults.releaseTicks;
  if (!Number.isInteger(releaseTicks) || releaseTicks < 0 || releaseTicks > MAX_MOD_TICKS) {
    throw new Error(`Envelope release must be whole ticks from 0 to ${MAX_MOD_TICKS}.`);
  }
  const lfoShape = slot.lfoShape ?? defaults.lfoShape;
  if (!LFO_SHAPES.includes(lfoShape)) throw new Error('Invalid LFO shape.');
  const lfoTrigger = slot.lfoTrigger ?? defaults.lfoTrigger;
  if (!LFO_TRIGGERS.includes(lfoTrigger)) throw new Error('Invalid LFO trigger.');
  const lfoPeriodTicks = slot.lfoPeriodTicks ?? defaults.lfoPeriodTicks;
  if (!Number.isInteger(lfoPeriodTicks) || lfoPeriodTicks < MIN_LFO_PERIOD_TICKS || lfoPeriodTicks > MAX_MOD_TICKS) {
    throw new Error(`LFO rate must be whole ticks from ${MIN_LFO_PERIOD_TICKS} to ${MAX_MOD_TICKS}.`);
  }
  return {
    type: slot.type, destination: slot.destination as ModDestination, amount,
    attackTicks: slot.attackTicks as number, holdTicks: slot.holdTicks as number, decayTicks: slot.decayTicks as number,
    sustain, releaseTicks, lfoShape, lfoTrigger, lfoPeriodTicks,
  };
}

/** Seconds per tick at a tempo: a 16th-note step split into TICKS_PER_STEP. */
export function tickSeconds(bpm: number): number {
  if (!Number.isFinite(bpm) || bpm <= 0) throw new Error('Invalid tempo.');
  return 60 / bpm / 4 / TICKS_PER_STEP;
}

/**
 * A mod command for one slot (Stage 4.4e-5): EA1-4 for envelope slots, LA1-4 for LFO slots.
 * `amount` is in percent and adds to the slot's own amount; a command on a slot of the other
 * type does nothing.
 */
export interface ModAmountCommand {
  slot: number;
  kind: 'env' | 'lfo';
  amount: number;
}

/**
 * Converts an instrument's modulation slots to seconds at the current tempo.
 * seed differs per slot so each LFO's RANDOM steps differ; the default is per note.
 * Phrase EA/LA commands add to the slot amounts (Stage 4.4e-5). Slots at 0% stay in the list
 * (with their slot number) so a table EA/LA row can still raise them during the note.
 */
export function resolveModulators(
  instrument: Pick<Instrument, 'modSlots'>,
  bpm: number,
  seed: number = Math.floor(Math.random() * 0x7fffffff),
  commands: readonly ModAmountCommand[] = [],
): AnyResolvedModulator[] {
  const active = instrument.modSlots
    .map((slot, index) => ({ slot, index }))
    .filter(({ slot }) => slot.type !== 'off');
  if (active.length === 0) return [];
  const tick = tickSeconds(bpm);
  return active.map(({ slot, index }, order): AnyResolvedModulator => {
    const kind = slot.type === 'lfo' ? 'lfo' : 'env';
    const offset = commands
      .filter((command) => command.slot === index && command.kind === kind)
      .reduce((total, command) => total + command.amount, 0);
    const amount = Math.max(-100, Math.min(100, slot.amount + offset)) / 100;
    return slot.type === 'lfo'
      ? {
        kind: 'lfo',
        slot: index,
        destination: slot.destination,
        amount,
        shape: slot.lfoShape,
        trigger: slot.lfoTrigger,
        period: slot.lfoPeriodTicks * tick,
        seed: seed + order,
      }
      : {
        slot: index,
        destination: slot.destination,
        amount,
        attack: slot.attackTicks * tick,
        hold: slot.holdTicks * tick,
        decay: slot.decayTicks * tick,
        sustain: (slot.sustain ?? 0) / 100,
        release: (slot.releaseTicks ?? 0) * tick,
      };
  });
}

export interface Instrument {
  id: number;
  name: string;
  /** 0-1 linear volume. */
  volume: number;
  adsr: AHDSRParams;
  /** Cents, -100 to +100. */
  fineTune: number;
  /** -1 (left) to +1 (right). */
  pan: number;
  /** Instrument low-pass cutoff in Hz (Stage 4.2). */
  lowpassHz: number;
  /** Instrument high-pass cutoff in Hz (Stage 4.2). */
  highpassHz: number;
  /** Low-pass resonance 0-1 (Stage 4.3). */
  resonance: number;
  /** Four modulation slots (Stage 4.3). */
  modSlots: ModSlot[];
  /** Ticks per table row (Stage 4.4a); the table itself plays from 4.4b. */
  tableTic: number;
  /** The instrument's own table, created when first edited (Stage 4.4a). */
  table: InstrumentTable | null;
  /** DEL send to the shared delay, 0-255 (M8 instrument DEL send; Stage 5 T3). 0 = no echo. */
  delaySend: number;
}

export function isValidInstrumentId(id: unknown): id is number {
  return typeof id === 'number' && Number.isInteger(id) && id >= 0 && id < INSTRUMENT_COUNT;
}

/** Display label: 0 -> "iA1", 16 -> "iB1", 127 -> "iH16". */
export function instrumentLabel(id: number): string {
  if (!isValidInstrumentId(id)) throw new Error('Invalid instrument ID.');
  return `i${INSTRUMENT_BANKS[Math.floor(id / INSTRUMENTS_PER_BANK)]}${(id % INSTRUMENTS_PER_BANK) + 1}`;
}

export function createInstrument(id: number, from: Partial<Omit<Instrument, 'id'>> = {}): Instrument {
  if (!isValidInstrumentId(id)) throw new Error('Invalid instrument ID.');
  return {
    id,
    name: typeof from.name === 'string' ? from.name : `EMPTY ${instrumentLabel(id)}`,
    volume: from.volume ?? 1,
    adsr: from.adsr ? normalizeAHDSR(from.adsr) : createDefaultAHDSRParams(),
    fineTune: from.fineTune ?? 0,
    pan: from.pan ?? 0,
    lowpassHz: from.lowpassHz ?? LOWPASS_RANGE_HZ.max,
    highpassHz: from.highpassHz ?? HIGHPASS_RANGE_HZ.min,
    resonance: from.resonance ?? 0,
    modSlots: from.modSlots ? from.modSlots.map(validateModSlot) : Array.from({ length: MOD_SLOT_COUNT }, createModSlot),
    tableTic: from.tableTic ?? DEFAULT_TABLE_TIC,
    table: from.table ? validateInstrumentTable(from.table) : null,
    delaySend: from.delaySend ?? 0,
  };
}

export function validateDelaySend(send: unknown): asserts send is number {
  if (typeof send !== 'number' || !Number.isInteger(send) || send < 0 || send > 255) {
    throw new Error('DEL send must be a whole number from 0 to 255.');
  }
}

export function validateTableTic(tic: unknown): asserts tic is number {
  if (typeof tic !== 'number' || !Number.isInteger(tic) || tic < TABLE_TIC_RANGE.min || tic > TABLE_TIC_RANGE.max) {
    throw new Error(`Table tick rate must be a whole number from ${TABLE_TIC_RANGE.min} to ${TABLE_TIC_RANGE.max}.`);
  }
}

export function validateTableStart(start: unknown): asserts start is TableStart {
  if (!TABLE_STARTS.includes(start as TableStart)) throw new Error('Table start must be TRIG.');
}

/** Checks an instrument table's shape. Row contents are checked when a row is edited. */
export function validateInstrumentTable(raw: unknown): InstrumentTable {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid instrument table.');
  const table = raw as Partial<InstrumentTable> & { start?: unknown };
  const start = migrateTableStart(table.start);
  const steps = table.steps;
  if (
    !Array.isArray(steps) ||
    steps.length > MAX_TABLE_ROWS ||
    steps.some((step) => !step || typeof step !== 'object' || Array.isArray(step))
  ) {
    throw new Error(`An instrument table has at most ${MAX_TABLE_ROWS} rows.`);
  }
  if (table.length !== undefined) validateTableLength(table.length);
  return {
    start,
    // Old FX names (Stage 4.4e-6a) take their new names.
    steps: steps.map((step) => renameFxCells({ ...step })),
    ...(table.length === undefined ? {} : { length: table.length }),
  };
}

export function validateInstrumentVolume(volume: unknown): asserts volume is number {
  if (typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0 || volume > 1) {
    throw new Error('Instrument volume must be between 0 and 1.');
  }
}

export function validateFineTune(cents: unknown): asserts cents is number {
  if (typeof cents !== 'number' || !Number.isFinite(cents) || Math.abs(cents) > FINE_TUNE_LIMIT_CENTS) {
    throw new Error(`Fine tune must be between -${FINE_TUNE_LIMIT_CENTS} and ${FINE_TUNE_LIMIT_CENTS} cents.`);
  }
}

export function validateLowpass(hz: unknown): asserts hz is number {
  if (typeof hz !== 'number' || !Number.isFinite(hz) || hz < LOWPASS_RANGE_HZ.min || hz > LOWPASS_RANGE_HZ.max) {
    throw new Error(`Low-pass cutoff must be ${LOWPASS_RANGE_HZ.min}-${LOWPASS_RANGE_HZ.max} Hz.`);
  }
}

export function validateHighpass(hz: unknown): asserts hz is number {
  if (typeof hz !== 'number' || !Number.isFinite(hz) || hz < HIGHPASS_RANGE_HZ.min || hz > HIGHPASS_RANGE_HZ.max) {
    throw new Error(`High-pass cutoff must be ${HIGHPASS_RANGE_HZ.min}-${HIGHPASS_RANGE_HZ.max} Hz.`);
  }
}

export function validateResonance(resonance: unknown): asserts resonance is number {
  if (typeof resonance !== 'number' || !Number.isFinite(resonance) || resonance < 0 || resonance > 1) {
    throw new Error('Resonance must be between 0 and 1.');
  }
}

export function validatePan(pan: unknown): asserts pan is number {
  if (typeof pan !== 'number' || !Number.isFinite(pan) || pan < -1 || pan > 1) {
    throw new Error('Pan must be between -1 and 1.');
  }
}

/** Validates a stored instrument. Missing optional fields get defaults; invalid values throw. */
export function sanitizeInstrument(raw: unknown, id: number): Instrument {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`Invalid instrument ${id}.`);
  const value = raw as Partial<Instrument>;
  if (value.id !== id) throw new Error(`Instrument ${id} has the wrong ID.`);
  if (typeof value.name !== 'string') throw new Error(`Invalid name for instrument ${id}.`);
  const volume = value.volume ?? 1;
  const fineTune = value.fineTune ?? 0;
  const pan = value.pan ?? 0;
  const lowpassHz = value.lowpassHz ?? LOWPASS_RANGE_HZ.max;
  const highpassHz = value.highpassHz ?? HIGHPASS_RANGE_HZ.min;
  validateInstrumentVolume(volume);
  validateFineTune(fineTune);
  validatePan(pan);
  validateLowpass(lowpassHz);
  validateHighpass(highpassHz);
  const resonance = value.resonance ?? 0;
  validateResonance(resonance);
  const rawSlots = value.modSlots ?? Array.from({ length: MOD_SLOT_COUNT }, createModSlot);
  if (!Array.isArray(rawSlots) || rawSlots.length !== MOD_SLOT_COUNT) throw new Error(`Invalid modulation slots for instrument ${id}.`);
  // Instruments saved before 4.4a have no table and the default tick rate.
  const tableTic = value.tableTic ?? DEFAULT_TABLE_TIC;
  validateTableTic(tableTic);
  const table = value.table == null ? null : validateInstrumentTable(value.table);
  // Instruments saved before T3 have no DEL send: 00, so old projects sound the same.
  const delaySend = value.delaySend ?? 0;
  validateDelaySend(delaySend);
  return {
    id, name: value.name, volume, adsr: normalizeAHDSR(value.adsr ?? createDefaultAHDSRParams()), fineTune, pan,
    lowpassHz, highpassHz, resonance, modSlots: rawSlots.map(validateModSlot), tableTic, table, delaySend,
  };
}

/** Playback-rate factor for a fine tune in cents. */
export function fineTuneRate(cents: number): number {
  return 2 ** (cents / 1200);
}
