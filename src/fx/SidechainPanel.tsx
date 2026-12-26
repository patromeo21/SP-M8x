/**
 * Stage 5 T5: the SIDECHAIN pop-up (bus 1). SOURCE (a pad or a track), T1-T8 TARGETS with A / B /
 * MST shortcuts, MPC-style DEPTH / ATTACK / HOLD / RELEASE / SHAPE / OFFSET, VEL, and a live duck
 * meter. Settings save with the project (no undo steps). Final styling comes in the CSS stage.
 */
import React, { useEffect, useRef, useState } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { NudgeValue } from '../components/NudgeValue';
import { projectController } from '../project/projectController';
import { feelBpm } from '../tracker/halfTime';
import { DEFAULT_SIDECHAIN, SIDECHAIN_MAX_ATTACK_SECONDS, SIDECHAIN_TICKS_PER_STEP, type SidechainSettings, type SidechainSourceKind } from './sidechain';

const PAD_IDS = ['A', 'B', 'C', 'D'].flatMap((bank) => Array.from({ length: 16 }, (_, i) => `${bank}${i + 1}`));
const TRACKS = [0, 1, 2, 3, 4, 5, 6, 7];

type NumberKey = 'depth' | 'attack' | 'hold' | 'release' | 'shape';
const KNOBS: readonly { key: NumberKey; label: string; help: string; readout: (v: number) => string }[] = [
  { key: 'depth', label: 'DEPTH', help: 'How far the targets dip: 00 none, FF silent at the bottom.', readout: (v) => `${Math.round((v / 255) * 100)}%` },
  { key: 'attack', label: 'ATTACK', help: 'How fast the dip reaches the bottom.', readout: (v) => `${((v / 255) * SIDECHAIN_MAX_ATTACK_SECONDS * 1000).toFixed(1)} ms` },
  { key: 'hold', label: 'HOLD', help: 'Ticks the targets stay down (6 ticks = 1 step).', readout: (v) => `${(v / SIDECHAIN_TICKS_PER_STEP).toFixed(2).replace(/\.?0+$/, '')} st` },
  { key: 'release', label: 'RELEASE', help: 'Ticks to come back up (6 ticks = 1 step, 18 = 1 beat).', readout: (v) => `${(v / SIDECHAIN_TICKS_PER_STEP).toFixed(2).replace(/\.?0+$/, '')} st` },
  { key: 'shape', label: 'SHAPE', help: 'Release curve: 00 snappy pump, 80 straight, FF slow swell.', readout: (v) => (v < 0x60 ? 'SNAPPY' : v > 0xA0 ? 'SWELL' : 'LINEAR') },
];

export function SidechainPanel({ onClose }: { onClose: () => void }) {
  const [settings, setSettings] = useState<SidechainSettings>(() => projectController.getSidechain());
  const meterRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => projectController.subscribe(() => setSettings(projectController.getSidechain())), []);

  // Live duck meter: written straight to the bar, so nothing re-renders each frame.
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const level = audioEngine.getSidechainLevel();
      if (meterRef.current) meterRef.current.style.width = `${Math.round((1 - level) * 100)}%`;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  const save = (changes: Partial<SidechainSettings>) => {
    try {
      projectController.setSidechain(changes);
    } catch (error) {
      console.error('[SidechainPanel] Could not save the sidechain setting:', error);
    }
  };
  const preview = (changes: Partial<SidechainSettings>) => {
    audioEngine.setSidechain({ ...projectController.getSidechain(), ...changes }, feelBpm(projectController.getState().settings));
  };
  const sourceTrack = settings.sourceKind === 'track'
    ? settings.sourceTrack
    : settings.sourceKind === 'pad' ? projectController.getState().sampler.pads[settings.sourcePad]?.targetTrack ?? -1 : -1;
  const setTargets = (tracks: readonly number[], on: boolean) => {
    const targets = [...settings.targets];
    for (const track of tracks) if (track !== sourceTrack) targets[track] = on;
    save({ targets });
  };
  const allOn = (tracks: readonly number[]) => tracks.filter((t) => t !== sourceTrack).every((t) => settings.targets[t]);

  return (
    <div role="dialog" aria-modal="true" aria-label="Sidechain settings"
      className="sidechain-panel fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60" onClick={onClose}>
      <div className="w-full max-w-2xl rounded-t-lg sm:rounded-lg border border-cyan-800 bg-zinc-950 p-4 font-mono text-xs text-zinc-200 flex flex-col gap-3"
        onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center justify-between">
          <span className="text-cyan-300 font-bold">SIDECHAIN · BUS 1</span>
          <button type="button" className="compact-block-button px-3 py-1" onClick={onClose} aria-label="Close sidechain settings">CLOSE</button>
        </div>

        <div className="flex flex-wrap items-center gap-2" title="What triggers the dip: one pad wherever it plays, or every hit on one track.">
          <span className="w-16">SOURCE</span>
          {(['off', 'pad', 'track'] as SidechainSourceKind[]).map((kind) => (
            <button key={kind} type="button" aria-pressed={settings.sourceKind === kind}
              className={`compact-block-button px-3 py-1 ${settings.sourceKind === kind ? 'is-selected text-cyan-200' : ''}`}
              onClick={() => save({ sourceKind: kind })}>{kind.toUpperCase()}</button>
          ))}
          {settings.sourceKind === 'pad' && (
            <select aria-label="Source pad" value={settings.sourcePad} onChange={(e) => save({ sourcePad: e.target.value })}
              className="bg-zinc-900 border border-zinc-700 px-2 py-1">
              {PAD_IDS.map((id) => <option key={id} value={id}>{id}</option>)}
            </select>
          )}
          {settings.sourceKind === 'track' && (
            <select aria-label="Source track" value={settings.sourceTrack} onChange={(e) => save({ sourceTrack: Number(e.target.value) })}
              className="bg-zinc-900 border border-zinc-700 px-2 py-1">
              {TRACKS.map((t) => <option key={t} value={t}>T{t + 1}</option>)}
            </select>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1" title="Tracks that dip. The source's own track never does.">
          <span className="w-16">TARGETS</span>
          {TRACKS.map((t) => (
            <button key={t} type="button" aria-pressed={settings.targets[t]} disabled={t === sourceTrack}
              aria-label={t === sourceTrack ? `T${t + 1} is the source track` : `Target T${t + 1}`}
              className={`compact-block-button px-2 py-1 disabled:opacity-30 ${settings.targets[t] ? 'bg-cyan-900 text-cyan-100' : ''}`}
              onClick={() => setTargets([t], !settings.targets[t])}>T{t + 1}</button>
          ))}
          {([['A', [0, 1, 2, 3]], ['B', [4, 5, 6, 7]], ['MST', TRACKS]] as const).map(([label, tracks]) => (
            <button key={label} type="button" className="compact-block-button px-2 py-1 ml-1"
              aria-label={`${allOn(tracks) ? 'Clear' : 'Set'} targets ${label}`}
              onClick={() => setTargets(tracks, !allOn(tracks))}>{label}</button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-4">
          {KNOBS.map(({ key, label, help, readout }) => (
            <label key={key} className="flex items-center gap-2" title={help}>
              <span>{label}</span>
              <NudgeValue label={`Sidechain ${label.toLowerCase()}`} value={settings[key]} min={key === 'release' ? 1 : 0} max={255} digits={2}
                defaultValue={DEFAULT_SIDECHAIN[key]}
                onChange={(value) => preview({ [key]: value })}
                onEditEnd={(value) => save({ [key]: value })}
                onReset={() => { preview({ [key]: DEFAULT_SIDECHAIN[key] }); save({ [key]: DEFAULT_SIDECHAIN[key] }); }} />
              <span className="text-zinc-500 w-14">{readout(settings[key])}</span>
            </label>
          ))}
          <label className="flex items-center gap-2" title="Dip early (minus) or late (plus), in ticks. A tick or two early lets the kick's attack land in clear space.">
            <span>OFFSET</span>
            <NudgeValue label="Sidechain offset" value={settings.offset} min={-SIDECHAIN_TICKS_PER_STEP} max={SIDECHAIN_TICKS_PER_STEP} signed digits={1} defaultValue={0}
              onChange={(value) => preview({ offset: value })} onEditEnd={(value) => save({ offset: value })}
              onReset={() => { preview({ offset: 0 }); save({ offset: 0 }); }} />
          </label>
          <button type="button" aria-pressed={settings.vel} title="The source hit's velocity scales the depth (phrase velocity gives per-step depth)."
            className={`compact-block-button px-3 py-1 ${settings.vel ? 'bg-cyan-900 text-cyan-100' : ''}`} onClick={() => save({ vel: !settings.vel })}>
            VEL {settings.vel ? 'ON' : 'OFF'}
          </button>
        </div>

        <div className="flex items-center gap-2" aria-label="Duck meter">
          <span className="w-16">DUCK</span>
          <div className="h-2 flex-1 bg-zinc-800 rounded overflow-hidden">
            <div ref={meterRef} className="h-full bg-cyan-400" style={{ width: '0%' }} />
          </div>
        </div>
      </div>
    </div>
  );
}
