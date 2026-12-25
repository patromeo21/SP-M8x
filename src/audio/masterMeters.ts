import { METER_SAMPLES } from './trackMeters';

export type StereoTap = readonly [AnalyserNode, AnalyserNode];
export interface MasterMeter {
  /** What goes into the master chain, held back so it lines up with what comes out. */
  into: StereoTap;
  /** What reaches the speakers. */
  out: StereoTap;
  /** The delay's echoes alone, after its return volume. */
  echo: AnalyserNode;
  /** The chain's own level change with nothing to hold back (dB, at full MASTER). */
  unityDb: number;
  /** Glue compressor's gain change now (dB, 0 or below). */
  glueDb: () => number;
}

/** Starting points until the chain has been measured. */
const LATENCY_GUESS = 0.0125;

export interface ChainEnds { input: AudioNode; output: AudioNode }

/** Plays a quiet blip through a copy of the chain: how late it comes out, and how much louder or softer. */
export async function measureChain(rate: number, build: (context: BaseAudioContext) => ChainEnds): Promise<{ latency: number; unityDb: number } | null> {
  const context = new OfflineAudioContext(2, Math.round(rate * 0.5), rate);
  const length = Math.round(rate * 0.1);
  const blip = context.createBuffer(2, length, rate);
  for (const side of [0, 1]) {
    const data = blip.getChannelData(side);
    for (let i = 0; i < length; i++) data[i] = 0.02 * Math.sin((2 * Math.PI * 500 * i) / rate) * Math.sin((Math.PI * i) / length) ** 2;
  }
  const source = context.createBufferSource();
  source.buffer = blip;
  const chain = build(context);
  source.connect(chain.input);
  chain.output.connect(context.destination);
  source.start(0.2);
  const heard = (await context.startRendering()).getChannelData(0);
  const sent = blip.getChannelData(0);
  const start = Math.round(rate * 0.2);
  let best = 0;
  let late = 0;
  for (let lag = 0; lag < rate * 0.04; lag++) {
    let match = 0;
    for (let i = 0; i < length; i += 3) match += sent[i] * (heard[start + lag + i] ?? 0);
    if (match > best) {
      best = match;
      late = lag;
    }
  }
  let peak = 0;
  for (const value of heard) peak = Math.max(peak, Math.abs(value));
  return best > 0 && peak > 0 ? { latency: late / rate, unityDb: 20 * Math.log10(peak / 0.02) } : null;
}

/**
 * The LCD's ear on the whole mix (MST, CSS step 4g): before and after the master chain, and the delay's
 * echoes. Read-only taps, built the first time MST is shown; nothing here reaches the speakers.
 */
export class MasterMeters {
  public readonly meter: MasterMeter;

  constructor(context: AudioContext, taps: { into: AudioNode; out: AudioNode; echo: AudioNode; glue: DynamicsCompressorNode },
    build: (context: BaseAudioContext) => ChainEnds) {
    const analyser = (size: number): AnalyserNode => {
      const node = context.createAnalyser();
      node.fftSize = size;
      node.smoothingTimeConstant = 0;
      return node;
    };
    const stereo = (from: AudioNode): StereoTap => {
      const both = context.createGain();
      both.channelCount = 2;
      both.channelCountMode = 'explicit';
      const splitter = context.createChannelSplitter(2);
      const tap: StereoTap = [analyser(METER_SAMPLES), analyser(METER_SAMPLES)];
      from.connect(both).connect(splitter);
      splitter.connect(tap[0], 0);
      splitter.connect(tap[1], 1);
      return tap;
    };
    const late = context.createDelay(0.1);
    late.delayTime.value = LATENCY_GUESS;
    taps.into.connect(late);
    const echo = analyser(1024);
    taps.echo.connect(echo);
    this.meter = { into: stereo(late), out: stereo(taps.out), echo, unityDb: 0, glueDb: () => taps.glue.reduction };
    measureChain(context.sampleRate, build).then((measured) => {
      if (!measured) return;
      late.delayTime.value = measured.latency;
      this.meter.unityDb = measured.unityDb;
    }).catch((error: unknown) => console.warn('[SP-M8x LCD] Could not measure the master chain:', error));
  }
}
