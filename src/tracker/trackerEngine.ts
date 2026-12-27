import { trackerBridge, type RmxScope, type ScheduledHit, type StepMemory } from './trackerBridge';
import { audioEngine } from '../audio/audioEngine';
import { rmxHitTicks, rmxLoopLength, rmxStepIndex, rmxTailSeconds, isRmxTickMode, RMX_TICKS_PER_STEP, type FxBus, type RmxMode } from '../fx/fxEngine';
import { projectController } from '../project/projectController';
import type { ConditionalTrig } from './stepTypes';
import type { PassStart } from './lanePass';
import { GROOVE_COUNT, isValidGroove, STRAIGHT_GROOVE } from './grooves';
import { feelBpm } from './halfTime';
import { barsFrom, barLineFrom, layGroove, MAX_PHRASE_STEPS, oddBars, phraseBeats, type PhraseBeats } from './meter';
import { feelOffset, leanPush, leastPull, pullAt, pullRange, rowInBar, POCKET_GUARD, POCKET_MOST, type Pocket } from './pocket';
import { clampMtt, heardTime, MTT_PER_STEP, POSITIONS_PER_BAR, POSITIONS_PER_TICK, STEPS_PER_BAR, SUB_TICKS_PER_STEP, trackSteps } from './timingGrid';

const LOOKAHEAD_SECONDS = 0.1;
const TIMER_MS = 25;
const PLAIN_BAR = phraseBeats({ length: STEPS_PER_BAR });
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
const NO_PULL = { reach: 0, limit: 0 };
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
  /** Its bar lines and counts (METER). */
  bars: PhraseBeats;
  /** The same bars, only for a phrase with a meter: its feel starts again on each. */
  oddBars?: PhraseBeats;
  /** The song step its groove counts from: its own start with a meter or after one, else where the phrase before counted from. */
  grooveFrom: number;
}

interface TransportPosition {
  absoluteStep: number;
  stepFraction: number;
}

/** One track's own groove clock (GRV): row lengths in engine positions and where row count 0 starts. */
interface TrackClock {
  grooveId: number;
  positions: number[];
  prefix: number[];
  cycle: number;
  /** When count 0 starts; counts restart at a GRV or an RMX, so the groove lands the same way each pass. */
  origin: number;
  nextCount: number;
}

interface TrackHistory {
  times: Float64Array;
  durations: Float64Array;
  rows: Int32Array;
  /** 1 for a row played on the track's own clock (GRV). */
  own: Uint8Array;
  head: number;
  size: number;
}

/**
 * The transport as it was just before it scheduled one step. Steps are scheduled up to a fifth of a
 * second early, so a pause or a tempo change goes back to the first step not fully heard.
 */
interface StepCheckpoint {
  time: number;
  hits: ScheduledHit[];
  nextStep: number;
  startTime: number;
  grooveId: number;
  grooveFromCommand: boolean;
  grooveRows: readonly number[];
  songGroove: readonly number[];
  grooveFrom: number;
  rows: number[];
  passes: number[];
  lengths: number[];
  stopped: boolean[];
  clocks: (TrackClock | null)[];
  clockStep: number;
  segmentStart: number;
  segment: PatternSegment | null;
  memory: StepMemory | undefined;
  /** The POCKET each track was planned with (null = none), so taking the step back and planning it again agrees. */
  pockets: (Pocket | null | undefined)[];
  /** The phrase it was planned from: once another phrase takes the step over, its own POCKET counts. */
  patternIndex: number;
}

/** The start of one pass of a track, kept until the next ones are heard. */
interface NotedPass { time: number; key: string; restarts: number; start: PassStart }

/** Two times closer than this are the same moment. */
const SAME_MOMENT = 1e-6;

const HISTORY_SIZE = 16;

export function passesTrig(trig: ConditionalTrig | undefined, cycle: number, fillActive: boolean): boolean {
  if (!trig) return true;
  if (trig.fillOnly && !fillActive) return false;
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

/**
 * Where a live hit records: a phrase row plus its MTT, and the MTT lengths (ticks x 8) of the row
 * before, this row and the next, so REC QUANT can follow the groove.
 */
export interface RecordedPosition {
  step: number;
  subTickOffset: number;
  patternIndex: number;
  rowUnits: readonly [number, number, number];
  /** On a looping track (LOOP): the phrase step under the hit, whose grid REC QUANT follows, and the loop's length. */
  loop?: { songStep: number; length: number };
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
  /**
   * When the transport really started (or resumed); before it nothing has a position. startTime is
   * where step 0 would sit under the current groove and tempo, so it moves when they change.
   */
  private transportStart = 0;
  /** The playing groove (M8 grooves, step 3b-1): its number and each row's length in engine positions. */
  private grooveId = 0;
  /** A GGR brought the playing groove in, so it holds until the next one, a phrase with its own, or STOP. */
  private grooveFromCommand = false;
  /** The groove as the phrase plays it (METER starts it again on every bar), counted from song step `grooveFrom`. */
  private grooveRows: readonly number[] = [...STRAIGHT_GROOVE];
  private grooveFrom = 0;
  /** The same groove as saved. */
  private songGroove: readonly number[] = [...STRAIGHT_GROOVE];
  private readonly groovePositions = new Uint16Array(MAX_PHRASE_STEPS);
  /** Positions before each row of one pass, and the length of a whole pass. */
  private readonly groovePrefix = new Float64Array(MAX_PHRASE_STEPS + 1);
  private grooveCycle = 0;
  private readonly grooveListeners = new Set<(id: number, rows: readonly number[]) => void>();
  private readonly positionBuffer: TransportPosition = { absoluteStep: 0, stepFraction: 0 };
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
  /**
   * LOOP (owner 2026-12-26): the steps each track plays before it repeats, its own number or the phrase's (0 = not
   * read yet). A shorter track runs against the phrase and only meets it again on PLAY or a new phrase.
   */
  private readonly trackLengths: number[] = Array(TRACK_COUNT).fill(0);
  /** The rows looping tracks play under the DJFX LOOPER. */
  private readonly rmxTrackSteps: number[] = Array(TRACK_COUNT).fill(0);
  private readonly trackStopped: boolean[] = Array(TRACK_COUNT).fill(false);
  private trackClockStep = -1;
  private trackSegmentStart = -1;
  /**
   * GRV (Stage 6 step 3b-2, owner choice A: M8-exact drift): a track with its own groove runs its own
   * clock and plays its rows on it, so a groove that fits more steps into a beat runs through the
   * phrase faster and keeps cycling. null = the track follows the song clock. PLAY clears them.
   */
  private readonly trackClocks: (TrackClock | null)[] = Array(TRACK_COUNT).fill(null);
  /** The phrase the song clock is in, for tracks on their own clocks. */
  private currentSegment: PatternSegment | null = null;
  /** The last few rows each track played (time, length, row), for its cursor and its recording. */
  private readonly trackHistory: TrackHistory[] = Array.from({ length: TRACK_COUNT }, () => ({
    times: new Float64Array(HISTORY_SIZE), durations: new Float64Array(HISTORY_SIZE), rows: new Int32Array(HISTORY_SIZE), own: new Uint8Array(HISTORY_SIZE), head: 0, size: 0,
  }));
  /** Steps scheduled and not fully heard yet, oldest first. */
  private checkpoints: StepCheckpoint[] = [];
  /** The song was running when it was paused, so resume goes on from that exact spot. */
  private heldInSong = false;
  /** How far each track's own clock had started before the pause, in engine positions. */
  private heldClockAges: (number | null)[] = Array(TRACK_COUNT).fill(null);
  private heldTime = 0;
  /** Set while already heard steps are scheduled again (resume, tempo change). */
  private replaying = false;
  /** Steps taken back and not planned again yet: the POCKETs they had. */
  private takenBack: Pick<StepCheckpoint, 'pockets' | 'patternIndex'>[] = [];
  private keptFrom = -1;
  private keptPockets: StepCheckpoint['pockets'] = [];
  /** The checkpoint of the step being planned. */
  private used: StepCheckpoint | null = null;
  /** How far steps are planned without the extra reach for early hits. */
  private plainHorizon = Infinity;
  private replayTime = 0;
  /** POCKET: each track's own start and length for the step being scheduled, and the length its tables run on. */
  private readonly feel = { times: Array<number>(TRACK_COUNT).fill(0), lengths: Array<number>(TRACK_COUNT).fill(0), tableSteps: Array<number>(TRACK_COUNT).fill(0),
    pulls: Array.from({ length: TRACK_COUNT }, () => ({ reach: 0, limit: 0 })) };
  /** Edits waiting for the next bar line (EUCLID's APPLY while playing), one per key. */
  private readonly barEdits = new Map<string, () => void>();
  private readonly displayedRows: number[] = Array(TRACK_COUNT).fill(-1);
  private readonly trackRowListeners = new Set<(rows: readonly number[]) => void>();
  /** Per track, the passes planned or heard last (the nudge lane shows the one heard), and the RMX restarts so far. */
  private readonly notedPasses: NotedPass[][] = Array.from({ length: TRACK_COUNT }, () => []);
  private readonly trackRestarts: number[] = Array(TRACK_COUNT).fill(0);
  private readonly shownPasses: (PassStart | null)[] = Array(TRACK_COUNT).fill(null);
  private readonly passListeners = new Set<() => void>();

  constructor(bpm = 120) {
    this.bpm = bpm;
    for (let index = 0; index < MAX_SEGMENTS; index++) {
      this.segments.push({ patternIndex: 0, startStep: 0, length: STEPS_PER_BAR, bars: PLAIN_BAR, grooveFrom: 0 });
    }
    this.loadGrooveRows([...STRAIGHT_GROOVE]);
  }

  /** The song's grooves as saved (straight where a save has none). */
  private savedGroove(id: number): number[] {
    const grooves = (projectController.getState().settings as { grooves?: unknown }).grooves;
    const rows = Array.isArray(grooves) ? grooves[id] : undefined;
    return isValidGroove(rows) ? [...rows] : [...STRAIGHT_GROOVE];
  }

  private savedDefaultGroove(): number {
    const id = (projectController.getState().settings as { defaultGroove?: unknown }).defaultGroove;
    return typeof id === 'number' && Number.isInteger(id) && id >= 0 && id < GROOVE_COUNT ? id : 0;
  }

  /** The groove a phrase plays: its own, or the song's. */
  private phraseGroove(patternIndex: number): number {
    const id = projectController.getState().tracker.patterns[patternIndex]?.groove;
    return typeof id === 'number' && Number.isInteger(id) && id >= 0 && id < GROOVE_COUNT ? id : this.savedDefaultGroove();
  }

  private loadGrooveRows(rows: readonly number[]): void {
    this.grooveRows = rows;
    this.groovePrefix[0] = 0;
    for (let row = 0; row < rows.length; row++) {
      this.groovePositions[row] = rows[row] * POSITIONS_PER_TICK;
      this.groovePrefix[row + 1] = this.groovePrefix[row] + this.groovePositions[row];
    }
    this.grooveCycle = this.groovePrefix[rows.length];
  }

  /**
   * Plays groove `id` from step `fromStep` on (GGR, a song groove change, or an edit to the playing
   * groove). Steps already scheduled keep their times; the change lands on the next unscheduled step.
   */
  private switchGroove(id: number, fromStep: number, fromCommand = false): void {
    const rows = this.savedGroove(id);
    const keepTime = this.playing ? this.stepTime(fromStep) : 0;
    this.grooveId = id;
    this.grooveFromCommand = fromCommand;
    this.songGroove = rows;
    const segment = this.playing ? this.segmentAt(fromStep) : this.paused ? this.segmentAt(this.heldStep) : undefined;
    this.grooveFrom = segment?.grooveFrom ?? 0;
    this.loadGrooveRows(layGroove(rows, segment && projectController.getState().tracker.patterns[segment.patternIndex]));
    if (this.playing) this.startTime = keepTime - this.elapsedAtStep(fromStep);
    this.grooveListeners.forEach((listener) => listener(id, rows));
  }

  /** The groove playing now (the phrase's until a GGR changes it). */
  public getGroove(): { id: number; rows: readonly number[] } {
    return { id: this.grooveId, rows: this.songGroove };
  }

  public subscribeGroove(listener: (id: number, rows: readonly number[]) => void): () => void {
    this.grooveListeners.add(listener);
    return () => { this.grooveListeners.delete(listener); };
  }

  /** A new song or phrase groove: plays from the next step while playing, or from the next PLAY. */
  public useGroove(id: number): void {
    if (!Number.isInteger(id) || id < 0 || id >= GROOVE_COUNT) throw new RangeError('Grooves run 00-1F.');
    this.switchGroove(id, this.playing ? this.nextStep : 0);
  }

  /** After the grooves, the song groove or a phrase's change (an undo too): a stopped transport shows the phrase's
   * groove; a playing one picks it up from its next step, or keeps the one a GGR brought in. */
  public refreshGroove(): void {
    const playing = this.playing ? this.currentSegment : null;
    if (playing) this.switchGroove(this.grooveFromCommand ? this.grooveId : this.phraseGroove(playing.patternIndex), this.nextStep, this.grooveFromCommand);
    else this.switchGroove(this.phraseGroove(projectController.getState().settings.activePatternIndex), 0);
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
    const generation = ++this.generation;
    const context = await audioEngine.initialize();
    if (generation !== this.generation) return;
    const state = projectController.getState();
    const index = state.settings.activePatternIndex;
    const firstSegment = this.segments[0];
    firstSegment.patternIndex = index;
    firstSegment.startStep = 0;
    firstSegment.length = state.tracker.patterns[index].length;
    firstSegment.bars = phraseBeats(state.tracker.patterns[index]);
    firstSegment.oddBars = oddBars(state.tracker.patterns[index]);
    firstSegment.grooveFrom = 0;
    this.segmentCount = 1;
    this.playing = true;
    this.nextStep = 0;
    this.switchGroove(this.phraseGroove(index), 0);
    trackerBridge.setTempo?.(bpm);
    this.paused = false;
    this.startTime = context.currentTime + 0.08 + (countIn ? this.countInDuration : 0);
    this.transportStart = this.startTime;
    this.countInActive = countIn;
    this.countInStartTime = context.currentTime + 0.08;
    this.countInNextClick = 0;
    this.pausedDuringCountIn = false;
    this.nextStep = 0;
    this.trackClockStep = -1;
    this.takenBack = [];
    this.checkpoints = [];
    trackerBridge.takeScheduledHits?.();
    this.clearTrackRhythm();
    trackerBridge.resetVariationMemory?.();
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
      this.startTime = this.countInStartTime + this.countInDuration;
      this.transportStart = this.startTime;
      this.nextStep = 0;
    } else {
      this.countInActive = false;
      this.startTime = context.currentTime - this.elapsedAtStep(this.heldStep, this.heldFraction);
      this.transportStart = context.currentTime;
      if (this.heldInSong) this.moveTrackTimes(this.heldTime, context.currentTime);
      else this.nextStep = this.heldStep;
    }
    this.lastDisplayedStep = -1;
    this.lastDisplayedSubtick = -1;
    if (this.heldInSong && !this.pausedDuringCountIn) this.replay(context.currentTime);
    else this.tick();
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
    const now = audioEngine.getContext()?.currentTime ?? this.transportStart;
    this.pausedDuringCountIn = this.countInActive && now < this.transportStart;
    const inSong = now >= this.transportStart;
    if (inSong) this.rewind(now);
    const position = this.positionAtTime(now);
    this.heldInSong = position !== null;
    this.checkpoints = [];
    trackerBridge.takeScheduledHits?.();
    if (!position) this.clearTrackRhythm();
    this.heldTime = now;
    this.holdTrackClocks(now);
    if (position) {
      this.heldStep = position.absoluteStep;
      this.heldSubtick = Math.min(SUBTICKS_PER_STEP - 1, Math.floor(position.stepFraction * SUBTICKS_PER_STEP));
      this.heldFraction = position.stepFraction;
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
    this.takenBack = [];
    this.checkpoints = [];
    this.clearTrackRhythm();
    trackerBridge.cancelPending();
    trackerBridge.setTempo?.(null);
    audioEngine.stopAllVoices();
    audioEngine.cancelMetronomeClicks();
    // An edit still waiting for its bar goes in now.
    this.runBarEdits();
    if (wasActive) this.stopListeners.forEach((listener) => listener());
    this.lastDisplayedStep = 0;
    this.lastDisplayedSubtick = 0;
    if (wasActive) {
      this.onStep?.(0);
      this.onPosition?.(0, 0);
      this.onStopped?.(reason);
    }
  }

  /**
   * Runs `edit` just before the next bar line is planned, so it is heard from that bar on; at once when nothing
   * plays. A newer edit under the same key takes its place.
   */
  public atNextBar(key: string, edit: () => void): void {
    this.barEdits.delete(key);
    if (!this.playing) { edit(); return; }
    this.barEdits.set(key, edit);
    this.planAgain();
  }

  private runBarEdits(): void {
    if (this.barEdits.size === 0) return;
    const edits = [...this.barEdits.values()];
    this.barEdits.clear();
    for (const edit of edits) edit();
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

  /** The first bar line at or after song step `step`, on the bars of the phrase playing there. */
  private barLineFrom(step: number): number {
    const segment = this.segmentAt(step);
    return segment ? segment.startStep + barLineFrom(segment.bars, step - segment.startStep) : step;
  }

  /** The next `count` bars from there on, with where their bars and beats fall (RESAMPLE). A queued phrase takes over on the first bar line not planned yet. */
  public barsAhead(afterTime: number, count: number): { time: number; bpm: number } & ReturnType<typeof barsFrom> {
    const next = this.nextBar(afterTime);
    const first = this.positionAtTime(next.time + SAME_MOMENT)?.absoluteStep ?? 0;
    const taken: ReturnType<typeof barsFrom> = { steps: 0, bars: [], beats: [] };
    const queued = this.queuedPattern === null ? undefined : projectController.getState().tracker.patterns[this.queuedPattern];
    for (let bar = 0; bar < count; bar++) {
      const step = first + taken.steps;
      const segment = this.segmentAt(step);
      const comesIn = queued && step >= Math.max(1, this.nextStep);
      const more = comesIn ? barsFrom(phraseBeats(queued), 0, count - bar)
        : segment ? barsFrom(segment.bars, step - segment.startStep, 1) : barsFrom(PLAIN_BAR, 0, 1);
      taken.bars.push(...more.bars.map((at) => at + taken.steps));
      taken.beats.push(...more.beats.map((at) => at + taken.steps));
      taken.steps += more.steps;
      if (comesIn) break;
    }
    return { ...next, ...taken };
  }

  public nextBar(afterTime: number): { time: number; bpm: number } {
    if (!this.playing) throw new Error('Press PLAY, then RECORD.');
    // The next bar line of the playing phrase on its groove, with the tempo a bar of steps is felt at.
    if (afterTime <= this.transportStart) return { time: this.transportStart, bpm: this.beatBpm };
    const position = this.positionAtTime(afterTime);
    const step = position ? position.absoluteStep + (position.stepFraction > 0 ? 1 : 0) : 0;
    return { time: this.stepTime(this.barLineFrom(step)), bpm: this.beatBpm };
  }

  public setFillActive(active: boolean): void {
    if (this.fillActive === active) return;
    this.fillActive = active;
    this.planAgain();
    this.passListeners.forEach((listener) => listener());
  }

  public setBpm(bpm: number): void {
    if (!Number.isFinite(bpm) || bpm < 40 || bpm > 300) throw new Error('Invalid tempo.');
    if (bpm === this.bpm) return;
    const context = audioEngine.getContext();
    const inSong = this.playing && context !== null && context.currentTime >= this.transportStart;
    if (inSong && context) {
      // Steps not heard yet are taken back and scheduled again at the new tempo.
      for (const voice of this.rewind(context.currentTime)) audioEngine.stopVoice(voice);
      this.holdTrackClocks(context.currentTime);
    }
    const position = inSong && context ? this.positionAtTime(context.currentTime) : null;
    this.bpm = bpm;
    if (this.playing) trackerBridge.setTempo?.(bpm);
    if (position && context) {
      trackerBridge.cancelPending();
      audioEngine.cancelMetronomeClicks();
      this.startTime = context.currentTime - this.elapsedAtStep(position.absoluteStep, position.stepFraction);
      this.transportStart = Math.min(this.transportStart, context.currentTime);
      this.moveTrackTimes(context.currentTime, context.currentTime);
      this.replay(context.currentTime);
    } else if (this.playing && this.countInActive && context) {
      audioEngine.cancelMetronomeClicks();
      this.startTime = this.countInStartTime + this.countInDuration;
      this.transportStart = this.startTime;
      const past = ((context.currentTime - this.countInStartTime) * this.beatBpm) / 15;
      this.countInNextClick = this.countInClicks.filter((step) => step < past).length;
    }
  }

  /** True while the one-bar count-in is still running (playback has not reached step 00 yet). */
  public isCountingIn(): boolean {
    const context = audioEngine.getContext();
    return this.playing && this.countInActive && !!context && context.currentTime < this.transportStart;
  }

  /**
   * Count-in bypass (Stage 6 step 5c, SP-404 style): a pad hit during the count-in starts playback
   * at once; `time` becomes step 00, so the hit is the downbeat. False when there is no count-in.
   */
  public skipCountIn(time: number): boolean {
    const context = audioEngine.getContext();
    if (!context || !this.isCountingIn()) return false;
    const start = Math.max(context.currentTime, Number.isFinite(time) ? time : context.currentTime);
    trackerBridge.cancelPending();
    audioEngine.cancelMetronomeClicks();
    this.countInActive = false;
    this.startTime = start;
    this.transportStart = start;
    this.nextStep = 0;
    this.trackClockStep = -1;
    this.checkpoints = [];
    this.clearTrackRhythm();
    this.lastDisplayedStep = -1;
    this.lastDisplayedSubtick = -1;
    this.tick();
    return true;
  }

  public setMetronome(enabled: boolean, volume = this.metronomeVolume): void {
    this.metronomeEnabled = enabled;
    this.metronomeVolume = Math.max(0, Math.min(1, volume));
    if (!enabled) audioEngine.cancelMetronomeClicks();
  }

  /**
   * Nearest step plus its MTT (48ths of the step, raw, step 3c) relative to the audio clock. With `track`, a
   * track on its own groove (GRV) records onto its own rows.
   */
  /**
   * Where a hit heard at `time` belongs (step 5a): the hit time moved back by this device's recording
   * offset, never before playback began, so a hit on the very first beat still records on step 00.
   */
  public recordPositionHeard(time: number, offsetSeconds: number, track?: number): RecordedPosition | null {
    const offset = Number.isFinite(offsetSeconds) && offsetSeconds > 0 ? offsetSeconds : 0;
    return this.recordPosition(Math.max(this.transportStart, time - offset), track);
  }

  public recordPosition(time: number, track?: number): RecordedPosition | null {
    if (!this.playing || time < this.transportStart) return null;
    // MTT in fixed 1/8 ticks (groove parity A2): the same time on any groove row.
    const unit = 60 / this.bpm / 4 / MTT_PER_STEP;
    const units = (seconds: number) => Math.round(seconds / unit);
    if (track !== undefined && this.currentSegment) {
      // Steps are planned ahead: the row being heard decides, even if the track is back on its SWING by now.
      const playing = this.rowAt(track, time);
      const planned = playing ? this.rowAfter(track, playing.time) : null;
      if (playing && playing.duration > 0 && (this.trackClocks[track] || playing.own || planned?.own)) {
        const length = this.trackLengths[track] || this.currentSegment.length;
        const late = time - playing.time;
        // MTT reaches one row of the step's own length: before a short row, this row holds the hit exactly.
        const nextRow = late / playing.duration >= 0.5 && !(planned && planned.time - time > planned.duration);
        const anchor = nextRow ? planned?.time ?? playing.time + playing.duration : playing.time;
        const step = nextRow ? planned?.row ?? (playing.row + 1) % length : playing.row;
        const here = units(playing.duration);
        return {
          step,
          subTickOffset: clampMtt(units(time - anchor)),
          patternIndex: this.currentSegment.patternIndex,
          // A track on its own clock: its neighbouring rows are taken as this row's length.
          rowUnits: [here, here, here],
        };
      }
    }
    const position = this.positionAtTime(time);
    if (!position) return null;
    let nearest = position.absoluteStep + (position.stepFraction >= 0.5 ? 1 : 0);
    const pocketAt = (step: number): Pocket | undefined => {
      const at = this.segmentAt(step);
      return track === undefined || !at ? undefined : projectController.getState().tracker.patterns[at.patternIndex]?.tracks[track]?.pocket;
    };
    if (pocketAt(nearest)) {
      // POCKET: the hit belongs to the track's step it was played closest to.
      const away = (step: number) => Math.abs(time - this.feelTime(pocketAt(step), step, false));
      for (const step of [position.absoluteStep - 1, position.absoluteStep, position.absoluteStep + 1]) {
        if (step >= 0 && this.stepDuration(step) > 0 && away(step) < away(nearest)) nearest = step;
      }
    }
    // MTT reaches one row of the step's own length: before a short swung row, the step before holds the hit exactly.
    const before = nearest - 1;
    if (before >= 0 && this.stepDuration(before) > 0) {
      const start = this.feelTime(pocketAt(nearest), nearest, false);
      if (start - time > this.feelTime(pocketAt(nearest), nearest + 1) - start) nearest = before;
    }
    const segment = this.segmentAt(nearest);
    if (!segment) return null;
    const songStep = nearest - segment.startStep;
    const pocket = pocketAt(nearest);
    const stepTime = this.feelTime(pocket, nearest, false);
    const between = (step: number) => units(this.feelTime(pocket, step + 1, false) - this.feelTime(pocket, step, false));
    const loop = track === undefined ? undefined : projectController.getState().tracker.patterns[segment.patternIndex]?.tracks[track]?.loop;
    const length = trackSteps(loop, segment.length);
    // A looping track records onto the row it was playing (HOP and RMX can have moved it).
    const played = track !== undefined && length < segment.length ? this.rowAt(track, stepTime + SAME_MOMENT) : null;
    // Raw MTT (step 3c, owner choice A): the hit keeps its exact feel.
    return {
      step: played && stepTime - played.time < SAME_MOMENT && played.row < length ? played.row : songStep % length,
      subTickOffset: clampMtt(units(time - stepTime)),
      patternIndex: segment.patternIndex,
      rowUnits: pocket ? [between(nearest - 1), between(nearest), between(nearest + 1)]
        : [units(this.stepDuration(nearest - 1)), units(this.stepDuration(nearest)), units(this.stepDuration(nearest + 1))],
      ...(length < segment.length ? { loop: { songStep, length } } : {}),
    };
  }

  public queuePattern(index: number | null): boolean {
    if (!this.playing) throw new Error('Transport is not playing.');
    if (index !== null && !projectController.getState().tracker.patterns[index]) {
      throw new Error('Pattern is unavailable.');
    }
    const currentPatternIndex = this.segmentCount > 0 ? this.segments[this.segmentCount - 1].patternIndex : null;
    this.queuedPattern = index === currentPatternIndex ? null : index;
    this.planAgain();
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
    if (!this.playing || !context || context.currentTime < this.transportStart) return false;
    this.rmx ??= { bus, mode, anchor: 0 };
    this.rmx.bus = bus;
    this.rmx.mode = mode;
    this.rmx.anchor = this.positionAtTime(context.currentTime)?.absoluteStep ?? 0;
    this.planAgain();
    return true;
  }

  public stopRmx(): void {
    if (!this.rmx) return;
    this.rmx = null;
    this.planAgain();
  }

  /** The tempo the beat is felt at: half the clock while HALF is on. */
  private get beatBpm(): number {
    return feelBpm({ bpm: this.bpm, halfTime: projectController.getState().settings.halfTime });
  }

  /** A count-in is the phrase's first bar on straight steps, whatever the groove: when each count clicks, in steps. */
  private get countInClicks(): number[] {
    const { starts, beats } = this.segments[0].bars;
    return beats.slice(0, starts[1] ?? beats.length).flatMap((beat, step) => (beat === null ? [] : [step]));
  }

  private get countInDuration(): number {
    const { starts, beats } = this.segments[0].bars;
    return ((starts[1] ?? beats.length) * 15) / this.beatBpm;
  }

  /** Engine positions from step `grooveFrom` (which starts at `startTime`) to the start of `step` (rows repeat). */
  private positionsBefore(step: number): number {
    const rows = this.grooveRows.length;
    const pass = Math.floor((step - this.grooveFrom) / rows);
    const row = step - this.grooveFrom - pass * rows;
    return pass * this.grooveCycle + this.groovePrefix[row];
  }

  /** Seconds for a number of engine positions: whole-number product first, one division, so
   * straight steps stay exact (0.125 s at 120 BPM). */
  private positionsToSeconds(positions: number): number {
    return (positions * 4 * 60) / (this.bpm * POSITIONS_PER_BAR);
  }

  /** The row of the laid-out groove `step` plays. */
  private grooveRow(step: number): number {
    const rows = this.grooveRows.length;
    return (((step - this.grooveFrom) % rows) + rows) % rows;
  }

  private elapsedAtStep(step: number, fraction = 0): number {
    const row = this.grooveRow(step);
    return this.positionsToSeconds(this.positionsBefore(step) + this.groovePositions[row] * fraction);
  }

  private positionAtTime(time: number): TransportPosition | null {
    if (time < this.transportStart) return null;
    const positions = ((time - this.startTime) * this.bpm * POSITIONS_PER_BAR) / (4 * 60);
    if (positions <= 0 && this.grooveFrom === 0) {
      this.positionBuffer.absoluteStep = 0;
      this.positionBuffer.stepFraction = 0;
      return this.positionBuffer;
    }
    const rows = this.grooveRows.length;
    const pass = Math.floor(positions / this.grooveCycle);
    const within = positions - pass * this.grooveCycle;
    let low = 0;
    let high = rows;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (this.groovePrefix[middle] <= within) low = middle;
      else high = middle;
    }
    const length = this.groovePositions[low];
    const fraction = length > 0 ? Math.max(0, Math.min(0.999999999, (within - this.groovePrefix[low]) / length)) : 0;
    this.positionBuffer.absoluteStep = Math.max(0, this.grooveFrom + pass * rows + low);
    this.positionBuffer.stepFraction = fraction;
    return this.positionBuffer;
  }

  private stepTime(step: number): number {
    return this.startTime + this.positionsToSeconds(this.positionsBefore(step));
  }

  /** A step's length on the playing groove; 0 for a skipped step (row 00). */
  private stepDuration(step: number): number {
    return this.positionsToSeconds(this.groovePositions[this.grooveRow(step)]);
  }

  /** LEAN and PUSH are set at the tempo the beat is felt at, so HALF doubles their clock units. */
  private get pocketScale(): number {
    return projectController.getState().settings.halfTime ? 2 : 1;
  }

  /** When a track with `pocket` plays song step `step`. Swing belongs to the phrase's beat, not to a looping track's rows. */
  private feelTime(pocket: Pocket | undefined, step: number, fromPlay = true): number {
    const straight = this.stepTime(step);
    if (!pocket) return straight;
    const segment = this.segmentAt(Math.max(0, step));
    const start = segment?.startStep ?? 0;
    const from = straight + this.positionsToSeconds(feelOffset(pocket, step - start, this.grooveRows, this.pocketScale, step - this.grooveFrom, segment?.oddBars));
    // Nothing sounds before PLAY, so an early first step lands on it; a recorded hit still counts from its own place.
    return fromPlay ? Math.max(Math.min(this.transportStart, straight), from) : from;
  }

  /**
   * The furthest a hit in the phrases playing or cued can sound before its step, in seconds: SWING against a groove
   * that swings harder, early PUSH, PULL, and hits nudged early by more than `covered`. Steps are planned that much
   * sooner, so an early hit is never late.
   */
  private earlyReach(covered: number): number {
    const { patterns } = projectController.getState().tracker;
    const near = [this.currentSegment?.patternIndex ?? this.segments[0].patternIndex, this.queuedPattern]
      .filter((index) => index !== null).map((index) => patterns[index]).filter((pattern) => pattern !== undefined);
    let swung = false;
    let push = 0;
    let pull = 0;
    let nudge = 0;
    for (const pattern of near) for (const { pocket, steps } of pattern.tracks) {
      if (pocket?.swing !== undefined) swung = true;
      push = Math.max(push, -(pocket?.push ?? 0));
      pull = Math.max(pull, pocket?.pull ?? 0);
      for (const step of steps) {
        if (step.instrumentId === null) continue;
        nudge = Math.max(nudge, -(step.subTickOffset ?? 0));
        for (const event of step.events ?? []) nudge = Math.max(nudge, -event.subTickOffset);
      }
    }
    let ticks = 0;
    let longest = 0;
    if (swung || pull > 0) {
      // A GGR or GRV ahead can bring in a groove that swings harder.
      const ids = new Set([this.grooveId, ...near.map((pattern) => pattern.groove ?? this.savedDefaultGroove())]);
      for (const pattern of near) for (const track of pattern.tracks) for (const step of track.steps) {
        for (const [code, value] of [[step.fx, step.fxValue], [step.fx2, step.fx2Value], [step.fx3, step.fx3Value]] as const) {
          if ((code as unknown) === 'GGR' || (code as unknown) === 'GRV') ids.add(Math.max(0, Math.min(GROOVE_COUNT - 1, Math.round(Number(value) || 0))));
        }
      }
      for (const id of ids) for (const pattern of near) {
        const rows = layGroove(this.savedGroove(id), pattern);
        const even = rows.reduce((sum, row) => sum + row, 0) / rows.length;
        // The longest a step gets, with SWING at its most.
        longest = Math.max(longest, ...rows, swung ? even * 1.5 : 0);
        if (swung) rows.reduce((before, row, index) => { ticks = Math.max(ticks, before - index * even); return before + row; }, 0);
      }
    }
    return this.positionsToSeconds((ticks + (longest * pull) / POCKET_MOST) * POSITIONS_PER_TICK + push * this.pocketScale)
      + Math.max(0, this.positionsToSeconds(nudge) - covered);
  }

  private scheduleCountIn(now: number, horizon: number): void {
    if (!this.countInActive) return;
    const clicks = this.countInClicks;
    while (this.countInNextClick < clicks.length) {
      const clickTime = this.countInStartTime + (clicks[this.countInNextClick] * 15) / this.beatBpm;
      if (clickTime >= horizon) break;
      if (clickTime >= now) {
        audioEngine.scheduleMetronomeClick(clickTime, this.metronomeVolume, this.countInNextClick === 0);
      }
      this.countInNextClick++;
    }
    if (now >= this.transportStart) this.countInActive = false;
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
    let passesChanged = false;
    for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
      const heard = this.notedPasses[trackIndex].filter((noted) => noted.time <= now).at(-1)?.start ?? null;
      if (heard === this.shownPasses[trackIndex]) continue;
      this.shownPasses[trackIndex] = heard;
      passesChanged = true;
    }
    if (passesChanged) this.passListeners.forEach((listener) => listener());
    // Each track's own row (GRV drift, HOP, RMX), for the cursor of the track on screen.
    if (this.trackRowListeners.size === 0) return;
    let rowsChanged = false;
    for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
      const row = this.rowAt(trackIndex, now)?.row ?? -1;
      if (row !== this.displayedRows[trackIndex]) {
        this.displayedRows[trackIndex] = row;
        rowsChanged = true;
      }
    }
    if (rowsChanged) this.trackRowListeners.forEach((listener) => listener(this.displayedRows));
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
    // Tracks on their own clocks (GRV) move on their own steps instead.
    for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
      if (!this.trackClocks[trackIndex]) this.advanceTrack(trackIndex, length, skippedTracks);
    }
  }

  private advanceTrack(
    trackIndex: number,
    length: number,
    skippedTracks?: readonly { steps: readonly { fx?: string; fxValue?: number; fx2?: string; fx2Value?: number; fx3?: string; fx3Value?: number }[] }[],
  ): void {
    const row = this.trackRows[trackIndex];
    const steps = this.trackLengths[trackIndex] || length;
    const hop = skippedTracks ? storedHop(skippedTracks[trackIndex]?.steps[row]) : trackerBridge.takeHop?.(trackIndex);
    if (this.trackStopped[trackIndex]) return;
    if (hop === 0xff) {
      this.trackStopped[trackIndex] = true;
    } else if (hop !== undefined) {
      this.trackRows[trackIndex] = hop % steps;
      this.trackPasses[trackIndex]++;
    } else if (row + 1 >= steps) {
      this.trackRows[trackIndex] = 0;
      this.trackPasses[trackIndex]++;
    } else {
      this.trackRows[trackIndex] = row + 1;
    }
  }

  /** A track's own clock for groove `id`, its count 0 at `origin`. */
  private makeTrackClock(id: number, origin: number): TrackClock {
    const rows = this.savedGroove(id);
    const positions = rows.map((ticks) => ticks * POSITIONS_PER_TICK);
    const prefix = [0];
    for (const length of positions) prefix.push(prefix[prefix.length - 1] + length);
    return { grooveId: id, positions, prefix, cycle: prefix[positions.length], origin, nextCount: 0 };
  }

  private clockTime(clock: TrackClock, count: number): number {
    const rows = clock.positions.length;
    const pass = Math.floor(count / rows);
    return clock.origin + this.positionsToSeconds(pass * clock.cycle + clock.prefix[count - pass * rows]);
  }

  private clockDuration(clock: TrackClock, count: number): number {
    return this.positionsToSeconds(clock.positions[count % clock.positions.length]);
  }

  /** Every track on its own clock starts again at count 0 from `time` (phrase change, PLAY, resume, tempo). */
  private restartTrackClocks(time: number): void {
    for (const clock of this.trackClocks) {
      if (!clock) continue;
      clock.origin = time;
      clock.nextCount = 0;
    }
  }

  /** Notes the transport's state before it schedules a step at `time`; returns the note for its hits. */
  private checkpoint(time: number): StepCheckpoint {
    const checkpoint: StepCheckpoint = {
      time,
      hits: [],
      nextStep: this.nextStep,
      startTime: this.startTime,
      grooveId: this.grooveId,
      grooveFromCommand: this.grooveFromCommand,
      grooveRows: this.grooveRows,
      songGroove: this.songGroove,
      grooveFrom: this.grooveFrom,
      rows: [...this.trackRows],
      passes: [...this.trackPasses],
      lengths: [...this.trackLengths],
      stopped: [...this.trackStopped],
      clocks: this.trackClocks.map((clock) => (clock ? { ...clock } : null)),
      clockStep: this.trackClockStep,
      segmentStart: this.trackSegmentStart,
      segment: this.currentSegment ? { ...this.currentSegment } : null,
      memory: trackerBridge.saveStepMemory?.(),
      pockets: [],
      patternIndex: this.currentSegment?.patternIndex ?? -1,
    };
    this.checkpoints.push(checkpoint);
    return checkpoint;
  }

  private unheard(checkpoint: StepCheckpoint, now: number): boolean {
    return checkpoint.time > now + SAME_MOMENT || checkpoint.hits.some((hit) => hit.when > now + SAME_MOMENT);
  }

  /**
   * Puts the transport back to just before the first step not fully heard at `now`. Returns the voices
   * of the hits still to come; hits already heard keep ringing, with their RET re-hits.
   */
  private rewind(now: number, first = this.checkpoints.findIndex((checkpoint) => this.unheard(checkpoint, now))): string[] {
    const undone = first < 0 ? [] : this.checkpoints.splice(first);
    const back = undone[0];
    if (!back) return [];
    this.takenBack = [...undone, ...this.takenBack];
    this.nextStep = back.nextStep;
    this.grooveFromCommand = back.grooveFromCommand;
    if (back.grooveId !== this.grooveId || back.grooveRows !== this.grooveRows) {
      this.grooveId = back.grooveId;
      this.songGroove = back.songGroove;
      this.loadGrooveRows(back.grooveRows);
      this.grooveListeners.forEach((listener) => listener(back.grooveId, back.songGroove));
    }
    this.startTime = back.startTime;
    this.grooveFrom = back.grooveFrom;
    for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
      this.trackRows[trackIndex] = back.rows[trackIndex];
      this.trackPasses[trackIndex] = back.passes[trackIndex];
      this.trackLengths[trackIndex] = back.lengths[trackIndex];
      this.trackStopped[trackIndex] = back.stopped[trackIndex];
      this.trackClocks[trackIndex] = back.clocks[trackIndex];
    }
    for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
      // Passes that begin again are noted again.
      const kept = this.notedPasses[trackIndex].filter((noted) => noted.time < back.time - SAME_MOMENT);
      this.notedPasses[trackIndex] = kept;
      this.trackRestarts[trackIndex] = kept.at(-1)?.restarts ?? 0;
    }
    this.trackClockStep = back.clockStep;
    this.trackSegmentStart = back.segmentStart;
    this.currentSegment = back.segment;
    if (back.memory) trackerBridge.restoreStepMemory?.(back.memory);
    return undone.flatMap((checkpoint) => checkpoint.hits)
      .filter((hit) => hit.when > now + SAME_MOMENT)
      .flatMap((hit) => hit.voices);
  }

  /** Keeps how far each track's own clock has run at `now`, in positions, so a new tempo fits it. */
  private holdTrackClocks(now: number): void {
    for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
      const clock = this.trackClocks[trackIndex];
      this.heldClockAges[trackIndex] = clock ? ((now - clock.origin) * this.bpm * POSITIONS_PER_BAR) / (4 * 60) : null;
    }
  }

  /** Moves the tracks' own clocks and row history from the moment `from` to the moment `to`. */
  private moveTrackTimes(from: number, to: number): void {
    for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
      const clock = this.trackClocks[trackIndex];
      const age = this.heldClockAges[trackIndex];
      if (clock && age !== null) clock.origin = to - this.positionsToSeconds(age);
      for (const noted of this.notedPasses[trackIndex]) noted.time += to - from;
      const history = this.trackHistory[trackIndex];
      for (let index = 0; index < HISTORY_SIZE; index++) {
        // Rows planned but not heard are planned again.
        history.times[index] = history.times[index] > from ? Number.POSITIVE_INFINITY : history.times[index] + to - from;
      }
    }
  }

  /** Schedules again from where rewind() went back to, leaving out everything heard before `now`. */
  /**
   * Early hits (PUSH, PULL, a nudge at a slow tempo) make steps be planned sooner. FILL, the DJFX LOOPER and a cued
   * phrase take those extra steps back and plan them again, so they answer as quickly as on a track with nothing early.
   */
  private planAgain(): void {
    const context = audioEngine.getContext();
    if (!this.playing || !context) return;
    const first = this.checkpoints.findIndex(({ time }) => time >= this.plainHorizon);
    if (first < 0) return;
    // The clicks planned with those steps go too: another phrase may take the steps over.
    audioEngine.cancelMetronomeClicks(this.checkpoints[first].time);
    for (const voice of this.rewind(context.currentTime, first)) audioEngine.stopVoice(voice);
    this.replay(context.currentTime);
  }

  /** The POCKET a track's step is planned with: the one it had, when the step was taken back. */
  private pocketFor(trackIndex: number, now: Pocket | undefined): Pocket | undefined {
    const kept = this.keptFrom === (this.currentSegment?.patternIndex ?? -1) ? this.keptPockets[trackIndex] : undefined;
    const pocket = kept === undefined ? now : kept ?? undefined;
    if (this.used) {
      this.used.pockets[trackIndex] = pocket ?? null;
      this.used.patternIndex = this.currentSegment?.patternIndex ?? -1;
    }
    return pocket;
  }

  private replay(now: number): void {
    this.replaying = true;
    this.replayTime = now + SAME_MOMENT;
    trackerBridge.setReplayFrom?.(now + SAME_MOMENT);
    try {
      this.tick();
    } finally {
      this.replaying = false;
      trackerBridge.setReplayFrom?.(null);
    }
  }

  private remember(trackIndex: number, time: number, duration: number, row: number, own = false): void {
    const history = this.trackHistory[trackIndex];
    history.times[history.head] = time;
    history.durations[history.head] = duration;
    history.rows[history.head] = row;
    history.own[history.head] = own ? 1 : 0;
    history.head = (history.head + 1) % HISTORY_SIZE;
    history.size = Math.min(HISTORY_SIZE, history.size + 1);
  }

  /** The row a track was playing at `time` (latest remembered row that started by then), or -1. */
  private rowAt(trackIndex: number, time: number): { row: number; time: number; duration: number; own: boolean } | null {
    const history = this.trackHistory[trackIndex];
    let best: { row: number; time: number; duration: number; own: boolean } | null = null;
    for (let index = 0; index < history.size; index++) {
      const at = (history.head - 1 - index + HISTORY_SIZE) % HISTORY_SIZE;
      if (history.times[at] <= time && (!best || history.times[at] > best.time)) {
        best = { row: history.rows[at], time: history.times[at], duration: history.durations[at], own: history.own[at] === 1 };
      }
    }
    return best;
  }

  /** The first row a track plays after `time`, where it is planned already. */
  private rowAfter(trackIndex: number, time: number): { row: number; time: number; duration: number; own: boolean } | null {
    const history = this.trackHistory[trackIndex];
    let next: { row: number; time: number; duration: number; own: boolean } | null = null;
    for (let index = 0; index < history.size; index++) {
      const at = (history.head - 1 - index + HISTORY_SIZE) % HISTORY_SIZE;
      // Rows taken back by a pause or a tempo change have no time.
      if (Number.isFinite(history.times[at]) && history.times[at] > time && (!next || history.times[at] < next.time)) {
        next = { row: history.rows[at], time: history.times[at], duration: history.durations[at], own: history.own[at] === 1 };
      }
    }
    return next;
  }

  /** The row a track is on as heard now, or where it was paused: its own under LOOP, GRV, HOP and RMX. Null when stopped. */
  public heardRow(trackIndex: number): number | null {
    const context = audioEngine.getContext();
    const time = this.playing && context ? heardTime(context) : this.paused && this.heldInSong ? this.heldTime : null;
    return time === null ? null : this.rowAt(trackIndex, time)?.row ?? null;
  }

  /** Each track's row as heard now (tracks drift with GRV and move with HOP / RMX), for the cursor. */
  public subscribeTrackRows(listener: (rows: readonly number[]) => void): () => void {
    this.trackRowListeners.add(listener);
    return () => { this.trackRowListeners.delete(listener); };
  }

  /** The start of the pass each track is heard in (null before PLAY), for the nudge lane; a stable object per pass. */
  public heardPass(trackIndex: number): PassStart | null {
    return this.shownPasses[trackIndex];
  }

  public get isFillActive(): boolean {
    return this.fillActive;
  }

  /** Called when a track starts another pass, as heard, and when FILL is pressed or let go. */
  public subscribePasses(listener: () => void): () => void {
    this.passListeners.add(listener);
    return () => { this.passListeners.delete(listener); };
  }

  /** Notes the pass a track is about to begin at `time`, once; `step` = the song step to come. */
  private notePass(trackIndex: number, time: number, step: number, firstPlayed = false): void {
    const segment = this.currentSegment;
    if (!segment) return;
    const restarts = this.trackRestarts[trackIndex];
    const key = `${segment.startStep} ${this.trackPasses[trackIndex]} ${restarts}`;
    const noted = this.notedPasses[trackIndex];
    if (noted.at(-1)?.key === key) return;
    const zero = this.stepTime(step);
    const units = (at: number) => Math.round((((at - zero) * this.bpm * POSITIONS_PER_BAR) / (4 * 60)) * 1e6) / 1e6;
    noted.push({
      time, key, restarts,
      start: {
        patternIndex: segment.patternIndex, step: step - segment.startStep, grooveStep: step - this.grooveFrom,
        rows: [...this.trackRows], passes: [...this.trackPasses], stopped: [...this.trackStopped],
        groove: { id: this.grooveId, rows: this.grooveRows, fromCommand: this.grooveFromCommand },
        clocks: this.trackClocks.map((clock) => (clock ? {
          id: clock.grooveId, rows: clock.positions.map((length) => length / POSITIONS_PER_TICK), origin: units(clock.origin), count: clock.nextCount,
        } : null)),
        play: units(this.transportStart),
        firstPlayed,
      },
    });
    if (noted.length > 4) noted.shift();
  }

  public isTrackOnOwnGroove(trackIndex: number): boolean {
    return Boolean(this.trackClocks[trackIndex]);
  }

  private clearTrackRhythm(): void {
    this.trackClocks.fill(null);
    this.trackRestarts.fill(0);
    this.notedPasses.forEach((noted) => { noted.length = 0; });
    this.shownPasses.fill(null);
    this.passListeners.forEach((listener) => listener());
    for (const history of this.trackHistory) {
      history.head = 0;
      history.size = 0;
    }
    this.displayedRows.fill(-1);
    this.trackRowListeners.forEach((listener) => listener(this.displayedRows));
  }

  /** When each track's step at the moment being scheduled ends (its next step starts). */
  private readonly momentEnds = new Map<number, number>();

  /**
   * GGR (M8: "sets the groove for all tracks") on a row about to play: the song from step `fromStep`, and every
   * track on its own clock from its own next step, keeping its own phase.
   */
  private playGroove(id: number, fromStep: number): void {
    this.switchGroove(id, fromStep, true);
    for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
      const clock = this.trackClocks[trackIndex];
      if (clock) this.trackClocks[trackIndex] = this.makeTrackClock(id, this.clockTime(clock, clock.nextCount));
    }
  }

  /**
   * RMX takes effect once every step of the same moment has played, so it never matters which track's step was
   * scheduled first (two clocks can round the same moment differently).
   */
  private applyTrackFlow(): void {
    const segment = this.currentSegment;
    const ends = [...this.momentEnds].sort(([a], [b]) => a - b);
    this.momentEnds.clear();
    if (!segment || ends.length === 0) return;
    const stepEnds = new Map(ends);
    const length = segment.length;
    const remixes = [...(trackerBridge.takeRemixes?.() ?? [])].sort((a, b) => a.track - b.track);
    for (const remix of remixes) {
      // RMX XY (M8, choice c): tracks 1 to X (0 = all) left of the conductor restart at row Y on the
      // conductor's next step; a track on its own clock restarts its groove there too.
      const restartAt = stepEnds.get(remix.track);
      if (restartAt === undefined) continue;
      const last = remix.x === 0 ? remix.track - 1 : Math.min(remix.track - 1, remix.x - 1);
      for (let target = 0; target <= last; target++) {
        this.trackRows[target] = remix.y % (this.trackLengths[target] || length);
        this.trackRestarts[target]++;
        const clock = this.trackClocks[target];
        if (clock) {
          clock.origin = restartAt;
          clock.nextCount = 0;
        }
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

    const currentDuration = currentPosition ? this.stepDuration(currentPosition.absoluteStep) : this.stepDuration(0);
    this.plainHorizon = now + LOOKAHEAD_SECONDS + currentDuration / 2;
    const horizon = this.plainHorizon + this.earlyReach(currentDuration / 2);
    this.scheduleCountIn(now, horizon);
    let heard = 0;
    while (heard < this.checkpoints.length && !this.unheard(this.checkpoints[heard], now)) heard++;
    if (heard > 0) this.checkpoints.splice(0, heard);
    // Replayed steps started in the past on purpose; otherwise a late timer skips what it missed.
    const lateBefore = this.replaying ? Number.NEGATIVE_INFINITY : now;
    if (!this.replaying && currentPosition && this.nextStep < currentPosition.absoluteStep) this.nextStep = currentPosition.absoluteStep;
    // Song steps and the steps of tracks on their own clocks, one moment at a time, earliest first.
    for (let guard = 0; guard < 4096; guard++) {
      let moment = this.stepTime(this.nextStep);
      for (const clock of this.trackClocks) {
        if (clock) moment = Math.min(moment, this.clockTime(clock, clock.nextCount));
      }
      if (moment >= horizon) break;
      const due = moment + SAME_MOMENT;
      const checkpoint = this.checkpoint(moment);
      const kept = this.takenBack.shift();
      this.keptPockets = kept?.pockets ?? [];
      this.keptFrom = kept?.patternIndex ?? -1;
      this.used = checkpoint;
      // The song goes first: a phrase change restarts the tracks' own clocks. A 00 row takes no
      // time, so one clock can have more than one step at this moment.
      for (let steps = 0; steps < 16 && this.stepTime(this.nextStep) <= due; steps++) {
        if (!this.processSongStep(lateBefore)) return;
      }
      for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
        for (let steps = 0; steps < 16; steps++) {
          const clock = this.trackClocks[trackIndex];
          if (!clock || this.clockTime(clock, clock.nextCount) > due) break;
          this.processTrackStep(trackIndex, lateBefore);
        }
      }
      this.applyTrackFlow();
      checkpoint.hits = trackerBridge.takeScheduledHits?.() ?? [];
    }
  }

  /** A loop set, changed or ended while its track runs on its own clock: the track goes on from where it is. */
  private followLoop(trackIndex: number, steps: number): void {
    if (this.trackLengths[trackIndex] === steps) return;
    this.trackLengths[trackIndex] = steps;
    this.trackRows[trackIndex] %= steps;
  }

  /** PULL's way back for the step a track plays from `from`, no further than PLAY. */
  private setPull(trackIndex: number, from: number, { reach, limit }: { reach: number; limit: number }): void {
    this.feel.pulls[trackIndex] = { reach, limit: Math.min(limit, Math.max(0, from - this.transportStart)) };
  }

  /** The tracks of `mask` the DJFX LOOPER is not repeating: a repeated row's GRV and GGR do not play again. */
  private withoutLooper(mask: number, rmxStep: number | null): ReadonlySet<number> {
    if (!this.rmx || rmxStep === null) return TRACK_MASKS[mask];
    return TRACK_MASKS[this.rmx.bus === 'A' ? mask & 0xf0 : this.rmx.bus === 'B' ? mask & 0x0f : 0];
  }

  /** One step of a track on its own clock (GRV). */
  private processTrackStep(trackIndex: number, now: number): void {
    let clock = this.trackClocks[trackIndex];
    const segment = this.currentSegment;
    if (!clock) return;
    if (!this.trackStopped[trackIndex]) this.notePass(trackIndex, this.clockTime(clock, clock.nextCount), this.nextStep);
    let count = clock.nextCount++;
    if (!segment) return;
    const time = this.clockTime(clock, count);
    let duration = this.clockDuration(clock, count);
    const length = segment.length;
    if (this.trackStopped[trackIndex]) return;
    const pattern = projectController.getState().tracker.patterns[segment.patternIndex];
    this.followLoop(trackIndex, trackSteps(pattern?.tracks[trackIndex]?.loop, length));
    const row = this.trackRows[trackIndex];
    if (duration === 0 || !pattern) {
      // A 00 row: no step, the track moves on.
      this.advanceTrack(trackIndex, length, pattern?.tracks);
      return;
    }
    if (time + duration / 2 < now) {
      // Late (timer hiccup): move on without playing, reading HOPs from the cells.
      this.advanceTrack(trackIndex, length, pattern.tracks);
      return;
    }
    const track = pattern.tracks.find((item) => item.id === trackIndex);
    const plays = track ? passesTrig(track.steps[row]?.trig, this.trackPasses[trackIndex], this.fillActive) : false;
    if (plays) {
      // GRV and GGR start on their own row: this row is already the new groove's first.
      const grooves = trackerBridge.readGrooves?.(segment.patternIndex, TRACK_MASKS[1 << trackIndex], this.trackRows, this.trackPasses);
      if (grooves?.song !== undefined) this.playGroove(grooves.song, this.nextStep);
      const own = grooves?.tracks.get(trackIndex) ?? grooves?.song;
      if (own !== undefined) {
        clock = this.makeTrackClock(own, time);
        clock.nextCount = 1;
        count = 0;
        this.trackClocks[trackIndex] = clock;
        duration = this.clockDuration(clock, 0);
      }
    }
    const pocket = this.pocketFor(trackIndex, track?.pocket);
    // LEAN and PUSH go along on a track's own groove; its beats are its own rows.
    const late = (at: number) => (pocket ? this.positionsToSeconds(leanPush(pocket, rowInBar(at, segment.length, segment.oddBars)) * this.pocketScale) : 0);
    const next = this.clockTime(clock, count + 1) + late(row + 1);
    const guard = this.positionsToSeconds(POCKET_GUARD);
    const felt = pocket ? Math.min(time + late(row), next - guard) : time;
    // Nothing sounds before PLAY.
    const from = pocket ? Math.max(Math.min(this.transportStart, time), felt) : time;
    const lasts = pocket ? Math.max(guard, next - from) : duration;
    if (plays && duration > 0) {
      this.feel.times[trackIndex] = from;
      this.feel.lengths[trackIndex] = lasts;
      this.feel.tableSteps[trackIndex] = duration;
      this.feel.pulls[trackIndex] = NO_PULL;
      if (pocket?.pull) {
        const rowBefore = count > 0 ? this.clockDuration(clock, count - 1) : duration;
        this.setPull(trackIndex, from, pullRange(pocket, rowBefore, rowBefore + late(row) - late(row - 1), leastPull(track?.steps[row === 0 ? (this.trackLengths[trackIndex] || length) - 1 : row - 1]), guard));
      }
      trackerBridge.scheduleStep(
        row, time, duration, undefined, segment.patternIndex, false, TRACK_MASKS[1 << trackIndex],
        this.trackPasses[trackIndex], this.trackRows, this.trackPasses, true, pocket ? this.feel : undefined,
      );
    }
    this.remember(trackIndex, from, lasts, row, true);
    this.advanceTrack(trackIndex, length);
    this.momentEnds.set(trackIndex, time + duration);
  }

  /** One step of the song clock: every track that follows it, phrase changes, DJFX LOOPER, the click. */
  private processSongStep(now: number): boolean {
    const scheduledStep = this.nextStep;
    const stepTime = this.stepTime(scheduledStep);
    let duration = this.stepDuration(scheduledStep);
    // A skipped step (groove row 00) takes no time and plays nothing; its tracks still move on.
    if (duration === 0) {
      if (this.trackClockStep === scheduledStep) {
        const segment = this.segmentAt(scheduledStep);
        if (segment) this.advanceTracks(segment.length);
        this.trackClockStep = scheduledStep + 1;
      }
    } else if (stepTime + duration / 2 >= now) {
      let boundary = false;
      const onBar = this.barLineFrom(scheduledStep) === scheduledStep;
      if (onBar) this.runBarEdits();
      if (this.queuedPattern !== null && scheduledStep > 0 && onBar) {
        const index = this.queuedPattern;
        const pattern = projectController.getState().tracker.patterns[index];
        if (!pattern) {
          this.stop('Queued phrase is unavailable.');
          return false;
        }
        if (this.segmentCount === MAX_SEGMENTS) {
          for (let segment = 1; segment < MAX_SEGMENTS; segment++) {
            this.segments[segment - 1].patternIndex = this.segments[segment].patternIndex;
            this.segments[segment - 1].startStep = this.segments[segment].startStep;
            this.segments[segment - 1].length = this.segments[segment].length;
            this.segments[segment - 1].bars = this.segments[segment].bars;
            this.segments[segment - 1].oddBars = this.segments[segment].oddBars;
            this.segments[segment - 1].grooveFrom = this.segments[segment].grooveFrom;
          }
          this.segmentCount--;
        }
        const left = this.segmentAt(scheduledStep - 1);
        const before = left && projectController.getState().tracker.patterns[left.patternIndex];
        // With odd bars about, the groove starts again with the phrase; between phrases in 4/4 it runs on.
        const metered = Boolean(before?.meter ?? pattern.meter);
        const nextSegment = this.segments[this.segmentCount++];
        nextSegment.patternIndex = index;
        nextSegment.startStep = scheduledStep;
        nextSegment.length = pattern.length;
        nextSegment.bars = phraseBeats(pattern);
        nextSegment.oddBars = oddBars(pattern);
        nextSegment.grooveFrom = metered ? scheduledStep : left?.grooveFrom ?? 0;
        // A phrase with a groove of its own brings it in, and gives the song groove back when it leaves. Between
        // phrases that follow the song a GGR holds, as before.
        const changes = before?.groove !== undefined || pattern.groove !== undefined;
        if (changes || metered) {
          if (changes) this.switchGroove(this.phraseGroove(index), scheduledStep);
          else this.switchGroove(this.grooveId, scheduledStep, this.grooveFromCommand);
          duration = this.stepDuration(scheduledStep);
        }
        this.queuedPattern = null;
        boundary = true;
      }
      const segment = this.segmentAt(scheduledStep);
      if (!segment) {
        this.stop('Phrase timeline is unavailable.');
        return false;
      }
      this.currentSegment = segment;
      const localStep = scheduledStep - segment.startStep;
      const pattern = projectController.getState().tracker.patterns[segment.patternIndex];
      // The same for the band: a phrase with a groove of its own takes it back from a GGR when it starts again.
      if (localStep > 0 && localStep % segment.length === 0 && this.grooveFromCommand && pattern.groove !== undefined) {
        this.switchGroove(this.phraseGroove(segment.patternIndex), scheduledStep);
        duration = this.stepDuration(scheduledStep);
      }
      const rmx = this.rmx;
      const grabbed = (length: number) => (rmx
        ? rmxStepIndex(localStep, Math.max(0, rmx.anchor - segment.startStep), length, rmxLoopLength(rmx.mode))
        : null);
      const rmxStep = grabbed(segment.length);
      const skippedSteps = scheduledStep - this.trackClockStep;
      if (this.trackSegmentStart === segment.startStep && this.trackClockStep >= 0 && skippedSteps > 0 && skippedSteps <= 1024) {
        // A late timer skipped steps (hiccup): move each track on by them, keeping HOPs and stops.
        const tracks = projectController.getState().tracker.patterns[segment.patternIndex]?.tracks;
        for (let skipped = 0; skipped < skippedSteps; skipped++) this.advanceTracks(segment.length, tracks);
        this.trackClockStep = scheduledStep;
      }
      const restart = this.trackClockStep !== scheduledStep || this.trackSegmentStart !== segment.startStep;
      let alreadyPlayed = 0;
      for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
        const steps = trackSteps(pattern.tracks[trackIndex]?.loop, segment.length);
        // A GRV borrows a track from its saved SWING: the SWING returns, on the phrase's beat, when the track's
        // phrase starts again. A track without SWING keeps its GRV, as on the M8.
        const comesBack = this.trackClocks[trackIndex] !== null && pattern.tracks[trackIndex]?.pocket?.swing !== undefined
          && localStep % steps === 0;
        if (comesBack) {
          this.trackClocks[trackIndex] = null;
          // Its pass is cut short: the one that starts here is another, whatever its number.
          this.trackRestarts[trackIndex]++;
        }
        if (!restart && !comesBack && steps === this.trackLengths[trackIndex]) continue;
        if (!restart && this.trackClocks[trackIndex]) {
          this.followLoop(trackIndex, steps);
          continue;
        }
        // PLAY, resume, a jump back or a new phrase: every track back on the shared position. A loop set, changed
        // or ended while playing puts its track where it would be had it been that way since the phrase began.
        this.trackLengths[trackIndex] = steps;
        this.trackRows[trackIndex] = localStep % steps;
        this.trackPasses[trackIndex] = Math.floor(localStep / steps);
        if (restart) this.trackStopped[trackIndex] = false;
        if (comesBack) {
          // Its own clock may have run ahead and played this row already.
          const { head, rows, times } = this.trackHistory[trackIndex];
          const latest = (head - 1 + HISTORY_SIZE) % HISTORY_SIZE;
          if (rows[latest] === this.trackRows[trackIndex] && Math.abs(stepTime - times[latest]) < duration) alreadyPlayed |= 1 << trackIndex;
        }
      }
      if (restart) {
        // Tracks on their own grooves start their clocks again from this step.
        this.restartTrackClocks(stepTime);
        this.trackSegmentStart = segment.startStep;
      }
      for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
        if (!this.trackClocks[trackIndex] && !this.trackStopped[trackIndex]) this.notePass(trackIndex, stepTime, scheduledStep, (alreadyPlayed & (1 << trackIndex)) !== 0);
      }
      let trackMask = 0;
      let rmxOnLoops = false;
      const songTracks: number[] = [];
      for (let trackIndex = 0; trackIndex < pattern.tracks.length; trackIndex++) {
        const track = pattern.tracks[trackIndex];
        if (this.trackClocks[track.id]) continue;
        songTracks.push(track.id);
        if (this.trackStopped[track.id]) continue;
        const inRmxRange =
          rmx !== null &&
          rmxStep !== null &&
          track.id >= (rmx.bus === 'B' ? 4 : 0) &&
          track.id <= (rmx.bus === 'A' ? 3 : 7);
        // The DJFX LOOPER repeats what each track was playing: a looping track's own rows, not the phrase's.
        const loops: boolean = inRmxRange && this.trackLengths[track.id] < segment.length;
        const trackStep: number = !inRmxRange ? this.trackRows[track.id] : loops ? grabbed(this.trackLengths[track.id]) ?? rmxStep : rmxStep;
        this.rmxTrackSteps[track.id] = trackStep;
        if (loops) rmxOnLoops = true;
        // COND counts the track's own phrase loops (M8 alignment; it counted bars before).
        if (passesTrig(track.steps[trackStep]?.trig, this.trackPasses[track.id], this.fillActive)) trackMask |= 1 << track.id;
      }
      if (rmx) {
        this.scheduledRmxScope.stepIndex = rmxStep ?? localStep % segment.length;
        this.scheduledRmxScope.firstTrack = rmx.bus === 'B' ? 4 : 0;
        this.scheduledRmxScope.lastTrack = rmx.bus === 'A' ? 3 : 7;
        if (rmxOnLoops) this.scheduledRmxScope.trackSteps = this.rmxTrackSteps;
        else delete this.scheduledRmxScope.trackSteps;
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
      // GRV and GGR start on their own row, so they are read before the row plays.
      const grooves = trackerBridge.readGrooves?.(segment.patternIndex, this.withoutLooper(trackMask, rmxStep), this.trackRows, this.trackPasses);
      if (grooves?.song !== undefined) {
        this.playGroove(grooves.song, scheduledStep);
        duration = this.stepDuration(scheduledStep);
      }
      for (const [trackIndex, id] of grooves?.tracks ?? []) {
        // From this row on the track runs groove `id` on its own clock, which plays the row itself.
        const clock = this.makeTrackClock(id, stepTime);
        this.trackClocks[trackIndex] = clock;
        if (alreadyPlayed & (1 << trackIndex)) {
          // This row was heard on the clock that just ended: the new one goes on from the next.
          clock.nextCount = 1;
          this.advanceTrack(trackIndex, segment.length);
        }
        trackMask &= ~(1 << trackIndex);
        songTracks.splice(songTracks.indexOf(trackIndex), 1);
      }
      trackMask = duration === 0 ? 0 : trackMask & ~alreadyPlayed;
      let felt = false;
      for (const trackIndex of songTracks) {
        const pocket = this.pocketFor(trackIndex, pattern.tracks[trackIndex].pocket);
        const from = this.feelTime(pocket, scheduledStep);
        if (pocket) felt = true;
        this.feel.times[trackIndex] = from;
        this.feel.lengths[trackIndex] = pocket ? this.feelTime(pocket, scheduledStep + 1) - from : duration;
        this.feel.pulls[trackIndex] = NO_PULL;
        if (pocket?.pull) {
          const { steps } = pattern.tracks[trackIndex];
          const row = this.trackRows[trackIndex];
          const before = leastPull(steps[row === 0 ? this.trackLengths[trackIndex] - 1 : row - 1]);
          const { reach, limit } = pullAt(pocket, scheduledStep - segment.startStep, this.grooveRows, this.pocketScale, before, scheduledStep - this.grooveFrom, segment.oddBars);
          this.setPull(trackIndex, from, { reach: this.positionsToSeconds(reach), limit: this.positionsToSeconds(limit) });
        }
        // SWING replaces the groove, so its tables run on the even step.
        this.feel.tableSteps[trackIndex] = pocket?.swing === undefined ? duration : this.positionsToSeconds(this.grooveCycle / this.grooveRows.length);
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
        false,
        felt ? this.feel : undefined,
      );
      for (const trackIndex of songTracks) this.remember(trackIndex, this.feel.times[trackIndex], this.feel.lengths[trackIndex], this.trackRows[trackIndex]);
      this.advanceTracks(segment.length);
      this.trackClockStep = scheduledStep + 1;
      for (const trackIndex of songTracks) this.momentEnds.set(trackIndex, stepTime + duration);
      // The click follows the phrase's count, accented on each bar; the quarters inside a count are softer.
      const beat = segment.bars.beats[localStep % segment.bars.beats.length];
      if (this.metronomeEnabled && beat && !(this.replaying && stepTime < this.replayTime)) {
        audioEngine.scheduleMetronomeClick(stepTime, this.metronomeVolume * (beat === 'quarter' ? 0.5 : 1), beat === 'bar');
      }
    }
    this.nextStep++;
    return true;
  }
}

export const trackerEngine = new TrackerEngine();