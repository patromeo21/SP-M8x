/**
 * EUCLID's controls (step 4f, owner 2026-12-23). It works on the pad in use: hit another pad, or step
 * through the loaded pads with < and >. STEPS / HITS / ROT: slide on the value, or < and > for one
 * at a time; double-tap = back to its start. A short pattern repeats to the end of
 * the 16 steps.
 * The hits show in the nudge lane before APPLY writes them. EDIT on the line below closes it.
 */
import { toHex } from '../components/hex';
import { LcdSlide } from './LcdSlide';

export function EuclidPanel({ padId, padName, trackIndex, length, steps, hits, rot, busy, onPad, onSteps, onHits, onRot, onApply }: {
  padId: string; padName: string; trackIndex: number; length: number;
  steps: number; hits: number; rot: number; busy: boolean;
  onPad: (direction: 1 | -1) => void;
  onSteps: (value: number) => void; onHits: (value: number) => void; onRot: (value: number) => void;
  onApply: () => void;
}) {
  return (
    <div className="euclid-panel" role="group" aria-label="EUCLID">
      <div className="euclid-slide euclid-pad">
        <button type="button" aria-label="Previous loaded pad" onClick={() => onPad(-1)}>&lt;</button>
        <div className="euclid-value" aria-live="polite"><span>EUCLID PAD</span><b>{padId}</b><em>{padName}</em></div>
        <button type="button" aria-label="Next loaded pad" onClick={() => onPad(1)}>&gt;</button>
      </div>
      {/* Read like the step lane (owner 2026-12-23): ROT = the step the first hit lands on. STEPS and HITS are counts, in plain numbers (owner 2026-12-25). */}
      <LcdSlide group="EUCLID" shown={String(steps)} label="STEPS" value={steps} min={1} max={length} neutral={Math.min(16, length)} onChange={onSteps} />
      <LcdSlide group="EUCLID" shown={String(hits)} label="HITS" value={hits} min={0} max={steps} neutral={Math.min(4, steps)} onChange={onHits} />
      <LcdSlide group="EUCLID" shown={toHex(rot, 1)} label="ROT" value={rot} min={0} max={Math.max(0, steps - 1)} neutral={0} onChange={onRot} />
      <button type="button" className="euclid-key is-apply" disabled={busy} aria-label={`Write these hits for pad ${padId} on track ${trackIndex + 1}`} onClick={onApply}>APPLY T{trackIndex + 1}</button>
    </div>
  );
}
