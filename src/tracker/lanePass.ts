/**
 * One pass of a track as it is heard, for the nudge lane (owner 2026-12-26): from the transport's own state when the
 * pass began, the rows it plays and when, with every command that moves them (GRV, GGR, HOP, RMX, DEL, RET) decided
 * for this pass as the engine decides it. It only reads: nothing here is scheduled. Times are engine positions, 1/48
 * of a straight step. The DJFX LOOPER is left out: the lane shows the phrase, not the repeat over it.
 */
import type { Pattern, TrackerStepItem } from '../project/projectController';
import type { LaneHit, LaneMarks } from './NudgeLane';
import { feelOffset, leanPush, leastPull, POCKET_GUARD, pullAt, pullRange, rowInBar, type Pocket } from './pocket';
import { barLineAt, barLineFrom, layGroove, oddBars, phraseBeats } from './meter';
import { clampMttToRow, MTT_PER_TICK, trackSteps } from './timingGrid';
import { nthFires } from './variation';

/** A groove clock: its rows in ticks, when its count 0 starts, and the count it plays next. */
export interface PassClock { id: number; rows: readonly number[]; origin: number; count: number }

/** The transport just before a track played the first row of a pass. Time 0 is when song step `step` starts. */
export interface PassStart {
  patternIndex: number;
  /** The song step to come, counted from the phrase's start, and from where its groove counts. */
  step: number;
  grooveStep: number;
  rows: readonly number[];
  passes: readonly number[];
  stopped: readonly boolean[];
  groove: { id: number; rows: readonly number[]; fromCommand: boolean };
  clocks: readonly (PassClock | null)[];
  /** When PLAY was: nothing sounds before it. */
  play: number;
  /** The first row was heard already: the track's own clock ran just ahead when its SWING came back. */
  firstPlayed: boolean;
}

/** What the bridge says about a row this time round: CHA, NTH, RND and RNL decided. */
export type PeekRow = (trackIndex: number, row: number, pass: number) => { hit: boolean; lanes: readonly boolean[]; step: TrackerStepItem } | null;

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
  return { patternIndex, step: 0, grooveStep: 0, rows: all(0), passes: all(0), stopped: all(false), clocks: all(null), groove: { ...groove, fromCommand: false }, play: -Infinity, firstPlayed: false };
}

export function lanePass({ start, trackIndex, pattern, grooves, songGroove, scale, playsTrig, peek }: {
  start: PassStart;
  trackIndex: number;
  pattern: Pattern;
  grooves: readonly (readonly number[])[];
  /** The phrase's own groove as it plays (laid out on its bars), which draws the lane's grid. */
  songGroove: { id: number; rows: readonly number[] };
  /** 2 under HALF. */
  scale: number;
  playsTrig: (trig: TrackerStepItem['trig'], pass: number) => boolean;
  peek: PeekRow;
}): LanePass {
  const steps = pattern.tracks.map((track) => trackSteps(track.loop, pattern.length));
  // Other tracks matter only where a GGR or an RMX of theirs reaches this one.
  const watched = pattern.tracks.map((track, index) => index === trackIndex
    || track.steps.slice(0, steps[index]).some((step) => laneOf(step, 'GGR') >= 0 || (index > trackIndex && laneOf(step, 'RMX') >= 0)
      || cellsOf(step).some(({ code }) => code === 'RND' || code === 'RNL')));
  const rows = [...start.rows];
  const passes = [...start.passes];
  const stopped = [...start.stopped];
  const clocks = start.clocks.map((clock) => (clock ? { ...clock } : null));
  let groove = start.groove;
  let step = start.step;
  let grooveStep = start.grooveStep;
  let songTime = 0;
  const pocket: Pocket | undefined = pattern.tracks[trackIndex].pocket;
  const bars = oddBars(pattern);
  const own = clocks[trackIndex];
  const firstRow = rows[trackIndex];
  const from = own ? clockTime(own) : 0;
  const pass = passes[trackIndex];
  const length = steps[trackIndex];
  const played: (LaneRow | undefined)[] = Array.from({ length: pattern.length }, () => undefined);
  let lastRow = firstRow;
  let cut: LanePass['cut'] = null;
  let done = stopped[trackIndex];
  let charge: LanePass['charge'] = own ? { code: 'GRV', id: own.id, from: firstRow }
    : groove.fromCommand && pocket?.swing === undefined ? { code: 'GGR', id: groove.id, from: firstRow } : null;
  const lines: { from: number; to: number; sure: boolean }[] = charge ? [{ from: firstRow, to: length, sure: true }] : [];
  const command = (code: 'GRV' | 'GGR', id: number, sure: boolean) => {
    charge = { code, id, from: rows[trackIndex] };
    lines.push({ from: rows[trackIndex], to: length, sure });
  };
  const id = (value: number) => Math.max(0, Math.min(grooves.length - 1, Math.round(value)));
  /** Per track that played at this moment: when its step ends, for RMX. */
  let ends = new Map<number, number>();
  let remixes: { track: number; x: number; y: number }[] = [];

  const advance = (track: number, hop: number | undefined) => {
    if (stopped[track]) return;
    if (hop === 0xff) stopped[track] = true;
    else if (hop !== undefined || rows[track] + 1 >= steps[track]) { rows[track] = (hop ?? 0) % steps[track]; passes[track]++; }
    else rows[track]++;
    if (track === trackIndex && (stopped[track] || passes[track] !== pass)) done = true;
  };
  const look = (track: number) => (playsTrig(pattern.tracks[track].steps[rows[track]]?.trig, passes[track]) ? peek(track, rows[track], passes[track]) : null);
  /** GRV and GGR of a row about to play. GRV is read after RND and RNL, GGR as stored. */
  const readGrooves = (track: number, row: NonNullable<ReturnType<PeekRow>>) => {
    const stored = pattern.tracks[track].steps[rows[track]];
    const song = laneOf(stored, 'GGR');
    const alone = laneOf(row.step, 'GRV');
    return {
      song: song >= 0 && row.lanes[song] ? { id: id(cellsOf(stored)[song].value), sure: !isSometimes(stored, song) } : undefined,
      own: alone >= 0 ? { id: id(cellsOf(row.step)[alone].value), sure: !isSometimes(stored, alone) } : undefined,
    };
  };
  const useSong = (next: { id: number; sure: boolean }, grooveRow: number) => {
    groove = { id: next.id, rows: layGroove(grooves[next.id], pattern), fromCommand: true };
    grooveStep = grooveRow;
    for (let track = 0; track < TRACKS; track++) {
      const clock = clocks[track];
      if (clock) clocks[track] = { id: next.id, rows: grooves[next.id], origin: clockTime(clock), count: 0 };
    }
    if (!done && (clocks[trackIndex] || pocket?.swing === undefined)) command('GGR', next.id, next.sure);
  };
  const flow = (track: number, row: ReturnType<PeekRow>): number | undefined => {
    if (!row) return undefined;
    const stored = pattern.tracks[track].steps[rows[track]];
    const remix = laneOf(row.step, 'RMX');
    if (remix >= 0) { const value = Math.max(0, Math.min(255, Math.round(cellsOf(row.step)[remix].value))); remixes.push({ track, x: value >> 4, y: value & 15 }); }
    const hop = laneOf(stored, 'HOP');
    return hop >= 0 && row.lanes[hop] ? Math.max(0, Math.min(255, Math.round(cellsOf(stored)[hop].value))) : undefined;
  };
  const show = (row: ReturnType<PeekRow>, felt: number, lasts: number, pull: { reach: number; limit: number }) => {
    if (done) return;
    const at0 = !played.some(Boolean);
    lastRow = rows[trackIndex];
    played[lastRow] = {
      at: felt - from, length: lasts, reach: pull.reach, limit: Math.min(pull.limit, Math.max(0, felt - start.play)),
      plays: Boolean(row?.hit) && !(start.firstPlayed && at0), step: row?.step ?? pattern.tracks[trackIndex].steps[lastRow],
    };
  };
  const rowBefore = () => leastPull(pattern.tracks[trackIndex].steps[rows[trackIndex] === 0 ? length - 1 : rows[trackIndex] - 1]);

  const songStep = (first: boolean) => {
    if (ticksAt(groove.rows, grooveStep) === 0) {
      for (let track = 0; track < TRACKS; track++) if (!clocks[track]) advance(track, undefined);
      step++; grooveStep++;
      return;
    }
    if (!first) {
      if (step > 0 && step % pattern.length === 0 && groove.fromCommand && pattern.groove !== undefined) groove = { ...songGroove, fromCommand: false };
      for (let track = 0; track < TRACKS; track++) {
        if (!clocks[track] || pattern.tracks[track].pocket?.swing === undefined || step % steps[track] !== 0) continue;
        clocks[track] = null;
        rows[track] = 0;
        passes[track] = Math.floor(step / steps[track]);
        if (track === trackIndex) done = true;
      }
    }
    const song = pattern.tracks.map((_, track) => track).filter((track) => !clocks[track] && !stopped[track]);
    const looked = new Map(song.filter((track) => watched[track]).map((track) => [track, look(track)]));
    const found = [...looked].flatMap(([track, row]) => (row ? [{ track, ...readGrooves(track, row) }] : []));
    const next = found.find((item) => item.song)?.song;
    if (next) useSong(next, grooveStep);
    for (const { track, own: alone } of found) {
      if (!alone) continue;
      clocks[track] = { id: alone.id, rows: grooves[alone.id], origin: songTime, count: 0 };
      looked.delete(track);
      if (first && start.firstPlayed && track === trackIndex) {
        command('GRV', alone.id, alone.sure);
        show(null, songTime, ticksAt(grooves[alone.id], 0) * MTT_PER_TICK, { reach: 0, limit: 0 });
        clocks[track] = { id: alone.id, rows: grooves[alone.id], origin: songTime, count: 1 };
        advance(track, undefined);
      }
    }
    const lasts = ticksAt(groove.rows, grooveStep) * MTT_PER_TICK;
    for (const track of song) {
      if (clocks[track]) continue;
      const row = lasts === 0 ? null : looked.get(track) ?? null;
      if (track === trackIndex && lasts > 0) {
        const at = songTime + feelOffset(pocket, step, groove.rows, scale, grooveStep, bars);
        const felt = pocket ? Math.max(Math.min(start.play, songTime), at) : at;
        const after = songTime + lasts + feelOffset(pocket, step + 1, groove.rows, scale, grooveStep + 1, bars);
        show(row, felt, pocket ? after - felt : lasts, pullAt(pocket, step, groove.rows, scale, rowBefore(), grooveStep, bars));
      }
      const hop = flow(track, row);
      advance(track, hop);
      ends.set(track, songTime + lasts);
    }
    songTime += lasts;
    step++; grooveStep++;
  };

  const trackStep = (track: number) => {
    let clock = clocks[track];
    if (!clock) return;
    const time = clockTime(clock);
    let lasts = ticksAt(clock.rows, clock.count) * MTT_PER_TICK;
    const before = clock.count > 0 ? ticksAt(clock.rows, clock.count - 1) * MTT_PER_TICK : null;
    clock.count++;
    if (stopped[track]) return;
    if (lasts === 0) { advance(track, undefined); return; }
    let count = clock.count - 1;
    const row = watched[track] ? look(track) : null;
    if (row) {
      const next = readGrooves(track, row);
      if (next.song) useSong(next.song, grooveStep);
      const alone = next.own ?? next.song;
      if (alone) {
        clock = { id: alone.id, rows: grooves[alone.id], origin: time, count: 1 };
        count = 0;
        clocks[track] = clock;
        lasts = ticksAt(clock.rows, 0) * MTT_PER_TICK;
        if (track === trackIndex && next.own && !done) command('GRV', next.own.id, next.own.sure);
      }
    }
    if (track === trackIndex) {
      const late = (at: number) => (pocket ? leanPush(pocket, rowInBar(at, pattern.length, bars)) * scale : 0);
      const at = rows[track];
      const next = time + lasts + late(at + 1);
      const felt = pocket ? Math.max(Math.min(start.play, time), Math.min(time + late(at), next - POCKET_GUARD)) : time;
      const back = count > 0 ? before ?? lasts : lasts;
      show(row, felt, pocket ? Math.max(POCKET_GUARD, next - felt) : lasts,
        pocket?.pull ? pullRange(pocket, back, back + late(at) - late(at - 1), rowBefore(), POCKET_GUARD) : { reach: 0, limit: 0 });
    }
    advance(track, flow(track, row));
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
        if (!clock || clockTime(clock) > moment + SAME) break;
        trackStep(track);
      }
    }
    for (const { track, x, y } of remixes.sort((a, b) => a.track - b.track)) {
      const again = ends.get(track);
      if (again === undefined) continue;
      for (let target = 0; target <= (x === 0 ? track - 1 : Math.min(track - 1, x - 1)); target++) {
        if (target === trackIndex && !done) { cut = { row: rows[target], track }; done = true; }
        rows[target] = y % steps[target];
        const clock = clocks[target];
        if (clock) clocks[target] = { ...clock, origin: again, count: 0 };
      }
    }
    remixes = [];
    ends = new Map();
  }

  // The grid: the phrase's own steps, or, on a track that drifts against them, its own even steps.
  const songUnits = (sum(start.groove.rows) / start.groove.rows.length) * MTT_PER_TICK;
  const ownUnits = own ? (sum(own.rows) / own.rows.length) * MTT_PER_TICK : songUnits;
  const lastLength = ticksAt(start.groove.rows, start.grooveStep - 1) * MTT_PER_TICK;
  const onStep = Math.abs(from) < SAME ? start.step : Math.abs(from + lastLength) < SAME ? start.step - 1 : null;
  if (own && (onStep === null || Math.abs(ownUnits - songUnits) > SAME)) {
    const place = start.step + from / songUnits;
    const perStep = songUnits / ownUnits;
    const beats = phraseBeats(pattern);
    const [before, after] = [barLineAt(beats, Math.floor(place)), barLineFrom(beats, Math.ceil(place))];
    const line = place - before < after - place ? before : after;
    return {
      rows: played, lines: closed(lines, lastRow), charge, cut,
      columnAt: (row) => (row - firstRow) * ownUnits, ticksIn: () => ownUnits / MTT_PER_TICK,
      drift: { shift: (place - line) * perStep - firstRow, perStep },
    };
  }
  const base = (onStep ?? start.step) - firstRow;
  const zero = ticksBefore(songGroove.rows, base + firstRow);
  return {
    rows: played, lines: closed(lines, lastRow), charge, cut, drift: null,
    columnAt: (row) => (ticksBefore(songGroove.rows, base + row) - zero) * MTT_PER_TICK, ticksIn: (row) => ticksAt(songGroove.rows, base + row),
  };
}

/** Lines end where the pass does, and where the next one starts. */
function closed(lines: readonly { from: number; to: number; sure: boolean }[], lastRow: number) {
  return lines.map((line, index) => ({ ...line, to: Math.min(lines[index + 1]?.from ?? line.to, lastRow + 1) })).filter(({ from, to }) => to > from);
}

/** What the commands of a pass do, as the lane marks them. While stopped (`playing` false) one that only plays on some passes is marked too, as such. */
export function laneMarks(pass: LanePass, steps: readonly TrackerStepItem[], loop: number, playing: boolean, repeats: LaneMarks['repeats']): LaneMarks {
  const silent = new Set<number>();
  const commands = new Map<number, { tone: 'flow' | 'note'; sure: boolean }>();
  const lines = [...pass.lines];
  for (let row = 0; row < loop; row++) {
    const played = pass.rows[row];
    if (!played) { silent.add(row); continue; }
    const stored = steps[row];
    cellsOf(stored).forEach(({ code }, lane) => {
      if (code !== 'GRV' && code !== 'GGR' && code !== 'HOP' && code !== 'RMX' && code !== 'DEL' && code !== 'RET') return;
      const now = played.plays && cellsOf(played.step)[lane].code === code;
      const sure = playing || !isSometimes(stored, lane);
      if (playing && !now) return;
      if (code === 'GRV' && !now) lines.push({ from: row, to: loop, sure: false });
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
