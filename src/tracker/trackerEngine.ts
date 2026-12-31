import { trackerBridge, type PlayedPhrase, type RmxScope, type ScheduledHit, type StepMemory } from './trackerBridge';
import { audioEngine } from '../audio/audioEngine';
import { rmxHitTicks, rmxLoopLength, rmxStepIndex, rmxTailSeconds, isRmxTickMode, RMX_TICKS_PER_STEP, type FxBus, type RmxMode } from '../fx/fxEngine';
import { projectController, type Pattern, type PhraseTrack, type TrackerStepItem } from '../project/projectController';
import { chainPhrases, filledPlace, firstPlace, isOpenTrack, nextPlace, phraseSlot, savedPhrase, songCell, type PlayPlan, type TrackPlace } from './songGrid';
import type { ConditionalTrig } from './stepTypes';
import type { PassStart } from './lanePass';
import { GROOVE_COUNT, grooveBar, isValidGroove, phraseRows, STRAIGHT_GROOVE } from './grooves';
import { feelBpm } from './halfTime';
import { feelOffset, leanPush, leastPull, pullAt, pullRange, POCKET_GUARD, POCKET_MOST, type Pocket } from './pocket';
import { clampMtt, heardTime, MTT_PER_STEP, NEAR_ROWS, PHRASE_STEPS, POSITIONS_PER_BAR, POSITIONS_PER_TICK, STEPS_PER_BAR, SUB_TICKS_PER_STEP, TICKS_PER_STEP } from './timingGrid';

const LOOKAHEAD_SECONDS = 0.1;
const TIMER_MS = 25;
/** A track that comes this many times to a row that takes no time (HOP to HOP, or groove rows of 00) has nothing left to play. */
const MOST_IDLE = 256;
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
/** What a number nothing has been written in yet plays. */
const EMPTY_PHRASE: PhraseTrack = { id: 0, steps: Array.from({ length: PHRASE_STEPS }, (): TrackerStepItem => ({ note: '---', instrumentId: null })) };
const EMPTY_BLOCK: Pattern = { id: 0, name: '', length: PHRASE_STEPS, tracks: [EMPTY_PHRASE] };
const NO_PLACES: readonly (TrackPlace | null)[] = Array.from({ length: TRACK_COUNT }, () => null);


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
}

interface TransportPosition {
  absoluteStep: number;
  stepFraction: number;
}

/** One track's own groove clock: row lengths in engine positions and where row count 0 starts. */
interface TrackClock {
  grooveId: number;
  /**
   * The track plays the song's groove, only not on the song's steps: a HOP or an RMX moved it, and its groove goes with
   * its own phrase rows. It rejoins the song when its phrase next starts on a bar line. Off = the groove of a GRV.
   */
  follows: boolean;
  /** The groove of the phrase itself (step 2): the track goes back to the song's with the next phrase that has none. */
  byPhrase?: boolean;
  positions: number[];
  prefix: number[];
  cycle: number;
  /** When count 0 starts. The groove starts over with every phrase, so a count is the phrase row, or counts from a GRV's row. */
  origin: number;
  nextCount: number;
}

interface TrackHistory {
  times: Float64Array;
  /** Where the groove puts the row, before POCKET moves it. */
  grid: Float64Array;
  durations: Float64Array;
  rows: Int32Array;
  /** 1 for a row played on the track's own clock (GRV). */
  own: Uint8Array;
  /** Where in the song it was, while a plan plays. */
  places: (TrackPlace | null)[];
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
  rows: number[];
  passes: number[];
  turns: number[];
  geared: number[];
  places: (TrackPlace | null)[];
  left: number[];
  plays: ReadonlyMap<number, number>[];
  band: number | null;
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

/** A row a track played, when, and how long. */
interface HeardRow { row: number; time: number; duration: number; own: boolean; place: TrackPlace | null }

/** Two times closer than this are the same moment. */
const SAME_MOMENT = 1e-6;

const HISTORY_SIZE = 32;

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
  /** Which of the block's phrases the row is in; absent while no song or chain plays (then it is the track's own). */
  slot?: number;
  /** Per entry of `near`, the phrase number it is in; absent while no song or chain plays. */
  nearPhrases?: readonly number[];
  rowUnits: readonly [number, number, number];
  /** The step of the grid you hear under the hit, which REC QUANT follows, and the rows the track plays around it, in order (see quantizeOnRows). */
  gridStep: number;
  near: readonly number[];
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
  /** The groove as a phrase plays it: one length per phrase row, starting over in every phrase. */
  private grooveRows: readonly number[] = phraseRows(STRAIGHT_GROOVE);
  /** Every row takes the same time, so it does not matter which one a track is on. */
  private grooveEven = true;
  /** The same groove as saved. */
  private songGroove: readonly number[] = [...STRAIGHT_GROOVE];
  private readonly groovePositions = new Uint16Array(PHRASE_STEPS);
  /** Positions before each row of one pass, and the length of a whole pass. */
  private readonly groovePrefix = new Float64Array(PHRASE_STEPS + 1);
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
   * Each track plays its own 16-row phrase: its row and how often it has gone round. A phrase HOP moves one track (HOP XX
   * goes to row XX of the next pass and takes no time; HOP FF stops the track until the transport starts again). They
   * follow the song's steps until a HOP or an RMX moves them; PLAY or a new phrase brings every track back. A late timer
   * that skips steps moves each track on by the skipped steps instead, so HOPs and stops survive it.
   */
  private readonly trackRows: number[] = Array(TRACK_COUNT).fill(0);
  private readonly trackPasses: number[] = Array(TRACK_COUNT).fill(0);
  /**
   * SONG, CHAIN or PHRASE play (step 2, owner 2026-12-30): each track is on a place of its own and goes to its next phrase
   * when the one it plays ends, whatever the others do. `trackPasses` then counts how often the track has played that
   * phrase, so a COND or NTH counts a phrase's repeats in a chain. Null = the eight tracks of one block go round.
   */
  private plan: PlayPlan | null = null;
  private readonly places: (TrackPlace | null)[] = Array(TRACK_COUNT).fill(null);
  /** The phrase each track played before the one it is on (0 = none). */
  private readonly leftPhrases: number[] = Array(TRACK_COUNT).fill(0);
  private readonly phrasePlays: ReadonlyMap<number, number>[] = Array.from({ length: TRACK_COUNT }, () => new Map());
  /** How often each track has begun a phrase, and the one of those whose own groove has been put on. */
  private readonly trackTurns: number[] = Array(TRACK_COUNT).fill(0);
  private readonly gearedTurns: number[] = Array(TRACK_COUNT).fill(-1);
  /** The groove all tracks' phrases share, which the song clock is on (null = none; a GGR can play over it for a while). */
  private bandGroove: number | null = null;
  private recordBars = 0;
  /** What the DJFX LOOPER repeats on a track, where that is another phrase than the one the track is on by now. */
  private readonly loopedPlaces: (TrackPlace | null)[] = Array(TRACK_COUNT).fill(null);
  private shownPlaces: readonly (TrackPlace | null)[] = NO_PLACES;
  private readonly placeListeners = new Set<() => void>();
  /** How many rows in a row took a track no time. */
  private readonly trackIdle: number[] = Array(TRACK_COUNT).fill(0);
  /** The rows each track plays under the DJFX LOOPER, and the ones it grabbed (in the order they played, from song step `from`). */
  private readonly rmxTrackSteps: number[] = Array(TRACK_COUNT).fill(0);
  private rmxGrab: { from: number; rows: readonly (readonly { row: number; place: TrackPlace | null }[])[] } | null = null;
  private readonly trackStopped: boolean[] = Array(TRACK_COUNT).fill(false);
  private trackClockStep = -1;
  private trackSegmentStart = -1;
  /**
   * GRV (Stage 6 step 3b-2, owner choice A: M8-exact drift): a track with its own groove runs its own
   * clock and plays its rows on it, so a groove that fits more steps into a beat runs through the
   * phrase faster and keeps cycling. A track a HOP moved off the song's steps does the same on the song's
   * groove (`follows`). null = the track follows the song clock. PLAY clears them.
   */
  private readonly trackClocks: (TrackClock | null)[] = Array(TRACK_COUNT).fill(null);
  /** The phrase the song clock is in, for tracks on their own clocks. */
  private currentSegment: PatternSegment | null = null;
  /** The last few rows each track played (time, length, row), for its cursor and its recording. */
  private readonly trackHistory: TrackHistory[] = Array.from({ length: TRACK_COUNT }, () => ({
    times: new Float64Array(HISTORY_SIZE), grid: new Float64Array(HISTORY_SIZE), durations: new Float64Array(HISTORY_SIZE), rows: new Int32Array(HISTORY_SIZE), own: new Uint8Array(HISTORY_SIZE), places: Array<TrackPlace | null>(HISTORY_SIZE).fill(null), head: 0, size: 0,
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
      this.segments.push({ patternIndex: 0, startStep: 0 });
    }
    this.loadGrooveRows(phraseRows(STRAIGHT_GROOVE));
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

  // ---- What each track plays ----

  private phraseAt(number: number): { pattern: Pattern; track: PhraseTrack } {
    return savedPhrase(projectController.getState().tracker, number) ?? { pattern: EMPTY_BLOCK, track: EMPTY_PHRASE };
  }

  /** The phrase a track is on. */
  private phraseOn(trackIndex: number): { pattern: Pattern; track: PhraseTrack } | undefined {
    if (this.plan) {
      const place = this.places[trackIndex];
      return place ? this.phraseAt(place.phrase) : undefined;
    }
    const pattern = this.currentSegment ? projectController.getState().tracker.patterns[this.currentSegment.patternIndex] : undefined;
    const track = pattern?.tracks.find(({ id }) => id === trackIndex);
    return pattern && track ? { pattern, track } : undefined;
  }

  private readonly playedPhrase = (trackIndex: number): PlayedPhrase | null => {
    const place = this.loopedPlaces[trackIndex] ?? this.places[trackIndex];
    return place && { id: trackIndex, tsp: place.tsp, ...this.phraseAt(place.phrase) };
  };

  private setPlace(trackIndex: number, place: TrackPlace | null): void {
    this.places[trackIndex] = place;
    if (!place) {
      this.trackStopped[trackIndex] = true;
      return;
    }
    const plays = this.phrasePlays[trackIndex];
    this.trackPasses[trackIndex] = plays.get(place.phrase) ?? 0;
    this.phrasePlays[trackIndex] = new Map(plays).set(place.phrase, this.trackPasses[trackIndex] + 1);
  }

  /** Every track on the first phrase of what PLAY plays. */
  private enterPlan(plan: PlayPlan): void {
    const { tracker } = projectController.getState();
    for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
      this.phrasePlays[trackIndex] = new Map();
      this.leftPhrases[trackIndex] = 0;
      this.trackTurns[trackIndex] = 0;
      this.gearedTurns[trackIndex] = -1;
      this.trackRows[trackIndex] = 0;
      this.trackStopped[trackIndex] = false;
      this.setPlace(trackIndex, firstPlace(tracker, plan, trackIndex));
    }
  }

  /** A track's phrase has ended: the same one again, or, in a chain or the song, the next one. */
  private nextPass(trackIndex: number): void {
    this.trackTurns[trackIndex]++;
    const place = this.places[trackIndex];
    if (!this.plan) this.trackPasses[trackIndex]++;
    else if (place) {
      this.leftPhrases[trackIndex] = place.phrase;
      this.setPlace(trackIndex, nextPlace(projectController.getState().tracker, this.plan, trackIndex, place));
    }
  }

  /** A track on a song row with no phrases yet: it only counts bars for a recording, and is not part of the band. */
  private isSilent(trackIndex: number): boolean {
    const place = this.places[trackIndex];
    if (!place || this.trackStopped[trackIndex]) return true;
    const { tracker } = projectController.getState();
    return place.phrase === 0 && chainPhrases(tracker, songCell(tracker, place.row, trackIndex)).length === 0;
  }

  /** REC BARS while recording (step 3): how many phrases long a track with nothing in it goes round; 0 = not recording. */
  public setRecordBars(bars: number): void {
    this.recordBars = Math.max(0, Math.floor(bars));
    if (this.plan) this.plan = { ...this.plan, bars: this.recordBars };
  }

  /**
   * The song row a hit heard at `time` on this track would make phrases on, when nothing is there yet; null = its phrase is
   * there already, or the hit came before the song.
   */
  public openRow(trackIndex: number, time: number): number | null {
    const heard = this.playing && this.plan && this.plan.mode !== 'phrase' && this.positionAtTime(Math.max(this.transportStart, time));
    const place = heard ? this.places[trackIndex] : null;
    return place && isOpenTrack(projectController.getState().tracker, place.row, trackIndex) ? place.row : null;
  }

  /** The groove every playing phrase is on, for the phrases a recording makes to be on too. */
  public get sharedPhraseGroove(): number | undefined {
    return this.bandGroove ?? undefined;
  }

  /** A track that was open has its phrases now: it is in the one its bars count to, and what it played was too. */
  public trackFilled(trackIndex: number, row: number): void {
    const { tracker } = projectController.getState();
    const filled = <T extends TrackPlace | null | undefined>(place: T): T | TrackPlace => (place && place.row === row ? filledPlace(tracker, trackIndex, place) : place);
    const fill = (places: (TrackPlace | null)[]) => { places[trackIndex] = filled(places[trackIndex]); };
    const phrases = chainPhrases(tracker, songCell(tracker, row, trackIndex));
    const leftOf = (place: TrackPlace | null) => (place && (place.bar ?? place.chainRow) > 0 ? phrases[((place.bar ?? place.chainRow) - 1) % phrases.length]?.phrase ?? 0 : 0);
    this.leftPhrases[trackIndex] = leftOf(this.places[trackIndex]);
    fill(this.places);
    fill(this.loopedPlaces);
    const now = this.places[trackIndex];
    if (now) this.phrasePlays[trackIndex] = new Map([[now.phrase, 1]]);
    for (const back of this.checkpoints) {
      back.left[trackIndex] = leftOf(back.places[trackIndex]);
      fill(back.places);
      const at = back.places[trackIndex];
      if (at) back.plays[trackIndex] = new Map([[at.phrase, 1]]);
    }
    const history = this.trackHistory[trackIndex];
    history.places = history.places.map(filled);
    this.rmxGrab?.rows[trackIndex].forEach((played) => { played.place = filled(played.place); });
    this.notedPasses.forEach((passes) => passes.forEach((noted) => {
      if (noted.start.places) noted.start = { ...noted.start, places: noted.start.places.map((place, track) => (track === trackIndex ? filled(place) : place)) };
    }));
  }

  private grooveNumber(id: unknown): number | undefined {
    return typeof id === 'number' && Number.isInteger(id) && id >= 0 && id < GROOVE_COUNT ? id : undefined;
  }

  /** The groove set on the phrase a track plays, while a plan plays. */
  private setGroove(trackIndex: number): number | undefined {
    const on = this.plan ? this.phraseOn(trackIndex) : undefined;
    return on && this.grooveNumber(on.track.groove ?? on.pattern.groove);
  }

  /** The same, unless the track's SWING takes a groove's place. */
  private ownGroove(trackIndex: number): number | undefined {
    return this.phraseOn(trackIndex)?.track.pocket?.swing === undefined ? this.setGroove(trackIndex) : undefined;
  }

  /** The groove all the tracks that play have on their phrases, all of which begin here; undefined = they differ, or one has none. */
  private sharedGroove(): number | undefined {
    const playing = this.places.flatMap((_, trackIndex) => (this.isSilent(trackIndex) ? [] : [trackIndex]));
    if (playing.length === 0 || playing.some((trackIndex) => this.trackRows[trackIndex] !== 0)) return undefined;
    const [first, ...others] = playing.map((trackIndex) => this.setGroove(trackIndex));
    return others.every((id) => id === first) ? first : undefined;
  }

  /**
   * At the top of the song clock's 16 rows: when every track's phrase begins here on the same groove of its own, the
   * song clock takes that groove, so the click and SWING go along (a whole band in 7/8). It gives it back when they part.
   */
  private shareGroove(step: number, time: number): void {
    const shared = this.sharedGroove();
    if (shared !== undefined) {
      if (shared !== this.grooveId || this.grooveFromCommand) this.switchGroove(shared, step);
      this.bandGroove = shared;
      return;
    }
    const band = this.bandGroove;
    if (band === null) return;
    if (this.places.every((_, trackIndex) => this.isSilent(trackIndex) || this.setGroove(trackIndex) === band)) {
      // It takes the song back from a GGR at the next bar.
      if (this.grooveFromCommand) this.switchGroove(band, step);
      return;
    }
    for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
      // A track still in a phrase with that groove keeps it.
      const clock = this.trackClocks[trackIndex];
      if (!this.places[trackIndex] || (clock && !clock.follows) || this.ownGroove(trackIndex) !== band) continue;
      if (clock) Object.assign(clock, { follows: false, byPhrase: true });
      else this.trackClocks[trackIndex] = this.placeClock({ ...this.makeTrackClock(band, 0), byPhrase: true }, time, this.trackRows[trackIndex]);
      this.gearedTurns[trackIndex] = this.trackTurns[trackIndex];
    }
    this.bandGroove = null;
    // A GGR goes on: the tracks that begin a phrase with a groove of their own leave it.
    if (!this.grooveFromCommand) this.switchGroove(this.savedDefaultGroove(), step);
  }

  /** The song clock is on groove `own`, or goes back to it when a GGR ends. */
  private sharesGroove(own: number): boolean {
    return own === this.bandGroove || (own === this.grooveId && !this.grooveFromCommand);
  }

  /** The clock a track goes on with at `time`, where a phrase begins: the phrase's own groove, or the one it was on. */
  private regear(trackIndex: number, clock: TrackClock, time: number): TrackClock {
    const row = this.trackRows[trackIndex];
    const own = this.ownGroove(trackIndex);
    this.gearedTurns[trackIndex] = this.trackTurns[trackIndex];
    // A GRV holds, as on the M8, while the same phrase goes round; another phrase brings its own groove in.
    const held = !clock.byPhrase && !clock.follows && this.places[trackIndex]?.phrase === this.leftPhrases[trackIndex];
    if (own !== undefined && !held) {
      // On the groove the whole song is on, it follows the song.
      const shared = this.sharesGroove(own);
      return this.placeClock({ ...this.makeTrackClock(shared ? this.grooveId : own, 0, shared), byPhrase: !shared }, time, row);
    }
    return this.placeClock(clock.byPhrase ? this.makeTrackClock(this.grooveId, 0, true) : clock, time, row);
  }

  /** Where each track is as heard now (null = nothing there), for the song, chain and phrase screens. */
  public heardPlaces(): readonly (TrackPlace | null)[] {
    return this.shownPlaces;
  }

  public subscribePlaces(listener: () => void): () => void {
    this.placeListeners.add(listener);
    return () => { this.placeListeners.delete(listener); };
  }

  private showPlaces(places: readonly (TrackPlace | null)[]): void {
    if (places.every((place, trackIndex) => place === this.shownPlaces[trackIndex])) return;
    this.shownPlaces = places;
    this.placeListeners.forEach((listener) => listener());
  }

  /** The groove a phrase plays: its own, or the song's. */
  private phraseGroove(patternIndex: number): number {
    const id = projectController.getState().tracker.patterns[patternIndex]?.groove;
    return typeof id === 'number' && Number.isInteger(id) && id >= 0 && id < GROOVE_COUNT ? id : this.savedDefaultGroove();
  }

  private loadGrooveRows(rows: readonly number[]): void {
    this.grooveRows = rows;
    this.grooveEven = rows.every((ticks) => ticks === rows[0]);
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
    this.loadGrooveRows(phraseRows(rows));
    if (this.playing) this.startTime = keepTime - this.elapsedAtStep(fromStep);
    // Tracks off the song's steps play its groove too: the new one from their next row on.
    for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
      const clock = this.trackClocks[trackIndex];
      if (clock?.follows) this.trackClocks[trackIndex] = this.regrooved(trackIndex, clock, id);
    }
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
    // While every phrase playing has the same groove of its own, the song stays on that.
    if (this.playing && this.bandGroove !== null) return;
    this.switchGroove(id, this.playing ? this.nextStep : 0);
  }

  /** After the grooves, the song groove or a phrase's change (an undo too): a stopped transport shows the phrase's
   * groove; a playing one picks it up from its next step, or keeps the one a GGR brought in. */
  public refreshGroove(): void {
    const playing = this.playing ? this.currentSegment : null;
    if (playing && this.plan) this.switchGroove(this.grooveFromCommand ? this.grooveId : this.bandGroove ?? this.savedDefaultGroove(), this.nextStep, this.grooveFromCommand);
    else if (playing) this.switchGroove(this.grooveFromCommand ? this.grooveId : this.phraseGroove(playing.patternIndex), this.nextStep, this.grooveFromCommand);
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

  /** `plan` = what to play (step 2); without one, the active block's eight tracks go round. */
  public async start(bpm = this.bpm, countIn = false, plan: PlayPlan | null = null): Promise<void> {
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
    this.segmentCount = 1;
    this.playing = true;
    this.nextStep = 0;
    this.plan = plan && { ...plan, bars: this.recordBars };
    this.places.fill(null);
    this.loopedPlaces.fill(null);
    this.bandGroove = null;
    trackerBridge.setPhrases?.(plan ? this.playedPhrase : null);
    if (this.plan) this.enterPlan(this.plan);
    const shared = plan ? this.sharedGroove() : undefined;
    this.bandGroove = shared ?? null;
    this.switchGroove(plan ? shared ?? this.savedDefaultGroove() : this.phraseGroove(index), 0);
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
        const step = (this.heldStep - segment.startStep) % PHRASE_STEPS;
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

  /** The first bar line at or after song step `step`; phrases are one bar long and start on one. */
  private barLineFrom(step: number): number {
    return Math.ceil(step / STEPS_PER_BAR) * STEPS_PER_BAR;
  }

  /** Ticks in a straight step on this clock: twice as many under HALF. */
  private get straightTicks(): number {
    return TICKS_PER_STEP * this.pocketScale;
  }

  /**
   * The next `count` bars from there on as they play, in felt steps, with where bars and beats fall (RESAMPLE): a groove
   * with rows of 00 has shorter bars. A queued phrase takes over on the first bar line not planned yet.
   */
  public barsAhead(afterTime: number, count: number): { time: number; bpm: number; steps: number; bars: number[]; beats: number[] } {
    const next = this.nextBar(afterTime);
    const first = this.positionAtTime(next.time + SAME_MOMENT)?.absoluteStep ?? 0;
    const { patterns } = projectController.getState().tracker;
    const taken = { steps: 0, bars: [] as number[], beats: [] as number[] };
    for (let bar = 0; bar < count; bar++) {
      const comesIn = this.queuedPattern !== null && first + bar * STEPS_PER_BAR >= Math.max(1, this.nextStep);
      const playing = this.segmentAt(first)?.patternIndex;
      const changes = comesIn && (patterns[this.queuedPattern ?? 0]?.groove !== undefined || patterns[playing ?? 0]?.groove !== undefined);
      const rows = changes ? this.savedGroove(this.phraseGroove(this.queuedPattern ?? 0)) : this.songGroove;
      const { steps, beats } = grooveBar(rows, this.straightTicks);
      taken.bars.push(taken.steps);
      taken.beats.push(...beats.map((at) => at + taken.steps));
      taken.steps += steps;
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
      this.countInNextClick = this.countInBar.beats.filter((step) => step < past).length;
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
   * Where a hit heard at `time` belongs (step 5a): the hit time moved back by this device's recording
   * offset, never before playback began, so a hit on the very first beat still records on step 00.
   */
  public recordPositionHeard(time: number, offsetSeconds: number, track?: number): RecordedPosition | null {
    const offset = Number.isFinite(offsetSeconds) && offsetSeconds > 0 ? offsetSeconds : 0;
    return this.recordPosition(Math.max(this.transportStart, time - offset), track);
  }

  /** Nearest step plus its MTT (raw, step 3c) relative to the audio clock. With `track`, a track records onto its own rows (GRV, HOP, RMX). */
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
        const late = time - playing.time;
        // MTT reaches one row of the step's own length: before a short row, this row holds the hit exactly.
        const nextRow = late / playing.duration >= 0.5 && !(planned && planned.time - time > planned.duration);
        const anchor = nextRow ? planned?.time ?? playing.time + playing.duration : playing.time;
        const step = nextRow ? planned?.row ?? this.rowAway(track, playing.row, 1) : playing.row;
        const here = units(playing.duration);
        const place = nextRow && planned ? planned.place : playing.place;
        return {
          step,
          subTickOffset: clampMtt(units(time - anchor)),
          ...this.blockOf(place, this.currentSegment.patternIndex),
          // A track on its own clock: its neighbouring rows are taken as this row's length.
          rowUnits: [here, here, here],
          gridStep: step,
          ...this.rowsNear(track, step, place),
        };
      }
    }
    const position = this.positionAtTime(time);
    if (!position) return null;
    const heardPlace = track === undefined ? null : this.rowAt(track, time)?.place ?? this.places[track];
    // A track with nothing to play here has no phrase to record in.
    if (this.plan && !heardPlace?.phrase) return null;
    // A row of 00 takes no time, so a hit there belongs to the next row that does.
    let nearest = this.playedStep(position.absoluteStep + (position.stepFraction >= 0.5 ? 1 : 0), 1);
    const pocketAt = (step: number): Pocket | undefined => {
      if (heardPlace) return this.phraseAt(heardPlace.phrase).track.pocket;
      const at = this.segmentAt(step);
      return track === undefined || !at ? undefined : projectController.getState().tracker.patterns[at.patternIndex]?.tracks[track]?.pocket;
    };
    if (pocketAt(nearest)) {
      // POCKET: the hit belongs to the track's step it was played closest to.
      const away = (step: number) => Math.abs(time - this.feelTime(pocketAt(step), step, false));
      for (const step of [this.playedStep(position.absoluteStep - 1, -1), position.absoluteStep, this.playedStep(position.absoluteStep + 1, 1)]) {
        if (step >= 0 && this.stepDuration(step) > 0 && away(step) < away(nearest)) nearest = step;
      }
    }
    // MTT reaches one row of the step's own length: before a short swung row, the step before holds the hit exactly.
    const before = this.playedStep(nearest - 1, -1);
    if (before >= 0) {
      const start = this.feelTime(pocketAt(nearest), nearest, false);
      if (start - time > this.feelTime(pocketAt(nearest), nearest + 1) - start) nearest = before;
    }
    const segment = this.segmentAt(nearest);
    if (!segment) return null;
    const songStep = nearest - segment.startStep;
    const pocket = pocketAt(nearest);
    const stepTime = this.feelTime(pocket, nearest, false);
    const between = (step: number) => units(this.feelTime(pocket, this.playedStep(step + 1, 1), false) - this.feelTime(pocket, step, false));
    const [last, next] = [this.playedStep(nearest - 1, -1), this.playedStep(nearest + 1, 1)];
    // A track a HOP or an RMX moved records onto the row it was playing.
    const played = track === undefined ? null : this.rowAt(track, stepTime + SAME_MOMENT);
    const at: { row: number; place: TrackPlace | null } = played && stepTime - played.time < SAME_MOMENT ? played
      // Not planned yet: the row it comes to there.
      : track !== undefined && nearest >= this.nextStep && !this.trackStopped[track] ? this.walk(track, this.trackRows[track], nearest - this.nextStep, this.places[track])
        : { row: songStep % PHRASE_STEPS, place: heardPlace };
    const step = at.row;
    // Raw MTT (step 3c, owner choice A): the hit keeps its exact feel.
    return {
      step,
      subTickOffset: clampMtt(units(time - stepTime)),
      ...this.blockOf(at.place, segment.patternIndex),
      rowUnits: pocket ? [between(last), between(nearest), between(next)]
        : [units(this.stepDuration(last)), units(this.stepDuration(nearest)), units(this.stepDuration(next))],
      gridStep: songStep,
      ...this.rowsNear(track, step, at.place),
    };
  }

  /** Where a phrase is saved: the place's own, or block `patternIndex` while no song or chain plays. */
  private blockOf(place: TrackPlace | null, patternIndex: number): { patternIndex: number; slot?: number } {
    return place ? phraseSlot(place.phrase) : { patternIndex };
  }

  /** The song step at `step`, or the next one that takes time (`way` -1: the one before). */
  private playedStep(step: number, way: 1 | -1): number {
    let at = step;
    for (let away = 0; away < PHRASE_STEPS && this.stepDuration(at) === 0; away++) at += way;
    return at;
  }

  /**
   * The row a track comes to `away` rows from `row`, round its phrase and past its HOPs. On a row of 00 it goes on to the
   * next one that takes time, or back to the last one with `skip` -1.
   */
  private rowAway(trackIndex: number, row: number, away: number, skip: 1 | -1 = 1): number {
    return this.walk(trackIndex, row, away, this.places[trackIndex], skip).row;
  }

  /** The same with the phrase the row is in: in a chain or the song the rows go on into the phrases before and after. */
  private walk(trackIndex: number, row: number, away: number, from: TrackPlace | null, skip: 1 | -1 = 1): { row: number; place: TrackPlace | null } {
    const clock = this.trackClocks[trackIndex];
    const current = this.places[trackIndex];
    let place = from;
    const stepsHere = () => (place ? this.phraseAt(place.phrase).track.steps : this.phraseOn(trackIndex)?.track.steps);
    const lasts = (at: number) => {
      if (!clock) return this.groovePositions[at];
      // Another phrase starts its groove at the top.
      const count = place === current ? clock.nextCount + at - this.trackRows[trackIndex] : at;
      return clock.positions[((count % clock.positions.length) + clock.positions.length) % clock.positions.length];
    };
    const hop = (at: number) => {
      const cells = stepsHere()?.[at];
      const lane = cells ? ([cells.fx, cells.fx2, cells.fx3] as unknown[]).indexOf('HOP') : -1;
      return cells && lane >= 0 ? [cells.fxValue, cells.fx2Value, cells.fx3Value][lane] ?? 0 : undefined;
    };
    const onward = () => {
      if (!this.plan || !place) return;
      // The phrase just heard is followed by the one the track is on by now.
      place = current && place !== current ? current : nextPlace(projectController.getState().tracker, this.plan, trackIndex, place) ?? place;
    };
    const down = (at: number) => {
      const next = (at + 1) % PHRASE_STEPS;
      if (next === 0) onward();
      const target = hop(next);
      if (target === undefined || target === 0xff) return next;
      onward();
      return target % PHRASE_STEPS;
    };
    const up = (at: number) => {
      if (at > 0) return at - 1;
      if (this.plan && place && place === current && this.leftPhrases[trackIndex] > 0) place = { ...place, phrase: this.leftPhrases[trackIndex] };
      // Before the first row comes the last one of the pass: the one above its first HOP.
      const end = Array.from({ length: PHRASE_STEPS }, (_, index) => index).find((index) => index > 0 && hop(index) !== undefined);
      return (end ?? PHRASE_STEPS) - 1;
    };
    let at = row;
    for (let step = 0; step < Math.abs(away); step++) at = away > 0 ? down(at) : up(at);
    for (let skipped = 0; skipped < PHRASE_STEPS && lasts(at) === 0; skipped++) at = skip > 0 ? down(at) : up(at);
    return { row: at, place };
  }

  /** The cells of the row a track plays before the one it is on, for PULL. */
  private cellsBefore(trackIndex: number): TrackerStepItem | undefined {
    const { row, place } = this.walk(trackIndex, this.trackRows[trackIndex], -1, this.places[trackIndex], -1);
    return (place ? this.phraseAt(place.phrase).track : this.phraseOn(trackIndex)?.track)?.steps[row];
  }

  private rowsNear(trackIndex: number | undefined, row: number, from: TrackPlace | null): { near: number[]; nearPhrases?: number[] } {
    const found = Array.from({ length: 2 * NEAR_ROWS + 1 }, (_, index) => {
      const away = index - NEAR_ROWS;
      return trackIndex === undefined ? { row: (row + away + PHRASE_STEPS) % PHRASE_STEPS, place: null } : this.walk(trackIndex, row, away, from);
    });
    return { near: found.map((at) => at.row), ...(from ? { nearPhrases: found.map(({ place }) => place?.phrase ?? from.phrase) } : {}) };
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
    this.rmxGrab = null;
    this.planAgain();
    return true;
  }

  public stopRmx(): void {
    if (!this.rmx) return;
    this.rmx = null;
    this.planAgain();
  }

  /** How many steps that take time the song plays from step `from` up to `to`. */
  private stepsTaking(from: number, to: number): number {
    let row = this.grooveRow(from);
    const phrase = this.grooveRows.filter((ticks) => ticks > 0).length;
    let count = Math.floor((to - from) / PHRASE_STEPS) * phrase;
    for (let left = (to - from) % PHRASE_STEPS; left > 0; left--) {
      if (this.grooveRows[row] > 0) count++;
      row = (row + 1) % PHRASE_STEPS;
    }
    return count;
  }

  /** The step the DJFX LOOPER grabbed in the phrase playing: a phrase that comes in under it is grabbed from its top. */
  private get rmxFrom(): number {
    return Math.max(this.rmx?.anchor ?? 0, this.currentSegment?.startStep ?? 0);
  }

  private inLooper(trackIndex: number): boolean {
    return this.rmx !== null && trackIndex >= (this.rmx.bus === 'B' ? 4 : 0) && trackIndex <= (this.rmx.bus === 'A' ? 3 : 7);
  }

  /** The DJFX LOOPER is repeating at song step `step`: it has played what it grabbed once. */
  private repeats(step: number): boolean {
    return this.rmx !== null && step >= this.rmxFrom && this.stepsTaking(this.rmxFrom, step) >= rmxLoopLength(this.rmx.mode);
  }

  /** The row the DJFX LOOPER repeats for a track at song step `step`: what the track played there, whatever its own row was. */
  private grabbedRow(trackIndex: number, step: number): { row: number; place: TrackPlace | null } | undefined {
    if (!this.rmx) return undefined;
    const from = this.rmxFrom;
    if (this.rmxGrab?.from !== from) {
      const start = this.stepTime(from);
      const half = this.stepDuration(from) / 2;
      this.rmxGrab = {
        from,
        rows: this.trackHistory.map((history) => {
          const played = new Map<number, { at: number; row: number; place: TrackPlace | null }>();
          for (let back = history.size - 1; back >= 0; back--) {
            const index = (history.head - 1 - back + HISTORY_SIZE) % HISTORY_SIZE;
            const at = history.grid[index];
            // A row planned twice counts once: the later plan is what is heard.
            if (Number.isFinite(at) && at >= start - (history.own[index] ? half : SAME_MOMENT)) played.set(Math.round(at * 1e4), { at, row: history.rows[index], place: history.places[index] });
          }
          return [...played.values()].sort((a, b) => a.at - b.at);
        }),
      };
    }
    return this.rmxGrab.rows[trackIndex][this.stepsTaking(from, step) % rmxLoopLength(this.rmx.mode)];
  }

  /** The tempo the beat is felt at: half the clock while HALF is on. */
  private get beatBpm(): number {
    return feelBpm({ bpm: this.bpm, halfTime: projectController.getState().settings.halfTime });
  }

  /**
   * A count-in is one bar on straight steps, whatever the groove, and clicks on its beats; a groove with rows of 00
   * counts in the shorter bar it plays.
   */
  private get countInBar(): { steps: number; beats: number[] } {
    return grooveBar(this.songGroove.includes(0) ? this.songGroove : STRAIGHT_GROOVE, this.songGroove.includes(0) ? this.straightTicks : STRAIGHT_GROOVE[0]);
  }

  private get countInDuration(): number {
    return (this.countInBar.steps * 15) / this.beatBpm;
  }

  /** Engine positions from step 0 (which starts at `startTime`) to the start of `step`; the rows repeat with the phrase. */
  private positionsBefore(step: number): number {
    const row = this.grooveRow(step);
    return ((step - row) / PHRASE_STEPS) * this.grooveCycle + this.groovePrefix[row];
  }

  /** Seconds for a number of engine positions: whole-number product first, one division, so
   * straight steps stay exact (0.125 s at 120 BPM). */
  private positionsToSeconds(positions: number): number {
    return (positions * 4 * 60) / (this.bpm * POSITIONS_PER_BAR);
  }

  /** The groove row song step `step` plays: its row in the phrase. */
  private grooveRow(step: number): number {
    return ((step % PHRASE_STEPS) + PHRASE_STEPS) % PHRASE_STEPS;
  }

  private elapsedAtStep(step: number, fraction = 0): number {
    const row = this.grooveRow(step);
    return this.positionsToSeconds(this.positionsBefore(step) + this.groovePositions[row] * fraction);
  }

  private positionAtTime(time: number): TransportPosition | null {
    if (time < this.transportStart) return null;
    const positions = ((time - this.startTime) * this.bpm * POSITIONS_PER_BAR) / (4 * 60);
    if (positions <= 0) {
      this.positionBuffer.absoluteStep = 0;
      this.positionBuffer.stepFraction = 0;
      return this.positionBuffer;
    }
    const rows = PHRASE_STEPS;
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
    this.positionBuffer.absoluteStep = Math.max(0, pass * rows + low);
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

  /** When a track with `pocket` plays song step `step`. Swing belongs to the song's beat, not to the rows of a track a HOP moved. */
  private feelTime(pocket: Pocket | undefined, step: number, fromPlay = true): number {
    const straight = this.stepTime(step);
    if (!pocket) return straight;
    const from = straight + this.positionsToSeconds(feelOffset(pocket, step, this.grooveRows, this.pocketScale));
    // Nothing sounds before PLAY, so an early first step lands on it; a recorded hit still counts from its own place.
    return fromPlay ? Math.max(Math.min(this.transportStart, straight), from) : from;
  }

  /**
   * The furthest a hit in the phrases playing or cued can sound before its step, in seconds: SWING against a groove
   * that swings harder, early PUSH, PULL, and hits nudged early by more than `covered`. Steps are planned that much
   * sooner, so an early hit is never late.
   */
  private earlyReach(covered: number): number {
    const { tracker } = projectController.getState();
    const { patterns } = tracker;
    const plan = this.plan;
    /** The phrases a track plays now and next, and the one after: a short one can be over within the reach. */
    const ahead = !plan ? [] : this.places.flatMap((place, trackIndex) => {
      const found: TrackPlace[] = [];
      for (let at = place; at && found.length < 3; at = nextPlace(tracker, plan, trackIndex, at)) found.push(at);
      return found;
    });
    const near: readonly { groove?: number; tracks: readonly PhraseTrack[] }[] = plan ? [...new Set(ahead.map(({ phrase }) => phrase))].map((phrase) => {
      const { pattern, track } = this.phraseAt(phrase);
      return { groove: this.grooveNumber(track.groove ?? pattern.groove), tracks: [track] };
    }) : [this.currentSegment?.patternIndex ?? this.segments[0].patternIndex, this.queuedPattern]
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
      for (const id of ids) {
        const rows = phraseRows(this.savedGroove(id)).filter((ticks) => ticks > 0);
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
    const clicks = this.countInBar.beats;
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
    const displayStep = displaySegment ? (absoluteDisplayStep - displaySegment.startStep) % PHRASE_STEPS : -1;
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
    if (this.plan) this.showPlaces(this.places.map((_, trackIndex) => {
      const place = this.rowAt(trackIndex, now)?.place;
      return place?.phrase ? place : null;
    }));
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

  /** Moves each track on the song's steps to its next row. */
  private advanceTracks(): void {
    for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
      if (!this.trackClocks[trackIndex]) this.advanceTrack(trackIndex);
    }
  }

  private advanceTrack(trackIndex: number): void {
    if (this.trackStopped[trackIndex]) return;
    const next = this.trackRows[trackIndex] + 1;
    this.trackRows[trackIndex] = next % PHRASE_STEPS;
    if (next >= PHRASE_STEPS) this.nextPass(trackIndex);
  }

  /**
   * HOP on the row a track is about to play (M8, owner 2026-12-30): the row plays nothing and takes no time, and the
   * track is at once on the row HOP names in its next pass. HOP FF stops it until the transport starts again. COND, CHA
   * and NTH decide first whether it hops this time. A track that only hops from HOP to HOP stops too.
   */
  private followHops(trackIndex: number, patternIndex: number): void {
    for (let jumps = 0; !this.trackStopped[trackIndex]; jumps++) {
      const track = this.phraseOn(trackIndex)?.track;
      if (!track) return;
      const row = this.trackRows[trackIndex];
      const pass = this.trackPasses[trackIndex];
      const hop = passesTrig(track.steps[row]?.trig, pass, this.fillActive) ? trackerBridge.readHop?.(patternIndex, trackIndex, row, pass) : undefined;
      if (hop === undefined) return;
      if (hop === 0xff || jumps >= MOST_IDLE) {
        this.trackStopped[trackIndex] = true;
        return;
      }
      this.trackRows[trackIndex] = hop % PHRASE_STEPS;
      this.nextPass(trackIndex);
      // On a row of 00 in the track's groove it only passes by.
      const clock = this.trackClocks[trackIndex];
      const own = this.ownGroove(trackIndex);
      // On a groove the whole song shares it is on what the song plays now, a GGR's too.
      const rows = own !== undefined && !this.sharesGroove(own) ? this.savedGroove(own) : (clock?.byPhrase ? undefined : clock?.positions) ?? (this.phraseOn(trackIndex)?.track.pocket?.swing === undefined ? this.groovePositions : undefined);
      if (rows && rows[this.trackRows[trackIndex] % rows.length] === 0) return;
    }
  }

  /**
   * A track can stay on song step `step`: it is on that step's own row, or its row takes the same time anyway. SWING
   * keeps a track on the song's beat wherever its rows are.
   */
  private fitsSongStep(trackIndex: number, step: number): boolean {
    const pocket = this.phraseOn(trackIndex)?.track.pocket;
    return pocket?.swing !== undefined || this.trackRows[trackIndex] === this.grooveRow(step) || (this.grooveEven && !pocket?.lean && !pocket?.push);
  }

  /** Before song step `step` plays: a HOP moves the track on, and a row that no longer fits the step gets a clock of its own. */
  private settle(trackIndex: number, step: number): void {
    if (!this.currentSegment || this.trackClocks[trackIndex] || this.trackStopped[trackIndex]) return;
    if (this.putOnGroove(trackIndex, step)) return;
    this.followHops(trackIndex, this.currentSegment.patternIndex);
    if (this.trackStopped[trackIndex] || this.putOnGroove(trackIndex, step)) return;
    if (this.fitsSongStep(trackIndex, step)) return;
    this.trackClocks[trackIndex] = this.placeClock(this.makeTrackClock(this.grooveId, 0, true), this.stepTime(step), this.trackRows[trackIndex]);
  }

  /** Where a phrase begins on song step `step`: with a groove of its own it gets that clock, unless the whole song is on it. */
  private putOnGroove(trackIndex: number, step: number): boolean {
    if (!this.plan || this.gearedTurns[trackIndex] === this.trackTurns[trackIndex]) return false;
    this.gearedTurns[trackIndex] = this.trackTurns[trackIndex];
    const own = this.ownGroove(trackIndex);
    if (own === undefined || this.sharesGroove(own)) return false;
    this.trackClocks[trackIndex] = this.placeClock({ ...this.makeTrackClock(own, 0), byPhrase: true }, this.stepTime(step), this.trackRows[trackIndex]);
    return true;
  }

  /** A track's own clock for groove `id`, its count 0 at `origin`. */
  private makeTrackClock(id: number, origin: number, follows = false): TrackClock {
    const positions = this.savedGroove(id).map((ticks) => ticks * POSITIONS_PER_TICK);
    const prefix = [0];
    for (const length of positions) prefix.push(prefix[prefix.length - 1] + length);
    return { grooveId: id, follows, positions, prefix, cycle: prefix[positions.length], origin, nextCount: 0 };
  }

  /** Puts a clock on phrase row `row` at `time`: a groove starts over with its phrase, so its count there is the row. */
  private placeClock(clock: TrackClock, time: number, row: number): TrackClock {
    clock.nextCount = row;
    clock.origin = time - this.positionsToSeconds(this.clockPositions(clock, row));
    return clock;
  }

  /** The clock of a track that follows the song, on the song's new groove `id` from its next row on. */
  private regrooved(trackIndex: number, old: TrackClock, id: number): TrackClock {
    const row = this.trackRows[trackIndex];
    const clock = this.makeTrackClock(id, 0, true);
    if (this.playing) return this.placeClock(clock, this.clockTime(old, old.nextCount), row);
    // Paused: what is left until its next row stays the same.
    const left = this.clockPositions(old, old.nextCount) - (this.heldClockAges[trackIndex] ?? 0);
    clock.nextCount = row;
    this.heldClockAges[trackIndex] = this.clockPositions(clock, row) - left;
    return clock;
  }

  /** Engine positions from a clock's count 0 to the start of `count`. */
  private clockPositions(clock: TrackClock, count: number): number {
    const rows = clock.positions.length;
    const pass = Math.floor(count / rows);
    return pass * clock.cycle + clock.prefix[count - pass * rows];
  }

  private clockTime(clock: TrackClock, count: number): number {
    return clock.origin + this.positionsToSeconds(this.clockPositions(clock, count));
  }

  private clockDuration(clock: TrackClock, count: number): number {
    return this.positionsToSeconds(clock.positions[count % clock.positions.length]);
  }

  /** Every track on its own clock starts again on its row at `time` (phrase change, PLAY, resume, tempo). */
  private restartTrackClocks(time: number): void {
    this.trackClocks.forEach((clock, trackIndex) => { if (clock) this.placeClock(clock, time, this.trackRows[trackIndex]); });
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
      rows: [...this.trackRows],
      passes: [...this.trackPasses],
      turns: [...this.trackTurns],
      geared: [...this.gearedTurns],
      places: [...this.places],
      left: [...this.leftPhrases],
      plays: [...this.phrasePlays],
      band: this.bandGroove,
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
    this.bandGroove = back.band;
    if (back.grooveId !== this.grooveId || back.grooveRows !== this.grooveRows) {
      this.grooveId = back.grooveId;
      this.songGroove = back.songGroove;
      this.loadGrooveRows(back.grooveRows);
      this.grooveListeners.forEach((listener) => listener(back.grooveId, back.songGroove));
    }
    this.startTime = back.startTime;
    for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
      this.trackRows[trackIndex] = back.rows[trackIndex];
      this.trackPasses[trackIndex] = back.passes[trackIndex];
      this.trackTurns[trackIndex] = back.turns[trackIndex];
      this.gearedTurns[trackIndex] = back.geared[trackIndex];
      this.places[trackIndex] = back.places[trackIndex];
      this.leftPhrases[trackIndex] = back.left[trackIndex];
      this.phrasePlays[trackIndex] = back.plays[trackIndex];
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
        history.grid[index] = history.times[index] > from ? Number.POSITIVE_INFINITY : history.grid[index] + to - from;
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

  private remember(trackIndex: number, time: number, grid: number, duration: number, row: number, own = false): void {
    const history = this.trackHistory[trackIndex];
    history.times[history.head] = time;
    history.grid[history.head] = grid;
    history.durations[history.head] = duration;
    history.rows[history.head] = row;
    history.own[history.head] = own ? 1 : 0;
    history.places[history.head] = this.places[trackIndex];
    history.head = (history.head + 1) % HISTORY_SIZE;
    history.size = Math.min(HISTORY_SIZE, history.size + 1);
  }

  /** The row a track was playing at `time` (latest remembered row that started by then), or -1. */
  private rowAt(trackIndex: number, time: number): HeardRow | null {
    const history = this.trackHistory[trackIndex];
    let best: HeardRow | null = null;
    for (let index = 0; index < history.size; index++) {
      const at = (history.head - 1 - index + HISTORY_SIZE) % HISTORY_SIZE;
      if (history.times[at] <= time && (!best || history.times[at] > best.time)) {
        best = { row: history.rows[at], time: history.times[at], duration: history.durations[at], own: history.own[at] === 1, place: history.places[at] };
      }
    }
    return best;
  }

  /** The first row a track plays after `time`, where it is planned already. */
  private rowAfter(trackIndex: number, time: number): HeardRow | null {
    const history = this.trackHistory[trackIndex];
    let next: HeardRow | null = null;
    for (let index = 0; index < history.size; index++) {
      const at = (history.head - 1 - index + HISTORY_SIZE) % HISTORY_SIZE;
      // Rows taken back by a pause or a tempo change have no time.
      if (Number.isFinite(history.times[at]) && history.times[at] > time && (!next || history.times[at] < next.time)) {
        next = { row: history.rows[at], time: history.times[at], duration: history.durations[at], own: history.own[at] === 1, place: history.places[at] };
      }
    }
    return next;
  }

  /** The row a track is on as heard now, or where it was paused: its own under GRV, HOP and RMX. Null when stopped. */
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
  private notePass(trackIndex: number, time: number, step: number): void {
    const segment = this.currentSegment;
    if (!segment) return;
    const restarts = this.trackRestarts[trackIndex];
    const key = `${segment.startStep} ${this.plan ? this.trackTurns[trackIndex] : this.trackPasses[trackIndex]} ${restarts}`;
    const noted = this.notedPasses[trackIndex];
    if (noted.at(-1)?.key === key) return;
    const zero = this.stepTime(step);
    const units = (at: number) => Math.round((((at - zero) * this.bpm * POSITIONS_PER_BAR) / (4 * 60)) * 1e6) / 1e6;
    noted.push({
      time, key, restarts,
      start: {
        patternIndex: segment.patternIndex, step: step - segment.startStep,
        ...(this.plan ? { places: [...this.places], plan: this.plan } : {}),
        rows: [...this.trackRows], passes: [...this.trackPasses], stopped: [...this.trackStopped],
        groove: { id: this.grooveId, rows: this.grooveRows, fromCommand: this.grooveFromCommand },
        clocks: this.trackClocks.map((clock) => (clock ? {
          id: clock.grooveId, follows: clock.follows, ...(clock.byPhrase ? { byPhrase: true } : {}), rows: clock.positions.map((length) => length / POSITIONS_PER_TICK), origin: units(clock.origin), count: clock.nextCount,
        } : null)),
        play: units(this.transportStart),
        remixes: (trackerBridge.waitingRemixes?.() ?? []).map((remix) => ({ ...remix, at: units(this.momentEnds.get(remix.track) ?? time) })),
      },
    });
    // Passes a HOP makes very short are planned many at a time.
    if (noted.length > HISTORY_SIZE) noted.shift();
  }

  public isTrackOnOwnGroove(trackIndex: number): boolean {
    return Boolean(this.trackClocks[trackIndex]);
  }

  private clearTrackRhythm(): void {
    this.trackClocks.fill(null);
    this.trackRestarts.fill(0);
    this.trackIdle.fill(0);
    this.notedPasses.forEach((noted) => { noted.length = 0; });
    this.shownPasses.fill(null);
    this.passListeners.forEach((listener) => listener());
    for (const history of this.trackHistory) {
      history.head = 0;
      history.size = 0;
    }
    this.showPlaces(NO_PLACES);
    this.displayedRows.fill(-1);
    this.trackRowListeners.forEach((listener) => listener(this.displayedRows));
  }

  /** When each track's step at the moment being scheduled ends (its next step starts). */
  private readonly momentEnds = new Map<number, number>();

  /**
   * GGR (M8: "sets the groove for all tracks") on a row about to play: the song from step `fromStep`, and every
   * track on its own clock from its own next row, which is the groove's row too.
   */
  private playGroove(id: number, fromStep: number): void {
    for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
      const clock = this.trackClocks[trackIndex];
      if (clock) clock.follows = true;
    }
    this.switchGroove(id, fromStep, true);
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
    const remixes = [...(trackerBridge.takeRemixes?.() ?? [])].sort((a, b) => a.track - b.track);
    for (const remix of remixes) {
      // RMX XY (M8, choice c): tracks 1 to X (0 = all) left of the conductor restart at row Y on the
      // conductor's next step; a track on its own clock restarts its groove there too.
      const restartAt = stepEnds.get(remix.track);
      if (restartAt === undefined) continue;
      const last = remix.x === 0 ? remix.track - 1 : Math.min(remix.track - 1, remix.x - 1);
      for (let target = 0; target <= last; target++) {
        this.trackRows[target] = remix.y % PHRASE_STEPS;
        this.trackRestarts[target]++;
        const clock = this.trackClocks[target];
        if (clock) this.placeClock(clock, restartAt, this.trackRows[target]);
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

  /** PULL's way back for the step a track plays from `from`, no further than PLAY. */
  private setPull(trackIndex: number, from: number, { reach, limit }: { reach: number; limit: number }): void {
    this.feel.pulls[trackIndex] = { reach, limit: Math.min(limit, Math.max(0, from - this.transportStart)) };
  }

  /** The tracks of `mask` the DJFX LOOPER is not repeating: a repeated row's GRV and GGR do not play again. */
  private withoutLooper(mask: number, rmxStep: number | null): ReadonlySet<number> {
    if (!this.rmx || rmxStep === null) return TRACK_MASKS[mask];
    return TRACK_MASKS[this.rmx.bus === 'A' ? mask & 0xf0 : this.rmx.bus === 'B' ? mask & 0x0f : 0];
  }

  /** The first row before (-1) or after (1) a clock's row `count` (phrase row `row`) that takes time, and how long it is. */
  private clockNeighbour(clock: TrackClock, count: number, row: number, way: 1 | -1): { row: number; duration: number } {
    for (let away = way; Math.abs(away) < PHRASE_STEPS; away += way) {
      const at = row + away;
      // The groove starts over with the phrase.
      const index = at >= 0 && at < PHRASE_STEPS ? count + away : (at + PHRASE_STEPS) % PHRASE_STEPS;
      const duration = index < 0 ? 0 : this.clockDuration(clock, index);
      if (duration > 0) return { row: (at + PHRASE_STEPS) % PHRASE_STEPS, duration };
    }
    return { row, duration: this.clockDuration(clock, count) };
  }

  /** One row of a track on its own clock. */
  private processTrackStep(trackIndex: number, now: number): void {
    const segment = this.currentSegment;
    let clock = this.trackClocks[trackIndex];
    if (!clock) return;
    if (!segment || !this.phraseOn(trackIndex) || this.trackStopped[trackIndex]) {
      clock.nextCount++;
      return;
    }
    const time = this.clockTime(clock, clock.nextCount);
    const goOn = (from: TrackClock) => {
      const end = this.clockTime(from, from.nextCount + 1);
      this.advanceTrack(trackIndex);
      if (this.trackRows[trackIndex] === 0) this.trackClocks[trackIndex] = this.regear(trackIndex, from, end);
      else from.nextCount++;
    };
    if (this.clockDuration(clock, clock.nextCount) > 0) {
      const turn = this.trackTurns[trackIndex];
      this.followHops(trackIndex, segment.patternIndex);
      if (this.trackStopped[trackIndex]) return;
      if (this.trackTurns[trackIndex] !== turn) this.trackClocks[trackIndex] = clock = this.regear(trackIndex, clock, time);
    }
    this.notePass(trackIndex, time, this.nextStep);
    let duration = this.clockDuration(clock, clock.nextCount);
    const row = this.trackRows[trackIndex];
    /** A 00 row: no step, the track moves on. One that never comes to a row that takes time has stopped. */
    const passBy = (by: TrackClock) => {
      if (++this.trackIdle[trackIndex] >= MOST_IDLE) this.trackStopped[trackIndex] = true;
      else goOn(by);
    };
    if (duration === 0) {
      passBy(clock);
      return;
    }
    if (time + duration / 2 < now) {
      // Late (timer hiccup): move on without playing.
      goOn(clock);
      return;
    }
    const track = this.phraseOn(trackIndex)?.track;
    // The DJFX LOOPER repeats a track on the song's groove on the song's steps; the track runs on silently under it.
    const looped = clock.follows && this.inLooper(trackIndex) && this.repeats(this.positionAtTime(time + SAME_MOMENT)?.absoluteStep ?? 0);
    const plays = track && !looped ? passesTrig(track.steps[row]?.trig, this.trackPasses[trackIndex], this.fillActive) : false;
    if (plays) {
      // GRV and GGR start on their own row: this row is already the new groove's.
      const grooves = trackerBridge.readGrooves?.(segment.patternIndex, TRACK_MASKS[1 << trackIndex], this.trackRows, this.trackPasses);
      if (grooves?.song !== undefined) this.playGroove(grooves.song, this.nextStep);
      const own = grooves?.tracks.get(trackIndex);
      if (own !== undefined) this.trackClocks[trackIndex] = this.makeTrackClock(own, time);
      clock = this.trackClocks[trackIndex] ?? clock;
      duration = this.clockDuration(clock, clock.nextCount);
      if (duration === 0) {
        // Its first row is a 00 row in the new groove.
        passBy(clock);
        return;
      }
    }
    this.trackIdle[trackIndex] = 0;
    const count = clock.nextCount;
    const pocket = this.pocketFor(trackIndex, track?.pocket);
    // LEAN and PUSH go along on a track's own clock; its beats are its own rows.
    const late = (at: number) => (pocket ? this.positionsToSeconds(leanPush(pocket, at) * this.pocketScale) : 0);
    const next = time + duration + late(this.clockNeighbour(clock, count, row, 1).row);
    const guard = this.positionsToSeconds(POCKET_GUARD);
    const felt = pocket ? Math.min(time + late(row), next - guard) : time;
    // Nothing sounds before PLAY.
    const from = pocket ? Math.max(Math.min(this.transportStart, time), felt) : time;
    const lasts = pocket ? Math.max(guard, next - from) : duration;
    if (plays) {
      this.feel.times[trackIndex] = from;
      this.feel.lengths[trackIndex] = lasts;
      this.feel.tableSteps[trackIndex] = duration;
      this.feel.pulls[trackIndex] = NO_PULL;
      if (pocket?.pull) {
        const before = this.clockNeighbour(clock, count, row, -1);
        const pulled = leastPull(this.cellsBefore(trackIndex));
        this.setPull(trackIndex, from, pullRange(pocket, before.duration, before.duration + late(row) - late(before.row), pulled, guard));
      }
      trackerBridge.scheduleStep(
        row, time, duration, undefined, segment.patternIndex, false, TRACK_MASKS[1 << trackIndex],
        this.trackPasses[trackIndex], this.trackRows, this.trackPasses, true, pocket ? this.feel : undefined,
      );
    }
    this.remember(trackIndex, from, time, lasts, row, true);
    goOn(clock);
    this.momentEnds.set(trackIndex, time + duration);
  }

  /** One step of the song clock: every track that follows it, phrase changes, DJFX LOOPER, the click. */
  private processSongStep(now: number): boolean {
    const scheduledStep = this.nextStep;
    const stepTime = this.stepTime(scheduledStep);
    let duration = this.stepDuration(scheduledStep);
    const onBar = this.barLineFrom(scheduledStep) === scheduledStep;
    // A skipped step (groove row 00) takes no time and plays nothing; its tracks still move on.
    if (duration === 0 && !onBar) {
      if (this.trackClockStep === scheduledStep) {
        this.advanceTracks();
        this.trackClockStep = scheduledStep + 1;
      }
    } else if (stepTime + duration / 2 >= now) {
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
          }
          this.segmentCount--;
        }
        const left = this.segmentAt(scheduledStep - 1);
        const before = left && projectController.getState().tracker.patterns[left.patternIndex];
        const nextSegment = this.segments[this.segmentCount++];
        nextSegment.patternIndex = index;
        nextSegment.startStep = scheduledStep;
        // A phrase with a groove of its own brings it in, and gives the song groove back when it leaves. Between
        // phrases that follow the song a GGR holds, as before.
        if (before?.groove !== undefined || pattern.groove !== undefined) this.switchGroove(this.phraseGroove(index), scheduledStep);
        this.queuedPattern = null;
      }
      const segment = this.segmentAt(scheduledStep);
      if (!segment) {
        this.stop('Phrase timeline is unavailable.');
        return false;
      }
      this.currentSegment = segment;
      const localStep = scheduledStep - segment.startStep;
      const phraseRow = localStep % PHRASE_STEPS;
      const pattern = projectController.getState().tracker.patterns[segment.patternIndex];
      // The same for the band: a phrase with a groove of its own takes it back from a GGR when it starts again.
      if (this.plan) {
        if (localStep > 0 && phraseRow === 0) this.shareGroove(scheduledStep, stepTime);
      } else if (localStep > 0 && phraseRow === 0 && this.grooveFromCommand && pattern.groove !== undefined) {
        this.switchGroove(this.phraseGroove(segment.patternIndex), scheduledStep);
      }
      duration = this.stepDuration(scheduledStep);
      if (this.trackSegmentStart === segment.startStep && this.trackClockStep >= 0 && scheduledStep - this.trackClockStep <= 1024) {
        // A late timer skipped steps (hiccup): move each track on by them, keeping HOPs and stops.
        for (let step = this.trackClockStep; step < scheduledStep; step++) {
          for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) if (this.stepDuration(step) > 0) this.settle(trackIndex, step);
          this.advanceTracks();
        }
        if (this.trackClockStep < scheduledStep) this.trackClockStep = scheduledStep;
      }
      const restart = this.trackClockStep !== scheduledStep || this.trackSegmentStart !== segment.startStep;
      if (restart && this.plan) this.enterPlan(this.plan);
      for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
        const clock = this.trackClocks[trackIndex];
        const swings = this.phraseOn(trackIndex)?.track.pocket?.swing !== undefined;
        if (restart) {
          // PLAY, resume, a jump back or a new phrase: every track back on the shared position.
          if (clock && (clock.follows || swings)) this.trackClocks[trackIndex] = null;
          this.trackRows[trackIndex] = phraseRow;
          if (this.plan) continue;
          this.trackPasses[trackIndex] = Math.floor(localStep / PHRASE_STEPS);
          this.trackStopped[trackIndex] = false;
        } else if (clock && !this.trackStopped[trackIndex] && Math.abs(this.clockTime(clock, clock.nextCount) - stepTime) <= SAME_MOMENT) {
          if (!swings) {
            // A track a HOP moved is back in step: it follows the song again.
            // So is one whose phrase has the groove the whole song is on now.
            const same = clock.byPhrase && clock.grooveId === this.grooveId && !this.grooveFromCommand;
            if ((clock.follows || same) && this.fitsSongStep(trackIndex, scheduledStep)) this.trackClocks[trackIndex] = null;
            continue;
          }
          // A GRV borrows a track from its saved SWING until the track's own phrase starts again (owner 2026-12-30: a
          // 7/8 track goes round every 14 steps), here where that falls on a step of the song. Else it goes round once
          // more on the GRV. A track without SWING keeps its GRV, as on the M8.
          const turn = this.trackTurns[trackIndex];
          if (this.clockDuration(clock, clock.nextCount) > 0) this.followHops(trackIndex, segment.patternIndex);
          const moved = this.trackTurns[trackIndex] !== turn;
          if (moved) this.trackClocks[trackIndex] = this.regear(trackIndex, clock, stepTime);
          if (duration > 0 && !this.trackStopped[trackIndex] && (this.trackRows[trackIndex] === 0 || moved) && !(moved && this.trackClocks[trackIndex]?.byPhrase)) this.trackClocks[trackIndex] = null;
        }
      }
      if (restart) {
        // Tracks on their own grooves start their clocks again from this step.
        this.restartTrackClocks(stepTime);
        this.trackSegmentStart = segment.startStep;
      }
      if (duration === 0) {
        // The phrase begins on a 00 row.
        this.advanceTracks();
        this.trackClockStep = scheduledStep + 1;
        this.nextStep++;
        return true;
      }
      for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) this.settle(trackIndex, scheduledStep);
      for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
        if (!this.trackClocks[trackIndex] && !this.trackStopped[trackIndex]) this.notePass(trackIndex, stepTime, scheduledStep);
      }
      const rmx = this.rmx;
      const rmxStep = rmx
        ? rmxStepIndex(localStep, Math.max(0, rmx.anchor - segment.startStep), PHRASE_STEPS, rmxLoopLength(rmx.mode))
        : null;
      const repeating = this.repeats(scheduledStep);
      let trackMask = 0;
      const songTracks: number[] = [];
      /** Tracks on the song's groove but not its steps, while the DJFX LOOPER repeats them here. */
      const loopedTracks: number[] = [];
      for (let trackIndex = 0; trackIndex < TRACK_COUNT; trackIndex++) {
        this.loopedPlaces[trackIndex] = null;
        const on = this.phraseOn(trackIndex);
        if (!on) continue;
        const clock = this.trackClocks[trackIndex];
        // The DJFX LOOPER repeats what each track was playing, whatever row a HOP had it on.
        const grabbed = repeating && this.inLooper(trackIndex);
        if (clock && !(grabbed && clock.follows)) continue;
        (clock ? loopedTracks : songTracks).push(trackIndex);
        const again = grabbed ? this.grabbedRow(trackIndex, scheduledStep) : undefined;
        const row = grabbed ? again?.row : this.trackStopped[trackIndex] ? undefined : this.trackRows[trackIndex];
        if (row === undefined) continue;
        this.rmxTrackSteps[trackIndex] = row;
        if (again?.place) this.loopedPlaces[trackIndex] = again.place;
        const { track } = again?.place ? this.phraseAt(again.place.phrase) : on;
        // COND counts the track's own phrase loops (M8 alignment; it counted bars before).
        if (passesTrig(track.steps[row]?.trig, this.trackPasses[trackIndex], this.fillActive)) trackMask |= 1 << trackIndex;
      }
      if (rmx) {
        this.scheduledRmxScope.stepIndex = rmxStep ?? phraseRow;
        this.scheduledRmxScope.firstTrack = rmx.bus === 'B' ? 4 : 0;
        this.scheduledRmxScope.lastTrack = rmx.bus === 'A' ? 3 : 7;
        this.scheduledRmxScope.trackSteps = this.rmxTrackSteps;
        // T2c: tick modes re-fire the grabbed step inside each step (T3 flows from the grab).
        const hits = isRmxTickMode(rmx.mode) ? rmxHitTicks(rmx.mode, this.stepsTaking(rmx.anchor, scheduledStep)) : undefined;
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
      /** From this row on the track runs on its own clock, which plays the row itself. */
      const leaves = (trackIndex: number) => {
        trackMask &= ~(1 << trackIndex);
        songTracks.splice(songTracks.indexOf(trackIndex), 1);
      };
      if (grooves?.song !== undefined) {
        this.playGroove(grooves.song, scheduledStep);
        duration = this.stepDuration(scheduledStep);
        for (const trackIndex of [...songTracks]) {
          if (duration > 0) this.settle(trackIndex, scheduledStep);
          if (this.trackClocks[trackIndex]) leaves(trackIndex);
        }
      }
      for (const [trackIndex, id] of grooves?.tracks ?? []) {
        const clock = this.makeTrackClock(id, stepTime);
        const follows = this.trackClocks[trackIndex] !== null;
        this.trackClocks[trackIndex] = clock;
        if (!follows) leaves(trackIndex);
      }
      if (duration === 0) trackMask = 0;
      let felt = false;
      const takes = this.grooveRows.filter((ticks) => ticks > 0).length;
      for (const trackIndex of [...songTracks, ...loopedTracks]) {
        const pocket = this.pocketFor(trackIndex, this.phraseOn(trackIndex)?.track.pocket);
        const from = this.feelTime(pocket, scheduledStep);
        if (pocket) felt = true;
        this.feel.times[trackIndex] = from;
        this.feel.lengths[trackIndex] = pocket ? this.feelTime(pocket, this.playedStep(scheduledStep + 1, 1)) - from : duration;
        this.feel.pulls[trackIndex] = NO_PULL;
        if (pocket?.pull) {
          const before = leastPull(this.cellsBefore(trackIndex));
          const { reach, limit } = pullAt(pocket, scheduledStep, this.grooveRows, this.pocketScale, before);
          this.setPull(trackIndex, from, { reach: this.positionsToSeconds(reach), limit: this.positionsToSeconds(limit) });
        }
        // SWING replaces the groove, so its tables run on the even step.
        this.feel.tableSteps[trackIndex] = pocket?.swing === undefined ? duration : this.positionsToSeconds(this.grooveCycle / takes);
      }
      trackerBridge.scheduleStep(
        phraseRow,
        stepTime,
        duration,
        rmx ? this.scheduledRmxScope : undefined,
        segment.patternIndex,
        // A phrase that came in: its first step that takes time.
        segment.startStep > 0 && scheduledStep === this.playedStep(segment.startStep, 1),
        TRACK_MASKS[trackMask],
        Math.floor(localStep / PHRASE_STEPS),
        this.trackRows,
        this.trackPasses,
        false,
        felt ? this.feel : undefined,
      );
      this.loopedPlaces.fill(null);
      for (const trackIndex of songTracks) {
        if (!this.trackStopped[trackIndex]) this.remember(trackIndex, this.feel.times[trackIndex], stepTime, this.feel.lengths[trackIndex], this.trackRows[trackIndex]);
        this.momentEnds.set(trackIndex, stepTime + duration);
      }
      this.advanceTracks();
      this.trackClockStep = scheduledStep + 1;
      // The click falls on every fourth row, accented where the phrase starts; a row of 00 has none.
      if (duration > 0 && this.metronomeEnabled && phraseRow % 4 === 0 && !(this.replaying && stepTime < this.replayTime)) {
        audioEngine.scheduleMetronomeClick(stepTime, this.metronomeVolume, phraseRow === 0);
      }
    }
    this.nextStep++;
    return true;
  }
}

export const trackerEngine = new TrackerEngine();