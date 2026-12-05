/**
 * SP-M8x Hybrid Music Production Suite
 * sliceMapping.ts — Which slice a pad or a note plays (Stage 4.5b).
 *
 * SP/EP way (SLI mode): the four banks are slices 1-64 (A1 = 1 ... D16 = 64); PAGE 2 is 65-128.
 * M8 way (SLICE NOTES): C-1 is slice 1, C#1 slice 2, and so on up, each at its own pitch.
 * A pad or note past the last slice plays nothing, so the layout never shifts.
 */

import { MAX_SLICES } from './sliceEdit';

const BANKS = ['A', 'B', 'C', 'D'];
export const PADS_PER_SLICE_PAGE = 64;
export const SLICE_PAGES = MAX_SLICES / PADS_PER_SLICE_PAGE;
/** Semitones from C-4 (offset 0) down to C-1, the M8's slice 1. */
const C_MINUS_1_OFFSET = -36;
/** Where the CHR root jumps when SLICE NOTES turns on, so the first key is slice 1. */
export const SLICE_NOTES_ROOT_OFFSET = C_MINUS_1_OFFSET;

/** Slice number (1-128) for a pad in SLI mode, or null for a pad id it can't read. */
export function padSliceNumber(padId: string, page = 0): number | null {
  const match = /^([A-D])(\d{1,2})$/.exec(padId);
  if (!match) return null;
  const pad = Number(match[2]);
  if (pad < 1 || pad > 16) return null;
  const safePage = Math.max(0, Math.min(SLICE_PAGES - 1, Math.floor(page)));
  return safePage * PADS_PER_SLICE_PAGE + BANKS.indexOf(match[1]) * 16 + pad;
}

/** Slice number for a note in SLICE NOTES mode, from its semitone offset to C-4 (C-1 = 1). */
export function noteSliceNumber(semitoneOffset: number): number {
  return Math.round(semitoneOffset) - C_MINUS_1_OFFSET + 1;
}

/** The slice if the pad has it, else null (play nothing). */
export function sliceIfPresent(slice: number | null | undefined, sliceCount: number): number | null {
  if (slice === null || slice === undefined || !Number.isInteger(slice)) return null;
  return slice >= 1 && slice <= sliceCount ? slice : null;
}
