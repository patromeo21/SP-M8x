import { trackerBridge, type RmxScope } from './trackerBridge';
import { audioEngine } from '../audio/audioEngine';
import { rmxHitTicks, rmxLoopLength, rmxStepIndex, rmxTailSeconds, isRmxTickMode, RMX_TICKS_PER_STEP, type FxBus, type RmxMode } from '../fx/fxEngine';
import { projectController } from '../project/projectController';
import type { ConditionalTrig } from './stepTypes';
import {
  getGrooveMetronomePulses,
  GROOVE_PRESETS,
  type GroovePreset,
  isGroovePreset,
  writeGrooveSlots,
} from './groovePresets';
import { heardTime, POSITIONS_PER_BAR, POSITIONS_PER_SUB_TICK, STEPS_PER_BAR, SUB_TICKS_PER_STEP } from './timingGrid';

export { GROOVE_PRESETS, type GroovePreset };

const LOOKAHEAD_SECONDS = 0.1;
const TIMER_MS = 25;
const BAR_STEPS = STEPS_PER_BAR;
/** SUB units per step (display, SUB, record position) until step 3c's MTT column. */
const SUBTICKS_PER_STEP = SUB_TICKS_PER_STEP;

/**
 * The scheduler clock (Stage 6 step 2). Where the browser has workers, a small worker sends the
 * 25 ms beat, so a busy screen can't hold the timer back; the scheduling itself still runs here,
 * next to the audio clock. Elsewhere (and in tests) it falls back to a plain timer.
 */
class SchedulerClock {
  private worker: Worker | null = null;
  private workerFailed = false;
  private intervalId: number | null = null;
  private callback: (() => void) | null = null;

  start(callback: () => void): void {
    this.stop();
    this.callback = callback;
    const worker = this.ensureWorker();
    if (worker) {
      worker.postMessage('start');
      return;
    }
    this.intervalId = window.setInterval(callback, TIMER_MS);
  }

  stop(): void {
    this.callback = null;
    this.worker?.postMessage('stop');
    if (this.intervalId !== null) {
      window.clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  private ensureWorker(): Worker | null {
    if (this.worker || this.workerFailed) return this.worker;
    if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      this.workerFailed = true;
      return null;
    }
    try {
      const source = `let id = null;
onmessage = (event) => {
  if (event.data === 'start') { if (id === null) id = setInterval(() => postMessage(0), ${TIMER_MS}); }
  else if (id !== null) { clearInterval(id); id = null; }
};`;
      const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      const worker = new Worker(url);
      worker.onmessage = () => this.callback?.();
      worker.onerror = () => {
        // A worker that can't run (blocked or failed to load): use the plain timer from here on.
        worker.terminate();
        this.worker = null;
        this.workerFailed = true;
        const callback = this.callback;
        if (callback && this.intervalId === null) this.intervalId = window.setInterval(callback, TIMER_MS);
      };
      this.worker = worker;
      return worker;
    } catch {
      this.workerFailed = true;
      return null;
    }
  }
}
const MAX_SEGMENTS = 64;
const TRACK_COUNT = 8;
const TRACK_MASKS: ReadonlySet<number>[] = [];

/** A step's phrase HOP value straight from its cells (first lane holding one), or undefined. */
function storedHop(step: { fx?: string; fxValue?: number; fx2?: string; fx2Value?: number; fx3?: string; fx3Value?: number } | undefined): number | undefined {
  if (!step) return undefined;
  const cells: readonly [unknown, unknown][] = [[step.fx, step.fxValue], [step.fx2, step.fx2Value], [step.fx3, step.fx3Value]];
  const found = cells.find(([code]) => code === 'HOP');
  if (!found) return undefined;
  return typeof found[1] === 'number' && Number.isFinite(found[1]) ? Math.max(0, Math.min(255, Math.round(found[1]))) : 0;
}


for (let mask = 0; mask < 256; mask++) {
  const tracks = new Set<number>();
  for (let track = 0; track < 8; track++) {
    if ((mask & (1 << track)) !== 0) tracks.add(track);
  }
  TRACK_MASKS.push(tracks);
}

interface PatternSegment {
  patternIndex: number;
  startStep: number;
  length: number;
}

interface TransportPosition {
  absoluteStep: number;
  stepFraction: number;
}

function passesTrig(trig: ConditionalTrig | undefined, cycle: number, fillActive: boolean): boolean {
  if (!trig) return true;
  if (trig.fillOnly && !fillActive) return false;
  if (trig.probability !== undefined && trig.probability < 100 && Math.random() * 100 >= trig.probability) {
    return false;
  }
  const condition = trig.cycleCondition;
  if (!condition) return true;
  const separator = condition.indexOf(':');
  if (separator < 0) return true;
  let matchCount = 0;
  let totalCycles = 0;
  for (let index = 0; index < separator; index++) {
    const digit = condition.charCodeAt(index) - 48;
    if (digit < 0 || digit > 9) return true;
    matchCount = matchCount * 10 + digit;
  }
  for (let index = separator + 1; index < condition.length; index++) {
    const digit = condition.charCodeAt(index) - 48;
    if (digit < 0 || digit > 9) return true;
    totalCycles = totalCycles * 10 + digit;
  }
  return totalCycles <= 0 || (cycle % totalCycles) + 1 === matchCount;
}

export class TrackerEngine {
  private playing = false;
  private paused = false;
  private readonly clock = new SchedulerClock();
  private clockRunning = false;
  private frameId: number | null = null;
  private generation = 0;
  private startTime = 0;
  private nextStep = 0;
  private lastDisplayedStep = -1;
  private lastDisplayedSubtick = -1;
  private bpm: number;
  /** Groove preset lengths in eighths of a step, as the preset writes them (presets go in step 3b). */
  private readonly grooveTicks = new Uint8Array(BAR_STEPS);
  /** Each step's length in engine positions (48 = straight). */
  private readonly grooveSlots = new Uint16Array(BAR_STEPS);
  private readonly stepDurations = new Float64Array(BAR_STEPS);
  private readonly stepPrefix = new Float64Array(BAR_STEPS + 1);
  private readonly positionBuffer: TransportPosition = { absoluteStep: 0, stepFraction: 0 };
  private groovePreset: GroovePreset = '8-8';
  private metronomeEnabled = false;
  private metronomeVolume = 0.15;
  private countInActive = false;
  private countInStartTime = 0;
  private countInNextClick = 0;
  private pausedDuringCountIn = false;
  private heldStep = 0;
  private heldSubtick = 0;
  private heldFraction = 0;
  private onStep?: (step: number) => void;
  private onPosition?: (step: number, subtick: number) => void;
  private onStopped?: (reason?: string) => void;
  private rmx: { bus: FxBus; mode: RmxMode; anchor: number } | null = null;
  private readonly segments: PatternSegment[] = [];
  private segmentCount = 0;
  private queuedPattern: number | null = null;
  private fillActive = false;
  private displayedPattern: number | null = null;
  private onPattern?: (index: number) => void;
  private stopListeners = new Set<() => void>();
  private stopRequestListeners = new Set<() => void>();
  private readonly scheduledRmxScope: RmxScope = {
    stepIndex: 0, firstTrack: 0, lastTrack: 7,
  };
  /** Reused tail seconds for RMX tick hits (at most 4 hits per step). */
  private readonly rmxTails = [0, 0, 0, 0];
  /**
   * M8 alignment: each track's own row and loop count, so a phrase HOP can move one track (HOP XX
   * jumps to row XX of the next loop, HOP FF stops the track until the transport starts again).
   * They follow the shared position until a HOP moves them; PLAY or a new phrase brings every
   * track back to it. A late timer that skips steps moves each track on by the skipped steps
   * instead, so HOP loops and HOP FF stops survive it.
   */
  private readonly trackRows: number[] = Array(TRACK_COUNT).fill(0);
  private readonly trackPasses: number[] = Array(TRACK_COUNT).fill(0);
  private readonly trackStopped: boolean[] = Array(TRACK_COUNT).fill(false);
  private trackClockStep = -1;
  private trackSegmentStart = -1;

  constructor(bpm = 120) {
    this.bpm = bpm;
    for (let index = 0; index < MAX_SEGMENTS; index++) {
      this.segments.push({ patternIndex: 0, startStep: 0, length: BAR_STEPS });
    }
    this.writeGroove('8-8');
    this.rebuildTiming();
  }

  /** Groove preset to step lengths in engine positions (each preset eighth is 6 positions). */
  private writeGroove(preset: GroovePreset): void {
    writeGrooveSlots(preset, this.grooveTicks);
    for (let step = 0; step < BAR_STEPS; step++) this.grooveSlots[step] = this.grooveTicks[step] * POSITIONS_PER_SUB_TICK;
  }

  public setCallbacks(
    onStep: (step: number) => void,
    onStopped: (reason?: string) => void,
    onPattern?: (index: number) => void,
    onPosition?: (step: number, subtick: number) => void,
  ): void {
    this.onStep = onStep;
    this.onStopped = onStopped;
    this.onPattern = onPattern;
    this.onPosition = onPosition;
  }

  public async start(bpm = this.bpm, countIn = false): Promise<void> {
    if (this.playing) return;
    if (!Number.isFinite(bpm) || bpm < 40 || bpm > 300) throw new Error('Invalid tempo.');
    this.bpm = bpm;
    this.rebuildTiming();
    const generation = ++this.generation;
    const context = await audioEngine.initialize();
    if (generation !== this.generation) return;
    this.playing = true;
    this.paused = false;
    this.startTime = context.currentTime + 0.08 + (countIn ? this.barDuration : 0);
    this.countInActive = countIn;
    this.countInStartTime = context.currentTime + 0.08;
    this.countInNextClick = 0;
    this.pausedDuringCountIn = false;
    this.nextStep = 0;
    this.trackClockStep = -1;
    trackerBridge.resetVariationMemory?.();
    const state = projectController.getState();
    const index = state.settings.activePatternIndex;
    const firstSegment = this.segments[0];
    firstSegment.patternIndex = index;
    firstSegment.startStep = 0;
    firstSegment.length = state.tracker.patterns[index].length;
    this.segmentCount = 1;
    this.queuedPattern = null;
    this.displayedPattern = index;
    this.lastDisplayedStep = -1;
    this.lastDisplayedSubtick = -1;
    this.tick();
    if (!this.playing) throw new Error('Audio paused before transport started.');
    this.startClock();
    this.startDisplayLoop();
  }

  public async resume(): Promise<void> {
    if (this.playing || !this.paused) return;
    const generation = ++this.generation;
    const context = await audioEngine.initialize();
    if (generation !== this.generation || !this.paused) return;
    this.playing = true;
    this.paused = false;
    if (this.pausedDuringCountIn) {
      this.countInActive = true;
      this.countInStartTime = context.currentTime + 0.08;
      this.countInNextClick = 0;
      this.startTime = this.countInStartTime + this.barDuration;
      this.nextStep = 0;
    } else {
      this.countInActive = false;
      this.startTime = context.currentTime - this.elapsedAtStep(this.heldStep, this.heldFraction);
      this.nextStep = this.heldSubtick === 0 ? this.heldStep : this.heldStep + 1;
    }
    this.lastDisplayedStep = -1;
    this.lastDisplayedSubtick = -1;
    this.tick();
    if (!this.playing) throw new Error('Audio paused before transport resumed.');
    this.startClock();
    this.startDisplayLoop();
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public isPlaying(): boolean {
    return this.playing;
  }

  public pause(): void {
    if (!this.playing) return;
    const now = audioEngine.getContext()?.currentTime ?? this.startTime;
    this.pausedDuringCountIn = this.countInActive && now < this.startTime;
    const position = this.positionAtTime(now);
    if (position) {
      this.heldStep = position.absoluteStep;
      this.heldSubtick = Math.min(SUBTICKS_PER_STEP - 1, Math.floor(position.stepFraction * SUBTICKS_PER_STEP));
      this.heldFraction = this.heldSubtick / SUBTICKS_PER_STEP;
      const segment = this.segmentAt(this.heldStep);
      if (segment) {
        const step = (this.heldStep - segment.startStep) % segment.length;
        this.onStep?.(step);
        this.onPosition?.(step, this.heldSubtick);
      }
    } else {
      this.heldStep = 0;
      this.heldSubtick = 0;
      this.heldFraction = 0;
      this.onStep?.(0);
      this.onPosition?.(0, 0);
    }
    this.playing = false;
    this.paused = true;
    this.clearTimer();
    trackerBridge.cancelPending();
    audioEngine.stopAllVoices();
    audioEngine.cancelMetronomeClicks();
  }

  public stop(reason?: string): void {
    this.generation++;
    this.stopRequestListeners.forEach((listener) => listener());
    const wasActive = this.playing || this.paused;
    this.playing = false;
    this.paused = false;
    this.fillActive = false;
    this.rmx = null;
    this.queuedPattern = null;
    this.countInActive = false;
    this.pausedDuringCountIn = false;
    this.heldStep = 0;
    this.heldSubtick = 0;
    this.heldFraction = 0;
    this.clearTimer();
    trackerBridge.cancelPending();
    audioEngine.stopAllVoices();
    audioEngine.cancelMetronomeClicks();
    if (wasActive) this.stopListeners.forEach((listener) => listener());
    this.lastDisplayedStep = 0;
    this.lastDisplayedSubtick = 0;
    if (wasActive) {
      this.onStep?.(0);
      this.onPosition?.(0, 0);
      this.onStopped?.(reason);
    }
  }

  private startClock(): void {
    this.clock.start(() => this.tick());
    this.clockRunning = true;
  }

  private clearTimer(): void {
    this.stopDisplayLoop();
    if (!this.clockRunning) return;
    this.clock.stop();
    this.clockRunning = false;
  }

  public subscribeStop(listener: () => void): () => void {
    this.stopListeners.add(listener);
    return () => {
      this.stopListeners.delete(listener);
    };
  }

  public subscribeStopRequest(listener: () => void): () => void {
    this.stopRequestListeners.add(listener);
    return () => {
      this.stopRequestListeners.delete(listener);
    };
  }

  public nextBar(afterTime: number): { time: number; bpm: number } {
    if (!this.playing) throw new Error('Start the transport before bouncing.');
    const barIndex = Math.max(0, Math.ceil((afterTime - this.startTime) / this.barDuration));
    return { time: this.startTime + barIndex * this.barDuration, bpm: this.bpm };
  }

  public setFillActive(active: boolean): void {
    this.fillActive = active;
  }

  public setBpm(bpm: number): void {
    if (!Number.isFinite(bpm) || bpm < 40 || bpm > 300) throw new Error('Invalid tempo.');
    if (bpm === this.bpm) return;
    const context = audioEngine.getContext();
    const position = this.playing && context ? this.positionAtTime(context.currentTime) : null;
    this.bpm = bpm;
    this.rebuildTiming();
    if (position && context) {
      trackerBridge.cancelPending();
      audioEngine.cancelMetronomeClicks();
      this.startTime = context.currentTime - this.elapsedAtStep(position.absoluteStep, position.stepFraction);
      this.nextStep = position.absoluteStep + 1;
    } else if (this.playing && this.countInActive && context) {
      audioEngine.cancelMetronomeClicks();
      this.startTime = this.countInStartTime + this.barDuration;
      this.countInNextClick = Math.max(
        0,
        Math.min(4, Math.ceil(((context.currentTime - this.countInStartTime) * this.bpm) / 60)),
      );
    }
  }

  public setGroovePreset(preset: string): void {
    if (!isGroovePreset(preset)) throw new Error('Invalid groove preset.');
    if (preset === this.groovePreset) return;
    const context = audioEngine.getContext();
    const position = this.playing && context ? this.positionAtTime(context.currentTime) : null;
    this.groovePreset = preset;
    this.writeGroove(preset);
    this.rebuildTiming();
    if (position && context) {
      trackerBridge.cancelPending();
      audioEngine.cancelMetronomeClicks();
      this.startTime = context.currentTime - this.elapsedAtStep(position.absoluteStep, position.stepFraction);
      this.nextStep = position.absoluteStep + 1;
    } else if (this.playing && this.countInActive && context) {
      audioEngine.cancelMetronomeClicks();
      this.startTime = this.countInStartTime + this.barDuration;
      this.countInNextClick = Math.max(
        0,
        Math.min(4, Math.ceil(((context.currentTime - this.countInStartTime) * this.bpm) / 60)),
      );
    }
  }

  public getGroovePreset(): GroovePreset {
    return this.groovePreset;
  }

  public setMetronome(enabled: boolean, volume = this.metronomeVolume): void {
    this.metronomeEnabled = enabled;
    this.metronomeVolume = Math.max(0, Math.min(1, volume));
    if (!enabled) audioEngine.cancelMetronomeClicks();
  }

  /** Nearest step plus signed eighth-step microtiming relative to the audio clock. */
  public recordPosition(time: number): { step: number; subTickOffset: number; patternIndex: number } | null {
    if (!this.playing || time < this.startTime) return null;
    const position = this.positionAtTime(time);
    if (!position) return null;
    const nearest = position.absoluteStep + (position.stepFraction >= 0.5 ? 1 : 0);
    const segment = this.segmentAt(nearest);
    if (!segment) return null;
    const stepDuration = this.stepDuration(nearest);
    const subTickDuration = stepDuration / SUBTICKS_PER_STEP;
    const subTickOffset = Math.round((time - this.stepTime(nearest)) / subTickDuration);
    return {
      step: (nearest - segment.startStep) % segment.length,
      subTickOffset: Math.max(-SUBTICKS_PER_STEP, Math.min(SUBTICKS_PER_STEP, Math.round(subTickOffset))),
      patternIndex: segment.patternIndex,
    };
  }

  public queuePattern(index: number | null): boolean {
    if (!this.playing) throw new Error('Transport is not playing.');
    if (index !== null && !projectController.getState().tracker.patterns[index]) {
      throw new Error('Pattern is unavailable.');
    }
    const currentPatternIndex = this.segmentCount > 0 ? this.segments[this.segmentCount - 1].patternIndex : null;
    this.queuedPattern = index === currentPatternIndex ? null : index;
    return this.queuedPattern !== null;
  }

  private segmentAt(step: number): PatternSegment | undefined {
    for (let index = this.segmentCount - 1; index >= 0; index--) {
      if (this.segments[index].startStep <= step) return this.segments[index];
    }
    return undefined;
  }

  public startRmx(bus: FxBus, mode: RmxMode): boolean {
    const context = audioEngine.getContext();
    if (!this.playing || !context || context.currentTime < this.startTime) return false;
    this.rmx ??= { bus, mode, anchor: 0 };
    this.rmx.bus = bus;
    this.rmx.mode = mode;
    this.rmx.anchor = this.positionAtTime(context.currentTime)?.absoluteStep ?? 0;
    return true;
  }

  public stopRmx(): void {
    this.rmx = null;
  }

  private get barDuration(): number {
    return this.stepPrefix[BAR_STEPS];
  }

  private rebuildTiming(): void {
    this.stepPrefix[0] = 0;
    for (let step = 0; step < BAR_STEPS; step++) {
      // Whole-number product first, one division: keeps straight steps exact (0.125 s at 120 BPM).
      const duration = (this.grooveSlots[step] * 4 * 60) / (this.bpm * POSITIONS_PER_BAR);
      this.stepDurations[step] = duration;
      this.stepPrefix[step + 1] = this.stepPrefix[step] + duration;
    }
  }

  private elapsedAtStep(step: number, fraction = 0): number {
    const bar = Math.floor(step / BAR_STEPS);
    const slot = step % BAR_STEPS;
    return bar * this.barDuration + this.stepPrefix[slot] + this.stepDurations[slot] * fraction;
  }

  private positionAtTime(time: number): TransportPosition | null {
    if (time < this.startTime) return null;
    const elapsed = time - this.startTime;
    const bar = Math.floor(elapsed / this.barDuration);
    const inBar = elapsed - bar * this.barDuration;
    let low = 0;
    let high = BAR_STEPS;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (this.stepPrefix[middle] <= inBar) low = middle;
      else high = middle;
    }
    const fraction = Math.max(0, Math.min(0.999999999, (inBar - this.stepPrefix[low]) / this.stepDurations[low]));
    this.positionBuffer.absoluteStep = bar * BAR_STEPS + low;
    this.positionBuffer.stepFraction = fraction;
    return this.positionBuffer;
  }

  private stepTime(step: number): number {
    const bar = Math.floor(step / BAR_STEPS);
    const slot = step % BAR_STEPS;
    return this.startTime + bar * this.barDuration + this.stepPrefix[slot];
  }

  private stepDuration(step: number): number {
    return this.stepDurations[step % BAR_STEPS];
  }

  private scheduleCountIn(now: number, horizon: number): void {
    if (!this.countInActive) return;
    while (this.countInNextClick < 4) {
      const clickTime = this.countInStartTime + (this.countInNextClick * 60) / this.bpm;
      if (clickTime >= horizon) break;
      if (clickTime >= now) {
        audioEngine.scheduleMetronomeClick(clickTime, this.metronomeVolume, this.countInNextClick === 0);
      }
      this.countInNextClick++;
    }
    if (now >= this.startTime) this.countInActive = false;
  }

  /**
   * Screen position from the audio clock (jitter fix J2, 2026-12-08), at the time being heard
   * (the clock minus the device's sound delay, 2026-12-13). Called from the scheduler
   * tick and from a requestAnimationFrame loop while playing, so the cursor moves on the frame it
   * should even when the 25 ms scheduler timer fires late. Repeated calls are cheap: callbacks
   * fire only when the step, sub-tick or pattern actually changes.
   */
  private updateDisplay(now: number): void {
    const currentPosition = this.positionAtTime(now);
    const absoluteDisplayStep = currentPosition?.absoluteStep ?? -1;
    const displaySegment = absoluteDisplayStep >= 0 ? this.segmentAt(absoluteDisplayStep) : undefined;
    const displayStep = displaySegment ? (absoluteDisplayStep - displaySegment.startStep) % displaySegment.length : -1;
    const displaySubtick = currentPosition
      ? Math.min(SUBTICKS_PER_STEP - 1, Math.floor(currentPosition.stepFraction * SUBTICKS_PER_STEP))
      : -1;
    if (displaySegment && displaySegment.patternIndex !== this.displayedPattern) {
      this.displayedPattern = displaySegment.patternIndex;
      this.onPattern?.(displaySegment.patternIndex);
    }
    const stepChanged = displayStep !== this.lastDisplayedStep;
    if (stepChanged) {
      this.lastDisplayedStep = displayStep;
      this.onStep?.(displayStep);
    }
    if ((stepChanged || displaySubtick !== this.lastDisplayedSubtick) && displayStep >= 0) {
      this.lastDisplayedSubtick = displaySubtick;
      this.onPosition?.(displayStep, displaySubtick);
    }
  }

  private startDisplayLoop(): void {
    if (this.frameId !== null || typeof window.requestAnimationFrame !== 'function') return;
    const frame = () => {
      this.frameId = null;
      if (!this.playing) return;
      const context = audioEngine.getContext();
      if (context && context.state === 'running') this.updateDisplay(heardTime(context));
      this.frameId = window.requestAnimationFrame(frame);
    };
    this.frameId = window.requestAnimationFrame(frame);
  }

  private stopDisplayLoop(): void {
    if (this.frameId === null) return;
    if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(this.frameId);
    this.frameId = null;
  }

  /**
   * Moves each track to its next row (M8 alignment). A phrase HOP that played (the bridge reports
   * it after COND, CHA and NTH) sends the track to row XX of its next loop; HOP FF stops it until
   * the transport starts again.
   */
  private advanceTracks(
    length: number,
    /** Set for steps a late timer skipped: their HOPs are read from the cells (no CHA / NTH roll). */
    skippedTracks?: readonly { steps: readonly { fx?: string; fxValue?: number; fx2?: string; fx2Value?: number; fx3?: string; fx3Value?: number }[] }[],
  ): void {
    for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
      const row = this.trackRows[trackIndex];
      const hop = skippedTracks ? storedHop(skippedTracks[trackIndex]?.steps[row]) : trackerBridge.takeHop?.(trackIndex);
      if (this.trackStopped[trackIndex]) continue;
      if (hop === 0xff) {
        this.trackStopped[trackIndex] = true;
      } else if (hop !== undefined) {
        this.trackRows[trackIndex] = hop % length;
        this.trackPasses[trackIndex]++;
      } else if (row + 1 >= length) {
        this.trackRows[trackIndex] = 0;
        this.trackPasses[trackIndex]++;
      } else {
        this.trackRows[trackIndex] = row + 1;
      }
    }
  }

  private tick(): void {
    const context = audioEngine.getContext();
    if (!context || context.state !== 'running') {
      this.stop('Audio paused; tap PLAY to restart.');
      return;
    }
    const now = context.currentTime;
    // The display goes first: positionAtTime reuses one buffer, and the display reads it at the
    // heard time, which is earlier than now.
    this.updateDisplay(heardTime(context));
    const currentPosition = this.positionAtTime(now);

    const currentDuration = currentPosition ? this.stepDuration(currentPosition.absoluteStep) : this.stepDurations[0];
    const horizon = now + LOOKAHEAD_SECONDS + currentDuration / 2;
    this.scheduleCountIn(now, horizon);
    const metronomePulses = this.metronomeEnabled ? getGrooveMetronomePulses(this.groovePreset) : [];
    if (currentPosition && this.nextStep < currentPosition.absoluteStep) this.nextStep = currentPosition.absoluteStep;
    while (this.stepTime(this.nextStep) < horizon) {
      const scheduledStep = this.nextStep;
      const stepTime = this.stepTime(scheduledStep);
      const duration = this.stepDuration(scheduledStep);
      if (stepTime + duration / 2 >= now) {
        let boundary = false;
        if (this.queuedPattern !== null && scheduledStep > 0 && scheduledStep % BAR_STEPS === 0) {
          const index = this.queuedPattern;
          const pattern = projectController.getState().tracker.patterns[index];
          if (!pattern) {
            this.stop('Queued phrase is unavailable.');
            return;
          }
          if (this.segmentCount === MAX_SEGMENTS) {
            for (let segment = 1; segment < MAX_SEGMENTS; segment++) {
              this.segments[segment - 1].patternIndex = this.segments[segment].patternIndex;
              this.segments[segment - 1].startStep = this.segments[segment].startStep;
              this.segments[segment - 1].length = this.segments[segment].length;
            }
            this.segmentCount--;
          }
          const nextSegment = this.segments[this.segmentCount++];
          nextSegment.patternIndex = index;
          nextSegment.startStep = scheduledStep;
          nextSegment.length = pattern.length;
          this.queuedPattern = null;
          boundary = true;
        }
        const segment = this.segmentAt(scheduledStep);
        if (!segment) {
          this.stop('Phrase timeline is unavailable.');
          return;
        }
        const localStep = scheduledStep - segment.startStep;
        const pattern = projectController.getState().tracker.patterns[segment.patternIndex];
        const rmx = this.rmx;
        const rmxStep = rmx
          ? rmxStepIndex(localStep, Math.max(0, rmx.anchor - segment.startStep), segment.length, rmxLoopLength(rmx.mode))
          : null;
        const skippedSteps = scheduledStep - this.trackClockStep;
        if (this.trackSegmentStart === segment.startStep && this.trackClockStep >= 0 && skippedSteps > 0 && skippedSteps <= 1024) {
          // A late timer skipped steps (hiccup): move each track on by them, keeping HOPs and stops.
          const tracks = projectController.getState().tracker.patterns[segment.patternIndex]?.tracks;
          for (let skipped = 0; skipped < skippedSteps; skipped++) this.advanceTracks(segment.length, tracks);
          this.trackClockStep = scheduledStep;
        }
        if (this.trackClockStep !== scheduledStep || this.trackSegmentStart !== segment.startStep) {
          // PLAY, resume, a jump back or a new phrase: every track back on the shared position.
          for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
            this.trackRows[trackIndex] = localStep % segment.length;
            this.trackPasses[trackIndex] = Math.floor(localStep / segment.length);
            this.trackStopped[trackIndex] = false;
          }
          this.trackSegmentStart = segment.startStep;
        }
        let trackMask = 0;
        for (let trackIndex = 0; trackIndex < pattern.tracks.length; trackIndex++) {
          const track = pattern.tracks[trackIndex];
          if (this.trackStopped[track.id]) continue;
          const inRmxRange =
            rmx !== null &&
            rmxStep !== null &&
            track.id >= (rmx.bus === 'B' ? 4 : 0) &&
            track.id <= (rmx.bus === 'A' ? 3 : 7);
          const trackStep = inRmxRange ? rmxStep : this.trackRows[track.id];
          // COND counts the track's own phrase loops (M8 alignment; it counted bars before).
          if (passesTrig(track.steps[trackStep]?.trig, this.trackPasses[track.id], this.fillActive)) trackMask |= 1 << track.id;
        }
        if (rmx) {
          this.scheduledRmxScope.stepIndex = rmxStep ?? localStep % segment.length;
          this.scheduledRmxScope.firstTrack = rmx.bus === 'B' ? 4 : 0;
          this.scheduledRmxScope.lastTrack = rmx.bus === 'A' ? 3 : 7;
          // T2c: tick modes re-fire the grabbed step inside each step (T3 flows from the grab).
          const hits = isRmxTickMode(rmx.mode) ? rmxHitTicks(rmx.mode, scheduledStep - rmx.anchor) : undefined;
          if (hits) {
            const tickSeconds = duration / RMX_TICKS_PER_STEP;
            for (let hit = 0; hit < hits.gaps.length; hit++) this.rmxTails[hit] = rmxTailSeconds(hits.gaps[hit], tickSeconds);
          }
          if (hits) {
            this.scheduledRmxScope.hitTicks = hits.ticks;
            this.scheduledRmxScope.hitTails = this.rmxTails;
          } else {
            delete this.scheduledRmxScope.hitTicks;
            delete this.scheduledRmxScope.hitTails;
          }
        }
        trackerBridge.scheduleStep(
          localStep % segment.length,
          stepTime,
          duration,
          rmx ? this.scheduledRmxScope : undefined,
          segment.patternIndex,
          boundary,
          TRACK_MASKS[trackMask],
          Math.floor(localStep / segment.length),
          this.trackRows,
          this.trackPasses,
        );
        this.advanceTracks(segment.length);
        this.trackClockStep = scheduledStep + 1;
        if (this.metronomeEnabled) {
          const stepInBar = scheduledStep % BAR_STEPS;
          const matchingPulses = metronomePulses.filter((pulse) => pulse.step === stepInBar);
          for (const pulse of matchingPulses) {
            const clickVolume = pulse.subAccent ? this.metronomeVolume * 0.72 : this.metronomeVolume;
            audioEngine.scheduleMetronomeClick(stepTime, clickVolume, pulse.downbeat);
          }
        }
      }
      this.nextStep++;
    }
  }
}

export const trackerEngine = new TrackerEngine();