/** Where a track's phrase ends when HOP makes it shorter than its 16 rows, for the screens that show it. */
import type { TrackerStepItem } from '../project/projectController';
import { cellsOf, isSometimes } from './lanePass';
import { PHRASE_STEPS } from './timingGrid';

/** The rows a track plays before it goes round: up to a HOP that always hops, unless one of its HOPs leads past it. */
export function rowsPlayed(steps: readonly TrackerStepItem[]): number {
  const hops = steps.slice(0, PHRASE_STEPS).flatMap((step, row) => {
    const lane = cellsOf(step).findIndex(({ code }) => code === 'HOP');
    return lane < 0 ? [] : [{ row, to: cellsOf(step)[lane].value, sure: !isSometimes(step, lane) }];
  });
  const end = hops.find(({ row, sure }) => sure && row > 0)?.row;
  if (end === undefined) return PHRASE_STEPS;
  return hops.some(({ row, to }) => row <= end && to !== 0xff && to % PHRASE_STEPS > end) ? PHRASE_STEPS : end;
}
