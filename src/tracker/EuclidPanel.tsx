/**
 * EUCLID's controls (step 4f, owner 2026-12-23). It works on the pad in use: hit another pad, or step
 * through the loaded pads with < and >. STEPS / HITS / ROT: slide on the value, or < and > for one
 * at a time; double-tap = back to its start. PAGE / PHRASE / LOOP say where the hits go (owner 2026-12-26).
 * The hits show in the nudge lane before APPLY writes them. EDIT on the line below closes it.
 */
import { toHex } from '../components/hex';
import { EUCLID_TARGETS, type EuclidTarget } from './euclidPattern';
import { LcdSlide } from './LcdSlide';

const TARGET_HELP: Readonly<Record<EuclidTarget, string>> = {
  page: 'Page: fill the 16 steps in view', phrase: 'Phrase: repeat to the end of the phrase', loop: 'Loop: the track repeats every STEPS steps',
};

export function EuclidPanel({ padId, padName, trackIndex, length, steps, hits, rot, target, pages, busy, onPad, onSteps, onHits, onRot, onTarget, onApply }: {
  padId: string; padName: string; trackIndex: number; length: number;
  steps: number; hits: number; rot: number; target: EuclidTarget; busy: boolean;
  /** The view turns pages, so PAGE has one to fill. */
  pages: boolean;
  onPad: (direction: 1 | -1) => void;
  onSteps: (value: number) => void; onHits: (value: number) => void; onRot: (value: number) => void;
  onTarget: (target: EuclidTarget) => void; onApply: () => void;
}) {
  return (
    <div className="euclid-panel" role="group" aria-label="EUCLID">
      <div className="euclid-slide euclid-pad">
        <button type="button" aria-label="Previous loaded pad" onClick={() => onPad(-1)}>&lt;</button>
        <div className="euclid-value" aria-live="polite"><span>EUCLID PAD</span><b>{padId}</b><em>{padName}</em></div>
        <button type="button" aria-label="Next loaded pad" onClick={() => onPad(1)}>&gt;</button>
      </div>
      {/* Read like the step lane (owner 2026-12-23): ROT = the step the first hit lands on. STEPS and HITS are counts, in plain numbers like LEN (owner 2026-12-25), so STEPS 16 fills LEN 16. */}
      <LcdSlide group="EUCLID" shown={String(steps)} label="STEPS" value={steps} min={1} max={length} neutral={Math.min(16, length)} onChange={onSteps} />
      <LcdSlide group="EUCLID" shown={String(hits)} label="HITS" value={hits} min={0} max={steps} neutral={Math.min(4, steps)} onChange={onHits} />
      <LcdSlide group="EUCLID" shown={toHex(rot, 1)} label="ROT" value={rot} min={0} max={Math.max(0, steps - 1)} neutral={0} onChange={onRot} />
      <div className="euclid-targets" role="group" aria-label="Where the hits go">
        {EUCLID_TARGETS.filter((item) => pages || item !== 'page').map((item) => (
          <button key={item} type="button" className={target === item ? 'on' : ''} aria-pressed={target === item} aria-label={TARGET_HELP[item]}
            onClick={() => onTarget(item)}>{item.toUpperCase()}</button>
        ))}
      </div>
      <button type="button" className="euclid-key is-apply" disabled={busy} aria-label={`Write these hits for pad ${padId} on track ${trackIndex + 1}`} onClick={onApply}>APPLY T{trackIndex + 1}</button>
    </div>
  );
}
