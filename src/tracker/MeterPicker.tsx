/**
 * METER's window (look and COUNT approved by the owner 2026-12-27): the phrase's bars, each with its own meter and
 * count. LEN is their total. AUTO adds the bar that lands the phrase with 4/4 again. It opens only while stopped.
 */
import { useEffect, useState } from 'react';
import { projectController, type Pattern } from '../project/projectController';
import { barSteps, closingBar, MAX_PHRASE_STEPS, METER_SIGS, meterCounts, meterLength, phraseBars, phraseBeats, type MeterBar } from './meter';

/** Past this many steps the strip numbers only the bars. */
const NUMBER_COUNTS = 32;

export function MeterPicker({ pattern, patternIndex, onClose }: { pattern: Pattern; patternIndex: number; onClose: () => void }) {
  const bars = phraseBars(pattern);
  const [picked, setPicked] = useState(0);
  const selected = Math.min(picked, bars.length - 1);
  const bar = bars[selected];
  const length = meterLength(bars);
  const { starts, beats } = phraseBeats(pattern);
  const counts = meterCounts(bar.sig);
  const closing = closingBar(bars);
  const last = bars[bars.length - 1];
  const full = length + barSteps(last.sig) > MAX_PHRASE_STEPS;
  const save = (next: readonly MeterBar[], select = selected) => {
    projectController.setPatternMeter(patternIndex, next);
    setPicked(select);
  };
  const change = (next: MeterBar) => save(bars.map((item, index) => (index === selected ? next : item)));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  let count = 0;
  return (
    <div className="lcd-picker meter-picker" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="lcd-picker-panel" role="dialog" aria-label={`Meter of phrase ${patternIndex + 1}`}>
        <div className="lcd-picker-head">
          <span className="lcd-picker-title">METER</span>
          <span className="mt-len">PHRASE <b>{String(patternIndex + 1).padStart(2, '0')}</b></span>
          <span className="mt-len" aria-live="polite">LEN <b>{length}</b></span>
          <button type="button" className="btn" aria-label="Close" onClick={onClose}>✕</button>
        </div>
        <div className="mt-body">
          <div className="mt-row" role="group" aria-label="Bars in this phrase">
            {bars.map(({ sig }, index) => (
              <button key={index} type="button" aria-pressed={index === selected} aria-label={`Bar ${index + 1}: ${sig}, ${barSteps(sig)} steps`} onClick={() => setPicked(index)}>
                {sig}<small>{barSteps(sig)} STEPS</small>
              </button>
            ))}
            <button type="button" disabled={!closing} onClick={() => { if (closing) save([...bars, { sig: closing.sig }], bars.length); }}>
              AUTO{closing ? ` +${closing.sig}` : ''}<small>{closing ? `LANDS ON ${closing.lands}` : length % 16 === 0 ? 'ALREADY LANDS' : 'NO METER FITS'}</small>
            </button>
            <button type="button" disabled={full} aria-label="Add a bar" onClick={() => save([...bars, { ...last }], bars.length)}>+ BAR</button>
            <button type="button" disabled={bars.length < 2} aria-label={`Delete bar ${selected + 1}`}
              onClick={() => save(bars.filter((_, index) => index !== selected), Math.max(0, selected - 1))}>DELETE BAR</button>
          </div>
          <div className="mt-strip" role="img" aria-label={bars.map(({ sig, count: way }) => `${sig}${meterCounts(sig).length ? ` counted ${meterCounts(sig)[way ?? 0]}` : ''}`).join(', then ')}>
            <i className="mt-picked" style={{ left: `${(starts[selected] / length) * 100}%`, width: `${(barSteps(bar.sig) / length) * 100}%` }} />
            {beats.map((beat, step) => {
              count = beat === 'bar' ? 1 : beat === 'count' ? count + 1 : count;
              return (
                <i key={step} className={`mt-${beat === 'bar' || beat === 'count' ? beat : 'step'}`} style={{ left: `${(step / length) * 100}%` }}>
                  {(beat === 'bar' || (beat === 'count' && length <= NUMBER_COUNTS)) && <u>{count}</u>}
                </i>
              );
            })}
          </div>
          <div className="mt-row mt-count" role="group" aria-label={`How bar ${selected + 1} is counted`}>
            <span>COUNT</span>
            {counts.length === 0 && <em>{bar.sig} HAS ONE COUNT</em>}
            {counts.map((name, index) => (
              <button key={name} type="button" aria-pressed={index === (bar.count ?? 0)} onClick={() => change({ sig: bar.sig, count: index })}>{name}</button>
            ))}
          </div>
          <div className="mt-grid" role="group" aria-label={`Meter of bar ${selected + 1}`}>
            {METER_SIGS.map((sig) => (
              <button key={sig} type="button" aria-pressed={sig === bar.sig} disabled={length - barSteps(bar.sig) + barSteps(sig) > MAX_PHRASE_STEPS}
                onClick={() => { if (sig !== bar.sig) change({ sig }); }}>{sig}<small>{barSteps(sig)}</small></button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
