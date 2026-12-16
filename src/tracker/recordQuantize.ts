/**
 * REC QUANT (Stage 6 step 5b, owner-approved 2026-12-14/15): Koala / MPC-style record quantize.
 * A recorded hit (and a recorded let-go OFF) snaps to the nearest grid point while recording only, and
 * is written as a normal step plus MTT, so it can still be nudged by hand. OFF keeps the raw 48ths.
 *
 * The grid follows the groove: positions are counted in steps as the phrase plays them (a hit's MTT
 * is already a share of its own, grooved step), so 1/16 lands on the swung steps and finer grids split
 * each swung step evenly. A track on its own GRV records onto its own rows, so it follows its own groove.
 *
 * Prior-art check: the same snapping math as Koala / MPC record quantize; nothing worth importing.
 */
import { clampMtt, MTT_PER_STEP } from './timingGrid';

export type RecQuant = 'off' | '1/4' | '1/8' | '1/16' | '1/32' | '1/64' | '1/128' | '1/8T' | '1/16T' | '1/32T';

/** Grid size in steps (one step = a 1/16 at the default 16 steps per bar). */
export const REC_QUANT_STEPS: Readonly<Record<Exclude<RecQuant, 'off'>, number>> = {
  '1/4': 4,
  '1/8': 2,
  '1/16': 1,
  '1/32': 1 / 2,
  '1/64': 1 / 4,
  '1/128': 1 / 8,
  '1/8T': 4 / 3,
  '1/16T': 2 / 3,
  '1/32T': 1 / 3,
};

export const REC_QUANT_OPTIONS: readonly RecQuant[] = ['off', '1/4', '1/8', '1/16', '1/32', '1/64', '1/128', '1/8T', '1/16T', '1/32T'];
/** Owner 2026-12-15: 1/16, what SP and MPC users expect on first record. */
export const REC_QUANT_DEFAULT: RecQuant = '1/16';

const STORAGE_KEY = 'spm8x.recQuant';

export function isRecQuant(value: unknown): value is RecQuant {
  return typeof value === 'string' && (REC_QUANT_OPTIONS as readonly string[]).includes(value);
}

/** The REC QUANT setting saved on this device (a recording habit, like Koala's), or the default. */
export function savedRecQuant(): RecQuant {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY);
    return isRecQuant(raw) ? raw : REC_QUANT_DEFAULT;
  } catch {
    return REC_QUANT_DEFAULT;
  }
}

export function saveRecQuant(value: RecQuant): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // Storage blocked: the setting lasts for this session only.
  }
}

/**
 * A recorded position snapped to the grid. A snap past the phrase's last step wraps to row 00 (the
 * next pass), the way a late hit at the end of the bar lands on the downbeat.
 */
export function quantizeRecordPosition(step: number, mtt: number, length: number, grid: RecQuant): { step: number; subTickOffset: number } {
  const safeLength = Math.max(1, Math.floor(length));
  if (grid === 'off') return { step, subTickOffset: clampMtt(mtt) };
  const size = REC_QUANT_STEPS[grid];
  const position = step + clampMtt(mtt) / MTT_PER_STEP;
  const snapped = Math.round(position / size) * size;
  // Exact grid points in 48ths (every grid here lands on whole 48ths).
  const positions = Math.round(snapped * MTT_PER_STEP);
  let row = Math.floor(positions / MTT_PER_STEP);
  const offset = positions - row * MTT_PER_STEP;
  row = ((row % safeLength) + safeLength) % safeLength;
  return { step: row, subTickOffset: offset };
}

/**
 * Stage 6 step 5d (owner 2026-12-15): how close (in MTT) a recorded hit must be to the same pad's hit
 * on that step to replace it. With a grid on, hits snap, so only the same grid point replaces (0);
 * raw recording replaces within ±06 (about 22 ms at 83.4 BPM). Further apart, the hit stacks.
 */
export const RAW_REPLACE_WINDOW = 6;

export function replaceWindowFor(grid: RecQuant): number {
  return grid === 'off' ? RAW_REPLACE_WINDOW : 0;
}
