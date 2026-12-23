import type { VoiceFxSlot } from '../fx/VoiceFxPool';

/** Samples kept for the level read (longer than one late frame) and for the left-right read. */
export const METER_SAMPLES = 4096;
export const STAGE_SAMPLES = 1024;

export interface TrackMeter {
  level: readonly [AnalyserNode, AnalyserNode];
  stage: readonly [AnalyserNode, AnalyserNode];
}

/**
 * The LCD's ear (CSS step 4d): listens to one track after its volume, pan and sidechain duck and
 * before the buses. Read-only taps; nothing here reaches the speakers.
 */
export class TrackMeters {
  public readonly meter: TrackMeter;
  private readonly inputs: GainNode[];
  private readonly splitter: ChannelSplitterNode;
  private readonly routed = new Map<VoiceFxSlot, number>();
  private followed: number | null = null;

  constructor(context: AudioContext, tracks = 8) {
    const analyser = (size: number): AnalyserNode => {
      const node = context.createAnalyser();
      node.fftSize = size;
      node.smoothingTimeConstant = 0;
      return node;
    };
    this.meter = {
      level: [analyser(METER_SAMPLES), analyser(METER_SAMPLES)],
      stage: [analyser(STAGE_SAMPLES), analyser(STAGE_SAMPLES)],
    };
    this.splitter = context.createChannelSplitter(2);
    for (const side of [0, 1] as const) {
      this.splitter.connect(this.meter.level[side], side);
      this.splitter.connect(this.meter.stage[side], side);
    }
    this.inputs = Array.from({ length: tracks }, () => {
      const input = context.createGain();
      input.channelCount = 2;
      input.channelCountMode = 'explicit';
      return input;
    });
  }

  /** A voice slot now plays for `track`. Slots are shared, so this follows each new voice. */
  public route(slot: VoiceFxSlot, track: number): void {
    const before = this.routed.get(slot);
    if (before === track) return;
    if (before !== undefined) slot.duckGain.disconnect(this.inputs[before]);
    slot.duckGain.connect(this.inputs[track]);
    this.routed.set(slot, track);
  }

  /** Points the meter at one track. */
  public follow(track: number): void {
    if (track === this.followed || !this.inputs[track]) return;
    if (this.followed !== null) this.inputs[this.followed].disconnect(this.splitter);
    this.inputs[track].connect(this.splitter);
    this.followed = track;
  }
}
