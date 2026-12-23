/**
 * EUCLID's controls (step 4f, owner 2026-12-23). It works on the pad in use: hit another pad, or step
 * through the loaded pads with < and >. STEPS / HITS / ROT: slide on the value, or < and > for one
 * at a time; double-tap = back to its start. The hits show in the nudge lane before APPLY writes them.
 */
import { useRef } from 'react';
import { DoubleTap } from '../components/dragEngine';
import { toHex } from '../components/hex';

function EuclidSlide({ label, value, min, max, neutral, format = (shown) => toHex(shown, 1), onChange }: {
  label: string; value: number; format?: (value: number) => string; min: number; max: number; neutral: number; onChange: (value: number) => void;
}) {
  const tap = useRef(new DoubleTap());
  const drag = useRef<{ id: number; x: number; value: number; moved: boolean } | null>(null);
  const clamp = (next: number) => Math.max(min, Math.min(max, next));
  const share = max > min ? (value - min) / (max - min) : 0;
  return (
    <div className="euclid-slide">
      <button type="button" aria-label={`EUCLID ${label.toLowerCase()} down`} disabled={value <= min} onClick={() => onChange(clamp(value - 1))}>&lt;</button>
      <div className="euclid-value" role="slider" tabIndex={0} aria-label={`EUCLID ${label.toLowerCase()}`} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={format(value)}
        data-performance-touch
        onKeyDown={(event) => {
          const step = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? -1 : 0;
          if (step) { event.preventDefault(); onChange(clamp(value + step)); }
        }}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          tap.current.press(event.clientX, event.clientY, event.timeStamp);
          drag.current = { id: event.pointerId, x: event.clientX, value, moved: false };
        }}
        onPointerMove={(event) => {
          const held = drag.current;
          if (!held || held.id !== event.pointerId) return;
          const dx = event.clientX - held.x;
          if (!held.moved && Math.abs(dx) < 5) return;
          held.moved = true;
          // The whole range is one slide across the control, and never less than 5 px a value.
          const perValue = Math.max(5, event.currentTarget.clientWidth / Math.max(1, max - min));
          const next = clamp(held.value + Math.round(dx / perValue));
          if (next !== value) onChange(next);
        }}
        onPointerUp={(event) => {
          drag.current = null;
          if (tap.current.release(event.clientX, event.clientY, event.timeStamp)) onChange(clamp(neutral));
        }}
        onPointerCancel={() => { drag.current = null; }}>
        <i style={{ width: `${share * 100}%` }} /><span>{label}</span><b>{format(value)}</b>
      </div>
      <button type="button" aria-label={`EUCLID ${label.toLowerCase()} up`} disabled={value >= max} onClick={() => onChange(clamp(value + 1))}>&gt;</button>
    </div>
  );
}

export function EuclidPanel({ padId, padName, trackIndex, length, steps, hits, rot, busy, onPad, onSteps, onHits, onRot, onApply, onClose }: {
  padId: string; padName: string; trackIndex: number; length: number;
  steps: number; hits: number; rot: number; busy: boolean;
  onPad: (direction: 1 | -1) => void;
  onSteps: (value: number) => void; onHits: (value: number) => void; onRot: (value: number) => void;
  onApply: () => void; onClose: () => void;
}) {
  return (
    <div className="euclid-panel" role="group" aria-label="EUCLID">
      <div className="euclid-slide euclid-pad">
        <button type="button" aria-label="Previous loaded pad" onClick={() => onPad(-1)}>&lt;</button>
        <div className="euclid-value" aria-live="polite"><span>EUCLID PAD</span><b>{padId}</b><em>{padName}</em></div>
        <button type="button" aria-label="Next loaded pad" onClick={() => onPad(1)}>&gt;</button>
      </div>
      {/* Read like the step lane (owner 2026-12-23): STEPS = the last step it runs to (F = the whole 16), ROT = the step the first hit lands on; HITS is a count. */}
      <EuclidSlide label="STEPS" format={(count) => toHex(count - 1, 1)} value={steps} min={1} max={length} neutral={Math.min(16, length)} onChange={onSteps} />
      <EuclidSlide label="HITS" value={hits} min={0} max={steps} neutral={Math.min(4, steps)} onChange={onHits} />
      <EuclidSlide label="ROT" value={rot} min={0} max={Math.max(0, steps - 1)} neutral={0} onChange={onRot} />
      <button type="button" className="euclid-key is-apply" disabled={busy} aria-label={`Write these hits for pad ${padId} on track ${trackIndex + 1}`} onClick={onApply}>APPLY T{trackIndex + 1}</button>
      <button type="button" className="euclid-key" onClick={onClose}>CLOSE</button>
    </div>
  );
}
