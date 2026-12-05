/**
 * SP-M8x Hybrid Music Production Suite
 * tablePlayhead.ts — Where each table column is playing right now, for the table window (Stage 4.4d-3b).
 *
 * Every note that runs a TRIG table records its row timeline here; the table window reads it
 * against the audio clock. Display only: nothing here changes the sound.
 */

import { instrumentTableLength } from '../project/instruments';
import type { TableStep } from '../project/projectController';
import { buildTrigTableTimeline, type TableVisit } from './tableModulation';

interface TableRun {
  start: number;
  end: number;
  tickSeconds: number;
  visits: TableVisit[];
  /** Who is driving it, e.g. "A1 · STEP 05 · TBX" (Stage 4.6d). */
  via?: string;
}

const runs = new Map<string, TableRun>();

export const padTableKey = (padId: string): string => `pad:${padId}`;
export const freeTableKey = (tableId: number): string => `free:${tableId}`;

/** Records the timeline of a TRIG table started at audio time `start`. The newest note wins. */
export function recordTableRun(
  key: string,
  table: { start?: string; steps: TableStep[]; length?: number } | null | undefined,
  tic: number,
  start: number,
  tickSeconds: number,
  windowSeconds: number,
  via?: string,
): void {
  if (!table || table.start === 'grid' || table.steps.length === 0) return;
  if (!Number.isFinite(start) || !(tickSeconds > 0) || !(windowSeconds > 0)) return;
  const visits = buildTrigTableTimeline(table.steps, instrumentTableLength(table), tic, tickSeconds, windowSeconds);
  if (visits.length === 0) return;
  runs.set(key, { start, end: start + windowSeconds, tickSeconds, visits, ...(via ? { via } : {}) });
}

/**
 * The row each column is on at audio time `now` (column 0 = pitch/volume, 1-3 = FX1-FX3),
 * or null when nothing is playing. `last` is the last row shown, kept after the note ends
 * so a paused view stays on its page.
 */
export function tableRowsAt(key: string, now: number): { rows: (number | null)[]; playing: boolean; via?: string } | null {
  const run = runs.get(key);
  if (!run) return null;
  const playing = now >= run.start && now < run.end;
  const at = Math.min(now, run.end) - run.start;
  const rows: (number | null)[] = [null, null, null, null];
  if (at < 0) return { rows, playing: false, ...(run.via ? { via: run.via } : {}) };
  const tick = at / run.tickSeconds;
  for (const visit of run.visits) {
    if (visit.tick > tick) break;
    rows[visit.column] = visit.row;
  }
  return { rows, playing, ...(run.via ? { via: run.via } : {}) };
}

/**
 * The key a pad's sound table plays under: a linked pad (Stage 4.6a) plays its owner's table,
 * so both show the same playhead.
 */
export function soundTableKey(padId: string, linkOwner: string | null): string {
  return padTableKey(linkOwner ?? padId);
}

export function clearTableRuns(): void {
  runs.clear();
}
