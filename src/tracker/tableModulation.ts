/**
 * SP-M8x Hybrid Music Production Suite
 * tableModulation.ts — Turns table rows into per-voice changes (Stage 4.4b).
 *
 * Shared by the phrase player and live pads so both read tables the same way.
 */

import { mergeMixerFx, mergeSendFx, mixerFxCommands, sendFxCommands } from '../fx/sendDelay';
import type { PunchInCommand, VoiceModulation } from '../audio/audioEngine';
import { MAX_LFO_WINDOW_SECONDS, type ModRowCommand } from '../audio/modulation';
import type { VoiceFxCommand } from '../fx/VoiceFxPool';
import { instrumentTableLength, type Instrument } from '../project/instruments';
import { renameFxCell } from '../project/fxRenames';
import { applyRandomLeft, applyRandomReplay, applyRepeat, chancePasses, noteRepeats, rampValue, seededUnit, type LaneMemory, type LaneRamp, type LaneRepeat } from './variation';
import type { PunchInSlotFxCode, TableStep } from '../project/projectController';
import { SUB_TICKS_PER_STEP } from './timingGrid';

/** SUB units per step (shared timing grid) until step 3c's MTT column. */
export const SUBTICKS_PER_STEP = SUB_TICKS_PER_STEP;
/** Most row changes scheduled for one note; keeps a held note on a short table cheap. */
export const MAX_TABLE_CHANGES_PER_NOTE = 1024;

/** Stored FX1/FX2 throw codes (Stage 4.4e-6a names) to the voice FX pool's own opcodes. */
const VOICE_CODES: Readonly<Record<string, VoiceFxCommand['code']>> = { ECH: 'DL', BND: 'PS', OFF: 'OFF' };
const PUNCH_IN_CODES = new Set<string>(['BC', 'OFF']);

export function clampSubTickOffset(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  return Math.max(-8, Math.min(8, Math.round(raw)));
}

/** BND (was PS) slides run -24..24 semitones; every other throw 0..127 (Stage 4.4e-3 fixes negative slides). */
const clampFxValue = (raw: unknown, code?: string): number | undefined => {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  // 00-FF stretch (2026-12-13): throws (ECH, BC) are typed 00-FF; the sound side reads FF as full.
  const [min, max] = code === 'PS' || code === 'BND' ? [-24, 24] : [0, 255];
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

/** LPF / HPF cell steps per octave (step 6b, owner 2026-12-15: relative, 20 = one octave). */
export const FILTER_STEPS_PER_OCTAVE = 0x20;
const SOUND_LIMITS: Record<string, number> = { VOL: 127, PIT: 48, FIN: 100, PAN: 64, LPF: 127, HPF: 127, RES: 127 };
const SOUND_FIELD: Record<string, [keyof SoundOffsets, number]> = {
  PIT: ['semitones', 1], FIN: ['cents', 1], VOL: ['volume', 1 / 127], PAN: ['pan', 1 / 64],
  // Step 6b: filter steps are 1/32 octave, so 20 (hex) = one octave and 7F is just under 4.
  LPF: ['lowpassOctaves', 1 / FILTER_STEPS_PER_OCTAVE], HPF: ['highpassOctaves', 1 / FILTER_STEPS_PER_OCTAVE], RES: ['resonance', 1 / 127],
};

/**
 * Adds up the sound commands among (code, value) pairs (Stage 4.4e-4). Only the fields that
 * appear are set, so a later row changes only what it names. Undefined when there are none.
 */
export function soundOffsets(cells: readonly (readonly [unknown, unknown])[]): SoundOffsets | undefined {
  const total: SoundOffsets = {};
  let found = false;
  // M8 order (S2): the first lane holding a code wins; a repeat in a later lane is ignored, not added.
  const seen = new Set<string>();
  for (const [rawCode, rawValue] of cells) {
    // An old FL cell plays as LPF (Stage 4.4e-6a).
    const { code, value: raw } = renameFxCell(rawCode, rawValue);
    if (typeof code !== 'string' || !(code in SOUND_LIMITS) || seen.has(code)) continue;
    seen.add(code);
    const limit = SOUND_LIMITS[code];
    const value = typeof raw === 'number' && Number.isFinite(raw) ? Math.max(-limit, Math.min(limit, Math.round(raw))) : 0;
    const [field, scale] = SOUND_FIELD[code];
    total[field] = (total[field] ?? 0) + value * scale;
    found = true;
  }
  return found ? total : undefined;
}

/**
 * Mod commands (Stage 4.4e-5, M8 form since the M8 alignment): EA/LA add -100..100 % to the sound's
 * nth envelope / LFO slot (`slot` here counts slots of that kind, 0 = the first); ET restarts the
 * envelope at its row (any value above 00); LT restarts the LFO at its row, XX setting where in its
 * cycle it starts (80 = halfway). The player turns `slot` into the MOD slot number.
 */
const MOD_CODE = /^(EA|LA|ET|LT)([1-4])$/;

export function isModCommandCode(code: unknown): boolean {
  return typeof code === 'string' && MOD_CODE.test(code);
}

/** The mod commands among (code, value) pairs; several for one slot in a row add up. */
export function modCommands(cells: readonly (readonly [unknown, unknown])[], _tickSeconds: number): ModRowCommand[] {
  const commands: ModRowCommand[] = [];
  // M8 order (S2): the first lane holding a code wins.
  const seen = new Set<string>();
  for (const [code, raw] of cells) {
    if (typeof code !== 'string' || seen.has(code)) continue;
    const match = MOD_CODE.exec(code);
    if (!match) continue;
    seen.add(code);
    const slot = Number(match[2]) - 1;
    const kind = match[1][0] === 'E' ? 'env' : 'lfo';
    const value = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : 0;
    if (match[1][1] === 'A') commands.push({ slot, kind, amount: Math.max(-100, Math.min(100, value)) });
    else if (kind === 'lfo') commands.push({ slot, kind, restartAfter: 0, phase: Math.max(0, Math.min(255, value)) / 256 });
    else if (value > 0) commands.push({ slot, kind, restartAfter: 0 });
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

/** M8 order (S2): drop a later lane's voice FX when an earlier lane already holds the same code. */
export function firstLaneOnly(earlier: VoiceFxCommand | undefined, later: VoiceFxCommand | undefined): VoiceFxCommand | undefined {
  return later && earlier && later.code === earlier.code ? undefined : later;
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
  // RNL (M8 alignment; was RND) randomises the cell to its left on each visit; without rolls it does nothing.
  const row = random ? applyRandomLeft(rawRow, random) : rawRow;
  const fx = toVoiceFxCommand(row.fx, row.fxValue);
  // M8 order (S2): the same voice FX in FX1 and FX2 plays FX1's only.
  const fx2 = firstLaneOnly(fx, toVoiceFxCommand(row.fx2, row.fx2Value));
  const punchIn = toPunchInCommand(row.fx3, row.fx3Value);
  // OFF and KIL in a table row end the note XX ticks after that row (Stage 4.4e-3).
  const noteCommands = [toNoteCommand(row.fx, row.fxValue), toNoteCommand(row.fx2, row.fx2Value), toNoteCommand(row.fx3, row.fx3Value)];
  const noteOff = noteCommands.find((command) => command?.code === 'NOFF');
  const kill = noteCommands.find((command) => command?.code === 'KIL');
  const sound = soundOffsets([[row.fx, row.fxValue], [row.fx2, row.fx2Value], [row.fx3, row.fx3Value]]);
  const found = noteCommands.find((command) => command?.code === 'RET');
  // RET 00 does nothing (no wait and no rate).
  const retrigger = found && found.value !== 0 ? found : undefined;
  const mod = modCommands([[row.fx, row.fxValue], [row.fx2, row.fx2Value], [row.fx3, row.fx3Value]], tickSeconds);
  const sendFx = sendFxCommands([[row.fx, row.fxValue], [row.fx2, row.fx2Value], [row.fx3, row.fx3Value]]);
  const mixerFx = mixerFxCommands([[row.fx, row.fxValue], [row.fx2, row.fx2Value], [row.fx3, row.fx3Value]]);
  const semitoneOffset = typeof row.pitch === 'number' && Number.isFinite(row.pitch) ? row.pitch : undefined;
  const volume =
    typeof row.volume === 'number' && Number.isFinite(row.volume)
      ? Math.max(0, Math.min(1, row.volume / 127))
      : undefined;
  if (fx === undefined && fx2 === undefined && punchIn === undefined && semitoneOffset === undefined && volume === undefined && !noteOff && !kill && !sound && !retrigger && mod.length === 0 && !sendFx && !mixerFx) {
    return null;
  }
  const tickOffset = clampSubTickOffset(row.subTickOffset);
  // A table row's SUB moves the row by eighths of its own tick (one M8 tick = 8 micro-ticks).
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
    ...(sendFx ? { sendFx } : {}),
    ...(mixerFx ? { mixerFx } : {}),
    ...(retrigger ? { retrigger: retriggerRow(retrigger.value, tickSeconds) } : {}),
    ...(mod.length > 0 ? { mod } : {}),
  };
}

/**
 * Table RET XY: re-hit every Y ticks inside the row, X ramping the volume; Y = 0 is the M8's single
 * retrig, one re-hit X ticks into the row.
 */
function retriggerRow(value: number, tickSeconds: number): { every: number; ramp: number; within: number; count?: number } {
  const every = value & 15;
  return every === 0
    ? { every: (value >> 4) * tickSeconds, ramp: 0, within: 0, count: 1 }
    : { every: every * tickSeconds, ramp: value >> 4, within: 0 };
}

/** How long a note can need table changes: its play length, or the cap for loops and held gates. */
export function noteWindowSeconds(lengthSeconds: number, semitones: number, sustained: boolean): number {
  if (sustained) return MAX_LFO_WINDOW_SECONDS;
  const rate = 2 ** (Math.max(-48, Math.min(48, semitones)) / 12);
  return Math.min(MAX_LFO_WINDOW_SECONDS, Math.max(0, lengthSeconds) / Math.max(0.01, rate));
}

/**
 * The instrument table's changes for one note (Stage 4.4b). Tables start at row 0 on the
 * note (TRIG, M8 style; GRID was removed 2026-12-08). Rows advance every instrument.tableTic
 * ticks and wrap at the end of the table. tickSeconds is the length of one tick.
 */
export function buildInstrumentTableModulation(
  instrument: Pick<Instrument, 'table' | 'tableTic'>,
  tickSeconds: number,
  windowSeconds: number,
  random?: () => number,
  hit?: TableHit,
  onPicked?: (after: Playheads) => void,
): VoiceModulation[] | undefined {
  const table = instrument.table;
  if (!table || table.steps.length === 0) return undefined;
  if (!(tickSeconds > 0) || !(windowSeconds > 0)) return undefined;
  const length = instrumentTableLength(table);
  const trig = buildTrigTableChanges(table.steps, length, clampTic(instrument.tableTic), tickSeconds, windowSeconds, undefined, random, hit, onPicked);
  return trig.length > 0 ? trig : undefined;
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
  hit?: TableHit,
): TableVisit[] {
  const visits: TableVisit[] = [];
  if (length > 0 && tickSeconds > 0 && windowSeconds > 0) {
    buildTrigTableChanges(steps, length, tic, tickSeconds, windowSeconds, (visit) => {
      if (visits.length < MAX_TABLE_CHANGES_PER_NOTE * 4) visits.push(visit);
    }, undefined, hit);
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

const clampTic = (raw: number): number => Math.max(0, Math.min(255, Math.floor(raw)));

/**
 * The M8's TIC modes (owner 2026-12-31). 01-FB are ticks per row. In 00 and FC-FE a hit picks one row and stays on it:
 * the next one (00), or the row its octave (FC), velocity (FD) or note (FE) points at. FF runs at 200 rows a second.
 */
export const TIC_MODES = { HIT: 0, OCTAVE: 0xfc, VELOCITY: 0xfd, NOTE: 0xfe, FAST: 0xff } as const;
/** A TIC mode in words; empty for a speed in ticks. */
export function ticMode(tic: number): string {
  switch (tic) {
    case TIC_MODES.HIT: return 'NEXT ROW ON EVERY HIT';
    case TIC_MODES.OCTAVE: return 'THE OCTAVE PICKS THE ROW';
    case TIC_MODES.VELOCITY: return 'THE VELOCITY PICKS THE ROW';
    case TIC_MODES.NOTE: return 'THE NOTE PICKS THE ROW';
    case TIC_MODES.FAST: return '200 ROWS A SECOND';
    default: return '';
  }
}
const FAST_ROW_SECONDS = 1 / 200;
const isPicked = (tic: number): boolean => tic === TIC_MODES.HIT || (tic >= TIC_MODES.OCTAVE && tic <= TIC_MODES.NOTE);

/** How many ticks a row lasts; in the modes where a hit picks the row, until the next hit. */
const rowTicks = (tic: number, tickSeconds: number): number =>
  (isPicked(tic) ? Infinity : tic === TIC_MODES.FAST ? FAST_ROW_SECONDS / tickSeconds : tic);

/** What a hit tells the tables it plays, for TIC 00 and FC-FE and for a THO on its step. */
export interface TableHit {
  /** The note as a number: C-0 = 0, C-4 (the sound as sampled) = 48. */
  readonly note: number;
  /** 0-127. */
  readonly velocity: number;
  /** THO on the step: the row the table starts at. */
  readonly row?: number;
  /** TIC 00: where the hit before left the table. Missing = its first hit. */
  readonly before?: Playheads;
}
const PLAIN_HIT: TableHit = { note: 48, velocity: 127 };

const FX_KEYS = [['fx', 'fxValue'], ['fx2', 'fx2Value'], ['fx3', 'fx3Value']] as const;

/** Table CHA XX in an FX column to the right of `column` (0 = pitch/volume, 1-3 = FX1-FX3). */
function chanceToTheRight(step: TableStep | undefined, column: number): number | undefined {
  if (!step) return undefined;
  for (let lane = Math.max(0, column); lane < 3; lane++) {
    const [codeKey, valueKey] = FX_KEYS[lane];
    if (step[codeKey] !== 'CHA') continue;
    const value = step[valueKey];
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(255, Math.round(value))) : 128;
  }
  return undefined;
}

/** Table RNL in FX1: moves the row's pitch by up to +/-X semitones and its volume by up to +/-Y x 8. */
function randomisedPitchVolume(step: TableStep, random: () => number): TableStep {
  const xy = typeof step.fxValue === 'number' && Number.isFinite(step.fxValue) ? Math.max(0, Math.min(255, Math.round(step.fxValue))) : 0;
  const x = xy >> 4;
  const y = xy & 15;
  return {
    ...step,
    pitch: typeof step.pitch === 'number' ? Math.max(-48, Math.min(48, step.pitch + Math.round((random() * 2 - 1) * x))) : step.pitch,
    volume: typeof step.volume === 'number' ? Math.max(0, Math.min(127, step.volume + Math.round((random() * 2 - 1) * y) * 8)) : step.volume,
  };
}

/** One column's playhead: the row it goes to at `tick`, its TIC (`rate`), and the row it is on. */
export interface Playhead {
  row: number; tick: number; rate: number; on: number | null;
  /** REP: the row's ramp, moving a bit on every tick `from` its start until the next row; `done` ticks are played. */
  glide: { readonly ramp: LaneRamp; readonly from: number; readonly ticks: number; readonly done: number } | null;
}

/** Where a table's four playheads are: pitch and volume (it also reads FLOW), FX1, FX2 and FX3. */
export interface Playheads {
  readonly heads: Playhead[];
  /** RND (M8 alignment): each FX column remembers the last command it played. */
  readonly memories: LaneMemory[];
  /** REP: how each FX column's last command goes on. */
  readonly repeats: (LaneRepeat | undefined)[][];
  readonly hopsLeft: Map<number, number>[];
}

/** A TIC on the table's last row sets its column's speed from the start, as on the M8. */
function firstTic(tic: number, steps: readonly TableStep[], length: number, column: number): number {
  const last = steps[length - 1];
  const own = column <= 1 ? last?.fx1Flow : column === 2 ? last?.fx2Flow : last?.fx3Flow;
  const flow = own?.code === 'TIC' ? own : last?.flow?.code === 'TIC' ? last.flow : undefined;
  return clampTic(flow ? flow.value : tic);
}

const newPlayheads = (tic: number, steps: readonly TableStep[], length: number, row = 0): Playheads => ({
  heads: COLUMNS.map((_, column) => {
    const rate = firstTic(tic, steps, length, column);
    return { row: ((Math.floor(row) % length) + length) % length, tick: isPicked(rate) ? Infinity : 0, rate, on: null, glide: null };
  }),
  memories: COLUMNS.map(() => []),
  repeats: COLUMNS.map(() => []),
  hopsLeft: COLUMNS.map(() => new Map()),
});

const copyPlayheads = ({ heads, memories, repeats, hopsLeft }: Playheads): Playheads => ({
  repeats: repeats.map((lanes) => [...lanes]),
  heads: heads.map((head) => ({ ...head })), memories: memories.map((memory) => [...memory] as LaneMemory), hopsLeft: hopsLeft.map((hops) => new Map(hops)),
});

/** N and V go with FX1, as on the M8 (owner 2026-12-31): its HOP, TIC and DEL are theirs too. */
function followFx1([notes, fx1]: readonly Playhead[]): void {
  notes.row = fx1.row;
  notes.tick = fx1.tick;
  notes.rate = fx1.rate;
  notes.glide = null;
}

/** When a playhead does something next: a tick of its ramp, or its next row. */
const dueTick = ({ tick, glide }: Playhead): number => (glide ? glide.from + glide.done + 1 : tick);

/** When the next playhead does something, in ticks. */
const nextTick = ({ heads }: Playheads): number => Math.min(...heads.map(dueTick));

const EMPTY_PART: TableStep = { pitch: null, volume: null };

/** The rolls a column makes on arriving at `tick`; undefined = none, everything plays as written. */
type RollsAt = (tick: number, column: number) => (() => number) | undefined;

/**
 * The row a column comes to when it is sent to `row`. HOP and THO take no time and their row plays nothing, as on the M8
 * (owner 2026-12-31): HOP 00 on row 03 is an even loop of three rows. One that points at its own row stays there, which
 * holds the column. `tho` = also a THO in any lane of the row; off when the columns run in time, where `jump` sends them all.
 */
function arrive(steps: readonly TableStep[], length: number, column: number, row: number, hops: Map<number, number>, tho = true): number {
  let at = ((row % length) + length) % length;
  for (let guard = 0; guard < length; guard++) {
    const step = steps[at];
    const flow = column <= 1 ? step?.fx1Flow : column === 2 ? step?.fx2Flow : step?.fx3Flow;
    const all = tho && [step?.flow, step?.fx1Flow, step?.fx2Flow, step?.fx3Flow].find((item) => item?.code === 'THO');
    let next: number | undefined;
    if (all) next = Math.floor(all.value) - 1;
    else if (flow?.code === 'HOP') {
      const count = flow.count ?? 0;
      const left = hops.get(at) ?? count;
      next = count === 0 || left > 0 ? Math.floor(flow.value) - 1 : at + 1;
      // Staying on its own row counts when that row is played.
      if (count > 0 && left > 0 && (((next % length) + length) % length) !== at) hops.set(at, left - 1);
    }
    if (next === undefined) return at;
    const target = ((next % length) + length) % length;
    if (target === at) return at;
    at = target;
  }
  return at;
}

/** The THO on a row that a column arriving there takes: N and V read the old FLOW cell, an FX column its own. */
function thoOn(step: TableStep | undefined, column: number): number | undefined {
  const flow = column === 0 ? step?.flow : column === 1 ? step?.fx1Flow : column === 2 ? step?.fx2Flow : step?.fx3Flow;
  return flow?.code === 'THO' ? Math.floor(flow.value) - 1 : undefined;
}

/**
 * Before the columns arriving at `now` play: each goes through its HOPs, and a THO sends every column to its row, all
 * within this moment. Columns a hit moves (TIC 00, FC-FE) get the row and wait for their hit.
 */
function jump({ heads, hopsLeft }: Playheads, steps: readonly TableStep[], length: number, now: number): void {
  const arriving = (head: Playhead) => !head.glide && head.tick === now;
  // Two THOs that point at each other end somewhere on the way round.
  for (let guard = 0; guard <= length; guard++) {
    const sender = () => heads.findIndex((head, column) => arriving(head) && thoOn(steps[head.row], column) !== undefined);
    followFx1(heads);
    // THO beats a HOP on the same row.
    let from = sender();
    if (from < 0) {
      heads.forEach((head, column) => {
        if (column > 0 && arriving(head)) head.row = arrive(steps, length, column, head.row, hopsLeft[column], false);
      });
      followFx1(heads);
      from = sender();
    }
    if (from < 0) return;
    const at = heads[from].row;
    const target = (((thoOn(steps[at], from) ?? at) % length) + length) % length;
    const stays = target === at;
    for (const head of heads) {
      // A THO to its own row holds: a column already on that row stays as it is.
      if (stays && !arriving(head) && head.on === target) continue;
      head.row = target;
      head.glide = null;
      if (!isPicked(head.rate)) head.tick = now;
    }
    if (stays) return;
  }
}

/**
 * Plays every column that arrives on a row now (Stage 4.4d-3). The FLOW column's TIC sets every column's rate and
 * its THO sends every column to a row. An FX column's own TIC sets only its rate, and its HOP sends only it to a
 * row (N and V go with FX1), `count` times (0 = always); both take no time (`jump`). Rows wrap at the table length. `found` gets each
 * change, its offset counted from tick `from`, and the tick its column leaves the row.
 */
function playRow(
  { heads, memories, repeats, hopsLeft }: Playheads,
  steps: readonly TableStep[],
  length: number,
  tickSeconds: number,
  from: number,
  rollsAt: RollsAt,
  found: (change: VoiceModulation, tick: number, leaves: number) => void,
  onVisit?: (visit: TableVisit) => void,
  /** Only these columns, at this tick: the rows a hit picks. */
  picked?: { readonly now: number; readonly columns: readonly number[] },
): void {
  const wrap = (row: number) => ((row % length) + length) % length;
  const now = picked ? picked.now : Math.min(...heads.map(dueTick));
  if (!picked) jump({ heads, memories, repeats, hopsLeft }, steps, length, now);
  // A THO to its own row: every column stays on it.
  let held: number | null = null;
  COLUMNS.forEach((column, index) => {
    const head = heads[index];
    if (picked ? !picked.columns.includes(index) : dueTick(head) !== now) return;
    if (head.glide) {
      const { ramp, ticks } = head.glide;
      const done = head.glide.done + 1;
      const value = rampValue(ramp, done / ticks);
      if (value !== undefined && value !== rampValue(ramp, (done - 1) / ticks)) {
        const [codeKey, valueKey] = FX_KEYS[index - 1];
        const moved = tableRowToModulation({ ...EMPTY_PART, [codeKey]: ramp.code, [valueKey]: value }, (now - from) * tickSeconds, tickSeconds);
        if (moved) found(moved, now, head.tick);
      }
      head.glide = done + 1 < ticks ? { ...head.glide, done } : null;
      return;
    }
    const random = rollsAt(now, index);
    onVisit?.({ column: index, row: head.row, tick: now - from });
    head.on = head.row;
    const step = steps[head.row];
    // RNL rolls on the whole row, so an RNL in FX2 still reaches FX1's playhead; RNL in FX1
    // randomises the pitch and volume column (X pitch, Y volume).
    let source = step;
    if (random && step) {
      if ((column === 'fx1' && step.fx2 === 'RNL') || (column === 'fx2' && step.fx3 === 'RNL')) source = applyRandomLeft(step, random);
      else if (column === 'nv' && step.fx === 'RNL') source = randomisedPitchVolume(step, random);
    }
    // CHA XX to the right of this column: chance this column plays the row (no rolls: it plays).
    const chance = chanceToTheRight(step, index);
    const skipped = chance !== undefined && random !== undefined && !chancePasses(chance, random());
    let part = skipped ? undefined : columnPart(source, column);
    let ramp: LaneRamp | undefined;
    if (column !== 'nv') {
      // A HOP holds REP where it is; any other row without a command lets it go on.
      const holds = (column === 'fx1' ? step?.fx1Flow : column === 'fx2' ? step?.fx2Flow : step?.fx3Flow)?.code === 'HOP';
      const { cells, ramps } = holds ? { cells: part, ramps: [] } : applyRepeat(part ?? EMPTY_PART, repeats[index]);
      part = cells && applyRandomReplay(cells, memories[index], random ?? (() => 0.5));
      if (part) noteRepeats(part, ramps, repeats[index]);
      ramp = ramps[index - 1];
    }
    const change = tableRowToModulation(part, (now - from) * tickSeconds, tickSeconds);
    // Table RET re-hits within this row; DEL holds this column on the row for XX more ticks.
    const lasts = rowTicks(head.rate, tickSeconds);
    if (change?.retrigger) change.retrigger.within = Math.min(MAX_LFO_WINDOW_SECONDS, lasts * tickSeconds);
    const hold = [toNoteCommand(part?.fx, part?.fxValue), toNoteCommand(part?.fx2, part?.fx2Value), toNoteCommand(part?.fx3, part?.fx3Value)]
      .find((command) => command?.code === 'DEL')?.value ?? 0;
    if (change) found(change, now, now + lasts);
    let next = head.row + 1;
    if (column === 'nv') {
      if (step?.flow?.code === 'TIC') {
        const rate = clampTic(step.flow.value);
        for (const other of heads) other.rate = rate;
      } else if (step?.flow?.code === 'THO') {
        held = Math.floor(step.flow.value) - 1;
      }
    } else {
      const flow = column === 'fx1' ? step?.fx1Flow : column === 'fx2' ? step?.fx2Flow : step?.fx3Flow;
      if (flow?.code === 'TIC') head.rate = clampTic(flow.value);
      else if (flow?.code === 'THO') held = Math.floor(flow.value) - 1;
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
    const ticks = rowTicks(head.rate, tickSeconds) + hold;
    head.tick = now + ticks;
    if (ramp && rampValue(ramp, 0) !== undefined && ticks > 1 && Number.isFinite(ticks)) head.glide = { ramp, from: now, ticks, done: 0 };
  });
  if (held !== null) for (const head of heads) head.row = wrap(held);
  followFx1(heads);
}

/** The row an octave, a velocity or a note points at: counted down the table from its top, through its HOPs. */
function mappedRow(tic: number, hit: TableHit, steps: readonly TableStep[], length: number, column: number): number {
  const note = Math.max(0, Math.round(hit.note));
  // 16 rows cover the whole velocity range, 8 steps a row.
  const count = tic === TIC_MODES.OCTAVE ? Math.floor(note / 12) : tic === TIC_MODES.VELOCITY ? Math.max(0, Math.min(127, Math.round(hit.velocity))) >> 3 : note;
  const hops = new Map<number, number>();
  let row = arrive(steps, length, column, 0, hops);
  for (let step = 0; step < count; step++) row = arrive(steps, length, column, row + 1, hops);
  return row;
}

/** Plays the rows a hit picks (TIC 00, FC-FE) at `now`, and leaves those columns on them until the next hit. */
function playPicked(
  at: Playheads, steps: readonly TableStep[], length: number, tickSeconds: number, now: number, hit: TableHit,
  rollsAt: RollsAt, found: (change: VoiceModulation) => void, onVisit?: (visit: TableVisit) => void,
): void {
  const columns = at.heads.flatMap(({ rate }, index) => (isPicked(rate) ? [index] : []));
  if (columns.length === 0) return;
  for (const index of columns) {
    const head = at.heads[index];
    const before = head.rate === TIC_MODES.HIT ? hit.before : undefined;
    if (before) {
      if (before.heads[index].rate === TIC_MODES.HIT) head.row = before.heads[index].row;
      at.memories[index] = [...before.memories[index]] as LaneMemory;
      at.repeats[index] = [...before.repeats[index]];
      at.hopsLeft[index] = new Map(before.hopsLeft[index]);
    }
    const from = hit.row ?? (head.rate === TIC_MODES.HIT ? head.row : undefined);
    head.row = from === undefined ? mappedRow(head.rate, hit, steps, length, index) : arrive(steps, length, index, from, at.hopsLeft[index]);
  }
  playRow(at, steps, length, tickSeconds, now, rollsAt, found, onVisit, { now, columns });
}

/**
 * A table started on a note, at row 0 or at the THO of its step: the changes it makes while the note lasts. `onPicked`
 * gets where a TIC 00 leaves it, for the next hit's `before`.
 */
export function buildTrigTableChanges(
  steps: readonly TableStep[],
  length: number,
  tic: number,
  tickSeconds: number,
  windowSeconds: number,
  onVisit?: (visit: TableVisit) => void,
  random?: () => number,
  hit: TableHit = PLAIN_HIT,
  onPicked?: (after: Playheads) => void,
): VoiceModulation[] {
  const at = newPlayheads(tic, steps, length, hit.row);
  const changes: VoiceModulation[] = [];
  const steps00 = at.heads.some(({ rate }) => rate === TIC_MODES.HIT);
  playPicked(at, steps, length, tickSeconds, 0, hit, () => random, (change) => changes.push(change), onVisit);
  if (steps00) onPicked?.(copyPlayheads(at));
  const maxTicks = windowSeconds / tickSeconds;
  for (let guard = 0; guard < MAX_TABLE_CHANGES_PER_NOTE * 16; guard++) {
    if (nextTick(at) >= maxTicks) break;
    playRow(at, steps, length, tickSeconds, 0, () => random, (change) => {
      if (changes.length < MAX_TABLE_CHANGES_PER_NOTE) changes.push(change);
    }, onVisit);
    if (changes.length >= MAX_TABLE_CHANGES_PER_NOTE) break;
  }
  return changes;
}

/** The speed a TBX table starts at: one row a step, as on the M8. */
export const TBX_TIC = 6;

/** What a running table has set so far: what a new hit starts with. */
interface TableSettings {
  readonly change: VoiceModulation;
  /** A RET row the table is still on. */
  readonly ringing: readonly { readonly retrigger: NonNullable<VoiceModulation['retrigger']>; readonly tick: number; readonly leaves: number }[];
}

/**
 * TBX running on (owner 2026-12-31, as on the M8): a table that belongs to the track, not to one hit. Ticks count
 * from its TBX. Never changed in place, so a copy kept for a replay stays what it was.
 */
export interface RunningTable {
  readonly tic: number;
  /** For its RND, RNL and CHA: a row rolls the same however often it is read. */
  readonly seed: number;
  readonly at: Playheads;
  readonly settings: TableSettings;
}

/** A TBX table from its top, or from the THO beside the TBX. */
export function startTable(tic: number, seed: number, table: Pick<NonNullable<Instrument['table']>, 'steps' | 'length'> | undefined, row = 0): RunningTable {
  const steps = table?.steps ?? [];
  return { tic: clampTic(tic), seed, at: newPlayheads(tic, steps, Math.max(1, table ? instrumentTableLength(table) : 1), row), settings: { change: { offset: 0 }, ringing: [] } };
}

/** `now` over what was set before: each setting lasts until a later row changes it; what happens once is over. */
function settle(before: VoiceModulation, now: VoiceModulation): VoiceModulation {
  const { semitoneOffset, volume, fx, fx2, punchIn } = now;
  const amounts = [...(before.mod ?? [])];
  for (const { slot, kind, amount } of now.mod ?? []) {
    if (amount === undefined) continue;
    const old = amounts.findIndex((item) => item.slot === slot && item.kind === kind);
    if (old >= 0) amounts.splice(old, 1);
    amounts.push({ slot, kind, amount });
  }
  const sendFx = now.sendFx && { ...now.sendFx };
  if (sendFx && before.sendFx) mergeSendFx(sendFx, before.sendFx);
  const mixerFx = now.mixerFx && { ...now.mixerFx, ...(now.mixerFx.tracks ? { tracks: { ...now.mixerFx.tracks } } : {}) };
  if (mixerFx && before.mixerFx) mergeMixerFx(mixerFx, before.mixerFx);
  return {
    ...before,
    ...(semitoneOffset === undefined ? {} : { semitoneOffset }), ...(volume === undefined ? {} : { volume }),
    ...(fx === undefined ? {} : { fx }), ...(fx2 === undefined ? {} : { fx2 }), ...(punchIn === undefined ? {} : { punchIn }),
    ...(now.sound ? { sound: { ...before.sound, ...now.sound } } : {}),
    ...(amounts.length ? { mod: amounts } : {}), ...(sendFx ? { sendFx } : {}), ...(mixerFx ? { mixerFx } : {}),
  };
}

/** What was set before, less what a row arriving at the same moment sets anew. */
function underRow(before: VoiceModulation, row: VoiceModulation): VoiceModulation {
  const left: VoiceModulation = { ...before };
  for (const key of ['semitoneOffset', 'volume', 'fx', 'fx2', 'punchIn'] as const) if (row[key] !== undefined) delete left[key];
  if (left.sound && row.sound) {
    const sound = Object.fromEntries(Object.entries(left.sound).filter(([field]) => !(field in (row.sound ?? {}))));
    if (Object.keys(sound).length > 0) left.sound = sound;
    else delete left.sound;
  }
  if (left.mod && row.mod) {
    const mod = left.mod.filter(({ slot, kind }) => !row.mod?.some((item) => item.amount !== undefined && item.slot === slot && item.kind === kind));
    if (mod.length > 0) left.mod = mod;
    else delete left.mod;
  }
  return left;
}

const SAME_TICK = 1e-6;

/**
 * What a running table does to a hit that starts `tick` ticks after its TBX: at once everything it has set by then,
 * then its rows as they come. `next` = the table there, to read later hits from.
 */
export function runningTableChanges(
  running: RunningTable,
  table: Pick<NonNullable<Instrument['table']>, 'steps' | 'length'>,
  tick: number,
  tickSeconds: number,
  windowSeconds: number,
  onVisit?: (visit: TableVisit) => void,
  hit: TableHit = PLAIN_HIT,
): { changes: VoiceModulation[]; next: RunningTable } {
  const { steps } = table;
  const length = instrumentTableLength(table);
  if (steps.length === 0 || !(tickSeconds > 0) || !(windowSeconds > 0)) return { changes: [], next: running };
  const rollsAt: RollsAt = (at, column) => {
    let roll = 0;
    return () => seededUnit(running.seed, Math.round(at), column, 0, ++roll);
  };
  const at = copyPlayheads(running.at);
  let { change, ringing } = running.settings;
  while (nextTick(at) < tick - SAME_TICK) {
    playRow(at, steps, length, tickSeconds, 0, rollsAt, (played, from, leaves) => {
      change = settle(change, played);
      ringing = [...ringing.filter((item) => item.leaves > from), ...(played.retrigger ? [{ retrigger: played.retrigger, tick: from, leaves }] : [])];
    });
  }
  ringing = ringing.filter((item) => item.leaves > tick + SAME_TICK);
  // The rows this hit picks are its own: the next hit starts without what they set.
  const picked: VoiceModulation[] = [];
  const visits: TableVisit[] = [];
  playPicked(at, steps, length, tickSeconds, tick, hit, rollsAt, (played) => picked.push({ ...played, offset: Math.max(0, played.offset) }), (visit) => visits.push(visit));
  const next: RunningTable = { ...running, at: copyPlayheads(at), settings: { change, ringing } };
  const shown = new Set(visits.map(({ column }) => column));
  at.heads.forEach((head, column) => { if (head.on !== null && !shown.has(column) && head.tick > tick + SAME_TICK) onVisit?.({ column, row: head.on, tick: 0 }); });
  if (onVisit) visits.forEach(onVisit);
  for (const played of picked) if (played.offset === 0) change = underRow(change, played);
  const changes: VoiceModulation[] = [...picked];
  for (const { retrigger, tick: from, leaves } of ringing) {
    // One re-hit after so many ticks: what is left of the wait. Else re-hits until the row is over.
    if (retrigger.count === undefined) changes.push({ offset: 0, retrigger: { ...retrigger, within: (leaves - tick) * tickSeconds } });
    else if (retrigger.every > (tick - from) * tickSeconds + 1e-9) changes.push({ offset: 0, retrigger: { ...retrigger, every: retrigger.every - (tick - from) * tickSeconds } });
  }
  while (changes.length < MAX_TABLE_CHANGES_PER_NOTE && nextTick(at) < tick + windowSeconds / tickSeconds) {
    playRow(at, steps, length, tickSeconds, tick, rollsAt, (played, from) => {
      // A float error off the hit is on the hit: the engine starts a voice with what stands at exactly 0.
      const onHit = from < tick + SAME_TICK;
      if (onHit) change = underRow(change, played);
      changes.push(onHit ? { ...played, offset: 0 } : played);
    }, onVisit);
  }
  return { changes: Object.keys(change).length > 1 ? [change, ...changes] : changes, next };
}

/** The delay and mixer moves a hit has just been given are done: later hits leave them alone. */
export function movesDone(running: RunningTable): RunningTable {
  const { sendFx: _send, mixerFx: _mixer, ...change } = running.settings.change;
  return { ...running, settings: { ...running.settings, change } };
}

/** TIC among a phrase step's or hit's cells; the first lane wins. */
export function phraseTic(cells: readonly (readonly [unknown, unknown])[]): number | undefined {
  const value = cells.find(([code]) => code === 'TIC')?.[1];
  return typeof value === 'number' && Number.isFinite(value) ? clampTic(value) : undefined;
}

/** THO among them: the table row the hit starts at, from 0. */
export function phraseTho(cells: readonly (readonly [unknown, unknown])[]): number | undefined {
  const value = cells.find(([code]) => code === 'THO')?.[1];
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : undefined;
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
