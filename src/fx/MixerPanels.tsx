/**
 * MIXER tab pieces (2026-12-13): the track faders, which follow VT1-VT8 while the song plays, and
 * the M8-style DJ filter (CUT, RES, TYPE). CUT is where MST's DJ filter rests (80 = off); RES and
 * TYPE are the DJ FILTER punch-in's CTRL RES and TYPE, so both places edit the same values.
 */
import { useEffect, useState } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { NudgeValue } from '../components/NudgeValue';
import { NeutralRange } from '../components/NeutralRange';
import { LitButton, usePerformanceMutes } from '../components/MuteSolo';
import { isTrackSoloedOut, trackIsOn, withTrack, type MuteKind } from '../audio/performanceMutes';
import { percentUnit } from '../components/units';
import { projectController } from '../project/projectController';
import { DEFAULT_MACRO_FX_CONTROLS, DJ_FILTER_OFF, DJ_FILTER_TYPE_LABELS, djFilterType } from './fxEngine';

const savedVolumes = (): number[] => projectController.getState().settings.trackVolumes ?? Array.from({ length: 8 }, () => 1);

export function MixerTrackFaders() {
  const [saved, setSaved] = useState<number[]>(savedVolumes);
  const [live, setLive] = useState<readonly number[]>(() => audioEngine.getLiveTrackVolumes());
  // Step 8: live MUTE / SOLO per track (tap = latch, hold = momentary; performance only, not saved).
  const mutes = usePerformanceMutes();
  const setTrack = (kind: MuteKind, index: number) => (on: boolean) =>
    audioEngine.setPerformanceMutes(withTrack(audioEngine.getPerformanceMutes(), kind, index, on));
  const trackOn = (kind: MuteKind, index: number) => () => trackIsOn(audioEngine.getPerformanceMutes(), kind, index);
  useEffect(() => {
    const unsubscribeProject = projectController.subscribe(() => setSaved(savedVolumes()));
    const unsubscribeLive = audioEngine.subscribeLiveTrackVolumes(setLive);
    return () => { unsubscribeProject(); unsubscribeLive(); };
  }, []);

  return (
    <div className="mixer-tracks mixer-strips" aria-label="Track channel strips">
      {saved.map((volume, index) => {
        const shown = live[index] ?? volume;
        const moved = Math.abs(shown - volume) > 0.001;
        const muted = trackIsOn(mutes, 'mute', index);
        const soloed = trackIsOn(mutes, 'solo', index);
        const silenced = muted || isTrackSoloedOut(mutes, index);
        return (
          // Channel strip (hardware UI 2026-12-16, Octatrack / MPC mixer refs): name, level, tall fader, M / S.
          <div key={index} className={`channel-strip ${silenced ? 'is-silenced' : ''}`}
            title={moved ? 'Moved by a VT command; STOP returns it to the fader.' : undefined}>
            <span className="channel-name">TRK {index + 1}</span>
            <span className={`channel-level ${moved ? 'is-vt' : ''}`}>{Math.round(shown * 100)}%{moved ? ' VT' : ''}</span>
            <div className="channel-fader-well">
              <NeutralRange aria-label={`Track ${index + 1} volume`} className="channel-fader" min="0" max="1" step="0.01" value={shown}
                onNeutral={() => { projectController.setTrackVolume(index, 1); audioEngine.setTrackVolume(index, 1); }}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  projectController.setTrackVolume(index, value);
                  audioEngine.setTrackVolume(index, value);
                }} />
            </div>
            <div className="channel-keys" title="Tap: latch. Hold: only while held.">
              <LitButton kind="mute" on={muted} label="M" ariaLabel={`Mute track ${index + 1}`} onSet={setTrack('mute', index)} isOn={trackOn('mute', index)} />
              <LitButton kind="solo" on={soloed} label="S" ariaLabel={`Solo track ${index + 1}`} onSet={setTrack('solo', index)} isOn={trackOn('solo', index)} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

const cutReadout = (cut: number): string =>
  cut === DJ_FILTER_OFF ? 'OFF' : cut < DJ_FILTER_OFF ? `LOW ${percentUnit(DJ_FILTER_OFF - cut, DJ_FILTER_OFF)}` : `HIGH ${percentUnit(cut - DJ_FILTER_OFF, 255 - DJ_FILTER_OFF)}`;

export function DjFilterPanel() {
  const [cut, setCut] = useState(() => projectController.getDjFilterCut());
  const [controls, setControls] = useState(() => projectController.getMacroFxControls().filterDrive);
  useEffect(() => projectController.subscribe(() => {
    setCut(projectController.getDjFilterCut());
    setControls(projectController.getMacroFxControls().filterDrive);
  }), []);

  const commitCut = (value: number) => {
    try {
      projectController.setDjFilterCut(value);
    } catch (error) {
      console.error('[DjFilterPanel] Could not save the DJ filter CUT:', error);
    }
  };
  const previewControl = (slot: 1 | 3, value: number) => audioEngine.setMacroFxControl('filterDrive', slot, value);
  const commitControl = (slot: 1 | 3, value: number) => {
    try {
      projectController.setMacroFxControl('filterDrive', slot, value);
    } catch (error) {
      console.error('[DjFilterPanel] Could not save the DJ filter setting:', error);
    }
  };
  const res = Math.round(controls[0] * 255);
  const type = djFilterType(controls[2]);
  const defaultRes = Math.round(DEFAULT_MACRO_FX_CONTROLS.filterDrive[0] * 255);

  return (
    <section aria-label="DJ filter" className="dj-filter-panel mt-4 flex flex-wrap items-center gap-4 text-xs">
      <span className="text-cyan-300 font-bold" title="M8-style DJ filter on MST. DJC / DJR / DJT move it while playing; STOP comes back here.">DJ FILTER</span>
      <label className="flex items-center gap-2" title="Where MST's DJ filter rests: 80 = off, below = low side, above = high side.">
        <span>CUT</span>
        <NudgeValue label="DJ filter cut" value={cut} min={0} max={255} digits={2} defaultValue={DJ_FILTER_OFF}
          onChange={(value) => audioEngine.setDjFilterCut(value)}
          onEditEnd={commitCut}
          onReset={() => { audioEngine.setDjFilterCut(DJ_FILTER_OFF); commitCut(DJ_FILTER_OFF); }} />
        <span className="text-zinc-500">{cutReadout(cut)}</span>
      </label>
      <label className="flex items-center gap-2" title="Resonance (same as the DJ FILTER punch-in's CTRL RES).">
        <span>RES</span>
        <NudgeValue label="DJ filter resonance" value={res} min={0} max={255} digits={2} defaultValue={defaultRes}
          onChange={(value) => previewControl(1, value / 255)}
          onEditEnd={(value) => commitControl(1, value / 255)}
          onReset={() => { previewControl(1, defaultRes / 255); commitControl(1, DEFAULT_MACRO_FX_CONTROLS.filterDrive[0]); }} />
        <span className="text-zinc-500">{percentUnit(res, 255)}</span>
      </label>
      <label className="flex items-center gap-2" title="00 LP/HP, 01 LP/band-stop, 02 band-stop/HP (same as CTRL TYPE).">
        <span>TYPE</span>
        <NudgeValue label="DJ filter type" value={type} min={0} max={2} digits={2} defaultValue={0}
          onChange={(value) => previewControl(3, value / 2)}
          onEditEnd={(value) => commitControl(3, value / 2)}
          onReset={() => { previewControl(3, 0); commitControl(3, 0); }} />
        <span className="text-zinc-500">{DJ_FILTER_TYPE_LABELS[type]}</span>
      </label>
    </section>
  );
}
