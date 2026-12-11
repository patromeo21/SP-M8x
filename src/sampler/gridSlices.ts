import { percentFromFrame, rangeFromPercent } from './sampleRange';

export function gridSliceMarkers(startPct: number, endPct: number, length: number, count: number): number[] {
  if (!Number.isInteger(count) || count < 2 || count > 128) throw new Error('Choose 2 to 128 slices.');
  const { start, end } = rangeFromPercent(startPct, endPct, length);
  if (end - start < count) throw new Error('Selected region has fewer frames than slices.');
  return Array.from({ length: count + 1 }, (_, index) => start + Math.floor(index * (end - start) / count));
}

export function sliceRange(markers: readonly number[], sliceIndex: number, length: number): { start: number; end: number; index: number } | null {
  if (!Number.isInteger(sliceIndex) || sliceIndex < 1 || markers.length < 2) return null;
  const index = Math.min(sliceIndex, markers.length - 1);
  const start = markers[index - 1];
  const end = markers[index];
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > length || start >= end) return null;
  return { start, end, index };
}

export function gridSliceRanges(startPct: number, endPct: number, length: number, count: number) {
  const markers = gridSliceMarkers(startPct, endPct, length, count);
  return Array.from({ length: count }, (_, index) => ({
    startPct: percentFromFrame(markers[index], length),
    endPct: percentFromFrame(markers[index + 1], length),
  }));
}

/**
 * S5 (2026-12-11): fit a pad's slice markers to a new start/end, so what plays matches what is
 * drawn. Evenly cut markers (each gap within one frame of the average) are re-cut evenly with the
 * same count; hand-placed markers keep their positions and any outside the new range are dropped.
 * Returns the markers unchanged when the range is the same or there are no slices.
 */
export function refitSliceMarkers(markers: readonly number[], start: number, end: number): number[] {
  if (markers.length < 2 || end <= start) return [...markers];
  if (markers[0] === start && markers[markers.length - 1] === end) return [...markers];
  const count = markers.length - 1;
  const span = markers[markers.length - 1] - markers[0];
  const even = count >= 2 && span > 0 && markers.every((frame, index) =>
    Math.abs(frame - (markers[0] + Math.floor((index * span) / count))) <= 1);
  if (even && end - start >= count) {
    return Array.from({ length: count + 1 }, (_, index) => start + Math.floor((index * (end - start)) / count));
  }
  const inside = markers.slice(1, -1).filter((frame) => frame > start && frame < end);
  return [start, ...inside, end];
}
