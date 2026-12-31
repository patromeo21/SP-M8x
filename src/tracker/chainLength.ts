/** How long a chain lasts, for HOLD: STEPS on the song screen (step 2, owner 2026-12-30). */
import type { ProjectState } from '../project/projectController';
import { normalizeGrooves, phraseRows } from './grooves';
import { straightTicks } from './halfTime';
import { cellsOf, isSometimes } from './lanePass';
import { chainPhrases, savedPhrase } from './songGrid';
import { PHRASE_STEPS } from './timingGrid';

/**
 * Steps of straight 16ths a chain takes, with its HOPs, grooves and GRVs; two chains of the same number stay together. A
 * command that plays only on some passes (COND, CHA, NTH) is left out.
 */
export function chainSteps(state: Pick<ProjectState, 'tracker' | 'settings'>, chain: number): number {
  const grooves = normalizeGrooves(state.settings.grooves);
  const song = phraseRows(grooves[state.settings.defaultGroove ?? 0]);
  const even = song.reduce((sum, ticks) => sum + ticks, 0) / song.filter((ticks) => ticks > 0).length;
  let ticks = 0;
  let start = 0;
  let held: { rows: readonly number[]; byPhrase: boolean } | null = null;
  for (const { phrase } of chainPhrases(state.tracker, chain)) {
    const saved = savedPhrase(state.tracker, phrase);
    const own = saved?.track.groove ?? saved?.pattern.groove;
    if (own !== undefined) held = { rows: grooves[own], byPhrase: true };
    else if (held?.byPhrase) held = null;
    const swings = saved?.track.pocket?.swing !== undefined;
    let from = 0;
    let next = 0;
    for (let row = start; row < PHRASE_STEPS; row++) {
      const step = saved?.track.steps[row];
      const command = (code: string) => {
        const lane = step ? cellsOf(step).findIndex((cell) => cell.code === code) : -1;
        return step && lane >= 0 && !isSometimes(step, lane) ? cellsOf(step)[lane].value : undefined;
      };
      const lasts = () => {
        const length: number = held && !(held.byPhrase && swings) ? held.rows[(row - from) % held.rows.length] : song[row];
        return swings && !(held && !held.byPhrase) && length > 0 ? even : length;
      };
      if (lasts() === 0) continue;
      const hop = command('HOP');
      if (hop === 0xff) return ticks / straightTicks(state.settings);
      if (hop !== undefined) {
        next = hop % PHRASE_STEPS;
        break;
      }
      const groove = command('GRV');
      if (groove !== undefined && grooves[groove]) {
        held = { rows: grooves[groove], byPhrase: false };
        from = row;
      }
      ticks += lasts();
    }
    start = next;
  }
  return ticks / straightTicks(state.settings);
}
