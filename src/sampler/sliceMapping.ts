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
/** The phrase note selector runs from C-1 through B-6 (72 notes). */
export const SLICE_NOTES_MAX_SLICE = 72;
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

export type LiveSliceCapture =
  | { kind: 'note'; semitoneOffset: number }
  | { kind: 'command'; lane: 1 | 2 | 3; slice: number }
  | { kind: 'stored'; slice: number };

export function shouldEnableSliceNotesByDefault(
  previousMarkerCount: number,
  nextMarkerCount: number,
  savedSetting: boolean | undefined,
): boolean {
  return previousMarkerCount < 3 && nextMarkerCount >= 3 && savedSetting === undefined;
}

/** Route a live slice hit without replacing an occupied phrase FX cell. */
export function liveSliceCapture(
  slice: number,
  sliceNotes: boolean,
  fxCodes: readonly (string | undefined)[],
): LiveSliceCapture {
  if (sliceIfPresent(slice, MAX_SLICES) === null) throw new RangeError(`Invalid slice number: ${slice}`);
  if (sliceNotes && slice <= SLICE_NOTES_MAX_SLICE) {
    return { kind: 'note', semitoneOffset: slice + C_MINUS_1_OFFSET - 1 };
  }
  const freeLane = [0, 1, 2].find((index) =>
    fxCodes[index] === undefined || fxCodes[index] === '' || fxCodes[index] === '---');
  if (freeLane !== undefined) return { kind: 'command', lane: (freeLane + 1) as 1 | 2 | 3, slice };
  return { kind: 'stored', slice };
}

/** The slice if the pad has it, else null (play nothing). */
export function sliceIfPresent(slice: number | null | undefined, sliceCount: number): number | null {
  if (slice === null || slice === undefined || !Number.isInteger(slice)) return null;
  return slice >= 1 && slice <= sliceCount ? slice : null;
}

/**
 * Which slice a phrase step will play (Stage 4.5e readout), following the same order as playback:
 * an SLI command, then the step's saved slice number, then SLICE NOTES. null = silent (past the
 * last slice); undefined = the step doesn't play a slice.
 */
/** CHR keys remain parked while SLICE NOTES is available for recording sliced hits. */
export const CHR_PARKED = true;

export function plannedSlice(input: {
  commandSlice?: number;
  storedSlice?: number;
  sliceNotes: boolean;
  /** Semitones from C-4, only for a real note (e.g. 'C-1', 'D#3'). */
  noteOffset?: number;
  sliceCount: number;
}): number | null | undefined {
  if (input.commandSlice !== undefined) return sliceIfPresent(input.commandSlice, input.sliceCount);
  if (input.storedSlice !== undefined) return sliceIfPresent(input.storedSlice, input.sliceCount);
  if (input.sliceNotes && input.sliceCount >= 1 && input.noteOffset !== undefined) {
    return sliceIfPresent(noteSliceNumber(input.noteOffset), input.sliceCount);
  }
  return undefined;
}

/** The slice (1-based) holding `frame`, or null outside the slices. */
export function sliceAtFrame(markers: readonly number[], frame: number): number | null {
  for (let index = 0; index < markers.length - 1; index++) {
    if (frame >= markers[index] && frame < markers[index + 1]) return index + 1;
  }
  return null;
}
