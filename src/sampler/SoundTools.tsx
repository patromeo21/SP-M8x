/**
 * The SOUND bay's SMP and PAD tabs (step 4j, owner 2026-12-25): the sample and pad keys that only SAMPLER
 * had. SMP: how the sample plays and its cuts. PAD: mute, share and remove. Used wherever SOUND opens.
 */
import type { ReactNode } from 'react';
import { usePadPerfKey, usePadPerfMode, usePerformanceMutes } from '../components/MuteSolo';
import type { MuteKind } from '../audio/performanceMutes';
import { projectController } from '../project/projectController';
import type { PadSlot } from './usePadBank';

const PLY_LABELS: Record<PadSlot['plyMode'], string> = { fwd: 'PLY FWD', rev: 'PLY REV', 'fwd-loop': 'FWD LOOP', 'rev-loop': 'REV LOOP' };
const TRIGGERS: readonly [PadSlot['triggerMode'], string][] = [['one-shot', '1-SHOT'], ['gate', 'GATE'], ['legato', 'LEGATO']];

export interface SoundToolActions {
  onTrigger: (mode: PadSlot['triggerMode']) => void;
  onPly: () => void;
  onLoop: () => void;
  onSli: () => void;
  onNotes: () => void;
  /** Slices past 64: which half the pads play. Left out = no second page. */
  slicePage?: number;
  onSlicePage: () => void;
  onCrop: () => void;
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

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="tool-row"><span className="tool-label">{label}</span>{children}</div>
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
    <div className="sound-tools" aria-label={`Sample of pad ${pad.id}`}>
      <Row label="TRIGGER">
        {TRIGGERS.map(([mode, label]) => (
          <button key={mode} type="button" className={`btn ${pad.triggerMode === mode ? 'active' : ''}`} aria-pressed={pad.triggerMode === mode} disabled={empty}
            onClick={() => tools.onTrigger(mode)}>{label}</button>
        ))}
      </Row>
      <Row label="PLAY">
        <button type="button" className="btn" disabled={empty} aria-label={`Plays ${PLY_LABELS[pad.plyMode]}: tap for the next way`} onClick={tools.onPly}>{PLY_LABELS[pad.plyMode]}</button>
        <button type="button" className={`btn ${pad.loopStartFrame === undefined ? '' : 'active'}`} disabled={empty}
          aria-label={pad.loopStartFrame === undefined ? 'Set a loop start marker' : 'Clear the loop start marker'} onClick={tools.onLoop}>{pad.loopStartFrame === undefined ? 'LOP +' : 'LOP CLR'}</button>
        <button type="button" className={`btn ${tools.sliOn ? 'active' : ''}`} aria-pressed={tools.sliOn} disabled={empty} aria-label="SLI: the pads play this sample's slices" onClick={tools.onSli}>SLI</button>
        {tools.slicePage !== undefined && (
          <button type="button" className="btn active" aria-label={`Slice page ${tools.slicePage + 1}`} onClick={tools.onSlicePage}>PG {tools.slicePage + 1}</button>
        )}
      </Row>
      <Row label="EDIT">
        <button type="button" className="btn" disabled={empty} aria-label={`Crop ${pad.id}: keep only the audio between S and E`} onClick={tools.onCrop}>CROP</button>
        <button type="button" className={`btn ${tools.notesOn ? 'active' : ''}`} aria-pressed={tools.notesOn} disabled={slices < 2}
          aria-label="NOTES: phrase notes from C-1 up pick this sample's slices" onClick={tools.onNotes}>NOTES</button>
        {tools.onResample && <button type="button" className="btn" onClick={tools.onResample}>RESAMPLE</button>}
      </Row>
      <div className="tool-note" role="status">{tools.note}</div>
    </div>
  );
}

export function PadTools({ padId, tools }: { padId: string; tools: SoundToolActions }) {
  const choke = projectController.getState().sampler.pads[padId]?.chokeGroup ?? null;
  const owner = projectController.getPadLinkOwner(padId);
  return (
    <div className="sound-tools" aria-label={`Pad ${padId}`}>
      <Row label="PLAY">
        <PerfKey kind="mute" />
        <PerfKey kind="solo" />
        <button type="button" className={`btn ${choke === null ? '' : 'active'}`} aria-label={`Choke group ${choke ?? 'off'}: pads in one group cut each other. Tap for the next`}
          onClick={() => tools.onChoke(choke === null ? 1 : choke >= 8 ? null : choke + 1)}>CHOKE {choke ?? 'OFF'}</button>
      </Row>
      <Row label="SHARE">
        {tools.copyKey}
        <button type="button" className={`btn ${tools.linking || owner ? 'active' : ''}`} aria-pressed={tools.linking}
          aria-label={owner ? `Unlink ${padId} from ${owner}: its own sound again, starting as a copy` : `Link ${padId}: then tap the pad whose sound it should share`}
          onClick={tools.onLink}>{owner ? 'UNLINK' : 'LINK'}</button>
        <button type="button" className={`btn ${tools.multiCount > 0 ? 'active' : ''}`} aria-pressed={tools.multiCount > 0}
          aria-label={tools.multiCount > 0 ? `Multi on, ${tools.multiCount} pads: tap to finish` : 'Multi: tap more pads, then one knob moves them all'} onClick={tools.onMulti}>MULTI{tools.multiCount > 0 ? ` ${tools.multiCount}` : ''}</button>
      </Row>
      <Row label="REMOVE">
        <button type="button" className="btn" aria-label={`Clear ${padId}'s hits from this phrase, keep its sample`} onClick={tools.onClearHits}>CLR HITS</button>
        <button type="button" data-performance-touch className={`btn ${tools.eraseHeld ? 'active' : ''}`} aria-pressed={tools.eraseHeld} aria-label="Hold and press a pad to erase its hits as they play"
          onPointerDown={() => tools.onErase(true)} onPointerUp={() => tools.onErase(false)} onPointerCancel={() => tools.onErase(false)}>ERASE</button>
        <button type="button" className={`btn red ${tools.deleting === null ? '' : 'active'}`} aria-pressed={tools.deleting !== null}
          aria-label="Delete pads: pick them, then tap here again" onClick={tools.onDelete}>DELETE{tools.deleting ? ` ${tools.deleting}` : ''}</button>
      </Row>
      <div className="tool-note" role="status">{tools.note || (owner ? `${padId} PLAYS ${owner}'S SOUND` : '')}</div>
    </div>
  );
}
