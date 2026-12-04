/**
 * SP-M8x instrument pool (Stage 4.1a).
 *
 * An instrument owns the sound: name, volume, envelope, fine tune and pan.
 * Pads own how the sound is played (target track, polyphony, choke group, SLI view)
 * and point at one instrument. By default pad N plays instrument N (A1 -> iA1).
 * Instruments are numbered 0-127 internally and labelled iA1-iH16 for display.
 */

import { createDefaultAHDSRParams, normalizeAHDSR, type AHDSRParams } from '../audio/ahdsr';
import {
  LFO_SHAPES, LFO_TRIGGERS, MOD_DESTINATIONS,
  type AnyResolvedModulator, type LfoShape, type LfoTrigger, type ModDestination,
} from '../audio/modulation';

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
/** Sequencer resolution: 8 ticks per 16th-note step. */
export const TICKS_PER_STEP = 8;

export type ModSlotType = 'off' | 'ahd' | 'lfo';

export interface ModSlot {
  type: ModSlotType;
  destination: ModDestination;
  /** -100 to +100 percent. */
  amount: number;
  attackTicks: number;
  holdTicks: number;
  decayTicks: number;
  lfoShape: LfoShape;
  lfoTrigger: LfoTrigger;
  /** One LFO cycle in ticks. */
  lfoPeriodTicks: number;
}

export function createModSlot(): ModSlot {
  return {
    type: 'off', destination: 'volume', amount: 0, attackTicks: 0, holdTicks: 0, decayTicks: 16,
    lfoShape: 'tri', lfoTrigger: 'retrig', lfoPeriodTicks: 32,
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
  // Slots saved before 4.3b have no LFO fields; they take the defaults.
  const defaults = createModSlot();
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
    lfoShape, lfoTrigger, lfoPeriodTicks,
  };
}

/** Seconds per tick at a tempo: a 16th-note step split into TICKS_PER_STEP. */
export function tickSeconds(bpm: number): number {
  if (!Number.isFinite(bpm) || bpm <= 0) throw new Error('Invalid tempo.');
  return 60 / bpm / 4 / TICKS_PER_STEP;
}

/**
 * Converts an instrument's active modulation slots to seconds at the current tempo.
 * seed differs per slot so each LFO's RANDOM steps differ; the default is per note.
 */
export function resolveModulators(
  instrument: Pick<Instrument, 'modSlots'>,
  bpm: number,
  seed: number = Math.floor(Math.random() * 0x7fffffff),
): AnyResolvedModulator[] {
  const active = instrument.modSlots.filter((slot) => slot.type !== 'off' && slot.amount !== 0);
  if (active.length === 0) return [];
  const tick = tickSeconds(bpm);
  return active.map((slot, index): AnyResolvedModulator => (slot.type === 'lfo'
    ? {
      kind: 'lfo',
      destination: slot.destination,
      amount: slot.amount / 100,
      shape: slot.lfoShape,
      trigger: slot.lfoTrigger,
      period: slot.lfoPeriodTicks * tick,
      seed: seed + index,
    }
    : {
      destination: slot.destination,
      amount: slot.amount / 100,
      attack: slot.attackTicks * tick,
      hold: slot.holdTicks * tick,
      decay: slot.decayTicks * tick,
    }));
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
  return {
    id, name: value.name, volume, adsr: normalizeAHDSR(value.adsr ?? createDefaultAHDSRParams()), fineTune, pan,
    lowpassHz, highpassHz, resonance, modSlots: rawSlots.map(validateModSlot),
  };
}

/** Playback-rate factor for a fine tune in cents. */
export function fineTuneRate(cents: number): number {
  return 2 ** (cents / 1200);
}
