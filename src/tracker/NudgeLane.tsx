/**
 * The nudge lane of the full phrase view (step 4f, owner 2026-12-23; zoom and drag 2026-12-26): every hit where it
 * really plays. BAR shows 16 steps and the edge of the ones around them, BEAT four, STEP one. Every step is as wide
 * as the next whatever its groove row (06, 0C...), so a hit half a step late sits half way across; the marks are the
 * row's ticks, and in STEP every 1/8 tick as well. White = on the step, green = early, orange = late (the MTT
 * column's colours), each with a line back to the outline of its step. The outline is the step and the block is what
 * plays: the track's POCKET and the hit's own nudge together; a drag changes only the nudge. While EUCLID is open its hits show in yellow.
 *
 * Tap a step to go closer; zoomed in, drag a hit to nudge it, and double-tap it in STEP for 00. Zoomed in, the view
 * holds still while the phrase plays, so a hit can be nudged by ear.
 */
import { memo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { DoubleTap } from '../components/dragEngine';
import { toHex } from '../components/hex';
import { beatAt, type PhraseBeats } from './meter';
import { clampMttToRow, MTT_PER_TICK, mttHex } from './timingGrid';

export type LaneZoom = 'bar' | 'beat' | 'step';
const NEXT_ZOOM: Readonly<Record<LaneZoom, LaneZoom>> = { bar: 'beat', beat: 'step', step: 'bar' };

/** One block in the lane: a step's hit, or the stacked hits that play at the same moment. */
export interface LaneHit {
  step: number;
  /** Which of the step's hits it stands for (0 = the first). A drag moves them together. */
  events: readonly number[];
  /** Their nudge in MTT units as it plays on their row, early below 0. */
  offset: number;
  /** Where the track's POCKET and commands put the hit itself, in the same units; 0 without one. */
  feel: number;
  /** It sits this pass out (COND, CHA, NTH, FILL, or a row never reached). */
  silent?: boolean;
  /** A DEL makes it late. */
  delayed?: boolean;
}

/** What commands do to the pass in the lane (owner 2026-12-26); shown while POCKET or EUCLID is open. */
export interface LaneMarks {
  /** Rows on a command's groove, `to` not included; `sure` false = not on every pass (dashed). */
  lines: readonly { from: number; to: number; sure: boolean }[];
  /** Rows the pass never plays. */
  silent: ReadonlySet<number>;
  /** Rows with a command that moves something: green for the track's flow, blue for its hit. */
  commands: ReadonlyMap<number, { tone: 'flow' | 'note'; sure: boolean }>;
  /** RET's re-hits, in MTT units from their step. */
  repeats: ReadonlyMap<number, readonly number[]>;
  /** Where another track's RMX starts this one again. */
  cut: { row: number; track: number } | null;
  /** A track that drifts: how many of its steps after the nearest bar line the pass begins, and how many fit a song step. */
  drift: { shift: number; perStep: number } | null;
}

/** What a zoom shows: its first position, in steps, and how many steps wide it is. */
function laneWindow(zoom: LaneZoom, start: number, at: number, bars: PhraseBeats | undefined, drift: LaneMarks['drift'] = null): { from: number; span: number } {
  // The bar stands still and a drifting track slides under it.
  if (zoom === 'bar' && drift) return { from: start - drift.shift - drift.perStep, span: 18 * drift.perStep };
  if (zoom === 'bar') return { from: start - 1, span: 18 };
  const beat = beatAt(bars, at);
  return zoom === 'beat' ? { from: beat.start - 0.5, span: beat.end - beat.start + 1 } : { from: at - 0.5, span: 2 };
}

/** Drawing units a step in the grid's own picture, and how many marks a step may hold before they run together. */
const GRID = 48;
const MOST_MARKS: Readonly<Record<LaneZoom, number>> = { bar: 8, beat: 24, step: 160 };
/** How far up a tick's mark reaches; the lane is 20 units high. */
const TICK_TOP: Readonly<Record<LaneZoom, number>> = { bar: 17, beat: 18.4, step: 15.5 };
/** A finger this close to a block (px) takes hold of it. */
const GRAB_PX = 24;
/** Moving less than this (px) is still a tap. */
const MOVED_PX = 4;
/** Half a block's width when zoomed in (px). */
const HALF_BLOCK_PX = 5;
/** Past this share of the view a block's label goes on its left. */
const LABEL_TURNS = 0.82;

/** The still part: a line per step (brighter each beat) and its marks. `rows`: the ticks of each column shown. */
const Grid = memo(function Grid({ zoom, from, span, rows, beats: beatRow, drift }: { zoom: LaneZoom; from: number; span: number; rows: string; beats: string; drift: LaneMarks['drift'] }) {
  const first = Math.floor(from);
  const lines: string[] = [];
  const beats: string[] = [];
  const bars: string[] = [];
  const ticks: string[] = [];
  const units: string[] = [];
  rows.split(',').map(Number).forEach((count, index) => {
    const column = first + index;
    const x = (column - from) * GRID;
    (drift ? lines : beatRow[index] === '|' ? bars : beatRow[index] === '.' ? beats : lines).push(`M${x} 0V20`);
    const every = Math.ceil(count / MOST_MARKS[zoom]);
    for (let tick = every; tick < count; tick += every) ticks.push(`M${x + (tick * GRID) / count} ${TICK_TOP[zoom]}V20`);
    if (zoom !== 'step') return;
    const fine = count * MTT_PER_TICK;
    const skip = Math.ceil(fine / MOST_MARKS.step);
    for (let unit = skip; unit < fine; unit += skip) units.push(`M${x + (unit * GRID) / fine} 18.4V20`);
  });
  // A drifting track's own steps leave the beat, so the song's beats are drawn where they fall.
  if (drift) {
    const every = 4 * drift.perStep;
    for (let beat = Math.ceil((from + drift.shift) / every) * every - drift.shift; beat < from + span; beat += every) beats.push(`M${(beat - from) * GRID} 0V20`);
  }
  return (
    <svg viewBox={`0 0 ${span * GRID} 20`} preserveAspectRatio="none" aria-hidden="true">
      <path className="nl-unit" d={units.join('')} /><path className="nl-tick" d={ticks.join('')} />
      <path className="nl-line" d={lines.join('')} /><path className="nl-beat" d={beats.join('')} /><path className="nl-bar" d={bars.join('')} />
    </svg>
  );
});

interface Press {
  id: number;
  x: number;
  /** The step under the finger, and the block it took hold of. */
  step: number;
  hit: LaneHit | null;
  /** The block's place when it was taken, in steps from its own. */
  share: number;
  /** Where the drag has it now; null while it is still a tap. */
  offset: number | null;
}

export function NudgeLane({ bars, start, length, loop, hits, rowTicks, reachAt, cursorStep, playing, preview, marks: pass, zoom, at, unitMs, onZoom, onMove, onPick, onNudge, onHold }: {
  /** The bars and beats of a phrase with a METER; without one every fourth step is a beat. */
  bars?: PhraseBeats;
  /** BAR: the first of the 16 steps in view. */
  start: number;
  length: number;
  /** Steps the track plays before it repeats: `length`, or fewer on a looping track (LOOP). */
  loop: number;
  hits: readonly LaneHit[];
  /** Ticks of the phrase step `step` on the phrase's groove. */
  rowTicks: (step: number) => number;
  /** How long a step lasts on this track, in MTT units: a nudge reaches that far. */
  reachAt: (step: number) => number;
  /** The step heard now while `playing`, else the one picked in the rows. */
  cursorStep: number;
  playing: boolean;
  /** EUCLID's hits before APPLY: how far from its step each would play, in MTT units; null without one. */
  preview?: readonly (number | null)[];
  marks?: LaneMarks;
  zoom: LaneZoom;
  /** BEAT and STEP: the step they show. */
  at: number;
  /** One MTT unit in milliseconds. */
  unitMs: number;
  onZoom: (zoom: LaneZoom) => void;
  /** Move the view by this many steps. */
  onMove: (steps: number) => void;
  /** A step was tapped: show it, this close. */
  onPick: (step: number, zoom: LaneZoom) => void;
  onNudge: (hit: LaneHit, offset: number) => void;
  /** A finger is on the lane, so it should stand still. */
  onHold?: (held: boolean) => void;
}) {
  const view = useRef<HTMLDivElement>(null);
  const press = useRef<Press | null>(null);
  const tap = useRef(new DoubleTap());
  const [dragged, setDragged] = useState<LaneHit | null>(null);

  const drift = pass?.drift ?? null;
  const { from, span } = laneWindow(zoom, start, at, bars, drift);
  const first = Math.floor(from);
  const columns = Array.from({ length: Math.ceil(from + span) - first }, (_, index) => first + index);
  /** Columns before and after the phrase show the steps heard there as it goes round. */
  const stepAt = (column: number) => (drift ? ((column % loop) + loop) % loop : column < 0 ? Math.max(0, loop + column) : column >= length ? column - length : column);
  const percent = (steps: number) => `${(steps / span) * 100}%`;
  const rowUnits = (step: number) => rowTicks(step) * MTT_PER_TICK;
  /** The length of the row `away` columns from `step`. */
  const unitsAt = (step: number, away: number) => Math.max(1, rowUnits(stepAt(step + away)));
  /** MTT units into columns across the lane: a moved hit crosses the rows beside its own, each as long as it plays. */
  const shareOf = (step: number, offset: number) => {
    const way = offset < 0 ? -1 : 1;
    let left = Math.abs(offset);
    let columns = 0;
    for (let away = offset < 0 ? -1 : 0; columns < 4; away += way) {
      const row = unitsAt(step, away);
      if (left <= row) return way * (columns + left / row);
      left -= row;
      columns++;
    }
    return way * columns;
  };
  const offsetOf = (hit: LaneHit, share: number) => {
    const way = share < 0 ? -1 : 1;
    let units = 0;
    let left = Math.abs(share);
    for (let away = share < 0 ? -1 : 0; left > 0; away += way, left--) units += Math.min(1, left) * unitsAt(hit.step, away);
    return clampMttToRow(way * units - hit.feel, reachAt(hit.step));
  };
  const isSide = (column: number) => (drift ? column < 0 || column >= loop : column >= length || zoom === 'bar' && (column === first || column === first + columns.length - 1));
  const beatOf = (step: number) => (bars ? bars.beats[step] ?? null : step % 4 === 0 ? 'count' : null);
  // A longer phrase needs both digits once the page's own 00, 10... is out of sight.
  const label = (step: number) => (step % 16 === 0 || (zoom !== 'bar' && length > 16) ? toHex(step) : toHex(step % 16, 1));
  // Two columns more than the picture shows, for early hits that reach back into it.
  const blocks = [...columns, first + columns.length, first + columns.length + 1].flatMap((column) => hits.filter((hit) => hit.step === stepAt(column)).map((hit) => {
    const live = dragged?.step === hit.step && dragged.events[0] === hit.events[0];
    const offset = live ? dragged.offset : hit.offset;
    const heard = hit.feel + offset;
    const share = shareOf(hit.step, heard);
    return { column, hit, offset, heard, share, place: column + share, live };
  })).filter(({ column, place }) => Math.max(column, place) >= from - 0.2 && Math.min(column, place) < from + span);

  const onDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = view.current?.getBoundingClientRect();
    if (press.current || !box) return;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ }
    const stepPx = box.width / span;
    const place = from + (event.clientX - box.left) / stepPx;
    // In BAR a step is as narrow as a finger, so a tap there only goes closer.
    const near = zoom === 'bar' ? undefined : blocks
      .map((block) => ({ block, away: Math.abs((block.place - place) * stepPx + HALF_BLOCK_PX) }))
      .filter(({ away }) => away <= GRAB_PX).sort((a, b) => a.away - b.away)[0]?.block;
    tap.current.press(event.clientX, event.clientY, event.timeStamp);
    onHold?.(true);
    press.current = { id: event.pointerId, x: event.clientX, step: near?.hit.step ?? stepAt(Math.floor(place)), hit: near?.hit ?? null, share: near?.share ?? 0, offset: null };
  };
  const onDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const held = press.current;
    const width = view.current?.getBoundingClientRect().width ?? 0;
    if (!held || held.id !== event.pointerId || !held.hit || width <= 0) return;
    const dx = event.clientX - held.x;
    if (held.offset === null && Math.abs(dx) < MOVED_PX) return;
    held.offset = offsetOf(held.hit, held.share + (dx * span) / width);
    setDragged({ ...held.hit, offset: held.offset });
  };
  const onUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const held = press.current;
    if (!held || held.id !== event.pointerId) return;
    press.current = null;
    setDragged(null);
    onHold?.(false);
    const twice = tap.current.release(event.clientX, event.clientY, event.timeStamp);
    if (held.hit && held.offset !== null) {
      if (held.offset !== held.hit.offset) onNudge(held.hit, held.offset);
      return;
    }
    // A slide across the empty lane is not a tap.
    if (Math.abs(event.clientX - held.x) > GRAB_PX) return;
    if (zoom !== 'step') onPick(held.step, NEXT_ZOOM[zoom]);
    else if (twice && held.hit && held.hit.offset !== 0) onNudge(held.hit, 0);
    else if (held.step !== at) onPick(held.step, 'step');
  };
  const onLost = () => { press.current = null; setDragged(null); onHold?.(false); };

  // Zoomed onto a beat, < and > go a beat on: four steps, or as far as an odd bar's count is long.
  const beat = beatAt(bars, at);
  const move = (way: 1 | -1) => (zoom === 'step' ? way : !bars || zoom === 'bar' ? way * 4 : way > 0 ? beat.end - at : beatAt(bars, Math.max(0, beat.start - 1)).start - at);
  const atStart = zoom === 'bar' ? start === 0 : zoom === 'beat' ? beat.start === 0 : at === 0;
  const atEnd = zoom === 'bar' ? start >= length - 16 : zoom === 'beat' ? beat.end >= length : at === length - 1;
  const what = zoom === 'bar' ? `steps ${toHex(start)} to ${toHex(Math.min(length, start + 16) - 1)}` : zoom === 'beat' ? `the beat of step ${toHex(at)}` : `step ${toHex(at)}`;
  return (
    <div className={`nudge-lane ${pass ? 'has-marks' : ''} ${preview ? 'has-preview' : ''} ${zoom === 'bar' ? '' : 'is-zoomed'}`} role="group" aria-label={`Hits and nudges, ${what}`}>
      <button type="button" aria-label="Earlier steps" disabled={atStart} onClick={() => onMove(move(-1))}>&lt;</button>
      <div ref={view} className="nl-view" data-performance-touch onPointerDown={onDown} onPointerMove={onDrag} onPointerUp={onUp} onPointerCancel={onLost}>
        {columns.map((column) => {
          const step = stepAt(column);
          const command = isSide(column) ? undefined : pass?.commands.get(step);
          const marks = [
            isSide(column) && 'is-side', (step >= loop || pass?.silent.has(step)) && 'is-past', beatOf(step) !== null && 'is-beat', beatOf(step) === 'bar' && 'is-bar',
            command && `is-${command.tone}`, command && !command.sure && 'is-sometimes',
            zoom !== 'bar' && column === at && 'is-at',
            step === cursorStep && !isSide(column) && (playing || zoom === 'bar') && 'is-now',
          ].filter(Boolean).join(' ');
          return <span key={column} className={`nl-step ${marks}`} style={{ left: percent(column - from), width: percent(1) }}>{label(step)}</span>;
        })}
        <div className="nl-track">
          <Grid zoom={zoom} from={from} span={span} rows={columns.map((column) => rowTicks(stepAt(column))).join(',')} beats={columns.map((column) => { const beat = beatOf(stepAt(column)); return beat === 'bar' ? '|' : beat ? '.' : ' '; }).join('')} drift={drift} />
          {blocks.map(({ column, hit, offset, heard, share, place, live }) => {
            const ms = `${heard < 0 ? '-' : '+'}${Math.round(Math.abs(heard) * unitMs)} MS`;
            return (
              <span key={`${column}-${hit.events[0]}`} data-step={hit.step} data-offset={offset}
                className={`nl-hit ${heard === 0 ? '' : heard < 0 ? 'early' : 'late'} ${hit.delayed ? 'delayed' : ''} ${isSide(column) || hit.step >= loop || hit.silent ? 'is-side' : ''} ${live ? 'is-live' : ''}`}>
                {heard !== 0 && <i className="nl-home" style={{ left: percent(column - from) }} />}
                {heard !== 0 && <i className="nl-tail" style={{ left: percent(Math.min(column, place) - from), width: percent(Math.abs(share)) }} />}
                <b style={{ left: percent(place - from) }} />
                {zoom !== 'bar' && (heard !== 0 || live) && (
                  <em className={(place - from) / span > LABEL_TURNS ? 'is-left' : ''} style={{ left: percent(place - from) }}>{live ? `${mttHex(offset)} ${ms}` : ms}</em>
                )}
              </span>
            );
          })}
          {pass && columns.flatMap((column) => (pass.repeats.get(stepAt(column)) ?? []).map((offset) => (
            <i key={`r${column}-${offset}`} className={`nl-repeat ${isSide(column) ? 'is-side' : ''}`} style={{ left: percent(column + shareOf(stepAt(column), offset) - from) }} />)))}
          {preview && columns.map((column) => (typeof preview[stepAt(column)] === 'number'
            ? <i key={`p${column}`} className={`nl-preview ${isSide(column) ? 'is-side' : ''}`} style={{ left: percent(column + shareOf(stepAt(column), preview[stepAt(column)] ?? 0) - from) }} /> : null))}
        </div>
        {pass?.lines.map((line) => (
          <i key={line.from} className={`nl-charge ${line.sure ? '' : 'is-sometimes'}`} aria-hidden="true" style={{ left: percent(line.from - from), width: percent(line.to - line.from) }} />))}
        {pass?.cut && <i className="nl-cut" style={{ left: percent(pass.cut.row - from) }}><em>T{pass.cut.track + 1} RMX</em></i>}
        {loop < length && !drift && loop > from && loop < from + span && <i className="nl-loop-end" aria-hidden="true" style={{ left: percent(loop - from) }} />}
      </div>
      <button type="button" aria-label="Later steps" disabled={atEnd} onClick={() => onMove(move(1))}>&gt;</button>
      <button type="button" className="nl-zoom" aria-label={`Zoom: ${zoom}. Next: ${NEXT_ZOOM[zoom]}`} onClick={() => onZoom(NEXT_ZOOM[zoom])}>{zoom.toUpperCase()}</button>
    </div>
  );
}
