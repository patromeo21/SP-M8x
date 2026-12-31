/**
 * SP-M8x Hybrid Music Production Suite
 * tableUsage.ts — Who uses a table, for the table window's USED BY line (Stage 4.6d).
 *
 * A pad's sound table is used by every pad that plays that sound (linked pads included) and by
 * phrase steps that call it with TBL. A free table is used by steps that call it with TBL or TBX.
 * Display only.
 */

import { toHex } from '../components/hex';
import { FREE_TABLE_BASE, freeTableNumber } from '../project/instruments';
import type { ProjectState } from '../project/projectController';
import { instrumentIdToPadId } from '../sampler/padIds';
import { phraseNumber } from './songGrid';

export interface TableUsers {
  /** Pads that play this table as their sound table (owner first). */
  pads: string[];
  /** Phrase steps that call it, as "P09 S05 TBX" (phrase 09); without a song, by block and track. */
  steps: string[];
}

type UsageState = Pick<ProjectState, 'tracker'> & { sampler: Pick<ProjectState['sampler'], 'padInstruments'> };

function stepRefs(state: UsageState, matches: (step: { tbl?: number | null; tableId?: number | null }) => string | null): string[] {
  const refs: string[] = [];
  state.tracker.patterns.forEach((pattern, patternIndex) => {
    pattern.tracks.forEach((track, trackIndex) => {
      track.steps.slice(0, pattern.length).forEach((step, stepIndex) => {
        const how = matches(step);
        if (how) refs.push(`${state.tracker.song ? `P${toHex(phraseNumber(patternIndex, trackIndex))}` : `P${patternIndex + 1} T${trackIndex + 1}`} S${toHex(stepIndex)} ${how}`);
      });
    });
  });
  return refs;
}

/** Users of a pad's sound table. */
export function soundTableUsers(state: UsageState, padId: string): TableUsers {
  const map = state.sampler.padInstruments;
  const instrument = map[padId];
  const ownerPad = instrumentIdToPadId(instrument);
  const pads = Object.keys(map).filter((id) => map[id] === instrument)
    .sort((a, b) => (a === ownerPad ? -1 : b === ownerPad ? 1 : 0));
  const steps = stepRefs(state, (step) => {
    const ref = step.tbl;
    if (typeof ref !== 'number' || ref >= FREE_TABLE_BASE) return null;
    const viaPad = instrumentIdToPadId(ref);
    return viaPad && map[viaPad] === instrument ? 'TBL' : null;
  });
  return { pads, steps };
}

/** Users of free table `tableId` (shown as T128 and up). */
export function freeTableUsers(state: UsageState, tableId: number): TableUsers {
  const number = freeTableNumber(tableId);
  return {
    pads: [],
    steps: stepRefs(state, (step) => (step.tableId === tableId ? 'TBX' : step.tbl === number ? 'TBL' : null)),
  };
}
