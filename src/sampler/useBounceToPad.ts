/**
 * RESAMPLE RECORD (Stage 6 step 10; was BOUNCE): captures the next 1, 2, 4 or 8 bars of MST, bus A
 * or bus B from the next bar line and hands the buffer to `onCaptured`. Nothing goes on a pad here:
 * the RESAMPLE screen previews it and SAVE assigns it.
 */
import { useEffect, useRef, useState } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { trackerEngine } from '../tracker/trackerEngine';
import { bounceFrameCount, releaseBounceCapture, type BounceBars } from './bounceAudio';
import type { ResampleSource } from './resampleTargets';

export interface ResampleCapture {
  buffer: AudioBuffer;
  bars: BounceBars;
  /** Its length in steps, and the steps its bars and beats start on: rows of 00 in the groove make a bar shorter. */
  steps: number;
  barsAt: readonly number[];
  beatsAt: readonly number[];
  source: ResampleSource;
  bpm: number;
}

type BounceWorkletMessage =
  | { type: 'complete'; left: Float32Array; right: Float32Array; length: number }
  | { type: 'error'; message: string }
  | { type: 'pending' };

export function useBounceToPad(onCaptured: (capture: ResampleCapture) => void) {
  const [status, setStatus] = useState<{ busy: boolean; message: string; error: boolean }>({ busy: false, message: '', error: false });
  const generation = useRef(0);
  const cleanup = useRef<(() => void) | null>(null);
  const busy = useRef(false);

  useEffect(() => () => {
    generation.current++;
    busy.current = false;
    cleanup.current?.();
    cleanup.current = null;
  }, []);

  const cancel = (message = 'Recording cancelled.') => {
    generation.current++;
    busy.current = false;
    cleanup.current?.();
    cleanup.current = null;
    setStatus({ busy: false, message, error: false });
  };

  const start = async (bars: BounceBars, source: ResampleSource) => {
    if (busy.current) return;
    busy.current = true;
    const id = ++generation.current;
    setStatus({ busy: true, message: 'Preparing to record...', error: false });
    try {
      const context = await audioEngine.initialize();
      if (id !== generation.current) return;
      if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') {
        throw new Error('RESAMPLE needs AudioWorklet support on a secure connection.');
      }
      trackerEngine.nextBar(context.currentTime);
      const onStateChange = () => {
        if (context.state !== 'running') cancel('Recording cancelled because audio paused.');
      };
      const unsubscribeStop = trackerEngine.subscribeStop(() => cancel('Recording cancelled because transport stopped.'));
      context.addEventListener('statechange', onStateChange);
      cleanup.current = () => {
        unsubscribeStop();
        context.removeEventListener('statechange', onStateChange);
      };
      await context.audioWorklet.addModule(new URL('./resamplingWorklet.js', import.meta.url).href);
      if (id !== generation.current) return;
      const planned = trackerEngine.barsAhead(context.currentTime, bars);
      bounceFrameCount(context.sampleRate, planned.bpm, bars, planned.steps);
      const leftBuffer = new ArrayBuffer(context.sampleRate * 30 * Float32Array.BYTES_PER_ELEMENT);
      const rightBuffer = new ArrayBuffer(context.sampleRate * 30 * Float32Array.BYTES_PER_ELEMENT);
      const left = new Float32Array(leftBuffer);
      const right = new Float32Array(rightBuffer);
      const bar = trackerEngine.barsAhead(context.currentTime + 0.1, bars);
      const frameCount = bounceFrameCount(context.sampleRate, bar.bpm, bars, bar.steps);
      const silence = context.createGain();
      silence.gain.value = 0;
      const node = new AudioWorkletNode(context, 'sp-m8x-resampling', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: 'explicit',
      });
      let disconnectMaster: (() => void) | null = null;
      let pollTimer: number | null = null;
      cleanup.current = () => {
        unsubscribeStop();
        context.removeEventListener('statechange', onStateChange);
        if (pollTimer !== null) window.clearTimeout(pollTimer);
        releaseBounceCapture(node, silence, disconnectMaster);
      };
      disconnectMaster = audioEngine.connectCapture(source, node);
      node.connect(silence);
      silence.connect(context.destination);
      node.onprocessorerror = () => {
        if (id !== generation.current) return;
        cleanup.current?.();
        cleanup.current = null;
        generation.current++;
        busy.current = false;
        setStatus({ busy: false, message: 'Recording audio processor failed.', error: true });
      };
      const pollMessage = { type: 'poll' };
      const schedulePoll = (delay: number) => {
        pollTimer = window.setTimeout(() => {
          pollTimer = null;
          node.port.postMessage(pollMessage);
        }, delay);
      };
      node.port.onmessage = (event: MessageEvent<BounceWorkletMessage>) => {
        if (id !== generation.current) return;
        try {
          if (event.data.type === 'error') throw new Error(event.data.message);
          if (event.data.type === 'pending') {
            const remaining = bar.time + frameCount / context.sampleRate - context.currentTime;
            schedulePoll(Math.max(25, remaining * 1000 + 25));
            return;
          }
          const { left, right, length } = event.data;
          if (length !== frameCount || left.length < length || right.length < length) throw new Error('The recording was incomplete.');
          const buffer = context.createBuffer(2, length, context.sampleRate);
          buffer.getChannelData(0).set(left.subarray(0, length));
          buffer.getChannelData(1).set(right.subarray(0, length));
          cleanup.current?.();
          cleanup.current = null;
          busy.current = false;
          setStatus({ busy: false, message: `Recorded ${bars} bar${bars === 1 ? '' : 's'}.`, error: false });
          onCaptured({ buffer, bars, steps: bar.steps, barsAt: bar.bars, beatsAt: bar.beats, source, bpm: bar.bpm });
        } catch (error) {
          cleanup.current?.();
          cleanup.current = null;
          busy.current = false;
          setStatus({ busy: false, message: error instanceof Error ? error.message : 'Recording failed.', error: true });
        }
      };
      const transfers = [leftBuffer, rightBuffer];
      node.port.postMessage({
        type: 'capture',
        startFrame: Math.round(bar.time * context.sampleRate),
        length: frameCount,
        left,
        right,
        result: { type: 'complete', left, right, length: frameCount },
        missed: { type: 'error', message: 'Recording missed the bar line. Try again.' },
        pending: { type: 'pending' },
        transfers,
      }, transfers);
      schedulePoll(Math.max(0, (bar.time - context.currentTime) * 1000 + 50));
      setStatus({ busy: true, message: `Waiting for the next bar · then ${bars} bar${bars === 1 ? '' : 's'} of ${source === 'MST' ? 'MST' : `bus ${source}`}`, error: false });
    } catch (error) {
      if (id !== generation.current) return;
      cleanup.current?.();
      cleanup.current = null;
      busy.current = false;
      setStatus({ busy: false, message: error instanceof Error ? error.message : 'Could not start recording.', error: true });
    }
  };

  return { status, start, cancel };
}
