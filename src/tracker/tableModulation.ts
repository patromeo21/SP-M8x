/**
 * SP-M8x Hybrid Music Production Suite
 * tableModulation.ts — Turns table rows into per-voice changes (Stage 4.4b).
 *
 * Shared by the phrase player and live pads so both read tables the same way.
 */

import type { PunchInCommand, VoiceModulation } from '../audio/audioEngine';
import { MAX_LFO_WINDOW_SECONDS, type ModRowCommand } from '../audio/modulation';
import type { VoiceFxCommand } from '../fx/VoiceFxPool';
import { instrumentTableLength, type Instrument } from '../project/instruments';
import { renameFxCell } from '../project/fxRenames';
import { applyRandom } from './variation';
import type { PunchInSlotFxCode, TableStep } from '../project/projectController';

export const SUBTICKS_PER_STEP = 8;
/** Most row changes scheduled for one note; keeps a held note on a short table cheap. */
export const MAX_TABLE_CHANGES_PER_NOTE = 1024;

/** Stored FX1/FX2 throw codes (Stage 4.4e-6a names) to the voice FX pool's own opcodes. */
const VOICE_CODES: Readonly<Record<string, VoiceFxCommand['code']>> = { ECH: 'DL', BND: 'PS', OFF: 'OFF' };
const PUNCH_IN_CODES = new Set<string>(['PM', 'LOF', 'BC', 'OFF']);

export function clampSubTickOffset(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  return Math.max(-8, Math.min(8, Math.round(raw)));
}

/** BND (was PS) slides run -24..24 semitones; every other throw 0..127 (Stage 4.4e-3 fixes negative slides). */
const clampFxValue = (raw: unknown, code?: string): number | undefined => {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  const [min, max] = code === 'PS' || code === 'BND' ? [-24, 24] : [0, 127];
  return Math.max(min, Math.min(max, Math.round(raw)));
};

/**
 * Sound commands (Stage 4.4e-4) add to the sound's own value. Several in one row or step add up
 * (the Stack rule), and a phrase value and a table value add too.
 */
export interface SoundOffsets {
  semitones?: number;
  cents?: number;
  /** Volume change as a fraction of full scale (VOL 127 = +1). */
  volume?: number;
  /** Pan change, -1 (left) to +1 (right). */
  pan?: number;
  /** Cutoff changes in octaves (LPF/HPF 127 = +4 octaves). */
  lowpassOctaves?: number;
  highpassOctaves?: number;
  /** Resonance change, -1 to +1. */
  resonance?: number;
}

const SOUND_LIMITS: Record<string, number> = { VOL: 127, PIT: 48, FIN: 100, PAN: 64, LPF: 127, HPF: 127, RES: 127 };
const SOUND_FIELD: Record<string, [keyof SoundOffsets, number]> = {
  PIT: ['semitones', 1], FIN: ['cents', 1], VOL: ['volume', 1 / 127], PAN: ['pan', 1 / 64],
  LPF: ['lowpassOctaves', 4 / 127], HPF: ['highpassOctaves', 4 / 127], RES: ['resonance', 1 / 127],
};

/**
 * Adds up the sound commands among (code, value) pairs (Stage 4.4e-4). Only the fields that
 * appear are set, so a later row changes only what it names. Undefined when there are none.
 */
export function soundOffsets(cells: readonly (readonly [unknown, unknown])[]): SoundOffsets | undefined {
  const total: SoundOffsets = {};
  let found = false;
  for (const [rawCode, rawValue] of cells) {
    // An old FL cell plays as LPF (Stage 4.4e-6a).
    const { code, value: raw } = renameFxCell(rawCode, rawValue);
    if (typeof code !== 'string' || !(code in SOUND_LIMITS)) continue;
    const limit = SOUND_LIMITS[code];
    const value = typeof raw === 'number' && Number.isFinite(raw) ? Math.max(-limit, Math.min(limit, Math.round(raw))) : 0;
    const [field, scale] = SOUND_FIELD[code];
    total[field] = (total[field] ?? 0) + value * scale;
    found = true;
  }
  return found ? total : undefined;
}

/**
 * Mod commands (Stage 4.4e-5): EA1-4 / LA1-4 add -100..100 % to an envelope / LFO slot's amount;
 * ET1-4 / LT1-4 restart that envelope / LFO XX ticks after the row (table only).
 */
const MOD_CODE = /^(EA|LA|ET|LT)([1-4])$/;

export function isModCommandCode(code: unknown): boolean {
  return typeof code === 'string' && MOD_CODE.test(code);
}

/** The mod commands among (code, value) pairs; several for one slot in a row add up. */
export function modCommands(cells: readonly (readonly [unknown, unknown])[], tickSeconds: number): ModRowCommand[] {
  const commands: ModRowCommand[] = [];
  for (const [code, raw] of cells) {
    if (typeof code !== 'string') continue;
    const match = MOD_CODE.exec(code);
    if (!match) continue;
    const slot = Number(match[2]) - 1;
    const kind = match[1][0] === 'E' ? 'env' : 'lfo';
    const value = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : 0;
    if (match[1][1] === 'A') commands.push({ slot, kind, amount: Math.max(-100, Math.min(100, value)) });
    else commands.push({ slot, kind, restartAfter: Math.max(0, Math.min(255, value)) * tickSeconds });
  }
  return commands;
}

/** A note command in an FX cell (Stage 4.4e-3): NOFF / KIL / DEL / RET with value 0-255. */
export interface NoteCommand {
  code: 'NOFF' | 'KIL' | 'DEL' | 'RET';
  value: number;
}

export function toNoteCommand(rawCode: unknown, rawValue: unknown): NoteCommand | undefined {
  if (rawCode !== 'NOFF' && rawCode !== 'KIL' && rawCode !== 'DEL' && rawCode !== 'RET') return undefined;
  const value = typeof rawValue === 'number' && Number.isFinite(rawValue) ? Math.max(0, Math.min(255, Math.round(rawValue))) : 0;
  return { code: rawCode, value };
}

/** ECH / BND (old DL / PS still read) to the voice FX pool's opcode; FL is LPF now, not a throw. */
function normalizeVoiceFxCode(raw: unknown): VoiceFxCommand['code'] | undefined {
  if (typeof raw !== 'string' || raw === '' || raw === '00') return undefined;
  const renamed = renameFxCell(raw, undefined).code;
  return typeof renamed === 'string' ? VOICE_CODES[renamed] : undefined;
}

function normalizePunchInFxCode(raw: unknown): PunchInSlotFxCode | undefined {
  if (typeof raw !== 'string' || raw === '' || raw === '00') return undefined;
  const renamed = renameFxCell(raw, undefined).code;
  return typeof renamed === 'string' && PUNCH_IN_CODES.has(renamed) ? (renamed as PunchInSlotFxCode) : undefined;
}

export function toVoiceFxCommand(rawCode: unknown, rawValue: unknown): VoiceFxCommand | undefined {
  const code = normalizeVoiceFxCode(rawCode);
  if (!code) return undefined;
  const value = clampFxValue(rawValue, code);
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
  rawRow: TableStep | undefined,
  rowSeconds: number,
  tickSeconds: number,
  random?: () => number,
): VoiceModulation | null {
  if (!rawRow) return null;
  // RND (Stage 4.4e-6c) wobbles the cell to its left on each visit; without a roll source it does nothing.
  const row = random ? applyRandom(rawRow, random) : rawRow;
  const fx = toVoiceFxCommand(row.fx, row.fxValue);
  const fx2 = toVoiceFxCommand(row.fx2, row.fx2Value);
  const punchIn = toPunchInCommand(row.fx3, row.fx3Value);
  // OFF and KIL in a table row end the note XX ticks after that row (Stage 4.4e-3).
  const noteCommands = [toNoteCommand(row.fx, row.fxValue), toNoteCommand(row.fx2, row.fx2Value), toNoteCommand(row.fx3, row.fx3Value)];
  const noteOff = noteCommands.find((command) => command?.code === 'NOFF');
  const kill = noteCommands.find((command) => command?.code === 'KIL');
  const sound = soundOffsets([[row.fx, row.fxValue], [row.fx2, row.fx2Value], [row.fx3, row.fx3Value]]);
  const retrigger = noteCommands.find((command) => command?.code === 'RET');
  const mod = modCommands([[row.fx, row.fxValue], [row.fx2, row.fx2Value], [row.fx3, row.fx3Value]], tickSeconds);
  const semitoneOffset = typeof row.pitch === 'number' && Number.isFinite(row.pitch) ? row.pitch : undefined;
  const volume =
    typeof row.volume === 'number' && Number.isFinite(row.volume)
      ? Math.max(0, Math.min(1, row.volume / 127))
      : undefined;
  if (fx === undefined && fx2 === undefined && punchIn === undefined && semitoneOffset === undefined && volume === undefined && !noteOff && !kill && !sound && !retrigger && mod.length === 0) {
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
    ...(noteOff ? { noteOffAfter: noteOff.value * tickSeconds } : {}),
    ...(kill ? { killAfter: kill.value * tickSeconds } : {}),
    ...(sound ? { sound } : {}),
    ...(retrigger ? { retrigger: { every: (retrigger.value & 15) * tickSeconds, ramp: retrigger.value >> 4, within: 0 } } : {}),
    ...(mod.length > 0 ? { mod } : {}),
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
  random?: () => number,
): VoiceModulation[] | undefined {
  const table = instrument.table;
  if (!table || table.steps.length === 0) return undefined;
  if (!(tickSeconds > 0) || !(windowSeconds > 0)) return undefined;
  const length = instrumentTableLength(table);
  const tic = Math.max(1, Math.floor(instrument.tableTic));
  const locked = table.start === 'grid' && gridStartTick !== undefined && Number.isFinite(gridStartTick);
  const changes: VoiceModulation[] = [];
  if (!locked) {
    const trig = buildTrigTableChanges(table.steps, length, tic, tickSeconds, windowSeconds, undefined, random);
    return trig.length > 0 ? trig : undefined;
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
    const change = tableRowToModulation(table.steps[rowIndex % length], rowSeconds, tickSeconds, random);
    if (change) {
      changes.push(change);
      if (changes.length >= MAX_TABLE_CHANGES_PER_NOTE) break;
    }
  }
  return changes.length > 0 ? changes : undefined;
}


type ColumnKey = 'nv' | 'fx1' | 'fx2' | 'fx3';

/** A playhead arriving on a row: column 0 = pitch/volume, 1-3 = FX1-FX3 (Stage 4.4d-3b). */
export interface TableVisit {
  column: number;
  row: number;
  tick: number;
}

/** Where each column's playhead goes for one note, without building any sound changes. */
export function buildTrigTableTimeline(
  steps: readonly TableStep[],
  length: number,
  tic: number,
  tickSeconds: number,
  windowSeconds: number,
): TableVisit[] {
  const visits: TableVisit[] = [];
  if (length > 0 && tickSeconds > 0 && windowSeconds > 0) {
    buildTrigTableChanges(steps, length, tic, tickSeconds, windowSeconds, (visit) => {
      if (visits.length < MAX_TABLE_CHANGES_PER_NOTE * 4) visits.push(visit);
    });
  }
  return visits;
}
const COLUMNS: readonly ColumnKey[] = ['nv', 'fx1', 'fx2', 'fx3'];

/** The part of a row that one column's playhead plays. */
function columnPart(step: TableStep | undefined, column: ColumnKey): TableStep | undefined {
  if (!step) return undefined;
  const base = { pitch: null, volume: null, subTickOffset: step.subTickOffset };
  switch (column) {
    case 'nv': return { ...base, pitch: step.pitch, volume: step.volume };
    case 'fx1': return step.fx1Flow ? undefined : { ...base, fx: step.fx, fxValue: step.fxValue };
    case 'fx2': return step.fx2Flow ? undefined : { ...base, fx2: step.fx2, fx2Value: step.fx2Value };
    case 'fx3': return step.fx3Flow ? undefined : { ...base, fx3: step.fx3, fx3Value: step.fx3Value };
  }
}

const clampTic = (raw: number): number => Math.max(1, Math.min(254, Math.floor(raw)));

/**
 * TRIG tables (Stage 4.4d-3): four playheads start at row 0 on the note - one for pitch and
 * volume (it also reads the FLOW column) and one per FX column. The FLOW column's TIC sets every
 * column's rate and its THO sends every column to a row. An FX column's own TIC sets only its
 * rate, and its HOP sends only it to a row, `count` times per note (0 = always). THO beats HOP
 * on the same row. Rows wrap at the table length.
 */
export function buildTrigTableChanges(
  steps: readonly TableStep[],
  length: number,
  tic: number,
  tickSeconds: number,
  windowSeconds: number,
  onVisit?: (visit: TableVisit) => void,
  random?: () => number,
): VoiceModulation[] {
  const wrap = (row: number) => ((row % length) + length) % length;
  const heads = COLUMNS.map(() => ({ row: 0, tick: 0, rate: clampTic(tic) }));
  const hopsLeft = COLUMNS.map(() => new Map<number, number>());
  const changes: VoiceModulation[] = [];
  const maxTicks = windowSeconds / tickSeconds;
  for (let guard = 0; guard < MAX_TABLE_CHANGES_PER_NOTE * 16; guard++) {
    const now = Math.min(...heads.map((head) => head.tick));
    if (now >= maxTicks) break;
    let jumpAll: number | null = null;
    COLUMNS.forEach((column, index) => {
      const head = heads[index];
      if (head.tick !== now) return;
      onVisit?.({ column: index, row: head.row, tick: now });
      const step = steps[head.row];
      // RND rolls on the whole row, so an RND in FX2 still reaches FX1's playhead (Stage 4.4e-6c).
      const rolls = random && ((column === 'fx1' && step?.fx2 === 'RND') || (column === 'fx2' && step?.fx3 === 'RND'));
      const part = columnPart(rolls && step && random ? applyRandom(step, random) : step, column);
      const change = tableRowToModulation(part, now * tickSeconds, tickSeconds);
      // Table RET re-hits within this row; DEL holds this column on the row for XX more ticks.
      if (change?.retrigger) change.retrigger.within = head.rate * tickSeconds;
      if (change && changes.length < MAX_TABLE_CHANGES_PER_NOTE) changes.push(change);
      const hold = [toNoteCommand(part?.fx, part?.fxValue), toNoteCommand(part?.fx2, part?.fx2Value), toNoteCommand(part?.fx3, part?.fx3Value)]
        .find((command) => command?.code === 'DEL')?.value ?? 0;
      let next = head.row + 1;
      if (column === 'nv') {
        if (step?.flow?.code === 'TIC') {
          const rate = clampTic(step.flow.value);
          for (const other of heads) other.rate = rate;
        } else if (step?.flow?.code === 'THO') {
          jumpAll = Math.floor(step.flow.value) - 1;
        }
      } else {
        const flow = column === 'fx1' ? step?.fx1Flow : column === 'fx2' ? step?.fx2Flow : step?.fx3Flow;
        if (flow?.code === 'TIC') head.rate = clampTic(flow.value);
        else if (flow?.code === 'HOP') {
          const count = flow.count ?? 0;
          const left = hopsLeft[index].get(head.row) ?? count;
          if (count === 0 || left > 0) {
            next = Math.floor(flow.value) - 1;
            if (count > 0) hopsLeft[index].set(head.row, left - 1);
          }
        }
      }
      head.row = wrap(next);
      head.tick = now + head.rate + hold;
    });
    if (jumpAll !== null) {
      const target = wrap(jumpAll);
      for (const head of heads) {
        head.row = target;
        head.tick = now + head.rate;
      }
    }
    if (changes.length >= MAX_TABLE_CHANGES_PER_NOTE) break;
  }
  return changes;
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

/**
 * PSL in row 1 of a sound's table (Stage 4.7): the pad glides by that many ticks on every bend
 * or LEGATO note, the M8 table trick. Undefined when row 1 has no PSL.
 */
export function tablePslTicks(table: { steps: TableStep[] } | null | undefined): number | undefined {
  const first = table?.steps[0];
  if (!first) return undefined;
  const pairs: [unknown, unknown][] = [[first.fx, first.fxValue], [first.fx2, first.fx2Value], [first.fx3, first.fx3Value]];
  const found = pairs.find(([code]) => code === 'PSL');
  if (!found) return undefined;
  return typeof found[1] === 'number' && Number.isFinite(found[1]) ? Math.max(0, found[1]) : 0;
}
