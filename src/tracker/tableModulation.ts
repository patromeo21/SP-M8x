/**
 * SP-M8x Hybrid Music Production Suite
 * tableModulation.ts — Turns table rows into per-voice changes (Stage 4.4b).
 *
 * Shared by the phrase player and live pads so both read tables the same way.
 */

import type { PunchInCommand, VoiceModulation } from '../audio/audioEngine';
import { MAX_LFO_WINDOW_SECONDS } from '../audio/modulation';
import type { VoiceFxCommand } from '../fx/VoiceFxPool';
import { instrumentTableLength, type Instrument } from '../project/instruments';
import type { PunchInSlotFxCode, TableStep, VoiceSlotFxCode } from '../project/projectController';

export const SUBTICKS_PER_STEP = 8;
/** Most row changes scheduled for one note; keeps a held note on a short table cheap. */
export const MAX_TABLE_CHANGES_PER_NOTE = 1024;

const VOICE_CODES = new Set<string>(['FL', 'DL', 'PS', 'OFF']);
const PUNCH_IN_CODES = new Set<string>(['PM', 'LF', 'BC', 'OFF']);

export function clampSubTickOffset(raw: unknown): number {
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

export function toVoiceFxCommand(rawCode: unknown, rawValue: unknown): VoiceFxCommand | undefined {
  const code = normalizeVoiceFxCode(rawCode);
  if (!code) return undefined;
  const value = clampFxValue(rawValue);
  return value === undefined ? { code } : { code, value };
}

export function toPunchInCommand(rawCode: unknown, rawValue: unknown): PunchInCommand | undefined {
  const code = normalizePunchInFxCode(rawCode);
  if (!code) return undefined;
  const value = clampFxValue(rawValue);
  return value === undefined ? { code } : { code, value };
}

/**
 * One table row as a voice change at tick time `rowSeconds` (the row's microtiming
 * is added). Returns null when the row changes nothing.
 */
export function tableRowToModulation(
  row: TableStep | undefined,
  rowSeconds: number,
  tickSeconds: number,
): VoiceModulation | null {
  if (!row) return null;
  const fx = toVoiceFxCommand(row.fx, row.fxValue);
  const fx2 = toVoiceFxCommand(row.fx2, row.fx2Value);
  const punchIn = toPunchInCommand(row.fx3, row.fx3Value);
  const semitoneOffset = typeof row.pitch === 'number' && Number.isFinite(row.pitch) ? row.pitch : undefined;
  const volume =
    typeof row.volume === 'number' && Number.isFinite(row.volume)
      ? Math.max(0, Math.min(1, row.volume / 127))
      : undefined;
  if (fx === undefined && fx2 === undefined && punchIn === undefined && semitoneOffset === undefined && volume === undefined) {
    return null;
  }
  const tickOffset = clampSubTickOffset(row.subTickOffset);
  const offset = Math.max(0, rowSeconds + (tickOffset * tickSeconds) / SUBTICKS_PER_STEP);
  return {
    offset,
    ...(semitoneOffset !== undefined ? { semitoneOffset } : {}),
    ...(volume !== undefined ? { volume } : {}),
    ...(fx !== undefined ? { fx } : {}),
    ...(fx2 !== undefined ? { fx2 } : {}),
    ...(punchIn !== undefined ? { punchIn } : {}),
  };
}

/** How long a note can need table changes: its play length, or the cap for loops and held gates. */
export function noteWindowSeconds(lengthSeconds: number, semitones: number, sustained: boolean): number {
  if (sustained) return MAX_LFO_WINDOW_SECONDS;
  const rate = 2 ** (Math.max(-48, Math.min(48, semitones)) / 12);
  return Math.min(MAX_LFO_WINDOW_SECONDS, Math.max(0, lengthSeconds) / Math.max(0.01, rate));
}

/**
 * The instrument table's changes for one note (Stage 4.4b).
 *
 * TRIG tables start at row 0 on the note. GRID tables stay locked to the song
 * position: gridStartTick is the note's tick on the grid (step x 8), and a note with
 * no song position (a live hit) starts at row 0 either way. Rows advance every
 * instrument.tableTic ticks and wrap at the end of the table. tickSeconds is the
 * length of one tick.
 */
export function buildInstrumentTableModulation(
  instrument: Pick<Instrument, 'table' | 'tableTic'>,
  tickSeconds: number,
  windowSeconds: number,
  gridStartTick?: number,
): VoiceModulation[] | undefined {
  const table = instrument.table;
  if (!table || table.steps.length === 0) return undefined;
  if (!(tickSeconds > 0) || !(windowSeconds > 0)) return undefined;
  const length = instrumentTableLength(table);
  const tic = Math.max(1, Math.floor(instrument.tableTic));
  const locked = table.start === 'grid' && gridStartTick !== undefined && Number.isFinite(gridStartTick);
  const changes: VoiceModulation[] = [];
  if (!locked) {
    // TRIG: row 0 at the note, then row by row at the current rate. TIC changes the rate
    // from its row on, and THO sends the playhead to a row number.
    let rate = tic;
    let row = 0;
    let rowTick = 0;
    for (let count = 0; count < MAX_TABLE_CHANGES_PER_NOTE * 4; count++) {
      const rowSeconds = rowTick * tickSeconds;
      if (rowSeconds >= windowSeconds) break;
      const step = table.steps[row];
      const change = tableRowToModulation(step, rowSeconds, tickSeconds);
      if (change) {
        changes.push(change);
        if (changes.length >= MAX_TABLE_CHANGES_PER_NOTE) break;
      }
      let next = row + 1;
      if (step?.flow?.code === 'TIC') rate = Math.max(1, Math.min(254, Math.floor(step.flow.value)));
      else if (step?.flow?.code === 'THO') next = Math.floor(step.flow.value) - 1;
      row = ((next % length) + length) % length;
      rowTick += rate;
    }
    return changes.length > 0 ? changes : undefined;
  }
  // GRID: locked to the song position; flow commands do not apply.
  const startTick = Math.max(0, Math.floor(gridStartTick as number));
  const firstRow = Math.floor(startTick / tic);
  for (let count = 0; count < MAX_TABLE_CHANGES_PER_NOTE * 4; count++) {
    // Row firstRow + count starts count ticks-of-rows after the note (the first may be part-way through).
    const rowIndex = firstRow + count;
    const rowTick = Math.max(0, rowIndex * tic - startTick);
    const rowSeconds = rowTick * tickSeconds;
    if (rowSeconds >= windowSeconds) break;
    const change = tableRowToModulation(table.steps[rowIndex % length], rowSeconds, tickSeconds);
    if (change) {
      changes.push(change);
      if (changes.length >= MAX_TABLE_CHANGES_PER_NOTE) break;
    }
  }
  return changes.length > 0 ? changes : undefined;
}

/** Joins two change lists; the engine orders them by time. */
export function mergeVoiceModulation(
  first: VoiceModulation[] | undefined,
  second: VoiceModulation[] | undefined,
): VoiceModulation[] | undefined {
  if (!first) return second;
  if (!second) return first;
  return [...first, ...second];
}
