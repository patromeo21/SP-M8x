import type { SampleRange } from './sampleRange';

export function clampLoopStartNorm(value: number, startNorm: number, endNorm: number): number {
  const start = Number.isFinite(startNorm) ? Math.max(0, Math.min(1, startNorm)) : 0;
  const end = Number.isFinite(endNorm) ? Math.max(start, Math.min(1, endNorm)) : start;
  const position = Number.isFinite(value) ? value : start;
  return Math.max(start, Math.min(end, position));
}

export function loopStartFrameFromNorm(norm: number, length: number, range: SampleRange): number {
  if (!Number.isSafeInteger(length) || length <= 0) return range.start;
  const boundedNorm = clampLoopStartNorm(norm, range.start / length, range.end / length);
  return Math.max(range.start, Math.min(range.end - 1, Math.round(boundedNorm * length)));
}

export function markerRangeAtPointer(
  original: SampleRange,
  edge: 'start' | 'end',
  origin: number,
  startX: number,
  clientX: number,
  viewLength: number,
  width: number,
  length: number,
): SampleRange {
  if (clientX === startX || width <= 0 || length <= 0) return original;
  const frame = Math.max(0, Math.min(length, origin + Math.round((clientX - startX) * viewLength / width)));
  return edge === 'start'
    ? { ...original, start: Math.min(frame, original.end - 1) }
    : { ...original, end: Math.max(frame, original.start + 1) };
}

export function intermediateMarkerFrameAtPointer(
  neighbors: SampleRange,
  origin: number,
  startX: number,
  clientX: number,
  viewStart: number,
  viewEnd: number,
  viewLength: number,
  width: number,
  length: number,
): number {
  if (length <= 0) return origin;
  const minFrame = Math.max(0, Math.min(length, neighbors.start + 1));
  const maxFrame = Math.max(minFrame, Math.min(length, neighbors.end - 1));
  if (clientX === startX || width <= 0) {
    return Math.max(minFrame, Math.min(maxFrame, origin));
  }
  const visibleLength = Math.max(0, Math.min(length, viewEnd) - Math.max(0, viewStart));
  const frameScale = Math.min(Math.max(0, viewLength), visibleLength);
  const frame = origin + Math.round((clientX - startX) * frameScale / width);
  return Math.max(minFrame, Math.min(maxFrame, frame));
}
