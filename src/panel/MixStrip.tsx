/**
 * MIX (owner 2026-12-23): a quick mixer over the full phrase view's title lines, so no step is covered.
 * Each track: slide across = level, tap = show that track, double-tap = 0 dB, M = mute (tap latches,
 * hold = only while held). The full MIXER page stays in MENU.
 */
import { useEffect, useRef, useState } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { isTrackSoloedOut, latchOrHold, trackIsOn, withTrack } from '../audio/performanceMutes';
import { DoubleTap } from '../components/dragEngine';
import { usePerformanceMutes } from '../components/MuteSolo';
import { formatDb, toDb } from '../lcd/lcdMath';
import { projectController } from '../project/projectController';

const savedLevels = () => projectController.getState().settings.trackVolumes ?? Array.from({ length: 8 }, () => 1);
/** Finger travel (px) for the whole range: wider than the control, so small moves stay exact. */
const TRAVEL_PX = 170;
const setLevel = (track: number, level: number) => {
  audioEngine.setTrackVolume(track, level);
  projectController.setTrackVolume(track, level);
};

function MixTrack({ track, level, selected, silent, muted }: { track: number; level: number; selected: boolean; silent: boolean; muted: boolean }) {
  const drag = useRef<{ id: number; x: number; from: number; level: number; moved: boolean } | null>(null);
  const tap = useRef(new DoubleTap());
  const release = useRef<(() => void) | null>(null);
  const muteUp = () => { release.current?.(); release.current = null; };
  const end = () => {
    const held = drag.current;
    drag.current = null;
    if (held?.moved) projectController.setTrackVolume(track, held.level);
    return held;
  };
  return (
    <div className={`mix-track ${selected ? 'on' : ''} ${silent ? 'is-silent' : ''}`}>
      <div className="mix-fader" role="slider" tabIndex={0} data-performance-touch aria-label={`Track ${track + 1} level`} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={Math.round(level * 100)} aria-valuetext={`${formatDb(toDb(level))} dB`}
        onKeyDown={(event) => {
          const step = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 0.02 : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -0.02 : 0;
          if (step) { event.preventDefault(); setLevel(track, Math.max(0, Math.min(1, level + step))); }
        }}
        onPointerDown={(event) => {
          if (drag.current) return;
          try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ }
          tap.current.press(event.clientX, event.clientY, event.timeStamp);
          drag.current = { id: event.pointerId, x: event.clientX, from: level, level, moved: false };
        }}
        onPointerMove={(event) => {
          const held = drag.current;
          if (!held || held.id !== event.pointerId) return;
          const dx = event.clientX - held.x;
          if (!held.moved && Math.abs(dx) < 5) return;
          held.moved = true;
          held.level = Math.max(0, Math.min(1, held.from + dx / TRAVEL_PX));
          audioEngine.setTrackVolume(track, held.level);
        }}
        onPointerUp={(event) => {
          if (drag.current?.id !== event.pointerId) return;
          const held = end();
          const twice = tap.current.release(event.clientX, event.clientY, event.timeStamp);
          if (held?.moved) return;
          if (twice) setLevel(track, 1);
          else projectController.setSelectedTrackIndex(track);
        }}
        onPointerCancel={end}>
        <i style={{ width: `${level * 100}%` }} /><b>T{track + 1}</b><span>{formatDb(toDb(level))}</span>
      </div>
      <button type="button" className={`btn mk ${muted ? 'active' : ''}`} data-performance-touch aria-pressed={muted} aria-label={`Mute track ${track + 1}`}
        onPointerDown={() => {
          release.current = latchOrHold(() => trackIsOn(audioEngine.getPerformanceMutes(), 'mute', track),
            (on) => audioEngine.setPerformanceMutes(withTrack(audioEngine.getPerformanceMutes(), 'mute', track, on)));
        }} onPointerUp={muteUp} onPointerCancel={muteUp}>M</button>
    </div>
  );
}

export function MixStrip() {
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
    <div className="mix-strip" role="group" aria-label="Quick mix, levels in dB">
      {saved.map((level, track) => {
        const muted = trackIsOn(mutes, 'mute', track);
        return <MixTrack key={track} track={track} level={live[track] ?? level} selected={track === selected} muted={muted} silent={muted || isTrackSoloedOut(mutes, track)} />;
      })}
    </div>
  );
}
