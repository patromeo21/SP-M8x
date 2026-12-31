/**
 * 16-step phrases (owner 2026-12-30), once per project ('m8-v6'). A phrase was up to 64 steps, with a METER and a
 * LOOP per track; now every phrase is 16 rows and HOP and grooves make the rest, as on the M8:
 * - a longer phrase becomes phrases of 16, the first in its place and the others at the end of the list, so no
 *   phrase changes its number;
 * - an odd METER's end and a track's LOOP become HOP 00 on the row after their last;
 * - HOP used to play its own row first. It now takes no time, so a saved one moves a row down.
 */
import type { Pattern, PhraseTrack, ProjectState, TrackerStepItem } from './projectController';
import { PHRASE_STEPS } from '../tracker/timingGrid';
import { defaultPatternSeed } from '../tracker/variation';

const LANES = [['fx', 'fxValue'], ['fx2', 'fx2Value'], ['fx3', 'fx3Value']] as const;

const hopLane = (step: TrackerStepItem) => LANES.findIndex(([code]) => step[code] === 'HOP');
const isFree = (code: unknown) => !code || code === '---' || code === '--';
/** A row with COND, or CHA or NTH beside its commands, hops only on some passes. */
const isSometimes = (step: TrackerStepItem) => Boolean(step.trig) || LANES.some(([code]) => step[code] === 'CHA' || step[code] === 'NTH');

/** Puts HOP `value` on a row nothing plays any more: in `wanted` or the first free FX, else over FX3. */
function writeHop(step: TrackerStepItem, value: number, wanted = 0): TrackerStepItem {
  const lane = [wanted, 0, 1, 2].find((index) => isFree(step[LANES[index][0]])) ?? 2;
  const [code, amount] = LANES[lane];
  const row: TrackerStepItem = { ...step, [code]: 'HOP', [amount]: value };
  // Its old COND, CHA and NTH must not hold the HOP back.
  delete row.trig;
  for (const [other, otherValue] of LANES) {
    if (other === code || (row[other] !== 'CHA' && row[other] !== 'NTH')) continue;
    delete row[other];
    delete row[otherValue];
  }
  return row;
}

function withoutHop(step: TrackerStepItem): TrackerStepItem {
  const row = { ...step };
  for (const [code, value] of LANES) {
    if (row[code] !== 'HOP') continue;
    delete row[code];
    delete row[value];
  }
  return row;
}

/** One track's 16 rows out of `steps`, which played `plays` of them from here on before it went round. */
function pageOf(steps: readonly TrackerStepItem[], plays: number): TrackerStepItem[] {
  const rows = steps.slice(0, PHRASE_STEPS).map((step) => step);
  for (let row = PHRASE_STEPS - 1; row >= 0; row--) {
    const lane = hopLane(rows[row]);
    if (lane < 0 || isSometimes(rows[row])) continue;
    const value = rows[row][LANES[lane][1]] ?? 0;
    if (row < PHRASE_STEPS - 1) {
      rows[row] = withoutHop(rows[row]);
      rows[row + 1] = writeHop(rows[row + 1], value, lane);
    } else if (value === 0) rows[row] = withoutHop(rows[row]);
  }
  if (plays < PHRASE_STEPS && hopLane(rows[plays]) < 0) rows[plays] = writeHop(rows[plays], 0);
  return rows;
}

/**
 * Every phrase as phrases of 16 rows. Phrases that were 16 steps in 4/4 without LOOP or HOP keep every row as it is.
 * Returns, per phrase that had a LOOP, how many of its parts each looping track plays before it goes round.
 */
export function splitPhrases(state: ProjectState): Map<number, (number | undefined)[]> {
  const loopPages = new Map<number, (number | undefined)[]>();
  const { patterns } = state.tracker;
  let nextId = patterns.reduce((most, { id }) => Math.max(most, id), 0) + 1;
  const parts: Pattern[] = [];
  patterns.forEach((pattern, index) => {
    const saved: Omit<Pattern, 'length'> & { length: number; meter?: unknown } = pattern;
    const { length } = saved;
    const pages = Math.ceil(length / PHRASE_STEPS);
    const tracksOf = (page: number): PhraseTrack[] => pattern.tracks.map((track: PhraseTrack & { loop?: unknown }) => {
      const { loop, ...kept } = track;
      const loops = typeof loop === 'number' && loop < length ? loop : null;
      // A track that looped inside the first 16 steps does so in every part.
      const from = loops !== null && loops <= PHRASE_STEPS ? 0 : page * PHRASE_STEPS;
      const plays = (loops ?? length) - from;
      return { ...kept, steps: structuredClone(pageOf(track.steps.slice(from), plays <= 0 ? PHRASE_STEPS : plays)) };
    });
    const looped = pattern.tracks.map((track: PhraseTrack & { loop?: unknown }) =>
      (typeof track.loop === 'number' && track.loop < length ? Math.ceil(track.loop / PHRASE_STEPS) : undefined));
    if (looped.some((count) => count !== undefined)) loopPages.set(index, looped);
    for (let page = 1; page < pages; page++) {
      parts.push({
        id: nextId++, name: `${pattern.name} (part ${page + 1})`, length: PHRASE_STEPS, tracks: tracksOf(page),
        seed: pattern.seed ?? defaultPatternSeed(index), ...(pattern.groove === undefined ? {} : { groove: pattern.groove }),
      });
    }
    pattern.tracks = tracksOf(0);
    pattern.length = PHRASE_STEPS;
    delete saved.meter;
  });
  patterns.push(...parts);
  return loopPages;
}
