/**
 * The 16-step nudge lane of the full phrase view (step 4f, owner 2026-12-23): every hit where it really
 * plays. A step is 48 units (30 in MTT hex) wide, with one step of room on each side for early and
 * late hits. White = on the step, green = early, orange = late (the MTT column's colours), each with
 * a line back to its step. < and > move the view a beat at a time on longer phrases. While EUCLID is
 * open its hits show above the track's.
 */
import { memo } from 'react';
import { toHex } from '../components/hex';
import { MTT_PER_STEP } from './timingGrid';

export interface LaneHit { step: number; offset: number }

const SHOWN = 18;
const SPAN = SHOWN * MTT_PER_STEP;
const percent = (units: number) => `${(units / SPAN) * 100}%`;

/** The still part: a line per step (brighter each beat) and a dot per tick. */
const Grid = memo(function Grid({ start }: { start: number }) {
  const lines: string[] = [];
  const beats: string[] = [];
  const ticks: string[] = [];
  for (let at = 0; at < SHOWN; at++) {
    const x = at * MTT_PER_STEP;
    ((start + at - 1) % 4 === 0 ? beats : lines).push(`M${x} 0V20`);
    for (let tick = 8; tick < MTT_PER_STEP; tick += 8) ticks.push(`M${x + tick} 17V20`);
  }
  return (
    <svg viewBox={`0 0 ${SPAN} 20`} preserveAspectRatio="none" aria-hidden="true">
      <path className="nl-tick" d={ticks.join('')} /><path className="nl-line" d={lines.join('')} /><path className="nl-beat" d={beats.join('')} />
    </svg>
  );
});

export function NudgeLane({ start, length, hits, cursorStep, preview, onMove }: {
  /** First of the 16 steps in view. */
  start: number;
  length: number;
  hits: readonly LaneHit[];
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
            style={{ left: percent(at * MTT_PER_STEP), width: percent(MTT_PER_STEP) }}>{step % 16 === 0 ? toHex(step) : toHex(step % 16, 1)}</span>
        ))}
        <div className="nl-track">
          <Grid start={start} />
          {columns.map((step, at) => {
            const side = at === 0 || at === SHOWN - 1 ? 'is-side' : '';
            const x = at * MTT_PER_STEP;
            return hits.filter((hit) => hit.step === step && x + hit.offset >= 0 && x + hit.offset < SPAN).map((hit, index) => {
              const tone = hit.offset === 0 ? '' : hit.offset < 0 ? 'early' : 'late';
              return (
                <span key={`${at}-${index}`} className={`nl-hit ${tone} ${side}`} data-step={step} data-offset={hit.offset}>
                  {hit.offset !== 0 && <i className="nl-tail" style={{ left: percent(x + Math.min(0, hit.offset)), width: percent(Math.abs(hit.offset)) }} />}
                  <b style={{ left: percent(x + hit.offset) }} />
                </span>
              );
            });
          })}
          {preview && columns.map((step, at) => preview[step]
            ? <i key={`p${at}`} className={`nl-preview ${at === 0 || at === SHOWN - 1 ? 'is-side' : ''}`} style={{ left: percent(at * MTT_PER_STEP) }} /> : null)}
        </div>
      </div>
      <button type="button" aria-label="Later steps" disabled={start >= length - 16} onClick={() => onMove(4)}>&gt;</button>
    </div>
  );
}
