/**
 * SP-M8x Hybrid Music Production Suite
 * m8CommandMigration.ts — Converts saved commands to their M8 forms once (Stage 5 M8 alignment, 2026-12-12).
 *
 * - RND XX (wobbled the cell to its left) is renamed RNL, the M8 name for that job; RND now
 *   re-plays the lane's last command.
 * - CHA XX (one roll for the whole step) moves to FX3 as CHA X F, so everything sits to its left
 *   and one roll still decides the whole step (00-FF becomes 0-F).
 * - NTH XX (FX every XXth loop, note always) moves to FX1 as NTH 0Y with Y = XX - 1, so every FX
 *   is to its right and the hit always plays. It now waits for the Nth loop like the M8.
 * - EA/LA/ET/LT n meant MOD slot n; they now mean the sound's nth envelope / LFO slot, so each is
 *   renumbered from the sound's own slots where the sound is known. ET now restarts at its row
 *   (any value above 00) and LT XX sets where the LFO restarts in its cycle.
 *
 * - TBX (second pass, 'm8-v2'): an aux table now stays on the track until TBX 00 (table id 0), as
 *   on the M8. It used to run for its own hit only, so a TBX 00 goes on the next step of the phrase
 *   when that step has no TBX of its own.
 *
 * - M8 ticks (third pass, 'm8-v3', Stage 6 step 3a): every tick value counts 6 per step instead
 *   of 8, so it is scaled by 6/8 and rounded (migrateToM8Ticks).
 *
 * Cells are moved, never dropped. Things that can't be kept exactly are listed in `notes`.
 */

import { m8TicksFromOld, mttFromOldSub, mttFromStepShare } from '../tracker/timingGrid';
import { echFromOld } from '../fx/echoTimes';

interface ModSlotLike {
  type: string;
}

interface CellsLike {
  fx?: string;
  fxValue?: number;
  fx2?: string;
  fx2Value?: number;
  fx3?: string;
  fx3Value?: number;
  recordedSliceLane?: 1 | 2 | 3;
}

interface StepLike extends CellsLike {
  instrumentId: number | null;
  tableId?: number | null;
  events?: (CellsLike & { instrumentId: number | null; padId: number })[];
}

interface StateLike {
  sampler: {
    instruments: { modSlots: ModSlotLike[]; table: { steps: CellsLike[] } | null }[];
    padInstruments: Record<string, number>;
  };
  tracker: {
    patterns: { length: number; tracks: { steps: StepLike[] }[] }[];
    tables?: { steps: CellsLike[] }[];
  };
}

const PAIRS = [['fx', 'fxValue'], ['fx2', 'fx2Value'], ['fx3', 'fx3Value']] as const;
type Lane = [string | undefined, number | undefined];

export interface M8MigrationNotes {
  /** NTH values above 16 loops, capped at every 16th loop. */
  nthCapped: number;
  /** ET rows that restarted some ticks after their row; they now restart at the row. */
  etDelayDropped: number;
  /** Mod commands whose sound couldn't be found or whose MOD slot didn't match; kept as they were. */
  modUnmatched: number;
}

function padIdFor(index: number): string {
  return `${'ABCD'[Math.floor(index / 16)] ?? 'A'}${(index % 16) + 1}`;
}

function readLanes(cells: CellsLike): Lane[] {
  return PAIRS.map(([code, value]) => [cells[code], cells[value]]);
}

function writeLanes(cells: CellsLike, lanes: readonly Lane[]): void {
  PAIRS.forEach(([code, value], index) => {
    const [laneCode, laneValue] = lanes[index];
    if (laneCode === undefined) delete cells[code];
    else cells[code] = laneCode;
    if (laneValue === undefined) delete cells[value];
    else cells[value] = laneValue;
  });
}

const numberOr = (value: number | undefined, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;

/** Renumbers one mod code by the sound's slots: EA3 on the sound's second envelope slot becomes EA2. */
function m8ModCode(code: string, slots: readonly ModSlotLike[] | null, notes: M8MigrationNotes): string {
  const match = /^(EA|LA|ET|LT)([1-4])$/.exec(code);
  if (!match) return code;
  const wanted = match[1][0] === 'E' ? 'ahd' : 'lfo';
  const index = Number(match[2]) - 1;
  if (!slots || slots[index]?.type !== wanted) {
    notes.modUnmatched++;
    return code;
  }
  let order = 0;
  for (let slot = 0; slot < index; slot++) if (slots[slot]?.type === wanted) order++;
  return `${match[1]}${order + 1}`;
}

/** Converts one step, event or table row in place. `phrase` rows also convert CHA / NTH. */
function migrateCells(cells: CellsLike, slots: readonly ModSlotLike[] | null, phrase: boolean, notes: M8MigrationNotes): boolean {
  let lanes = readLanes(cells);
  let changed = false;
  lanes = lanes.map(([code, value]): Lane => {
    if (code === 'RND') {
      changed = true;
      return ['RNL', value];
    }
    if (typeof code === 'string' && /^(EA|LA|ET|LT)[1-4]$/.test(code)) {
      const next = m8ModCode(code, slots, notes);
      let nextValue = value;
      if (next.startsWith('ET')) {
        if (numberOr(value, 0) > 0) notes.etDelayDropped++;
        nextValue = 1;
      } else if (next.startsWith('LT')) {
        nextValue = 0;
      }
      if (next !== code || nextValue !== value) changed = true;
      return [next, nextValue];
    }
    return [code, value];
  });
  let order = [0, 1, 2];
  if (phrase) {
    const nth = lanes.findIndex(([code]) => code === 'NTH');
    const cha = lanes.findIndex(([code]) => code === 'CHA');
    if (nth >= 0) {
      const every = numberOr(lanes[nth][1], 2);
      if (every > 16) notes.nthCapped++;
      lanes[nth] = ['NTH', every <= 1 ? 0 : Math.min(15, every - 1)];
      changed = true;
    }
    if (cha >= 0) {
      const chance = Math.round(Math.max(0, Math.min(255, numberOr(lanes[cha][1], 128))) / 17);
      lanes[cha] = ['CHA', chance * 16 + 15];
      changed = true;
    }
    if (nth >= 0 || cha >= 0) {
      const rest = [0, 1, 2].filter((lane) => lane !== nth && lane !== cha);
      order = [...(nth >= 0 ? [nth] : []), ...rest, ...(cha >= 0 ? [cha] : [])];
      lanes = order.map((lane) => lanes[lane]);
    }
  }
  if (!changed) return false;
  writeLanes(cells, lanes);
  if (cells.recordedSliceLane !== undefined) {
    const moved = order.indexOf(cells.recordedSliceLane - 1);
    if (moved >= 0) cells.recordedSliceLane = (moved + 1) as 1 | 2 | 3;
  }
  return true;
}

/**
 * Converts a project's commands to their M8 forms. Run once per project; the caller marks the
 * project as converted. Returns whether anything changed and what couldn't be kept exactly.
 */
export function migrateToM8Commands(state: StateLike): { changed: boolean; notes: M8MigrationNotes } {
  const notes: M8MigrationNotes = { nthCapped: 0, etDelayDropped: 0, modUnmatched: 0 };
  const slotsForPad = (index: number | null | undefined): readonly ModSlotLike[] | null => {
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 63) return null;
    const instrument = state.sampler.instruments[state.sampler.padInstruments[padIdFor(index)]];
    return instrument ? instrument.modSlots : null;
  };
  let changed = false;
  for (const pattern of state.tracker.patterns) {
    for (const track of pattern.tracks) {
      for (const step of track.steps) {
        if (migrateCells(step, slotsForPad(step.instrumentId), true, notes)) changed = true;
        for (const event of step.events ?? []) {
          if (migrateCells(event, slotsForPad(event.instrumentId ?? event.padId), true, notes)) changed = true;
        }
      }
    }
  }
  for (const instrument of state.sampler.instruments) {
    for (const row of instrument.table?.steps ?? []) {
      if (migrateCells(row, instrument.modSlots, false, notes)) changed = true;
    }
  }
  for (const table of state.tracker.tables ?? []) {
    for (const row of table.steps) {
      if (migrateCells(row, null, false, notes)) changed = true;
    }
  }
  return { changed, notes };
}

/**
 * TBX held per track (M8 alignment, 'm8-v2'): keeps old projects sounding as before by stopping each
 * old TBX on the next step (TBX 00 = table id 0) unless that step sets its own TBX.
 */
export function holdTbxStops(state: Pick<StateLike, 'tracker'>): boolean {
  let changed = false;
  for (const pattern of state.tracker.patterns) {
    const length = Math.max(1, pattern.length);
    for (const track of pattern.tracks) {
      const marks: number[] = [];
      for (let index = 0; index < Math.min(length, track.steps.length); index++) {
        const tableId = track.steps[index]?.tableId;
        if (typeof tableId === 'number' && tableId !== 0) marks.push(index);
      }
      for (const index of marks) {
        const next = track.steps[(index + 1) % length];
        if (next && typeof next.tableId !== 'number') {
          next.tableId = 0;
          changed = true;
        }
      }
    }
  }
  return changed;
}

/** Cell commands whose whole value is a tick count. */
const TICK_CODES: ReadonlySet<string> = new Set(['DEL', 'KIL', 'NOFF', 'PSL']);

interface FlowLike {
  code: string;
  value: number;
}

interface TickRowLike extends CellsLike {
  flow?: FlowLike;
  fx1Flow?: FlowLike;
  fx2Flow?: FlowLike;
  fx3Flow?: FlowLike;
}

interface TickModSlotLike {
  attackTicks?: number;
  holdTicks?: number;
  decayTicks?: number;
  releaseTicks?: number;
  lfoPeriodTicks?: number;
}

export interface TickStateLike {
  settings: { sidechain?: { hold: number; release: number; offset: number } };
  sampler: { instruments: { tableTic?: number; modSlots: TickModSlotLike[]; table: { steps: TickRowLike[] } | null }[] };
  tracker: {
    patterns: { tracks: { steps: (CellsLike & { events?: CellsLike[] })[] }[] }[];
    tables?: { steps: TickRowLike[] }[];
  };
}

/** RET XY: Y is the re-hit gap in ticks; with Y = 0, X is the wait before the single re-hit. */
function m8Ret(value: number): number {
  const x = (value >> 4) & 0xf;
  const y = value & 0xf;
  if (y > 0) return (x << 4) | Math.min(15, m8TicksFromOld(y));
  return (Math.min(15, m8TicksFromOld(x)) << 4) | 0;
}

function tickCells(cells: CellsLike): boolean {
  let changed = false;
  const lanes = readLanes(cells).map(([code, value]): Lane => {
    if (typeof code !== 'string' || typeof value !== 'number' || !Number.isFinite(value)) return [code, value];
    let next = value;
    if (TICK_CODES.has(code)) next = Math.min(255, m8TicksFromOld(value));
    else if (code === 'RET') next = m8Ret(Math.round(value) & 0xff);
    if (next !== value) changed = true;
    return [code, next];
  });
  if (changed) writeLanes(cells, lanes);
  return changed;
}

/** TIC in a table's FLOW or column flow: ticks per row, at least 1. */
function tickFlow(flow: FlowLike | undefined): boolean {
  if (!flow || flow.code !== 'TIC' || typeof flow.value !== 'number') return false;
  const next = Math.max(1, Math.min(254, m8TicksFromOld(flow.value)));
  if (next === flow.value) return false;
  flow.value = next;
  return true;
}

function tickRow(row: TickRowLike): boolean {
  let changed = tickCells(row);
  for (const flow of [row.flow, row.fx1Flow, row.fx2Flow, row.fx3Flow]) if (tickFlow(flow)) changed = true;
  return changed;
}

/**
 * Stage 6 step 3a ('m8-v3'): every saved tick value moves from 8 per step to the M8's 6 per step,
 * x 6/8 rounded to the nearest tick (owner rule 2026-12-12). Values that were multiples of 4 stay
 * exact; others move by less than half a tick. Covers DEL, KIL, NOFF, PSL and RET in phrases and
 * tables, table TIC (sound TIC and flow cells), MOD envelope and LFO ticks, and the sidechain's
 * HOLD / RELEASE / OFFSET. SUB is left for step 3c (MTT).
 */
export function migrateToM8Ticks(state: TickStateLike): boolean {
  let changed = false;
  const sidechain = state.settings.sidechain;
  if (sidechain && typeof sidechain.hold === 'number' && typeof sidechain.release === 'number' && typeof sidechain.offset === 'number') {
    const next = {
      hold: Math.min(255, m8TicksFromOld(sidechain.hold)),
      release: Math.max(1, Math.min(255, m8TicksFromOld(sidechain.release))),
      offset: Math.max(-6, Math.min(6, m8TicksFromOld(sidechain.offset))),
    };
    if (next.hold !== sidechain.hold || next.release !== sidechain.release || next.offset !== sidechain.offset) {
      Object.assign(sidechain, next);
      changed = true;
    }
  }
  for (const pattern of state.tracker?.patterns ?? []) {
    for (const track of pattern.tracks ?? []) {
      for (const step of track.steps ?? []) {
        if (!step) continue;
        if (tickCells(step)) changed = true;
        for (const event of step.events ?? []) if (tickCells(event)) changed = true;
      }
    }
  }
  for (const instrument of state.sampler?.instruments ?? []) {
    if (!instrument) continue;
    if (typeof instrument.tableTic === 'number') {
      const tic = Math.max(1, Math.min(254, m8TicksFromOld(instrument.tableTic)));
      if (tic !== instrument.tableTic) {
        instrument.tableTic = tic;
        changed = true;
      }
    }
    for (const slot of instrument.modSlots ?? []) {
      for (const key of ['attackTicks', 'holdTicks', 'decayTicks', 'releaseTicks', 'lfoPeriodTicks'] as const) {
        const value = slot[key];
        if (typeof value !== 'number') continue;
        const next = key === 'lfoPeriodTicks' ? Math.max(1, m8TicksFromOld(value)) : m8TicksFromOld(value);
        if (next !== value) {
          slot[key] = next;
          changed = true;
        }
      }
    }
    for (const row of instrument.table?.steps ?? []) if (row && tickRow(row)) changed = true;
  }
  for (const table of state.tracker?.tables ?? []) {
    for (const row of table.steps ?? []) if (row && tickRow(row)) changed = true;
  }
  return changed;
}

/** The part of a project the MTT pass reads: phrase steps and their stacked hits. */
export interface MttStateLike {
  tracker: { patterns: { tracks: { steps: ({ subTickOffset?: number; events?: { subTickOffset?: number }[] } | null)[] }[] }[] };
}

/**
 * Stage 6 step 3c ('m8-v4'): a phrase step's SUB nudge (eighths of a step) becomes MTT (48ths),
 * x 6, so every saved hit sounds exactly where it did. The old +8 (a whole step late) becomes 2F,
 * 1/48 earlier, because MTT stops at 2F (M8 range). Table row SUB is not phrase timing and stays.
 */
export function migrateToMtt(state: MttStateLike): boolean {
  let changed = false;
  const convert = (holder: { subTickOffset?: number }) => {
    const value = holder.subTickOffset;
    if (typeof value !== 'number' || value === 0) return;
    const next = mttFromOldSub(value);
    if (next !== value) {
      holder.subTickOffset = next;
      changed = true;
    }
  };
  for (const pattern of state.tracker?.patterns ?? []) {
    for (const track of pattern.tracks ?? []) {
      for (const step of track.steps ?? []) {
        if (!step) continue;
        convert(step);
        for (const event of step.events ?? []) convert(event);
      }
    }
  }
  return changed;
}

/** The part of a project the ECH pass reads: the tempo, phrase cells and every table's rows. */
export interface EchStateLike {
  settings: { bpm?: number };
  sampler: { instruments: ({ table: { steps: (CellsLike | null)[] } | null } | null)[] };
  tracker: {
    patterns: { tracks: { steps: ((CellsLike & { events?: CellsLike[] }) | null)[] }[] }[];
    tables?: { steps: (CellsLike | null)[] }[];
  };
}

function echCells(cells: CellsLike, bpm: number): boolean {
  let changed = false;
  const lanes = readLanes(cells).map(([code, value]): Lane => {
    if ((code !== 'ECH' && code !== 'DL') || typeof value !== 'number' || !Number.isFinite(value)) return [code, value];
    const next = echFromOld(value, bpm);
    if (next !== value) changed = true;
    return [code, next];
  });
  if (changed) writeLanes(cells, lanes);
  return changed;
}

/**
 * Stage 6 step 3d ('m8-v5'): ECH moves from one 00-FF value (time and feedback together) to ECH XY
 * (X = tempo-locked time from the list, Y = feedback). Each saved ECH becomes the nearest list time
 * to its old echo time at the project's tempo, with the nearest feedback, in phrases and all tables.
 */
export function migrateToEchXy(state: EchStateLike): boolean {
  const bpm = typeof state.settings?.bpm === 'number' && state.settings.bpm > 0 ? state.settings.bpm : 120;
  let changed = false;
  for (const pattern of state.tracker?.patterns ?? []) {
    for (const track of pattern.tracks ?? []) {
      for (const step of track.steps ?? []) {
        if (!step) continue;
        if (echCells(step, bpm)) changed = true;
        for (const event of step.events ?? []) if (echCells(event, bpm)) changed = true;
      }
    }
  }
  for (const instrument of state.sampler?.instruments ?? []) {
    for (const row of instrument?.table?.steps ?? []) if (row && echCells(row, bpm)) changed = true;
  }
  for (const table of state.tracker?.tables ?? []) {
    for (const row of table.steps ?? []) if (row && echCells(row, bpm)) changed = true;
  }
  return changed;
}

/**
 * Groove parity part 2 (owner 2026-12-18): MTT moves from 48ths of its step to fixed 1/8 ticks. A saved
 * MTT on a swung row converts once (x row ticks / 6) so it lands where it did, reading the song groove's
 * row for each step (step N plays row N mod the groove's length). Straight and skipped rows are unchanged;
 * a step a GRV track or GGR plays on another groove keeps its value.
 */
export function migrateMttToTicks(state: MttStateLike, songGroove: readonly number[]): boolean {
  if (songGroove.length === 0 || songGroove.every((ticks) => ticks === 6 || ticks === 0)) return false;
  let changed = false;
  for (const pattern of state.tracker?.patterns ?? []) {
    for (const track of pattern.tracks ?? []) {
      (track.steps ?? []).forEach((step, index) => {
        if (!step) return;
        const ticks = songGroove[index % songGroove.length];
        if (ticks === 6 || ticks === 0) return;
        for (const holder of [step, ...(step.events ?? [])]) {
          const value = holder.subTickOffset;
          if (typeof value !== 'number' || value === 0) continue;
          const next = mttFromStepShare(value, ticks);
          if (next !== value) {
            holder.subTickOffset = next;
            changed = true;
          }
        }
      });
    }
  }
  return changed;
}
