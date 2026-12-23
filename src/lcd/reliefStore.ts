/**
 * The LCD pictures of the loaded samples, made ahead of time in small slices between frames. Making one
 * in one go on a pad's first tap froze the panel for about 0.1 s on the iPad (owner's video, 2026-12-23).
 */
import type { PadSlot } from '../sampler/usePadBank';
import { sampleReliefSteps, type Relief } from './lcdMath';

const PEAKS = 483;

export class ReliefStore {
  private readonly ready = new WeakMap<AudioBuffer, Relief>();
  private readonly started = new WeakMap<AudioBuffer, Generator<undefined, Relief, undefined>>();
  private seen: Record<string, PadSlot> | null = null;
  private waiting: AudioBuffer[] = [];

  public get(buffer: AudioBuffer): Relief | null {
    return this.ready.get(buffer) ?? null;
  }

  /** Works for up to `budgetMs`: the sample on screen first, then the other loaded pads. */
  public work(slots: Record<string, PadSlot>, first: AudioBuffer | null, budgetMs: number): void {
    if (slots !== this.seen) {
      this.seen = slots;
      this.waiting = Object.values(slots).flatMap((slot) => (slot.buffer && !this.ready.has(slot.buffer) ? [slot.buffer] : []));
    }
    const buffer = first && !this.ready.has(first) ? first : this.waiting[0];
    if (!buffer) return;
    let steps = this.started.get(buffer);
    if (!steps) {
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
      steps = sampleReliefSteps(channels, buffer.sampleRate, PEAKS);
      this.started.set(buffer, steps);
    }
    const until = performance.now() + budgetMs;
    do {
      const step = steps.next();
      if (!step.done) continue;
      this.ready.set(buffer, step.value);
      this.started.delete(buffer);
      this.waiting = this.waiting.filter((item) => item !== buffer);
      return;
    } while (performance.now() < until);
  }
}
