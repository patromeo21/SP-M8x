import type { Pattern, ProjectSettings, ProjectState } from './projectController';
import { DEFAULT_TABLE_TIC, type Instrument } from './instruments';

/** Undoable slice of the project; samples, pads, and runtime audio state are excluded. */
export interface UndoableProjectData {
  settings: { bpm: number; activePatternIndex: number } & Pick<ProjectSettings, 'halfTime' | 'grooves' | 'defaultGroove'>;
  tracker: { patterns: Pattern[] } & Pick<ProjectState['tracker'], 'tables' | 'chains' | 'song'>;
  /** Which instrument each pad plays, so LINK / UNLINK can be undone (Stage 4.6a), and the sounds' own tables by instrument. */
  sampler?: { padInstruments: Record<string, number>; soundTables: Record<string, SoundTable> };
}

/** A sound's own table and its TIC: the part of a sound UNDO covers (owner 2026-12-31). */
type SoundTable = Pick<Instrument, 'table' | 'tableTic'>;

const isFresh = ({ table, tableTic }: SoundTable): boolean => table === null && tableTic === DEFAULT_TABLE_TIC;

/** What a snapshot says of one sound; a sound it does not name had no table. */
export const soundTableOf = (saved: SoundTable | undefined): SoundTable => saved ?? { table: null, tableTic: DEFAULT_TABLE_TIC };

function serialize(state: ProjectState): string {
  const data: UndoableProjectData = {
    settings: {
      bpm: state.settings.bpm, activePatternIndex: state.settings.activePatternIndex,
      halfTime: state.settings.halfTime, grooves: state.settings.grooves, defaultGroove: state.settings.defaultGroove,
    },
    tracker: { patterns: state.tracker.patterns, tables: state.tracker.tables, chains: state.tracker.chains, song: state.tracker.song },
    sampler: {
      padInstruments: state.sampler.padInstruments,
      soundTables: Object.fromEntries(state.sampler.instruments.filter((sound) => !isFresh(sound)).map(({ id, table, tableTic }) => [id, { table, tableTic }])),
    },
  };
  return JSON.stringify(data);
}

/** Holds up to `maxStates` snapshots: the current state plus `maxStates - 1` undo steps. */
export class UndoRedoStack {
  private snapshots: string[] = [];
  private index = -1;

  constructor(private readonly maxStates = 16) {
    if (!Number.isSafeInteger(maxStates) || maxStates < 1) {
      throw new RangeError('maxStates must be a positive safe integer.');
    }
  }

  public seed(state: ProjectState): void {
    this.snapshots = [serialize(state)];
    this.index = 0;
  }

  /** Records the state after a completed edit; unchanged states are ignored. */
  public push(state: ProjectState): void {
    if (this.index < 0) throw new Error('Seed undo history before recording edits.');
    const snapshot = serialize(state);
    if (snapshot === this.snapshots[this.index]) return;
    this.snapshots.length = this.index + 1;
    this.snapshots.push(snapshot);
    if (this.snapshots.length > this.maxStates) this.snapshots.shift();
    this.index = this.snapshots.length - 1;
  }

  /**
   * A pad got another sound (COPY, UNLINK, DELETE), which UNDO does not take back: the steps before know that sound's
   * table too, so UNDO never puts an old sound's table on the new one. Steps that are now alike become one.
   */
  public newSounds(sounds: readonly (SoundTable & { id: number })[]): void {
    const kept: string[] = [];
    let index = this.index;
    this.snapshots.forEach((saved, place) => {
      const data = JSON.parse(saved) as UndoableProjectData;
      if (data.sampler) {
        const tables = new Map(Object.entries(data.sampler.soundTables));
        for (const { id, table, tableTic } of sounds) {
          if (isFresh({ table, tableTic })) tables.delete(String(id));
          else tables.set(String(id), { table, tableTic });
        }
        data.sampler.soundTables = Object.fromEntries(tables);
      }
      const next = JSON.stringify(data);
      if (kept.length > 0 && kept[kept.length - 1] === next) {
        if (place <= this.index) index -= 1;
      } else kept.push(next);
    });
    this.snapshots = kept;
    this.index = index;
  }

  /** The history pointer only moves if `apply` does not throw. */
  public undo(apply: (snapshot: UndoableProjectData) => void): boolean {
    if (!this.canUndo()) return false;
    apply(JSON.parse(this.snapshots[this.index - 1]) as UndoableProjectData);
    this.index--;
    return true;
  }

  public redo(apply: (snapshot: UndoableProjectData) => void): boolean {
    if (!this.canRedo()) return false;
    apply(JSON.parse(this.snapshots[this.index + 1]) as UndoableProjectData);
    this.index++;
    return true;
  }

  /** The latest recorded snapshot (what an aborted, unsaved take goes back to). */
  public current(): UndoableProjectData | null {
    return this.index >= 0 ? (JSON.parse(this.snapshots[this.index]) as UndoableProjectData) : null;
  }

  public canUndo(): boolean {
    return this.index > 0;
  }

  public canRedo(): boolean {
    return this.index >= 0 && this.index < this.snapshots.length - 1;
  }

  public clear(): void {
    this.snapshots = [];
    this.index = -1;
  }
}
