/**
 * The pad sound pages (VOL / ENV / FLT / MOD), shared by SAMPLER and the panel's SOUND bay (step 4e,
 * owner 2026-12-23). Every page edits all `targets` at once (MULTI); the values shown are `padId`'s.
 */
import { useEffect, useState } from 'react';
import { DEFAULT_AHDSR_PARAMS, normalizeAHDSR, type AHDSRParams } from '../audio/ahdsr';
import { audioEngine } from '../audio/audioEngine';
import { Knob } from '../components/Knob';
import { percentUnit } from '../components/units';
import { projectController } from '../project/projectController';
import { FINE_TUNE_LIMIT_CENTS, HIGHPASS_RANGE_HZ, LOWPASS_RANGE_HZ, instrumentLabel } from '../project/instruments';
import { ModKnobs } from './ModKnobs';
import { ModSlotsDrawer } from './ModSlotsDrawer';
import { PadTrackPick } from './PadTrackPick';

export type SoundPage = 'VOL' | 'ENV' | 'FLT' | 'MOD';
export const SOUND_PAGES: readonly SoundPage[] = ['VOL', 'ENV', 'FLT', 'MOD'];
export const SOUND_PAGE_NAMES: Readonly<Record<SoundPage, string>> = { VOL: 'VOLUME', ENV: 'ENVELOPE', FLT: 'FILTER', MOD: 'MODULATION' };

/** DECAY switched on from a short decay starts at half a second, so the sample doesn't vanish at once. */
const DECAY_SWITCH_ON_SECONDS = 0.5;

const msText = (seconds: number): string => `${Math.round(seconds * 1000)}ms`;
const hzText = (hz: number): string => (hz >= 1000 ? `${(hz / 1000).toFixed(1)}kHz` : `${Math.round(hz)}Hz`);
const numberText = (text: string): number | null => {
  const value = Number.parseFloat(text.replace(',', '.'));
  return Number.isFinite(value) ? value : null;
};
const percentText = (text: string): number | null => {
  const value = numberText(text);
  return value === null ? null : value / 100;
};
const msFromText = (text: string): number | null => {
  const value = numberText(text);
  return value === null ? null : value / 1000;
};

/** Pan display: L50 / C / R50, like the SP-404 PAN control. */
function formatPan(pan: number): string {
  const amount = Math.round(Math.abs(pan) * 50);
  if (amount === 0) return 'C';
  return `${pan < 0 ? 'L' : 'R'}${amount}`;
}

export function SoundPages({ page, padId, targets, look = 'ring', pitch, onPitch }: {
  page: SoundPage;
  padId: string;
  targets: readonly string[];
  /** 'cap': the panel's knobs; 'ring': SAMPLER's. */
  look?: 'ring' | 'cap';
  /** The pad's pitch in semitones (its sample setting, so the pad bank saves it); left out = no knob. */
  pitch?: number;
  onPitch?: (semitones: number) => void;
}) {
  const [, setRevision] = useState(0);
  useEffect(() => projectController.subscribe(() => setRevision((revision) => revision + 1)), []);

  const project = projectController.getState();
  const track = project.sampler.pads[padId]?.targetTrack ?? 0;
  const instrumentId = project.sampler.padInstruments[padId] ?? 0;
  const instrument = project.sampler.instruments[instrumentId];
  const trackVolume = project.settings.trackVolumes?.[track] ?? 1;
  const activeAhdsr: AHDSRParams = normalizeAHDSR(instrument?.adsr ?? projectController.getPadAdsr(padId));
  // Simple envelope (Stage 6 step 4): DECAY is on when the sound fades (sustain below full).
  const decayOn = activeAhdsr.sustainLevel < 1;
  // The envelope lives on the instrument; every note reads it from there (Stage 4.1c).
  const updateAhdsr = (patch: Partial<AHDSRParams>) => targets.forEach((id) => projectController.setPadAdsr(id, patch));
  // Instrument filter (Stage 4.2): each instrument keeps its own cutoffs.
  const lpfCutoff = instrument?.lowpassHz ?? LOWPASS_RANGE_HZ.max;
  const hpfCutoff = instrument?.highpassHz ?? HIGHPASS_RANGE_HZ.min;
  const setLpfCutoff = (hz: number) => targets.forEach((id) => { projectController.setPadLowpass(id, hz); audioEngine.setPadLowpass(id, hz); });
  const setHpfCutoff = (hz: number) => targets.forEach((id) => { projectController.setPadHighpass(id, hz); audioEngine.setPadHighpass(id, hz); });
  const keyClass = (lit: boolean) => (look === 'cap' ? `btn icy ${lit ? 'active' : ''}` : `sound-page-key compact-block-button ${lit ? 'is-lit' : ''}`);

  return (
    <>
      {page === 'VOL' && (
        <div className="sound-knobs">
          {look === 'cap' && <PadTrackPick padId={padId} />}
          <Knob look={look} label="PAD" ariaLabel="Selected pad volume" value={instrument?.volume ?? 1} min={0} max={1} step={0.01} neutral={1}
            format={(v) => `${Math.round(v * 100)}%`} toText={(v) => String(Math.round(v * 100))} fromText={percentText}
            onChange={(value) => { targets.forEach((id) => audioEngine.setPadVolume(id, value)); }}
            onEnd={(value) => { targets.forEach((id) => { projectController.setPadVolume(id, value); audioEngine.setPadVolume(id, value); }); }} />
          <Knob look={look} label={`TRK ${track + 1}`} ariaLabel="Selected track volume" value={trackVolume} min={0} max={1} step={0.01} neutral={1}
            format={(v) => `${Math.round(v * 100)}%`} toText={(v) => String(Math.round(v * 100))} fromText={percentText}
            onChange={(value) => audioEngine.setTrackVolume(track, value)}
            onEnd={(value) => { projectController.setTrackVolume(track, value); audioEngine.setTrackVolume(track, value); }} />
          {onPitch && (
            <Knob look={look} label="PITCH" ariaLabel="Selected pad pitch in semitones" value={pitch ?? 0} min={-24} max={24} step={1} neutral={0}
              format={(v) => `${v > 0 ? '+' : ''}${v} st`} toText={(v) => String(v)} fromText={numberText}
              onChange={() => undefined} onEnd={(value) => onPitch(Math.round(value))} />
          )}
          <Knob look={look} label="FINE" ariaLabel="Selected instrument fine tune in cents" value={instrument?.fineTune ?? 0}
            min={-FINE_TUNE_LIMIT_CENTS} max={FINE_TUNE_LIMIT_CENTS} step={1} neutral={0}
            format={(v) => `${v > 0 ? '+' : ''}${v}c`} toText={(v) => String(v)} fromText={numberText}
            onChange={(value) => targets.forEach((id) => projectController.setPadFineTune(id, value))} />
          <Knob look={look} label="PAN" ariaLabel="Selected instrument pan" value={instrument?.pan ?? 0} min={-1} max={1} step={0.02} neutral={0}
            format={formatPan}
            onChange={(value) => targets.forEach((id) => audioEngine.setPadPan(id, value))}
            onEnd={(value) => targets.forEach((id) => { projectController.setPadPan(id, value); audioEngine.setPadPan(id, value); })} />
          {/* T3: DEL send plays live while turning; the project saves once when the turn ends. */}
          <Knob look={look} label="DEL SEND" ariaLabel="Selected pad delay send" value={instrument?.delaySend ?? 0} min={0} max={255} step={1} neutral={0}
            format={(v) => percentUnit(v, 255)}
            onChange={(value) => targets.forEach((id) => audioEngine.setPadDelaySend(id, value))}
            onEnd={(value) => targets.forEach((id) => { audioEngine.setPadDelaySend(id, value); projectController.setPadDelaySend(id, value); })} />
        </div>
      )}
      {page === 'ENV' && (
        // Simple sample envelope (Stage 6 step 4, owner 2026-12-14): ATTACK, DECAY and RELEASE only,
        // SP-404 style. DECAY off: the sample plays at full level until OFF, let-go or its end.
        // DECAY on: it fades to silence over the DECAY time (sustain 0). HOLD stays 0 and is hidden.
        <div className="sound-knobs" aria-label="Pad AHDSR envelope controls">
          <Knob look={look} label="ATTACK" ariaLabel="Envelope attack time" value={activeAhdsr.attackTime} min={0} max={2} step={0.005}
            neutral={DEFAULT_AHDSR_PARAMS.attackTime} format={msText} toText={(v) => String(Math.round(v * 1000))} fromText={msFromText}
            onChange={(value) => updateAhdsr({ attackTime: value })} />
          <div className="sound-decay flex flex-col items-center gap-1">
            <button type="button" aria-pressed={decayOn} aria-label="Envelope decay on or off"
              className={keyClass(decayOn)}
              onClick={() => updateAhdsr(decayOn
                ? { sustainLevel: 1 }
                : { sustainLevel: 0, decayTime: Math.max(activeAhdsr.decayTime, DECAY_SWITCH_ON_SECONDS) })}>
              DECAY {decayOn ? 'ON' : 'OFF'}
            </button>
            <Knob look={look} label={decayOn ? 'DECAY' : 'FULL'} ariaLabel="Envelope decay time" value={activeAhdsr.decayTime} min={0.005} max={3} step={0.005}
              neutral={DECAY_SWITCH_ON_SECONDS} disabled={!decayOn} format={msText} toText={(v) => String(Math.round(v * 1000))} fromText={msFromText}
              onChange={(value) => updateAhdsr({ decayTime: value })} />
          </div>
          <Knob look={look} label="RELEASE" ariaLabel="Envelope release time" value={activeAhdsr.releaseTime} min={0.005} max={3} step={0.005}
            neutral={DEFAULT_AHDSR_PARAMS.releaseTime} format={msText} toText={(v) => String(Math.round(v * 1000))} fromText={msFromText}
            onChange={(value) => updateAhdsr({ releaseTime: value })} />
          <div className="flex flex-col items-center justify-center gap-1">
            {activeAhdsr.holdTime > 0 && (
              <span className="text-amber-300 text-[9px]" aria-label="Saved hold">saved HOLD {Math.round(activeAhdsr.holdTime * 1000)}ms</span>
            )}
            <button type="button" aria-label="Reset AHDSR envelope to default" className={keyClass(false)}
              onClick={() => targets.forEach((id) => projectController.resetPadAdsr(id, 'manual-reset'))}>RESET</button>
          </div>
        </div>
      )}
      {page === 'FLT' && (
        <div className="sound-knobs" aria-label={`Filter ${instrumentLabel(instrumentId)}`}>
          <Knob look={look} label="LPF" ariaLabel="Sample low-pass filter cutoff" value={lpfCutoff} min={LOWPASS_RANGE_HZ.min} max={LOWPASS_RANGE_HZ.max} step={10}
            scale="log" neutral={LOWPASS_RANGE_HZ.max} format={hzText} toText={(v) => String(Math.round(v))} fromText={numberText}
            onChange={setLpfCutoff} />
          <Knob look={look} label="HPF" ariaLabel="Sample high-pass filter cutoff" value={hpfCutoff} min={HIGHPASS_RANGE_HZ.min} max={HIGHPASS_RANGE_HZ.max} step={5}
            scale="log" neutral={HIGHPASS_RANGE_HZ.min} format={hzText} toText={(v) => String(Math.round(v))} fromText={numberText}
            onChange={setHpfCutoff} />
          <Knob look={look} label="RES" ariaLabel="Instrument filter resonance" value={instrument?.resonance ?? 0} min={0} max={1} step={0.01} neutral={0}
            format={(v) => `${Math.round(v * 100)}%`} toText={(v) => String(Math.round(v * 100))} fromText={percentText}
            onChange={(value) => targets.forEach((id) => audioEngine.setPadResonance(id, value))}
            onEnd={(value) => targets.forEach((id) => { projectController.setPadResonance(id, value); audioEngine.setPadResonance(id, value); })} />
        </div>
      )}
      {page === 'MOD' && instrument && (look === 'cap' ? <ModKnobs targets={targets} instrument={instrument} /> : (
        <ModSlotsDrawer
          padId={padId}
          instrument={instrument}
          instrumentName={instrumentLabel(instrumentId)}
        />
      ))}
    </>
  );
}
