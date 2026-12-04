/**
 * SP-M8x instrument pool (Stage 4.1a).
 *
 * An instrument owns the sound: name, volume, envelope, fine tune and pan.
 * Pads own how the sound is played (target track, polyphony, choke group, SLI view)
 * and point at one instrument. By default pad N plays instrument N (A1 -> iA1).
 * Instruments are numbered 0-127 internally and labelled iA1-iH16 for display.
 */

import { createDefaultAHDSRParams, normalizeAHDSR, type AHDSRParams } from '../audio/ahdsr';

export const INSTRUMENT_COUNT = 128;
export const INSTRUMENTS_PER_BANK = 16;
export const INSTRUMENT_BANKS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const;
/** Fine tune range in cents (one semitone each way). */
export const FINE_TUNE_LIMIT_CENTS = 100;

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
  validateInstrumentVolume(volume);
  validateFineTune(fineTune);
  validatePan(pan);
  return { id, name: value.name, volume, adsr: normalizeAHDSR(value.adsr ?? createDefaultAHDSRParams()), fineTune, pan };
}

/** Playback-rate factor for a fine tune in cents. */
export function fineTuneRate(cents: number): number {
  return 2 ** (cents / 1200);
}
