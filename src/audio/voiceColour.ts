/**
 * SP-M8x Hybrid Music Production Suite
 * voiceColour.ts — Per-hit BC degrade (Stage 4.4e-6b; step 6b: LOF retired, BC is the degrade).
 *
 * BC moves the whole block together: as it rises the hit gets darker, a little driven and crushed,
 * down to 4 bits at FF (SP-404 lo-fi feel in one command).
 *
 * Only a hit that uses BC (on its step or in its table) gets this small block, so other
 * hits cost nothing. Every change is a gain or filter move, so table rows can be scheduled ahead
 * on the audio clock. The block:
 *
 *   in -> darken (low-pass) -> drive -> soft saturation -> trim -> crush pre-gain
 *      -> fixed 12-bit quantizer -> crush post-gain -> out
 *
 * Crush depth comes from the pre-gain: the quantizer has fixed 12-bit steps, so shrinking the
 * signal into it (and growing it back after) makes the steps coarser, down to 4 bits, with no
 * curve swap. True sample-rate reduction (aliasing) is parked for the DSP stage.
 */

/** Quantizer resolution: 4096 levels across -1..1 (12 bits). */
const QUANTIZER_BITS = 12;
const QUANTIZER_LEVELS = 2 ** QUANTIZER_BITS;
/** Curve points: 4 per quantizer level so the steps stay sharp. */
const QUANTIZER_POINTS = QUANTIZER_LEVELS * 4 + 1;
const SATURATION_POINTS = 2049;
const RAMP_TC = 0.004;

/** LOF darkens from 18 kHz down to 2.5 kHz at full. */
export const LOF_MAX_HZ = 18000;
export const LOF_MIN_HZ = 2500;

export interface ColourParams {
  /** Low-pass cutoff in Hz. */
  cutoffHz: number;
  /** Gain into the soft saturation (1 = clean for normal levels). */
  drive: number;
  /** Effective bit depth, 12 (clean) down to 4. */
  bits: number;
  /** Gain into the quantizer: 2^bits / 4096. The post-gain is its inverse. */
  crushGain: number;
}

const unit = (value: number): number => Math.max(0, Math.min(127, Number.isFinite(value) ? value : 0)) / 127;

/**
 * Block settings for a LOF value and a BC value (0-127 each; 0 = off).
 * LOF: darker, a little driven and down to 8 bits. BC: down to 4 bits. The rougher one wins.
 */
export function colourParams(lof: number, bc: number): ColourParams {
  const l = unit(lof);
  const b = unit(bc);
  const bits = Math.min(QUANTIZER_BITS - 4 * l, QUANTIZER_BITS - 8 * b);
  return {
    cutoffHz: l > 0 ? LOF_MAX_HZ * (LOF_MIN_HZ / LOF_MAX_HZ) ** l : 20000,
    drive: 1 + 3 * l,
    bits,
    crushGain: 2 ** bits / QUANTIZER_LEVELS,
  };
}

/** BC degrade (step 6b): one amount (0-127) drives the darkening and drive and the crush together. */
export function degradeParams(amount: number): ColourParams {
  return colourParams(amount, amount);
}

let quantizerCurve: Float32Array<ArrayBuffer> | null = null;
let saturationCurve: Float32Array<ArrayBuffer> | null = null;

/** Fixed 12-bit staircase. */
export function getQuantizerCurve(): Float32Array<ArrayBuffer> {
  if (!quantizerCurve) {
    const curve = new Float32Array(QUANTIZER_POINTS);
    const half = QUANTIZER_LEVELS / 2;
    for (let i = 0; i < curve.length; i++) {
      const x = (2 * i) / (curve.length - 1) - 1;
      curve[i] = Math.max(-1, Math.min(1, Math.round(x * half) / half));
    }
    quantizerCurve = curve;
  }
  return quantizerCurve;
}

/** Clean below 0.5, then a soft tape-like knee toward 1. */
export function getSaturationCurve(): Float32Array<ArrayBuffer> {
  if (!saturationCurve) {
    const curve = new Float32Array(SATURATION_POINTS);
    for (let i = 0; i < curve.length; i++) {
      const x = (2 * i) / (curve.length - 1) - 1;
      const magnitude = Math.abs(x);
      const shaped = magnitude <= 0.5 ? magnitude : 0.5 + 0.5 * Math.tanh((magnitude - 0.5) / 0.5);
      curve[i] = Math.sign(x) * shaped;
    }
    saturationCurve = curve;
  }
  return saturationCurve;
}

export interface VoiceColour {
  input: AudioNode;
  output: AudioNode;
  nodes: AudioNode[];
  /** Moves the block to a LOF / BC pair at `time` (audio clock). */
  set(lof: number, bc: number, time: number): void;
  /** BC degrade (step 6b), 0-127: darkening, drive and crush move together. */
  setDegrade(amount: number, time: number): void;
}

export function createVoiceColour(context: BaseAudioContext, startTime: number): VoiceColour {
  const darken = context.createBiquadFilter();
  darken.type = 'lowpass';
  darken.Q.value = 0.707;
  const drive = context.createGain();
  const saturate = context.createWaveShaper();
  saturate.curve = getSaturationCurve();
  const trim = context.createGain();
  const crushPre = context.createGain();
  const quantize = context.createWaveShaper();
  quantize.curve = getQuantizerCurve();
  const crushPost = context.createGain();
  darken.connect(drive).connect(saturate).connect(trim).connect(crushPre).connect(quantize).connect(crushPost);

  const place = (params: ColourParams, time: number, immediate: boolean) => {
    const to = (param: AudioParam, value: number) => {
      if (immediate) param.setValueAtTime(value, time);
      else param.setTargetAtTime(value, time, RAMP_TC);
    };
    to(darken.frequency, params.cutoffHz);
    to(drive.gain, params.drive);
    to(trim.gain, 1 / params.drive);
    to(crushPre.gain, params.crushGain);
    to(crushPost.gain, 1 / params.crushGain);
  };
  place(colourParams(0, 0), startTime, true);

  return {
    input: darken,
    output: crushPost,
    nodes: [darken, drive, saturate, trim, crushPre, quantize, crushPost],
    set(lof, bc, time) {
      place(colourParams(lof, bc), time, time <= startTime);
    },
    setDegrade(amount, time) {
      place(degradeParams(amount), time, time <= startTime);
    },
  };
}
