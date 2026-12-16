/**
 * Stage 6 step 6b (owner 2026-12-15): COND keeps A:B and FILL only; its % goes. A saved COND %
 * becomes M8's CHA at the same odds, so a hat that played 50% of the time still does.
 *
 * CHA's X digit gates the hit and the lanes to its left, Y the lanes to its right (0 never, F always),
 * so CHA goes in the last empty FX lane (FX3 when free) with X = Y = the odds in sixteenths:
 * the whole step plays or sits out, as COND % did. A step that already has a CHA, or no empty lane,
 * drops the % (it plays every time). Prior-art check: M8 CHA semantics; own code.
 */

type CondCells = {
  trig?: unknown;
  fx?: unknown; fxValue?: unknown;
  fx2?: unknown; fx2Value?: unknown;
  fx3?: unknown; fx3Value?: unknown;
};

const PAIRS = [['fx', 'fxValue'], ['fx2', 'fx2Value'], ['fx3', 'fx3Value']] as const;

const isEmptyCell = (code: unknown): boolean => code === undefined || code === null || code === '' || code === 'OFF' || code === '00';

/** COND % (0-100) to one CHA digit (0-F). */
export function chanceDigitFromPercent(percent: number): number {
  const p = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 100;
  return Math.round((p / 100) * 15);
}

/** The step with its COND % moved to CHA (same object when it has none). */
export function condPercentToCha<T extends CondCells>(step: T): T {
  const trig = step.trig;
  if (!trig || typeof trig !== 'object' || Array.isArray(trig) || !('probability' in trig)) return step;
  const { probability, ...rest } = trig as Record<string, unknown>;
  const next: CondCells = { ...step };
  if (Object.keys(rest).length > 0) next.trig = rest;
  else delete next.trig;
  if (typeof probability !== 'number' || !Number.isFinite(probability) || probability >= 100) return next as T;
  const hasCha = PAIRS.some(([code]) => step[code] === 'CHA');
  let lane = -1;
  for (let index = PAIRS.length - 1; index >= 0 && !hasCha; index--) {
    if (isEmptyCell(step[PAIRS[index][0]])) {
      lane = index;
      break;
    }
  }
  if (lane < 0) return next as T;
  const digit = chanceDigitFromPercent(probability);
  const [codeKey, valueKey] = PAIRS[lane];
  next[codeKey] = 'CHA';
  next[valueKey] = (digit << 4) | digit;
  return next as T;
}
