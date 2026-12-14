/**
 * SP-M8x Hybrid Music Production Suite
 * fx/VoiceFxPool.ts — Voice/subtick effect management pool (FX1 / FX2)
 */

import { ECH_DEFAULT, echFeedback, echSeconds, echWet } from './echoTimes';

export type VoiceFxCode = 'FL' | 'DL' | 'PS' | 'OFF';

export interface VoiceFxCommand {
  code: VoiceFxCode;
  value?: number;
}

export type TableOpcode = VoiceFxCommand;

export interface VoiceFxSlot {
  /** Envelope stage: written only by the instrument envelope and voice stop/release fades. */
  voiceGain: GainNode;
  /** Event stage: velocity x Table V x punch-in. Multiplies the envelope, never overwrites it. */
  eventGain: GainNode;
  /** Modulation stage: volume modulators only (Stage 4.3). Multiplies the others. */
  modGain: GainNode;
  padGain: GainNode;
  dryGain: GainNode;
  wetGain: GainNode;
  trackGain: GainNode;
  /** Stage 5 T5: sidechain duck, after track volume and before the buses and the delay send. */
  duckGain: GainNode;
  /** Stage 5 T3: the pad's DEL send into the shared delay (after the duck, so echoes carry the pump). */
  sendGain: GainNode;
  busGains: [GainNode, GainNode];
  panner: StereoPannerNode;
  filter: BiquadFilterNode;
  delay: DelayNode;
  feedbackGain: GainNode;
  /** The delay line's own output, faded out when the slot passes to a new voice. */
  delayOut: GainNode;
  /** Feeds the delay line; kept so a fresh line can be swapped in. */
  shaper: WaveShaperNode;
  /** True once audio may have entered the delay line (DL or FL used). */
  delayDirty: boolean;
  generationId: number;
  padId: string | null;
}

const MIN_FL_CUTOFF_HZ = 120;
const MAX_FL_CUTOFF_HZ = 18000;
const MIN_FL_DRY_GAIN = 0.15;
const OPCODE_RAMP_TC = 0.004;

export function holdAudioParam(param: AudioParam, time: number): void {
  if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(time);
  else param.setValueAtTime(param.value, time);
}

/**
 * Retires legacy 'DR' to 'OFF' and normalizes unknown/non-canonical codes to 'OFF'.
 */
export function sanitizeVoiceFxCode(raw: unknown): VoiceFxCode {
  if (raw === 'FL' || raw === 'DL' || raw === 'PS' || raw === 'OFF') return raw;
  return 'OFF';
}

/** 0..1 from an opcode value: ECH (DL) is 00-FF since the 00-FF stretch (2026-12-13); old FL stays 0-127. */
function normalizeOpcodeValue(rawValue: number | undefined, full = 127): number {
  if (!Number.isFinite(rawValue)) return 0.5;
  return Math.max(0, Math.min(full, rawValue ?? 0)) / full;
}

export function applyVoiceFilter(
  filterNode: BiquadFilterNode,
  bipolarValue: number,
  resonance: number = 1.0,
  time: number = filterNode.context.currentTime,
): void {
  if (!Number.isFinite(bipolarValue) || !Number.isFinite(resonance) || !Number.isFinite(time) || time < 0) {
    throw new RangeError('Voice filter value, resonance, and time must be finite.');
  }
  const clampedValue = Math.max(-1, Math.min(1, bipolarValue));
  const clampedQ = Math.max(0.1, Math.min(20, resonance));
  const rampTime = 0.015;

  if (Math.abs(clampedValue) < 0.01) {
    filterNode.type = 'lowpass';
    holdAudioParam(filterNode.frequency, time);
    holdAudioParam(filterNode.Q, time);
    filterNode.frequency.setTargetAtTime(20000, time, rampTime);
    filterNode.Q.setTargetAtTime(1.0, time, rampTime);
    return;
  }

  holdAudioParam(filterNode.frequency, time);
  holdAudioParam(filterNode.Q, time);

  if (clampedValue < 0) {
    filterNode.type = 'lowpass';
    const cutoff = 20 + Math.pow(1 + clampedValue, 2) * 19980;
    filterNode.frequency.setTargetAtTime(Math.max(20, Math.min(20000, cutoff)), time, rampTime);
  } else {
    filterNode.type = 'highpass';
    const cutoff = 20 + Math.pow(clampedValue, 2) * 9980;
    filterNode.frequency.setTargetAtTime(Math.max(20, Math.min(10000, cutoff)), time, rampTime);
  }

  filterNode.Q.setTargetAtTime(clampedQ, time, rampTime);
}

export class VoiceFxPool {
  public readonly slots: VoiceFxSlot[];

  private readonly context: AudioContext;

  /** The song tempo, for ECH XY's tempo-locked echo times (step 3d). */
  private readonly tempo: () => number;

  constructor(context: AudioContext, destinations: [AudioNode, AudioNode], sendDestination?: AudioNode, tempo: () => number = () => 120) {
    this.context = context;
    this.tempo = tempo;
    this.slots = Array.from({ length: 32 }, () => {
      const voiceGain = context.createGain();
      const eventGain = context.createGain();
      const modGain = context.createGain();
      const padGain = context.createGain();
      const panner = context.createStereoPanner();
      const dryGain = context.createGain();
      const wetGain = context.createGain();
      const trackGain = context.createGain();
      const sendGain = context.createGain();
      const duckGain = context.createGain();
      const busGains: [GainNode, GainNode] = [context.createGain(), context.createGain()];
      const filter = context.createBiquadFilter();
      const shaper = context.createWaveShaper();
      const delay = context.createDelay(2);
      const feedbackGain = context.createGain();
      const delayOut = context.createGain();

      filter.type = 'lowpass';
      filter.frequency.value = 20000;

      const curve = new Float32Array(2048);
      for (let i = 0; i < curve.length; i++) {
        const x = (2 * i) / (curve.length - 1) - 1;
        const magnitude = Math.abs(x);
        curve[i] = magnitude <= 0.7 ? magnitude : 0.7 + 0.3 * Math.tanh((magnitude - 0.7) / 0.3);
      }
      shaper.curve = curve;

      delay.delayTime.value = 0.375;
      feedbackGain.gain.value = 0;
      dryGain.gain.value = 1;
      wetGain.gain.value = 0;

      voiceGain.connect(eventGain);
      eventGain.connect(modGain);
      modGain.connect(padGain);
      padGain.connect(panner);
      panner.connect(dryGain).connect(trackGain);
      panner.connect(filter).connect(shaper).connect(delay).connect(delayOut).connect(wetGain);
      wetGain.connect(trackGain);
      // T5: track volume -> duck -> (bus A / bus B, delay send). The send sits after the duck so
      // the delay captures the pump (owner decision 2026-12-11).
      duckGain.gain.value = 1;
      trackGain.connect(duckGain);
      duckGain.connect(busGains[0]).connect(destinations[0]);
      duckGain.connect(busGains[1]).connect(destinations[1]);
      sendGain.gain.value = 0;
      if (sendDestination) duckGain.connect(sendGain).connect(sendDestination);
      delay.connect(feedbackGain).connect(delay);

      return {
        voiceGain,
        eventGain,
        modGain,
        padGain,
        panner,
        dryGain,
        wetGain,
        trackGain,
        duckGain,
        sendGain,
        busGains,
        filter,
        delay,
        feedbackGain,
        delayOut,
        shaper,
        delayDirty: false,
        generationId: 0,
        padId: null,
      };
    });
  }

  /**
   * A DelayNode cannot be emptied, so when a slot that has echoes in it passes to a new voice,
   * the old line fades out over 10 ms and a fresh, silent line takes its place. Without this the
   * new voice could play the previous pad's echoes (ghost echo bleed).
   */
  private freshDelayLine(slot: VoiceFxSlot, time: number): void {
    const context = this.context;
    const oldDelay = slot.delay;
    const oldFeedback = slot.feedbackGain;
    const oldOut = slot.delayOut;
    holdAudioParam(oldOut.gain, time);
    oldOut.gain.setTargetAtTime(0, time, 0.003);
    holdAudioParam(oldFeedback.gain, time);
    oldFeedback.gain.setTargetAtTime(0, time, 0.003);
    const delay = context.createDelay(2);
    const feedbackGain = context.createGain();
    const delayOut = context.createGain();
    feedbackGain.gain.value = 0;
    slot.shaper.connect(delay).connect(delayOut).connect(slot.wetGain);
    delay.connect(feedbackGain).connect(delay);
    slot.delay = delay;
    slot.feedbackGain = feedbackGain;
    slot.delayOut = delayOut;
    slot.delayDirty = false;
    // Detach the old line once its fade has finished.
    const waitMs = Math.max(0, (time - context.currentTime) * 1000) + 60;
    setTimeout(() => {
      try { slot.shaper.disconnect(oldDelay); } catch { /* already detached */ }
      oldDelay.disconnect();
      oldFeedback.disconnect();
      oldOut.disconnect();
    }, waitMs);
  }

  public prepare(slot: VoiceFxSlot, time: number, padId: string): void {
    slot.generationId++;
    slot.padId = padId;
    if (slot.delayDirty) this.freshDelayLine(slot, time);
    holdAudioParam(slot.voiceGain.gain, time);
    holdAudioParam(slot.eventGain.gain, time);
    holdAudioParam(slot.modGain.gain, time);
    holdAudioParam(slot.padGain.gain, time);
    holdAudioParam(slot.panner.pan, time);
    holdAudioParam(slot.dryGain.gain, time);
    holdAudioParam(slot.wetGain.gain, time);
    holdAudioParam(slot.filter.frequency, time);
    holdAudioParam(slot.delay.delayTime, time);
    holdAudioParam(slot.feedbackGain.gain, time);

    slot.panner.pan.setValueAtTime(0, time);
    slot.modGain.gain.setValueAtTime(1, time);
    slot.filter.type = 'lowpass';
    slot.filter.frequency.setTargetAtTime(20000, time, OPCODE_RAMP_TC);
    slot.delay.delayTime.setValueAtTime(0.375, time);
    slot.feedbackGain.gain.setTargetAtTime(0, time, OPCODE_RAMP_TC);
    slot.dryGain.gain.setTargetAtTime(1, time, OPCODE_RAMP_TC);
    slot.wetGain.gain.setTargetAtTime(0, time, OPCODE_RAMP_TC);
  }

  public apply(slot: VoiceFxSlot, command: VoiceFxCommand, time: number): void {
    this.applyTableOpcode(slot, command, time);
  }

  public applyTableOpcode(slot: VoiceFxSlot, command: TableOpcode, time: number): void {
    if (!Number.isFinite(time) || time < 0) {
      throw new RangeError('Table opcode time must be finite and non-negative.');
    }
    const safeCode = sanitizeVoiceFxCode(command.code);
    if (safeCode === 'PS') return;
    if (safeCode === 'OFF') {
      this.reset(slot, time);
      return;
    }

    if (safeCode === 'FL') {
      const norm = normalizeOpcodeValue(command.value, 127);
      slot.delayDirty = true;
      const cutoffHz = Math.max(
        20,
        Math.min(20000, MAX_FL_CUTOFF_HZ * Math.pow(MIN_FL_CUTOFF_HZ / MAX_FL_CUTOFF_HZ, norm)),
      );
      const wetAmount = Math.max(0, Math.min(1, norm));
      const dryAmount = Math.max(MIN_FL_DRY_GAIN, Math.min(1, 1 - norm * (1 - MIN_FL_DRY_GAIN)));
      holdAudioParam(slot.filter.frequency, time);
      holdAudioParam(slot.feedbackGain.gain, time);
      holdAudioParam(slot.dryGain.gain, time);
      holdAudioParam(slot.wetGain.gain, time);
      holdAudioParam(slot.delay.delayTime, time);
      // The filtered path runs through the delay line; FL must not arrive as a late echo.
      slot.delay.delayTime.setValueAtTime(0, time);
      slot.filter.frequency.setTargetAtTime(cutoffHz, time, OPCODE_RAMP_TC);
      slot.feedbackGain.gain.setTargetAtTime(0, time, OPCODE_RAMP_TC);
      slot.dryGain.gain.setTargetAtTime(dryAmount, time, OPCODE_RAMP_TC);
      slot.wetGain.gain.setTargetAtTime(wetAmount, time, OPCODE_RAMP_TC);
      return;
    }

    if (safeCode === 'DL') {
      slot.delayDirty = true;
      // ECH XY (step 3d): X = echo time from the tempo-locked list, Y = feedback (0 = one echo).
      const value = typeof command.value === 'number' && Number.isFinite(command.value) ? command.value : ECH_DEFAULT;
      const delayTimeSec = echSeconds(value, this.tempo());
      const feedbackAmount = echFeedback(value);
      const wetAmount = echWet(value);
      holdAudioParam(slot.filter.frequency, time);
      holdAudioParam(slot.dryGain.gain, time);
      holdAudioParam(slot.delay.delayTime, time);
      holdAudioParam(slot.feedbackGain.gain, time);
      holdAudioParam(slot.wetGain.gain, time);
      slot.filter.frequency.setTargetAtTime(20000, time, OPCODE_RAMP_TC);
      slot.dryGain.gain.setTargetAtTime(1, time, OPCODE_RAMP_TC);
      slot.delay.delayTime.setValueAtTime(delayTimeSec, time);
      slot.feedbackGain.gain.setTargetAtTime(feedbackAmount, time, OPCODE_RAMP_TC);
      slot.wetGain.gain.setTargetAtTime(wetAmount, time, OPCODE_RAMP_TC);
    }
  }

  public reset(slot: VoiceFxSlot, time: number): void {
    holdAudioParam(slot.dryGain.gain, time);
    holdAudioParam(slot.wetGain.gain, time);
    holdAudioParam(slot.feedbackGain.gain, time);
    slot.dryGain.gain.setTargetAtTime(1, time, 0.008);
    slot.wetGain.gain.setTargetAtTime(0, time, 0.008);
    slot.feedbackGain.gain.setTargetAtTime(0, time, 0.008);
  }
}