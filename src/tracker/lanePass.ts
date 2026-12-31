/**
 * One pass of a track as it is heard, for the nudge lane (owner 2026-12-26): from the transport's own state when the
 * pass began, the rows it plays and when, with every command that moves them (GRV, GGR, HOP, RMX, DEL, RET) decided
 * for this pass as the engine decides it. It only reads: nothing here is scheduled. Times are engine positions, 1/48
 * of a straight step. The DJFX LOOPER is left out: the lane shows the phrase, not the repeat over it.
 */
import type { Pattern, PhraseTrack, TrackerStepItem } from '../project/projectController';
import type { LaneHit, LaneMarks } from './NudgeLane';
import { feelOffset, leanPush, leastPull, POCKET_GUARD, pullAt, pullRange, type Pocket } from './pocket';
import { phraseRows } from './grooves';
import { clampMttToRow, MTT_PER_TICK, PHRASE_STEPS } from './timingGrid';
import type { PlayPlan, TrackPlace } from './songGrid';
import { nthFires } from './variation';

/** A groove clock: its rows in ticks, when its count 0 starts, and the count it plays next. `follows` = the song's groove on the track's own rows. */
export interface PassClock { id: number; follows: boolean; /** The phrase's own groove, not a GRV. */ byPhrase?: boolean; rows: readonly number[]; origin: number; count: number }

/** The transport just before a track played the first row of a pass. Time 0 is when song step `step` starts. */
export interface PassStart {
  patternIndex: number;
  /** Where each track was, and what plays, while a song, a chain or a phrase plays (step 2). */
  places?: readonly (TrackPlace | null)[];
  plan?: PlayPlan;
  /** The song step to come, counted from the phrase's start. */
  step: number;
  rows: readonly number[];
  passes: readonly number[];
  stopped: readonly boolean[];
  groove: { id: number; rows: readonly number[]; fromCommand: boolean };
  clocks: readonly (PassClock | null)[];
  /** When PLAY was: nothing sounds before it. */
  play: number;
  /** An RMX played at this very moment, before this track: it takes effect at `at`. */
  remixes: readonly { track: number; x: number; y: number; at: number }[];
}

/** What the bridge says about a row this time round: CHA, NTH, RND and RNL decided. */
export type PeekRow = (trackIndex: number, row: number, pass: number, ahead: number) => { hit: boolean; lanes: readonly boolean[]; step: TrackerStepItem } | null;

export interface LaneRow {
  /** From the pass's first row to where this row plays, and how long it lasts, with the track's POCKET. */
  at: number;
  length: number;
  /** PULL's way back (see pullRange). */
  reach: number;
  limit: number;
  /** Whether its hit plays this time (COND, CHA, NTH, FILL). */
  plays: boolean;
  /** The row's cells as they play. */
  step: TrackerStepItem;
}

export interface LanePass {
  /** By phrase row; a row this pass never reaches is missing. */
  rows: readonly (LaneRow | undefined)[];
  /** Where column `row` stands, from the pass's first row, and the ticks drawn in it. */
  columnAt: (row: number) => number;
  ticksIn: (row: number) => number;
  /** From which row on a command's groove is in charge; `sure` false = it does not play every pass. */
  lines: readonly { from: number; to: number; sure: boolean }[];
  /** The command in charge at the end of the pass, for the SWING box. */
  charge: { code: 'GRV' | 'GGR'; id: number; from: number } | null;
  /** The row whose HOP ended the pass; it plays nothing itself. */
  hop: number | null;
  /** The row an RMX on another track cut the pass at, and that track. */
  cut: { row: number; track: number } | null;
  /** A drifting track: how many of its columns the pass starts after the nearest bar line, and columns to a song step. */
  drift: { shift: number; perStep: number } | null;
}

const around = (value: number, count: number) => ((value % count) + count) % count;
const sum = (rows: readonly number[]) => rows.reduce((total, ticks) => total + ticks, 0);
const ticksAt = (rows: readonly number[], step: number) => rows[around(step, rows.length)];
/** Ticks from step 0 to `step`. */
function ticksBefore(rows: readonly number[], step: number): number {
  const at = around(step, rows.length);
  let ticks = ((step - at) / rows.length) * sum(rows);
  for (let row = 0; row < at; row++) ticks += rows[row];
  return ticks;
}
const clockTime = (clock: PassClock, count = clock.count) => clock.origin + ticksBefore(clock.rows, count) * MTT_PER_TICK;
/** Closer than this is the same moment. */
const SAME = 0.01;
const TRACKS = 8;
/** As many rows without time as the engine lets a track go through before it stops. */
const MOST_IDLE = 256;
const LANES = [['fx', 'fxValue'], ['fx2', 'fx2Value'], ['fx3', 'fx3Value']] as const;

type Cells = { readonly fx?: string; readonly fxValue?: number; readonly fx2?: string; readonly fx2Value?: number; readonly fx3?: string; readonly fx3Value?: number };
export const cellsOf = (cells: Cells): { code: string | undefined; value: number }[] => LANES.map(([code, value]) => ({ code: cells[code], value: cells[value] ?? 0 }));
const laneOf = (step: TrackerStepItem | undefined, code: string) => (step ? cellsOf(step).findIndex((cell) => cell.code === code) : -1);

/** Whether the cell in `lane` can sit a pass out: its row has a COND, or a CHA or NTH stands over it. */
export function isSometimes(step: TrackerStepItem, lane: number): boolean {
  if (step.trig?.fillOnly || step.trig?.cycleCondition) return true;
  return cellsOf(step).some(({ code, value }, at) => {
    if ((code !== 'CHA' && code !== 'NTH') || at === lane) return false;
    const digit = lane < at ? value >> 4 : value & 15;
    return code === 'NTH' ? !nthFires(digit, 0) : digit < 15;
  });
}

/** The first pass from PLAY, for a stopped transport. */
export function firstPass(patternIndex: number, groove: { id: number; rows: readonly number[] }): PassStart {
  const all = <T,>(value: T): T[] => Array.from({ length: TRACKS }, () => value);
  return { patternIndex, step: 0, rows: all(0), passes: all(0), stopped: all(false), clocks: all(null), groove: { ...groove, fromCommand: false }, play: -Infinity, remixes: [] };
}

export function lanePass({ start, trackIndex, pattern, grooves, songGroove, scale, playsTrig, peek, phraseOn }: {
  start: PassStart;
  trackIndex: number;
  pattern: Pattern;
  grooves: readonly (readonly number[])[];
  /** The phrase's own groove, which draws the lane's grid. */
  songGroove: { id: number; rows: readonly number[] };
  /** 2 under HALF. */
  scale: number;
  playsTrig: (trig: TrackerStepItem['trig'], pass: number) => boolean;
  peek: PeekRow;
  /** In a song or chain: the phrase a track plays `ahead` phrases on from the start of the pass. Without it, `pattern`'s tracks go round. */
  phraseOn?: (track: number, ahead: number) => PhraseTrack;
}): LanePass {
  const grid = phraseRows(songGroove.rows);
  const ahead = Array.from({ length: TRACKS }, () => 0);
  const on = (track: number): PhraseTrack => phraseOn?.(track, ahead[track]) ?? pattern.tracks[track];
  // Other tracks matter only where a GGR or an RMX of theirs reaches this one.
  const watched = pattern.tracks.map((own, index) => index === trackIndex || (phraseOn ? [phraseOn(index, 0), phraseOn(index, 1), phraseOn(index, 2)] : [own]).some((track) =>
    track.steps.some((step) => laneOf(step, 'GGR') >= 0 || (index > trackIndex && laneOf(step, 'RMX') >= 0)
      || cellsOf(step).some(({ code }) => code === 'RND' || code === 'RNL'))));
  const rows = [...start.rows];
  const passes = [...start.passes];
  const stopped = [...start.stopped];
  const clocks = start.clocks.map((clock) => (clock ? { ...clock } : null));
  let groove = { ...start.groove, rows: phraseRows(start.groove.rows) };
  let step = start.step;
  let songTime = 0;
  let done = false;
  let hop: number | null = null;
  const pocket: Pocket | undefined = on(trackIndex).pocket;
  const look = (track: number) => (playsTrig(on(track).steps[rows[track]]?.trig, passes[track]) ? peek(track, rows[track], passes[track], ahead[track]) : null);
  /** The viewed track stays on its phrase: the pass ends with it. */
  const next = (track: number) => { passes[track]++; if (track !== trackIndex) ahead[track]++; };
  /** HOP on the row a track is about to play: it is at once on the row HOP names, in its next pass. True when it moved. */
  const followHops = (track: number): boolean => {
    let moved = false;
    for (let jumps = 0; watched[track] && !stopped[track]; jumps++) {
      const stored = on(track).steps[rows[track]];
      const lane = laneOf(stored, 'HOP');
      if (lane < 0 || !look(track)?.lanes[lane]) break;
      const to = Math.max(0, Math.min(255, Math.round(cellsOf(stored)[lane].value)));
      if (track === trackIndex && !done && !fresh) { hop = rows[track]; done = true; }
      if (to === 0xff || jumps >= MOST_IDLE) { stopped[track] = true; break; }
      rows[track] = to % PHRASE_STEPS;
      next(track);
      moved = true;
      // On a row of 00 in the track's groove it only passes by.
      const lengths = clocks[track]?.rows ?? (on(track).pocket?.swing === undefined ? groove.rows : undefined);
      if (lengths && ticksAt(lengths, rows[track]) === 0) break;
    }
    return moved;
  };
  /** Puts a clock on phrase row `row` at `time`: a groove starts over with its phrase. */
  const place = (clock: PassClock, time: number, row: number): PassClock => ({ ...clock, count: row, origin: time - ticksBefore(clock.rows, row) * MTT_PER_TICK });
  // A HOP on the very first row: the pass shown is the one it leads to.
  let fresh = true;
  if (!clocks[trackIndex]) followHops(trackIndex);
  fresh = false;
  const own = clocks[trackIndex];
  const firstRow = rows[trackIndex];
  const from = own ? clockTime(own) : 0;
  const played: (LaneRow | undefined)[] = Array.from({ length: PHRASE_STEPS }, () => undefined);
  let lastRow = firstRow;
  let cut: LanePass['cut'] = null;
  done = stopped[trackIndex];
  let charge: LanePass['charge'] = own && !own.follows && !own.byPhrase ? { code: 'GRV', id: own.id, from: firstRow }
    : groove.fromCommand && pocket?.swing === undefined ? { code: 'GGR', id: groove.id, from: firstRow } : null;
  const lines: { from: number; to: number; sure: boolean }[] = charge ? [{ from: firstRow, to: PHRASE_STEPS, sure: true }] : [];
  const command = (code: 'GRV' | 'GGR', id: number, sure: boolean) => {
    charge = { code, id, from: rows[trackIndex] };
    lines.push({ from: rows[trackIndex], to: PHRASE_STEPS, sure });
  };
  const id = (value: number) => Math.max(0, Math.min(grooves.length - 1, Math.round(value)));
  /** Per track that played at this moment: when its step ends, for RMX. */
  let ends = new Map(start.remixes.map(({ track, at }) => [track, at]));
  let remixes: { track: number; x: number; y: number }[] = [...start.remixes];

  const advance = (track: number) => {
    if (stopped[track]) return;
    if (rows[track] + 1 >= PHRASE_STEPS) { rows[track] = 0; next(track); if (track === trackIndex) done = true; }
    else rows[track]++;
  };
  /** As the engine decides it: a track stays on a song step that is its own row, or where every row is as long. */
  const fits = (track: number) => {
    const feel = on(track).pocket;
    return feel?.swing !== undefined || rows[track] === around(step, PHRASE_STEPS) || (groove.rows.every((ticks) => ticks === groove.rows[0]) && !feel?.lean && !feel?.push);
  };
  const settle = (track: number) => {
    if (clocks[track] || stopped[track]) return;
    followHops(track);
    if (!stopped[track] && !fits(track)) clocks[track] = place({ id: groove.id, follows: true, rows: groove.rows, origin: 0, count: 0 }, songTime, rows[track]);
  };
  /** GRV and GGR of a row about to play. GRV is read after RND and RNL, GGR as stored. */
  const readGrooves = (track: number, row: NonNullable<ReturnType<PeekRow>>) => {
    const stored = on(track).steps[rows[track]];
    const song = laneOf(stored, 'GGR');
    const alone = laneOf(row.step, 'GRV');
    return {
      song: song >= 0 && row.lanes[song] ? { id: id(cellsOf(stored)[song].value), sure: !isSometimes(stored, song) } : undefined,
      own: alone >= 0 ? { id: id(cellsOf(row.step)[alone].value), sure: !isSometimes(stored, alone) } : undefined,
    };
  };
  const useSong = (next: { id: number; sure: boolean }) => {
    groove = { id: next.id, rows: phraseRows(grooves[next.id]), fromCommand: true };
    for (let track = 0; track < TRACKS; track++) {
      const clock = clocks[track];
      if (clock) clocks[track] = place({ ...clock, id: next.id, follows: true, rows: groove.rows }, clockTime(clock), rows[track]);
    }
    if (!done && (clocks[trackIndex] || pocket?.swing === undefined)) command('GGR', next.id, next.sure);
  };
  const flow = (track: number, row: ReturnType<PeekRow>) => {
    const remix = row ? laneOf(row.step, 'RMX') : -1;
    if (row && remix >= 0) { const value = Math.max(0, Math.min(255, Math.round(cellsOf(row.step)[remix].value))); remixes.push({ track, x: value >> 4, y: value & 15 }); }
  };
  const show = (row: ReturnType<PeekRow>, felt: number, lasts: number, pull: { reach: number; limit: number }) => {
    if (done) return;
    lastRow = rows[trackIndex];
    played[lastRow] = {
      at: felt - from, length: lasts, reach: pull.reach, limit: Math.min(pull.limit, Math.max(0, felt - start.play)),
      plays: Boolean(row?.hit), step: row?.step ?? on(trackIndex).steps[lastRow],
    };
  };
  /** The hits of the row before the one that plays, for PULL: before the first row comes the one above the first HOP. */
  const rowBefore = () => {
    const { steps } = on(trackIndex);
    const end = steps.findIndex((item, index) => index > 0 && laneOf(item, 'HOP') >= 0);
    const lengths = clocks[trackIndex]?.rows ?? groove.rows;
    let at = rows[trackIndex];
    for (let back = 0; back < PHRASE_STEPS; back++) {
      at = at > 0 ? at - 1 : (end < 0 ? PHRASE_STEPS : end) - 1;
      if (ticksAt(lengths, at) > 0) break;
    }
    return leastPull(steps[at]);
  };

  const songStep = (first: boolean) => {
    const goOn = () => { for (let track = 0; track < TRACKS; track++) if (!clocks[track]) advance(track); };
    if (!first) {
      if (step > 0 && step % PHRASE_STEPS === 0 && groove.fromCommand && pattern.groove !== undefined) {
        groove = { id: songGroove.id, rows: grid, fromCommand: false };
        for (let track = 0; track < TRACKS; track++) {
          const clock = clocks[track];
          if (clock?.follows) clocks[track] = place({ ...clock, id: groove.id, rows: groove.rows }, clockTime(clock), rows[track]);
        }
      }
      for (let track = 0; track < TRACKS; track++) {
        const clock = clocks[track];
        if (!clock) continue;
        if (stopped[track] || Math.abs(clockTime(clock) - songTime) >= SAME) continue;
        if (on(track).pocket?.swing !== undefined) {
          // The SWING a GRV borrowed the track from returns when the track's own phrase starts again.
          const moved = ticksAt(clock.rows, clock.count) > 0 && followHops(track);
          if (moved) clocks[track] = place(clock, songTime, rows[track]);
          if (ticksAt(groove.rows, step) > 0 && !stopped[track] && (moved || rows[track] === 0)) clocks[track] = null;
        } else if (clock.follows && fits(track)) clocks[track] = null;
      }
    }
    if (ticksAt(groove.rows, step) === 0) {
      goOn();
      step++;
      return;
    }
    for (let track = 0; track < TRACKS; track++) settle(track);
    if (done) return;
    const song = pattern.tracks.map((_, track) => track).filter((track) => !clocks[track] && !stopped[track]);
    const looked = new Map(song.filter((track) => watched[track]).map((track) => [track, look(track)]));
    const found = [...looked].flatMap(([track, row]) => (row ? [{ track, ...readGrooves(track, row) }] : []));
    const next = found.find((item) => item.song)?.song;
    if (next) {
      useSong(next);
      if (ticksAt(groove.rows, step) > 0) for (const track of song) settle(track);
    }
    for (const { track, own: alone } of found) {
      if (!alone) continue;
      clocks[track] = { id: alone.id, follows: false, rows: grooves[alone.id], origin: songTime, count: 0 };
    }
    const lasts = ticksAt(groove.rows, step) * MTT_PER_TICK;
    for (const track of song) {
      if (clocks[track]) continue;
      const row = lasts === 0 ? null : looked.get(track) ?? null;
      if (track === trackIndex && lasts > 0) {
        let after = step + 1;
        while (ticksAt(groove.rows, after) === 0) after++;
        const at = songTime + feelOffset(pocket, step, groove.rows, scale);
        const felt = pocket ? Math.max(Math.min(start.play, songTime), at) : at;
        const end = songTime + lasts + feelOffset(pocket, after, groove.rows, scale);
        show(row, felt, pocket ? end - felt : lasts, pullAt(pocket, step, groove.rows, scale, rowBefore()));
      }
      flow(track, row);
      ends.set(track, songTime + lasts);
    }
    goOn();
    songTime += lasts;
    step++;
  };

  /** The first row before (-1) or after (1) the one a clock plays that takes time, and its length. */
  const neighbour = (clock: PassClock, row: number, way: 1 | -1) => {
    for (let away = way; Math.abs(away) < PHRASE_STEPS; away += way) {
      const at = row + away;
      const index = at >= 0 && at < PHRASE_STEPS ? clock.count + away : around(at, PHRASE_STEPS);
      const units = index < 0 ? 0 : ticksAt(clock.rows, index) * MTT_PER_TICK;
      if (units > 0) return { row: around(at, PHRASE_STEPS), units };
    }
    return { row, units: ticksAt(clock.rows, clock.count) * MTT_PER_TICK };
  };

  const idle = Array.from({ length: TRACKS }, () => 0);
  const trackStep = (track: number) => {
    let clock = clocks[track];
    if (!clock) return;
    if (stopped[track]) { clock.count++; return; }
    const time = clockTime(clock);
    const goOn = (left: PassClock) => {
      const end = clockTime(left, left.count + 1);
      advance(track);
      clocks[track] = rows[track] === 0 ? place(left, end, 0) : { ...left, count: left.count + 1 };
    };
    if (ticksAt(clock.rows, clock.count) > 0 && followHops(track)) clock = place(clock, time, rows[track]);
    clocks[track] = clock;
    if (stopped[track] || (track === trackIndex && done)) return;
    const passBy = (by: PassClock) => {
      if (++idle[track] >= MOST_IDLE) stopped[track] = true;
      else goOn(by);
    };
    if (ticksAt(clock.rows, clock.count) === 0) { passBy(clock); return; }
    const row = watched[track] ? look(track) : null;
    if (row) {
      const next = readGrooves(track, row);
      if (next.song) useSong(next.song);
      if (next.own) {
        clocks[track] = { id: next.own.id, follows: false, rows: grooves[next.own.id], origin: time, count: 0 };
        if (track === trackIndex && !done) command('GRV', next.own.id, next.own.sure);
      }
      clock = clocks[track] ?? clock;
      if (ticksAt(clock.rows, clock.count) === 0) { passBy(clock); return; }
    }
    idle[track] = 0;
    const lasts = ticksAt(clock.rows, clock.count) * MTT_PER_TICK;
    if (track === trackIndex) {
      const late = (at: number) => (pocket ? leanPush(pocket, at) * scale : 0);
      const at = rows[track];
      const next = time + lasts + late(neighbour(clock, at, 1).row);
      const felt = pocket ? Math.max(Math.min(start.play, time), Math.min(time + late(at), next - POCKET_GUARD)) : time;
      const back = neighbour(clock, at, -1);
      show(row, felt, pocket ? Math.max(POCKET_GUARD, next - felt) : lasts,
        pocket?.pull ? pullRange(pocket, back.units, back.units + late(at) - late(back.row), rowBefore(), POCKET_GUARD) : { reach: 0, limit: 0 });
    }
    flow(track, row);
    goOn(clock);
    ends.set(track, time + lasts);
  };

  // One moment at a time, the song before the tracks on their own clocks, as the engine plays them.
  let first = true;
  for (let guard = 0; guard < 4096 && !done; guard++) {
    let moment = songTime;
    for (const clock of clocks) if (clock) moment = Math.min(moment, clockTime(clock));
    for (let more = 0; more < 16 && songTime <= moment + SAME && !done; more++) { songStep(first && !own); first = false; }
    first = false;
    for (let track = 0; track < TRACKS; track++) {
      for (let more = 0; more < 16; more++) {
        const clock = clocks[track];
        if (!clock || clockTime(clock) > moment + SAME || done) break;
        trackStep(track);
      }
    }
    for (const { track, x, y } of remixes.sort((a, b) => a.track - b.track)) {
      const again = ends.get(track);
      if (again === undefined) continue;
      for (let target = 0; target <= (x === 0 ? track - 1 : Math.min(track - 1, x - 1)); target++) {
        if (target === trackIndex && !done) { cut = { row: rows[target], track }; done = true; }
        rows[target] = y % PHRASE_STEPS;
        const clock = clocks[target];
        if (clock) clocks[target] = place(clock, again, rows[target]);
      }
    }
    remixes = [];
    ends = new Map();
  }

  // The grid: the phrase's own steps, or, on a track that drifts against them, its own steps.
  const songRows = phraseRows(start.groove.rows);
  const evenUnits = (ticks: readonly number[]) => (sum(ticks) / ticks.filter((row) => row > 0).length) * MTT_PER_TICK;
  const songUnits = evenUnits(songRows);
  const ownUnits = own ? evenUnits(own.rows) : songUnits;
  const lastLength = ticksAt(songRows, start.step - 1) * MTT_PER_TICK;
  const onStep = Math.abs(from) < SAME ? start.step : Math.abs(from + lastLength) < SAME ? start.step - 1 : null;
  if (own && (own.follows || onStep === null || Math.abs(ownUnits - songUnits) > SAME)) {
    // How many steps after the nearest bar line the pass begins.
    const bar = sum(songRows) * MTT_PER_TICK;
    const begins = ticksBefore(songRows, start.step) * MTT_PER_TICK + from;
    const perStep = songUnits / ownUnits;
    // On the song's groove, or one with rows of 00, the columns are the groove's own rows; else even steps.
    const laid = phraseRows(own.rows);
    const plain = !own.follows && !laid.includes(0);
    return {
      rows: played, lines: closed(lines, lastRow), charge, hop, cut,
      columnAt: (row) => (plain ? (row - firstRow) * ownUnits : (ticksBefore(laid, row) - ticksBefore(laid, firstRow)) * MTT_PER_TICK),
      ticksIn: (row) => (plain ? ownUnits / MTT_PER_TICK : ticksAt(laid, row)),
      drift: { shift: ((begins - Math.round(begins / bar) * bar) / songUnits) * perStep - firstRow, perStep },
    };
  }
  const base = (onStep ?? start.step) - firstRow;
  const zero = ticksBefore(grid, base + firstRow);
  return {
    rows: played, lines: closed(lines, lastRow), charge, hop, cut, drift: null,
    columnAt: (row) => (ticksBefore(grid, base + row) - zero) * MTT_PER_TICK, ticksIn: (row) => ticksAt(grid, base + row),
  };
}

/** Lines end where the pass does, and where the next one starts. */
function closed(lines: readonly { from: number; to: number; sure: boolean }[], lastRow: number) {
  return lines.map((line, index) => ({ ...line, to: Math.min(lines[index + 1]?.from ?? line.to, lastRow + 1) })).filter(({ from, to }) => to > from);
}

/** What the commands of a pass do, as the lane marks them. While stopped (`playing` false) one that only plays on some passes is marked too, as such. */
export function laneMarks(pass: LanePass, steps: readonly TrackerStepItem[], playing: boolean, repeats: LaneMarks['repeats']): LaneMarks {
  const silent = new Set<number>();
  const commands = new Map<number, { tone: 'flow' | 'note'; sure: boolean }>();
  const lines = [...pass.lines];
  for (let row = 0; row < PHRASE_STEPS; row++) {
    const played = pass.rows[row];
    const stored = steps[row];
    if (!played) {
      silent.add(row);
      if (row === pass.hop) commands.set(row, { tone: 'flow', sure: playing || !isSometimes(stored, laneOf(stored, 'HOP')) });
      continue;
    }
    cellsOf(stored).forEach(({ code }, lane) => {
      if (code !== 'GRV' && code !== 'GGR' && code !== 'HOP' && code !== 'RMX' && code !== 'DEL' && code !== 'RET') return;
      const now = played.plays && cellsOf(played.step)[lane].code === code;
      const sure = playing || !isSometimes(stored, lane);
      if (playing && !now) return;
      if (code === 'GRV' && !now) lines.push({ from: row, to: PHRASE_STEPS, sure: false });
      const tone = code === 'DEL' || code === 'RET' ? 'note' : 'flow';
      if (commands.get(row)?.tone !== 'flow') commands.set(row, { tone, sure });
    });
  }
  return { lines: playing ? lines.map((line) => ({ ...line, sure: true })) : lines, silent, commands, repeats, cut: pass.cut, drift: pass.drift };
}

const sounds = (note: string | null | undefined) => Boolean(note) && note !== '---' && note !== 'OFF';

/** The blocks of a row the track holds, where this pass plays them, and the re-hits RET adds. */
export function laneHits(pass: LanePass, step: number, stored: TrackerStepItem): { hits: LaneHit[]; repeats: number[] } {
  const row = pass.rows[step];
  const shift = row ? row.at - pass.columnAt(step) : 0;
  const cells = row ? cellsOf(row.step) : [];
  const stepValue = (code: string) => cells.find((cell) => cell.code === code)?.value;
  const repeats: number[] = [];
  const repeat = (value: number | undefined, at: number, ringing = false) => {
    if (!row || !value) return;
    const every = value & 15;
    const gap = (every || value >> 4) * MTT_PER_TICK;
    for (let hit = ringing && every ? 0 : 1; hit < (every ? 64 : 2) && hit * gap < row.length - SAME; hit++) repeats.push(at + hit * gap);
  };
  if (stored.instrumentId === null || !sounds(stored.note)) {
    // An empty row's RET re-hits the note still ringing.
    if (row?.plays && stored.note !== 'OFF') repeat(stepValue('RET'), shift + clampMttToRow(stored.subTickOffset ?? 0, row.length), true);
    return { hits: [], repeats };
  }
  // Stacked hits that play at the same moment are one block, and a drag moves them together.
  const blocks = new Map<string, LaneHit & { events: number[] }>();
  (stored.events?.length ? stored.events : [stored]).forEach((event, index) => {
    const offset = clampMttToRow(event.subTickOffset ?? 0, row?.length ?? MTT_PER_TICK * 6);
    const plays = Boolean(row?.plays);
    let feel = 0;
    let delayed = false;
    if (row && plays) {
      const heard = row.step.events?.[index];
      // The row's own commands belong to its first hit; the others follow only their own.
      const own = heard ? cellsOf(heard) : [];
      const value = (code: string) => {
        for (const lane of [0, 1, 2]) {
          const cell = own[lane]?.code !== undefined ? own[lane] : index === 0 ? cells[lane] : undefined;
          if (cell?.code === code) return cell.value;
        }
        return undefined;
      };
      const delay = Math.max(0, value('DEL') ?? 0) * MTT_PER_TICK;
      delayed = delay > 0;
      feel = shift - Math.min(row.limit, (event.pull ?? 0) * row.reach) + delay;
      repeat(value('RET'), feel + offset);
    }
    const key = `${offset} ${feel}`;
    const block = blocks.get(key);
    if (block) block.events.push(index);
    else blocks.set(key, { step, events: [index], offset, feel, ...(plays ? {} : { silent: true }), ...(delayed ? { delayed } : {}) });
  });
  return { hits: [...blocks.values()], repeats };
}
