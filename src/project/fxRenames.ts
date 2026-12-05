/**
 * SP-M8x Hybrid Music Production Suite
 * fxRenames.ts — Old FX command names to new ones (Stage 4.4e-6a).
 *
 * DL is now ECH (echo throw), PS is now BND (bend), FX3 LF is now LOF, and FL folds into LPF:
 * an old FL value 0-127 (higher = darker) becomes LPF 0 to -127 (down to 4 octaves darker).
 * Saved projects and tables are renamed when they load; playback also reads old names, so
 * nothing goes silent if an old cell slips through.
 */

const RENAMED: Readonly<Record<string, string>> = { DL: 'ECH', PS: 'BND', LF: 'LOF', FL: 'LPF', DR: 'OFF' };

/** One cell's code and value under the new names. Unknown and current codes pass through unchanged. */
export function renameFxCell<V>(code: unknown, value: V): { code: unknown; value: V | number } {
  if (typeof code !== 'string' || !(code in RENAMED)) return { code, value };
  if (code === 'FL') {
    const amount = typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(127, Math.round(value))) : 64;
    return { code: 'LPF', value: -amount };
  }
  return { code: RENAMED[code], value };
}

export function isOldFxName(code: unknown): boolean {
  return typeof code === 'string' && code in RENAMED;
}

type FxCells = {
  fx?: unknown; fxValue?: unknown;
  fx2?: unknown; fx2Value?: unknown;
  fx3?: unknown; fx3Value?: unknown;
};

const PAIRS = [['fx', 'fxValue'], ['fx2', 'fx2Value'], ['fx3', 'fx3Value']] as const;

/**
 * A step, event or table row with its FX cells renamed. Returns the same object when nothing
 * needed renaming, so callers can tell whether anything changed.
 */
export function renameFxCells<T extends FxCells>(cells: T): T {
  if (!PAIRS.some(([code]) => isOldFxName(cells[code]))) return cells;
  const next: FxCells = { ...cells };
  for (const [codeKey, valueKey] of PAIRS) {
    if (!isOldFxName(cells[codeKey])) continue;
    const renamed = renameFxCell(cells[codeKey], cells[valueKey]);
    next[codeKey] = renamed.code;
    // A value-less FL still needs its LPF amount; other value-less cells stay value-less.
    if (cells[valueKey] !== undefined || cells[codeKey] === 'FL') next[valueKey] = renamed.value;
  }
  return next as T;
}
