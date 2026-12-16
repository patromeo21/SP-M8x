/**
 * Import normalization (Stage 3.5): a sample is peak-normalized once on file
 * import. The audio itself is never rewritten; the result is a gain factor
 * stored with the pad and applied at the pad gain stage.
 */

/**
 * Target peak after normalization (owner 2026-12-15, master headroom step): -12 dBFS,
 * MPC / SP-style headroom so several tracks can hit together without slamming the master.
 */
export const NORMALIZE_TARGET_DB = -12;
export const NORMALIZE_TARGET_PEAK = 10 ** (NORMALIZE_TARGET_DB / 20);
/** Saves made before the headroom step normalized to -1 dBFS and carry no target. */
export const LEGACY_NORMALIZE_TARGET_DB = -1;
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

/**
 * Brings a saved pad's normalization gain to today's target. A gain saved without a
 * target was made for -1 dBFS, so it is lowered by 11 dB; a missing gain stays missing
 * (the pad was never normalized, so it plays at its file level).
 */
export function migrateNormalizeGain(gain: number | undefined, targetDb: number | undefined): number | undefined {
  if (gain === undefined) return undefined;
  const savedTarget = typeof targetDb === 'number' && Number.isFinite(targetDb) ? targetDb : LEGACY_NORMALIZE_TARGET_DB;
  return sanitizeNormalizeGain(sanitizeNormalizeGain(gain) * 10 ** ((NORMALIZE_TARGET_DB - savedTarget) / 20));
}
