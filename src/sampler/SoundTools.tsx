/**
 * The SOUND bay's SMP and PAD tabs (step 4j, owner 2026-12-25): the sample and pad keys that only SAMPLER
 * had. Settings are slide cells; anything that acts once (CROP, COPY, DELETE...) stays a key, so a slip of the
 * finger can't set it off. Used wherever SOUND opens.
 */
import type { ReactNode } from 'react';
import { ListCell, type ListChoice } from '../components/ListCell';
import { usePadPerfKey, usePadPerfMode, usePerformanceMutes } from '../components/MuteSolo';
import type { MuteKind } from '../audio/performanceMutes';
import { projectController } from '../project/projectController';
import type { PadSlot } from './usePadBank';

const PLAYS: readonly (ListChoice & { value: PadSlot['plyMode'] })[] = [
  { value: 'fwd', code: 'FWD', name: 'Forward' }, { value: 'rev', code: 'REV', name: 'Reverse' },
  { value: 'fwd-loop', code: 'FLOP', name: 'Forward, looping' }, { value: 'rev-loop', code: 'RLOP', name: 'Reverse, looping' }];
const TRIGGERS: readonly (ListChoice & { value: PadSlot['triggerMode'] })[] = [
  { value: 'one-shot', code: '1SHT', name: 'One-shot' }, { value: 'gate', code: 'GATE', name: 'Gate: only while held' }, { value: 'legato', code: 'LEGA', name: 'Legato' }];
const SWITCH: readonly ListChoice[] = [{ value: 'off', code: 'OFF' }, { value: 'on', code: 'ON' }];
const CHOKES: readonly ListChoice[] = [{ value: 'off', code: 'OFF' }, ...Array.from({ length: 8 }, (_, at) => ({ value: String(at + 1), code: String(at + 1), name: `Group ${at + 1}` }))];

export interface SoundToolActions {
  onTrigger: (mode: PadSlot['triggerMode']) => void;
  onPly: (mode: PadSlot['plyMode']) => void;
  onLoop: () => void;
  onSli: () => void;
  onNotes: () => void;
  /** Slices past 64: which half the pads play. Left out = no second page. */
  slicePage?: number;
  onSlicePage: () => void;
  onCrop: () => void;
  onResetEnvelope: () => void;
  /** Left out on SAMPLER, whose toolbar has it. */
  onResample?: () => void;
  onChoke: (group: number | null) => void;
  onLink: () => void;
  onMulti: () => void;
  onClearHits: () => void;
  onErase: (held: boolean) => void;
  onDelete: () => void;
  copyKey: ReactNode;
  sliOn: boolean;
  notesOn: boolean;
  linking: boolean;
  multiCount: number;
  eraseHeld: boolean;
  deleting: number | null;
  /** What to do next, or what just happened. */
  note: string;
}

/** A setting that is on or off: the cell only acts when the choice differs. */
const SwitchCell = ({ label, ariaLabel, on, disabled, onToggle }: { label: string; ariaLabel: string; on: boolean; disabled: boolean; onToggle: () => void }) => (
  <ListCell label={label} ariaLabel={ariaLabel} value={on ? 'on' : 'off'} choices={SWITCH} disabled={disabled} onPick={(next) => { if ((next === 'on') !== on) onToggle(); }} />
);

function PerfKey({ kind }: { kind: MuteKind }) {
  const mode = usePadPerfMode();
  const mutes = usePerformanceMutes();
  const count = (kind === 'mute' ? mutes.padMute : mutes.padSolo).length;
  const name = kind === 'mute' ? 'MUTE' : 'SOLO';
  return (
    <button type="button" className={`btn perf-${kind} ${mode === kind ? 'active' : count > 0 ? 'is-kept' : ''}`} aria-pressed={mode === kind}
      aria-label={`Pad ${name.toLowerCase()}: pads ${name.toLowerCase()} instead of playing${count > 0 ? `, ${count} on` : ''}. Hold to clear them all`}
      {...usePadPerfKey(kind)}>{name}{count > 0 ? ` ${count}` : ''}</button>
  );
}

export function SampleTools({ pad, tools }: { pad: PadSlot; tools: SoundToolActions }) {
  const empty = !pad.buffer;
  const slices = pad.sliceMarkers.length >= 2 ? pad.sliceMarkers.length - 1 : 0;
  return (
    <div className="cell-rows" aria-label={`Sample of pad ${pad.id}`}>
      <div className="cell-row">
        <ListCell label="TRIGGER" ariaLabel="How the pad triggers" value={pad.triggerMode} choices={TRIGGERS} disabled={empty}
          onPick={(next) => { const pick = TRIGGERS.find((item) => item.value === next); if (pick) tools.onTrigger(pick.value); }} />
        <ListCell label="PLAY" ariaLabel="Play direction and loop" value={pad.plyMode} choices={PLAYS} disabled={empty}
          onPick={(next) => { const pick = PLAYS.find((item) => item.value === next); if (pick) tools.onPly(pick.value); }} />
        <SwitchCell label="LOOP PT" ariaLabel="Loop start marker" on={pad.loopStartFrame !== undefined} disabled={empty} onToggle={tools.onLoop} />
        <SwitchCell label="SLICES" ariaLabel="SLI: the pads play this sample's slices" on={tools.sliOn} disabled={empty} onToggle={tools.onSli} />
        {tools.slicePage !== undefined && (
          <ListCell label="PG" ariaLabel="Slice page" value={String(tools.slicePage)} choices={[{ value: '0', code: '1', name: 'Slices 1-64' }, { value: '1', code: '2', name: 'Slices 65-128' }]}
            onPick={(next) => { if (Number(next) !== tools.slicePage) tools.onSlicePage(); }} />
        )}
        <SwitchCell label="NOTES" ariaLabel="NOTES: phrase notes from C-1 up pick this sample's slices" on={tools.notesOn} disabled={slices < 2} onToggle={tools.onNotes} />
      </div>
      <div className="cell-row is-keys">
        <button type="button" className="btn" disabled={empty} aria-label={`Crop ${pad.id}: keep only the audio between S and E`} onClick={tools.onCrop}>CROP</button>
        {tools.onResample && <button type="button" className="btn" onClick={tools.onResample}>RESAMPLE</button>}
        <button type="button" className="btn" aria-label="Reset the envelope to its default" onClick={tools.onResetEnvelope}>RESET ENV</button>
      </div>
      <div className="tool-note" role="status">{tools.note}</div>
    </div>
  );
}

export function PadTools({ padId, tools }: { padId: string; tools: SoundToolActions }) {
  const choke = projectController.getState().sampler.pads[padId]?.chokeGroup ?? null;
  const owner = projectController.getPadLinkOwner(padId);
  return (
    <div className="cell-rows" aria-label={`Pad ${padId}`}>
      <div className="cell-row is-keys">
        <ListCell label="CHOKE" ariaLabel="Choke group: pads in one group cut each other" value={choke === null ? 'off' : String(choke)} choices={CHOKES}
          onPick={(next) => tools.onChoke(next === 'off' ? null : Number(next))} />
        <PerfKey kind="mute" />
        <PerfKey kind="solo" />
        {tools.copyKey}
        <button type="button" className={`btn ${tools.linking || owner ? 'active' : ''}`} aria-pressed={tools.linking}
          aria-label={owner ? `Unlink ${padId} from ${owner}: its own sound again, starting as a copy` : `Link ${padId}: then tap the pad whose sound it should share`}
          onClick={tools.onLink}>{owner ? 'UNLINK' : 'LINK'}</button>
        <button type="button" className={`btn ${tools.multiCount > 0 ? 'active' : ''}`} aria-pressed={tools.multiCount > 0}
          aria-label={tools.multiCount > 0 ? `Multi on, ${tools.multiCount} pads: tap to finish` : 'Multi: tap more pads, then one knob moves them all'} onClick={tools.onMulti}>MULTI{tools.multiCount > 0 ? ` ${tools.multiCount}` : ''}</button>
      </div>
      <div className="cell-row is-keys">
        <button type="button" className="btn" aria-label={`Clear ${padId}'s hits from this phrase, keep its sample`} onClick={tools.onClearHits}>CLR HITS</button>
        <button type="button" data-performance-touch className={`btn ${tools.eraseHeld ? 'active' : ''}`} aria-pressed={tools.eraseHeld} aria-label="Hold and press a pad to erase its hits as they play"
          onPointerDown={() => tools.onErase(true)} onPointerUp={() => tools.onErase(false)} onPointerCancel={() => tools.onErase(false)}>ERASE</button>
        <button type="button" className={`btn red ${tools.deleting === null ? '' : 'active'}`} aria-pressed={tools.deleting !== null}
          aria-label="Delete pads: pick them, then tap here again" onClick={tools.onDelete}>DELETE{tools.deleting ? ` ${tools.deleting}` : ''}</button>
      </div>
      <div className="tool-note" role="status">{tools.note || (owner ? `${padId} PLAYS ${owner}'S SOUND` : '')}</div>
    </div>
  );
}
