/**
 * MIX: the eight tracks' levels, MUTE and SOLO as LCD cells in the phrase's own type (owner 2026-12-23, cells
 * and SOLO 2026-12-25). In landscape the MIX key opens it over the full phrase view's title lines, so no step
 * is covered; upright it is always there, inside the phrase, in place of the T1-T8 keys.
 * Each track: slide up / down = big steps, sideways = small, tap = show that track, double-tap = 0 dB.
 * M and S: tap latches, hold = only while held. The full MIXER page stays in MENU.
 */
import { useEffect, useRef, useState } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { isTrackSoloedOut, latchOrHold, trackIsOn, withTrack, type MuteKind } from '../audio/performanceMutes';
import { DoubleTap, KnobDrag } from '../components/dragEngine';
import { usePerformanceMutes } from '../components/MuteSolo';
import { formatDb, toDb } from '../lcd/lcdMath';
import { projectController } from '../project/projectController';

const savedLevels = () => projectController.getState().settings.trackVolumes ?? Array.from({ length: 8 }, () => 1);
/** Level steps from silent to 0 dB: a sideways slide moves one, up / down three. */
const LEVEL_STEPS = 200;
const setLevel = (track: number, level: number) => {
  audioEngine.setTrackVolume(track, level);
  projectController.setTrackVolume(track, level);
};

function MixKey({ kind, track, on }: { kind: MuteKind; track: number; on: boolean }) {
  const release = useRef<(() => void) | null>(null);
  const up = () => { release.current?.(); release.current = null; };
  return (
    <button type="button" className={`mix-key is-${kind} ${on ? 'on' : ''}`} data-performance-touch aria-pressed={on} aria-label={`${kind === 'mute' ? 'Mute' : 'Solo'} track ${track + 1}`}
      onPointerDown={() => {
        release.current = latchOrHold(() => trackIsOn(audioEngine.getPerformanceMutes(), kind, track),
          (next) => audioEngine.setPerformanceMutes(withTrack(audioEngine.getPerformanceMutes(), kind, track, next)));
      }} onPointerUp={up} onPointerCancel={up}>{kind === 'mute' ? 'M' : 'S'}</button>
  );
}

function MixTrack({ track, level, selected, silent, muted, soloed, recorded, onTrack }: {
  track: number; level: number; selected: boolean; silent: boolean; muted: boolean; soloed: boolean; recorded: boolean; onTrack: (track: number) => void;
}) {
  const drag = useRef<{ id: number; knob: KnobDrag; level: number } | null>(null);
  const tap = useRef(new DoubleTap());
  const end = () => {
    const held = drag.current;
    drag.current = null;
    if (held?.knob.hasMoved()) projectController.setTrackVolume(track, held.level);
    return held;
  };
  return (
    <div className={`mix-track ${selected ? 'on' : ''} ${silent ? 'is-silent' : ''} ${recorded ? 'rec' : ''}`}>
      <div className="mix-fader" role="slider" tabIndex={0} data-performance-touch aria-label={`Track ${track + 1} level${recorded ? ', new recorded hits' : ''}`} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={Math.round(level * 100)} aria-valuetext={`${formatDb(toDb(level))} dB`}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onTrack(track); return; }
          const step = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 0.02 : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -0.02 : 0;
          if (step) { event.preventDefault(); setLevel(track, Math.max(0, Math.min(1, level + step))); }
        }}
        onPointerDown={(event) => {
          if (drag.current) return;
          try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ }
          tap.current.press(event.clientX, event.clientY, event.timeStamp);
          drag.current = { id: event.pointerId, knob: new KnobDrag(level * LEVEL_STEPS, LEVEL_STEPS, event.clientX, event.clientY, event.timeStamp), level };
        }}
        onPointerMove={(event) => {
          const held = drag.current;
          if (!held || held.id !== event.pointerId) return;
          const next = held.knob.move(event.clientX, event.clientY, event.timeStamp) / LEVEL_STEPS;
          if (!held.knob.hasMoved()) return;
          held.level = next;
          audioEngine.setTrackVolume(track, next);
        }}
        onPointerUp={(event) => {
          if (drag.current?.id !== event.pointerId) return;
          const held = end();
          const twice = tap.current.release(event.clientX, event.clientY, event.timeStamp);
          if (held?.knob.hasMoved()) return;
          if (twice) setLevel(track, 1);
          else onTrack(track);
        }}
        onPointerCancel={end}>
        <i style={{ width: `${level * 100}%` }} /><b>T{track + 1}</b><span>{formatDb(toDb(level))}</span>
      </div>
      <MixKey kind="mute" track={track} on={muted} />
      <MixKey kind="solo" track={track} on={soloed} />
    </div>
  );
}

export function MixStrip({ inline = false, recorded, onTrack = (track) => projectController.setSelectedTrackIndex(track) }: {
  /** Part of the phrase (upright) instead of over its title lines. */
  inline?: boolean;
  /** Tracks with new recorded hits. */
  recorded?: ReadonlySet<number>;
  onTrack?: (track: number) => void;
}) {
  const mutes = usePerformanceMutes();
  const [selected, setSelected] = useState(() => projectController.getSelectedTrackIndex());
  const [saved, setSaved] = useState<readonly number[]>(savedLevels);
  const [live, setLive] = useState<readonly number[]>(() => audioEngine.getLiveTrackVolumes());
  useEffect(() => {
    const offProject = projectController.subscribe(() => { setSelected(projectController.getSelectedTrackIndex()); setSaved(savedLevels()); });
    const offLive = audioEngine.subscribeLiveTrackVolumes(setLive);
    return () => { offProject(); offLive(); };
  }, []);
  return (
    <div className={`mix-strip ${inline ? 'is-inline' : ''}`} role="group" aria-label="Quick mix, levels in dB">
      {saved.map((level, track) => {
        const muted = trackIsOn(mutes, 'mute', track);
        return <MixTrack key={track} track={track} level={live[track] ?? level} selected={track === selected} muted={muted} soloed={trackIsOn(mutes, 'solo', track)}
          silent={muted || isTrackSoloedOut(mutes, track)} recorded={recorded?.has(track) ?? false} onTrack={onTrack} />;
      })}
    </div>
  );
}
