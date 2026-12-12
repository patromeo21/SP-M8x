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
 * Cells are moved, never dropped. Things that can't be kept exactly are listed in `notes`.
 */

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
