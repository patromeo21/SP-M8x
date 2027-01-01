/**
 * SP-M8x Hybrid Music Production Suite
 * tablePlayhead.ts — Where each table column is playing right now, for the table window (Stage 4.4d-3b).
 *
 * Every note that runs a TRIG table records its row timeline here; the table window reads it
 * against the audio clock. Display only: nothing here changes the sound.
 */

import { instrumentTableLength } from '../project/instruments';
import type { TableStep } from '../project/projectController';
import { buildTrigTableTimeline, type Playheads, type TableHit, type TableVisit } from './tableModulation';

interface TableRun {
  start: number;
  end: number;
  tickSeconds: number;
  visits: TableVisit[];
  /** Who is driving it, e.g. "A1 · STEP 05 · TBX" (Stage 4.6d). */
  via?: string;
}

/** Per table, oldest first: hits are planned ahead, so the one still heard stays until the next one starts. */
const runs = new Map<string, TableRun[]>();
const KEPT_RUNS = 64;

/** TIC 00 on pads played by hand: where each sound's table is after its last hit; PLAY starts them again. */
export const livePadHits = new Map<number, Playheads>();

function keepRun(key: string, run: TableRun): void {
  const before = (runs.get(key) ?? []).filter((item) => item.start < run.start);
  runs.set(key, [...before.slice(1 - KEPT_RUNS), run]);
}

export const padTableKey = (padId: string): string => `pad:${padId}`;
export const freeTableKey = (tableId: number): string => `free:${tableId}`;

/** Records the timeline of a TRIG table started at audio time `start`. The newest note heard wins. */
export function recordTableRun(
  key: string,
  table: { start?: string; steps: TableStep[]; length?: number } | null | undefined,
  tic: number,
  start: number,
  tickSeconds: number,
  windowSeconds: number,
  via?: string,
  hit?: TableHit,
): void {
  if (!table || table.steps.length === 0) return;
  if (!Number.isFinite(start) || !(tickSeconds > 0) || !(windowSeconds > 0)) return;
  const visits = buildTrigTableTimeline(table.steps, instrumentTableLength(table), tic, tickSeconds, windowSeconds, hit);
  if (visits.length === 0) return;
  keepRun(key, { start, end: start + windowSeconds, tickSeconds, visits, ...(via ? { via } : {}) });
}

/** The same for a table that runs on (TBX): the rows it passes while a hit sounds, from the one it is on. */
export function recordTableVisits(key: string, visits: TableVisit[], start: number, tickSeconds: number, windowSeconds: number, via: string): void {
  if (visits.length > 0 && Number.isFinite(start)) keepRun(key, { start, end: start + windowSeconds, tickSeconds, visits, via });
}

/**
 * The row each column is on at audio time `now` (column 0 = pitch/volume, 1-3 = FX1-FX3),
 * or null when nothing is playing. `last` is the last row shown, kept after the note ends
 * so a paused view stays on its page.
 */
export function tableRowsAt(key: string, now: number): { rows: (number | null)[]; playing: boolean; via?: string } | null {
  const planned = runs.get(key);
  if (!planned) return null;
  const run = [...planned].reverse().find((item) => item.start <= now) ?? planned[0];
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
