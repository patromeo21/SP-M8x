/**
 * METER was a phrase setting for two days (2026-12-27 to 12-29), before grooves with rows of 00 and HOP took over its
 * work. Saves from then still carry it until they become 16-step phrases (phraseMigration.ts).
 */
const BAR_STEPS: Readonly<Record<string, number>> = {
  '4/4': 16, '3/4': 12, '6/8': 12, '5/8': 10, '7/8': 14, '9/8': 18, '5/4': 20, '12/8': 24, '11/8': 22, '7/4': 28,
};

/** Checks a saved METER; one that does not fit the phrase's length goes, and the phrase keeps its steps in 4/4. */
export function cleanSavedMeter(phrase: { length: number; meter?: unknown }): boolean {
  const bars: readonly unknown[] = Array.isArray(phrase.meter) ? phrase.meter : [];
  const steps = bars.reduce<number>((sum, bar) => {
    const sig = typeof bar === 'object' && bar !== null && 'sig' in bar && typeof bar.sig === 'string' ? bar.sig : '';
    return sum + (BAR_STEPS[sig] ?? Number.NaN);
  }, 0);
  if (steps > 0 && steps === phrase.length && steps <= 64) return true;
  delete phrase.meter;
  if (Number.isInteger(phrase.length) && phrase.length > 0) phrase.length = Math.min(64, Math.ceil(phrase.length / 16) * 16);
  return false;
}
