/**
 * The 16-step nudge lane of the full phrase view (step 4f, owner 2026-12-23): every hit where it really
 * plays. Every step is as wide as the next whatever its groove row (06, 0C...), so a hit half a step late sits
 * half way across; the dots are the row's ticks. One step of room each side holds early and late hits. White = on the step, green = early, orange = late (the MTT column's colours), each with
 * a line back to its step. < and > move the view a beat at a time on longer phrases. While EUCLID is
 * open its hits show above the track's.
 */
import { memo } from 'react';
import { toHex } from '../components/hex';

export interface LaneHit {
  step: number;
  /** The nudge in MTT units, early below 0. */
  offset: number;
  /** The same nudge as a share of the step it moves into: -1 to 1. */
  share: number;
}

const SHOWN = 18;
const percent = (steps: number) => `${(steps / SHOWN) * 100}%`;
/** Drawing units a step in the grid's own picture. */
const GRID = 48;
/** More ticks than this in a step would run together, so a long row shows every second (or third...) one. */
const MOST_TICKS = 8;

/** The still part: a line per step (brighter each beat) and a dot per tick. `rows`: ticks of the 18 steps shown. */
const Grid = memo(function Grid({ start, rows }: { start: number; rows: string }) {
  const ticksOf = rows.split(',').map(Number);
  const lines: string[] = [];
  const beats: string[] = [];
  const ticks: string[] = [];
  for (let at = 0; at < SHOWN; at++) {
    const x = at * GRID;
    const count = ticksOf[at];
    ((start + at - 1) % 4 === 0 ? beats : lines).push(`M${x} 0V20`);
    for (let tick = Math.ceil(count / MOST_TICKS); tick < count; tick += Math.ceil(count / MOST_TICKS)) ticks.push(`M${x + (tick * GRID) / count} 17V20`);
  }
  return (
    <svg viewBox={`0 0 ${SHOWN * GRID} 20`} preserveAspectRatio="none" aria-hidden="true">
      <path className="nl-tick" d={ticks.join('')} /><path className="nl-line" d={lines.join('')} /><path className="nl-beat" d={beats.join('')} />
    </svg>
  );
});

export function NudgeLane({ start, length, hits, rowTicks, cursorStep, preview, onMove }: {
  /** First of the 16 steps in view. */
  start: number;
  length: number;
  hits: readonly LaneHit[];
  /** Ticks of the phrase step `step` on the song groove. */
  rowTicks: (step: number) => number;
  cursorStep: number;
  preview?: readonly boolean[];
  /** Move the view by this many steps. */
  onMove: (steps: number) => void;
}) {
  // One step before and after the 16, wrapping round the phrase as it loops.
  const columns = Array.from({ length: SHOWN }, (_, at) => (start + at - 1 + length) % length);
  return (
    <div className={`nudge-lane ${preview ? 'has-preview' : ''}`} aria-label={`Hits and nudges, steps ${toHex(start)} to ${toHex(start + 15)}`}>
      <button type="button" aria-label="Earlier steps" disabled={start === 0} onClick={() => onMove(-4)}>&lt;</button>
      <div className="nl-view">
        {columns.map((step, at) => (
          <span key={at} className={`nl-step ${at === 0 || at === SHOWN - 1 ? 'is-side' : ''} ${step % 4 === 0 ? 'is-beat' : ''} ${step === cursorStep && at > 0 && at < SHOWN - 1 ? 'is-now' : ''}`}
            style={{ left: percent(at), width: percent(1) }}>{step % 16 === 0 ? toHex(step) : toHex(step % 16, 1)}</span>
        ))}
        <div className="nl-track">
          <Grid start={start} rows={columns.map(rowTicks).join(',')} />
          {columns.map((step, at) => {
            const side = at === 0 || at === SHOWN - 1 ? 'is-side' : '';
            return hits.filter((hit) => hit.step === step && at + hit.share >= 0 && at + hit.share < SHOWN).map((hit, index) => {
              const tone = hit.offset === 0 ? '' : hit.offset < 0 ? 'early' : 'late';
              return (
                <span key={`${at}-${index}`} className={`nl-hit ${tone} ${side}`} data-step={step} data-offset={hit.offset}>
                  {hit.offset !== 0 && <i className="nl-tail" style={{ left: percent(at + Math.min(0, hit.share)), width: percent(Math.abs(hit.share)) }} />}
                  <b style={{ left: percent(at + hit.share) }} />
                </span>
              );
            });
          })}
          {preview && columns.map((step, at) => preview[step]
            ? <i key={`p${at}`} className={`nl-preview ${at === 0 || at === SHOWN - 1 ? 'is-side' : ''}`} style={{ left: percent(at) }} /> : null)}
        </div>
      </div>
      <button type="button" aria-label="Later steps" disabled={start >= length - 16} onClick={() => onMove(4)}>&gt;</button>
    </div>
  );
}
