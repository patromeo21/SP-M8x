/**
 * SP-M8x Hybrid Music Production Suite
 * skipBack.ts — SP-style skip-back sampling (Stage 4.5d).
 *
 * Once audio is on, an always-on recorder keeps the last few bars of the master output, sized for
 * the current tempo (4 bars plus one bar of slack, about 3.8 MB at 120 BPM). It starts fresh when
 * the tempo changes. SKIP grabs 4 bars: while the song plays, the 4 that ended at the last bar
 * line (a clean loop); when stopped, the 4 bars of time up to now.
 */

import { audioEngine } from '../audio/audioEngine';

export const SKIP_BACK_BARS = 4;
const SLACK_BARS = 1;
const STOPPED_MARGIN_SECONDS = 0.05;

export const barSeconds = (bpm: number): number => 240 / bpm;

/** Frames the recorder keeps for a tempo. */
export function skipBackCapacity(sampleRate: number, bpm: number): number {
  return Math.ceil(sampleRate * barSeconds(bpm) * (SKIP_BACK_BARS + SLACK_BARS));
}

/**
 * The window SKIP grabs, in seconds on the audio clock. `nextBarTime` is the first bar line at or
 * after `now` while the song plays, or null when stopped.
 */
export function skipBackWindow(now: number, bpm: number, nextBarTime: number | null): { start: number; end: number } {
  const bar = barSeconds(bpm);
  // Stopped: end a moment before now, so the recorder has surely stored it.
  let end = now - STOPPED_MARGIN_SECONDS;
  if (nextBarTime !== null) end = nextBarTime > now + 1e-9 ? nextBarTime - bar : nextBarTime;
  return { start: end - SKIP_BACK_BARS * bar, end };
}

type GrabReply = { type: 'grab'; left: Float32Array; right: Float32Array; length: number } | { type: 'short'; available: number };

class SkipBackRecorder {
  private node: AudioWorkletNode | null = null;
  private silence: GainNode | null = null;
  private disconnectMaster: (() => void) | null = null;
  private bpm = 0;
  private starting: Promise<void> | null = null;

  /** Starts (or, after a tempo change, restarts fresh) the recorder. Safe to call often. */
  public async ensure(context: AudioContext, bpm: number): Promise<void> {
    if (this.starting) await this.starting;
    if (this.node && this.bpm === bpm) return;
    this.starting = this.start(context, bpm).finally(() => { this.starting = null; });
    return this.starting;
  }

  private async start(context: AudioContext, bpm: number): Promise<void> {
    if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') return;
    if (!this.node) {
      await context.audioWorklet.addModule(new URL('./skipBackWorklet.js', import.meta.url).href);
      this.node = new AudioWorkletNode(context, 'sp-m8x-skipback', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit',
      });
      this.silence = context.createGain();
      this.silence.gain.value = 0;
      this.node.connect(this.silence).connect(context.destination);
      this.disconnectMaster = audioEngine.connectMasterCapture(this.node);
    }
    this.bpm = bpm;
    this.node.port.postMessage({ type: 'init', capacity: skipBackCapacity(context.sampleRate, bpm) });
  }

  /** Copies the SKIP window out as an AudioBuffer, or explains why it can't yet. */
  public grab(context: AudioContext, bpm: number, nextBarTime: number | null): Promise<AudioBuffer> {
    const node = this.node;
    if (!node || this.bpm !== bpm) return Promise.reject(new Error('Skip-back is still warming up. Play for a few bars and try again.'));
    const window = skipBackWindow(context.currentTime, bpm, nextBarTime);
    const endFrame = Math.round(window.end * context.sampleRate);
    const length = Math.round((window.end - window.start) * context.sampleRate);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { node.port.onmessage = null; reject(new Error('Skip-back did not answer.')); }, 2000);
      node.port.onmessage = (event: MessageEvent<GrabReply>) => {
        clearTimeout(timer);
        node.port.onmessage = null;
        if (event.data.type !== 'grab') {
          reject(new Error(`Not enough audio yet: skip-back needs ${SKIP_BACK_BARS} bars.`));
          return;
        }
        const buffer = context.createBuffer(2, event.data.length, context.sampleRate);
        buffer.getChannelData(0).set(event.data.left);
        buffer.getChannelData(1).set(event.data.right);
        resolve(buffer);
      };
      node.port.postMessage({ type: 'grab', endFrame, length });
    });
  }

  public stop(): void {
    this.disconnectMaster?.();
    this.node?.port.postMessage({ type: 'close' });
    this.node?.disconnect();
    this.silence?.disconnect();
    this.node = null;
    this.silence = null;
    this.disconnectMaster = null;
    this.bpm = 0;
  }
}

export const skipBackRecorder = new SkipBackRecorder();
