/**
 * REC QUANT (Stage 6 step 5b, owner-approved 2026-12-14/15): Koala / MPC-style record quantize.
 * A recorded hit (and a recorded let-go OFF) snaps to the nearest grid point while recording only, and
 * is written as a normal step plus MTT, so it can still be nudged by hand. OFF keeps the raw 48ths.
 *
 * The grid follows the groove: positions are counted in steps as the phrase plays them, so 1/16 lands
 * on the swung steps and finer grids split each swung step evenly. MTT counts fixed 1/8 ticks (groove
 * parity A2), so the hit's row lengths (rowUnits: the row before, its row, the next) turn it into a
 * share of its step and back. A track on its own GRV records onto its own rows, so it follows its own groove.
 *
 * Prior-art check: the same snapping math as Koala / MPC record quantize; nothing worth importing.
 */
import { clampMtt, MTT_PER_STEP, NEAR_ROWS } from './timingGrid';

const STRAIGHT_ROWS: readonly [number, number, number] = [MTT_PER_STEP, MTT_PER_STEP, MTT_PER_STEP];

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

/** REC BARS (owner 2026-12-31): how many bars a recording on an empty track makes, 1, 2 or 4; saved on this device like REC QUANT. */
export const REC_BARS_OPTIONS = [1, 2, 4] as const;
export type RecBars = typeof REC_BARS_OPTIONS[number];
const BARS_KEY = 'spm8x.recBars';

export function savedRecBars(): RecBars {
  try {
    const raw = typeof localStorage === 'undefined' ? null : Number(localStorage.getItem(BARS_KEY));
    return REC_BARS_OPTIONS.find((bars) => bars === raw) ?? 1;
  } catch {
    return 1;
  }
}

export function saveRecBars(value: RecBars): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(BARS_KEY, String(value));
  } catch {
    // Storage blocked: the setting lasts for this session only.
  }
}

/**
 * A recorded position snapped to the grid. A snap past the phrase's last step wraps to row 00 (the
 * next pass), the way a late hit at the end of the bar lands on the downbeat.
 */
export function quantizeRecordPosition(
  step: number, mtt: number, length: number, grid: RecQuant,
  rowUnits: readonly [number, number, number] = STRAIGHT_ROWS,
): { step: number; subTickOffset: number } {
  const safeLength = Math.max(1, Math.floor(length));
  if (grid === 'off') return { step, subTickOffset: clampMtt(mtt) };
  const [before, here, after] = rowUnits.map((units) => (Number.isFinite(units) && units > 0 ? units : 0));
  const size = REC_QUANT_STEPS[grid];
  const nudge = clampMtt(mtt);
  // A late MTT is a share of its own row; an early one, of the row before (where it sounds).
  const share = nudge >= 0 ? (here > 0 ? nudge / here : 0) : (before > 0 ? nudge / before : 0);
  const snapped = Math.round((step + share) / size) * size;
  let row = Math.floor(snapped + 1e-9);
  const fraction = Math.max(0, snapped - row);
  const rowLength = row === step - 1 ? before : row === step ? here : row === step + 1 ? after : MTT_PER_STEP;
  let offset = Math.round(fraction * rowLength);
  if (rowLength > 0 && offset >= rowLength) {
    row += 1;
    offset = 0;
  }
  row = ((row % safeLength) + safeLength) % safeLength;
  return { step: row, subTickOffset: offset };
}

/** A multiple of every grid, so a snap near step 0 has room on both sides. */
const CLEAR = 64;

/**
 * A hit while a track plays: it snaps to the grid you hear, counted from `gridStep`, and lands on the row the track
 * plays there. `near` = the rows it plays around the hit, in order, the hit's own in the middle; a HOP or a groove row
 * of 00 makes that another row than the next one down.
 */
export function quantizeOnRows(
  mtt: number, gridStep: number, near: readonly number[], grid: RecQuant,
  rowUnits: readonly [number, number, number] = STRAIGHT_ROWS,
): { step: number; subTickOffset: number } {
  const from = (gridStep % CLEAR) + CLEAR;
  const snapped = quantizeRecordPosition(from, mtt, CLEAR * 4, grid, rowUnits);
  const away = Math.max(-NEAR_ROWS, Math.min(NEAR_ROWS, snapped.step - from));
  return { step: near[NEAR_ROWS + away], subTickOffset: snapped.subTickOffset };
}

/**
 * Stage 6 step 5d (owner 2026-12-15): how close (in MTT) a recorded hit must be to the same pad's hit
 * on that step to replace it. With a grid on, hits snap, so only the same grid point replaces (0);
 * raw recording replaces within ±06 (about 22 ms at 83.4 BPM). Further apart, the hit stacks.
 */
export const RAW_REPLACE_WINDOW = 6;

/** With HALF on an MTT unit is half as long, so the window counts twice as many. */
export function replaceWindowFor(grid: RecQuant, halfTime = false): number {
  return grid === 'off' ? RAW_REPLACE_WINDOW * (halfTime ? 2 : 1) : 0;
}
