/**
 * FILL (owner 2026-12-31, the M8's interpolate): the rows between two values of one table column get the values in
 * between. `column`: 0 = N, 1 = V, 2-4 = FX1-FX3.
 */
import type { TableStep } from '../project/projectController';
import { commandInfo } from './commandRegistry';

const LANES = [['fx', 'fxValue', 'fx1Flow'], ['fx2', 'fx2Value', 'fx2Flow'], ['fx3', 'fx3Value', 'fx3Flow']] as const;

/** What FILL writes on the rows between `from` and `to`; null when the two ends do not make a line. */
export function fillBetween(steps: readonly TableStep[], from: number, to: number, column: number): [number, Partial<TableStep>][] | null {
  const first = steps[from];
  const last = steps[to];
  if (!first || !last || to - from < 2) return null;
  const line = (a: number, b: number, write: (value: number) => Partial<TableStep>) =>
    Array.from({ length: to - from - 1 }, (_, at): [number, Partial<TableStep>] => [from + at + 1, write(Math.round(a + ((b - a) * (at + 1)) / (to - from)))]);
  if (column === 0) return first.pitch === null || last.pitch === null ? null : line(first.pitch, last.pitch, (pitch) => ({ pitch }));
  if (column === 1) return first.volume === null || last.volume === null ? null : line(first.volume, last.volume, (volume) => ({ volume }));
  const lane = LANES[column - 2];
  if (!lane) return null;
  const [codeKey, valueKey, flowKey] = lane;
  const code = first[codeKey];
  const info = commandInfo(code);
  if (!info || first[flowKey] || last[flowKey] || last[codeKey] !== code || info.valueKind === 'xy') return null;
  return line(first[valueKey] ?? info.defaultValue, last[valueKey] ?? info.defaultValue,
    (value) => ({ [codeKey]: code, [valueKey]: value, [flowKey]: undefined, ...(codeKey === 'fx' ? { reset: false } : {}) }));
}
