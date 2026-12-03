/**
 * Import normalization (Stage 3.5): a sample is peak-normalized once on file
 * import. The audio itself is never rewritten; the result is a gain factor
 * stored with the pad and applied at the pad gain stage.
 */

/** Target peak after normalization: -1 dBFS, leaving headroom for interpolation. */
export const NORMALIZE_TARGET_PEAK = 10 ** (-1 / 20);
/** Gain limits: at most +24 dB of boost or cut, so near-silent files are not blown up. */
export const NORMALIZE_MIN_GAIN = 1 / 16;
export const NORMALIZE_MAX_GAIN = 16;
const SILENCE_PEAK = 1e-5;

export interface PeakSource {
  numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

export function samplePeak(buffer: PeakSource): number {
  let peak = 0;
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < data.length; i++) {
      const value = Math.abs(data[i]);
      if (value > peak) peak = value;
    }
  }
  return peak;
}

/** Gain that brings the sample's peak to the target; 1 for silent or invalid audio. */
export function computeNormalizeGain(buffer: PeakSource): number {
  const peak = samplePeak(buffer);
  if (!Number.isFinite(peak) || peak < SILENCE_PEAK) return 1;
  return Math.min(NORMALIZE_MAX_GAIN, Math.max(NORMALIZE_MIN_GAIN, NORMALIZE_TARGET_PEAK / peak));
}

/** Validates a stored gain; anything missing or invalid means "not normalized" (1). */
export function sanitizeNormalizeGain(gain: unknown): number {
  if (typeof gain !== 'number' || !Number.isFinite(gain)) return 1;
  return Math.min(NORMALIZE_MAX_GAIN, Math.max(NORMALIZE_MIN_GAIN, gain));
}
