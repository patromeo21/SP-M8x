/**
 * SP-M8x Hybrid Music Production Suite
 * sliceEdit.ts — Adding and removing slice cuts by hand (Stage 4.5a).
 *
 * Markers are the full boundary list [start, cut, cut, ..., end] in sample frames, so N slices
 * have N + 1 markers. An empty list means the pad has no slices. A pad holds up to 128 slices.
 */

export const MAX_SLICES = 128;
export const MAX_SLICE_MARKERS = MAX_SLICES + 1;

/** Equal-slice counts offered on the SAMPLE screen (EVEN). */
export const EVEN_SLICE_COUNTS: readonly number[] = [
  2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 24, 32, 48, 64, 96, 128,
];

/**
 * Adds a cut at `frame` inside the trimmed range. With no slices yet, the first cut makes two.
 * Returns null when the cut can't go there: outside the range, on an existing cut, or past 128.
 */
export function addSliceMarker(markers: readonly number[], frame: number, rangeStart: number, rangeEnd: number): number[] | null {
  const cut = Math.round(frame);
  if (!Number.isSafeInteger(cut)) return null;
  const boundaries = markers.length >= 2 ? [...markers] : [rangeStart, rangeEnd];
  const first = boundaries[0];
  const last = boundaries[boundaries.length - 1];
  if (cut <= first || cut >= last) return null;
  if (boundaries.includes(cut)) return null;
  if (boundaries.length >= MAX_SLICE_MARKERS) return null;
  boundaries.push(cut);
  boundaries.sort((a, b) => a - b);
  return boundaries;
}

/**
 * Removes interior cut `index` (1 .. markers.length - 2). Removing the last cut leaves one slice,
 * which is no slicing at all, so the list empties.
 */
export function removeSliceMarker(markers: readonly number[], index: number): number[] | null {
  if (!Number.isInteger(index) || index < 1 || index > markers.length - 2) return null;
  const next = markers.filter((_, position) => position !== index);
  return next.length <= 2 ? [] : next;
}

/** The interior cut nearest to `frame`, as an index into markers, or null when there are none. */
export function nearestSliceMarker(markers: readonly number[], frame: number): number | null {
  let best: number | null = null;
  for (let index = 1; index < markers.length - 1; index++) {
    if (best === null || Math.abs(markers[index] - frame) < Math.abs(markers[best] - frame)) best = index;
  }
  return best;
}

/** Cut lines closer than this on screen can't be grabbed, so pinch and scroll reach the waveform. */
export const CUT_GRAB_MIN_PX = 24;
/** Slice numbers closer than this on screen are thinned out so they never overlap. */
export const SLICE_LABEL_MIN_PX = 18;

/** The narrowest slice on screen, in pixels, among slices that are at least partly in view. */
export function narrowestSlicePx(boundaries: readonly number[], viewStart: number, viewLength: number, widthPx: number): number {
  if (boundaries.length < 3 || viewLength <= 0 || widthPx <= 0) return Infinity;
  const viewEnd = viewStart + viewLength;
  let narrowest = Infinity;
  for (let index = 0; index < boundaries.length - 1; index++) {
    if (boundaries[index + 1] < viewStart || boundaries[index] > viewEnd) continue;
    narrowest = Math.min(narrowest, (boundaries[index + 1] - boundaries[index]) * widthPx / viewLength);
  }
  return narrowest;
}

/** Show every Nth slice number (1, 2, 4, 8 …) so numbers sit at least SLICE_LABEL_MIN_PX apart. */
export function sliceLabelStride(narrowestPx: number): number {
  if (!Number.isFinite(narrowestPx)) return 1;
  let stride = 1;
  while (narrowestPx * stride < SLICE_LABEL_MIN_PX && stride < MAX_SLICES) stride *= 2;
  return stride;
}
