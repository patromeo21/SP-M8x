/**
 * The SOUND bay's values as slide cells (owner 2026-12-25, in place of the panel's knobs): up / down for big
 * steps, sideways for one at a time, double-tap for the default, tap to type or pick. SOUND holds volume,
 * envelope and filter together; MOD holds the four slots. Every cell edits all `targets` (MULTI); the values
 * shown are `padId`'s.
 */
import { useEffect, useState } from 'react';
import { DEFAULT_AHDSR_PARAMS, normalizeAHDSR, type AHDSRParams } from '../audio/ahdsr';
import { audioEngine } from '../audio/audioEngine';
import { LFO_SHAPES, LFO_TRIGGERS, MOD_DESTINATIONS, type LfoShape, type LfoTrigger, type ModDestination } from '../audio/modulation';
import { Knob } from '../components/Knob';
import { ListCell, type ListChoice } from '../components/ListCell';
import { percentUnit, stepsUnit } from '../components/units';
import { FINE_TUNE_LIMIT_CENTS, HIGHPASS_RANGE_HZ, LOWPASS_RANGE_HZ, MAX_MOD_TICKS, MIN_LFO_PERIOD_TICKS, createModSlot, type ModSlot, type ModSlotType } from '../project/instruments';
import { projectController } from '../project/projectController';
import { formatPan, hzText, msFromText, msText, numberText, percentText } from './SoundPages';

/** Redraws the cells when the project changes. */
function useProject() {
  const [, setRevision] = useState(0);
  useEffect(() => projectController.subscribe(() => setRevision((revision) => revision + 1)), []);
  return projectController.getState();
}

const TRACKS: readonly ListChoice[] = [{ value: 'auto', code: 'AUT', name: 'AUTO: the track in view' }, ...Array.from({ length: 8 }, (_, track) => ({ value: String(track), code: `T${track + 1}`, name: `Track ${track + 1}` }))];
const plus = (value: number) => (value > 0 ? '+' : '');
const whole = (value: number) => String(Math.round(value));
const wholePercent = (value: number) => String(Math.round(value * 100));
const percent = (value: number) => `${Math.round(value * 100)}%`;
const msWhole = (value: number) => String(Math.round(value * 1000));

export function SoundCells({ padId, targets, pitch, onPitch }: {
  padId: string;
  targets: readonly string[];
  /** The pad's pitch in semitones: its sample setting, so the pad bank saves it. */
  pitch: number;
  onPitch: (semitones: number) => void;
}) {
  const project = useProject();
  const track = project.sampler.pads[padId]?.targetTrack ?? 0;
  const instrument = project.sampler.instruments[project.sampler.padInstruments[padId] ?? 0];
  const envelope = normalizeAHDSR(instrument?.adsr ?? projectController.getPadAdsr(padId));
  const own = projectController.assignedPadTrack(padId);
  // DECAY is on when the sound fades (sustain below full); at the bottom of its slide it is OFF.
  const decayOn = envelope.sustainLevel < 1;
  const each = (edit: (id: string) => void) => targets.forEach(edit);
  const setEnvelope = (patch: Partial<AHDSRParams>) => each((id) => projectController.setPadAdsr(id, patch));
  return (
    <div className="cell-rows">
      <div className="cell-row">
        <ListCell label="TRACK" ariaLabel={`Track of pad ${padId}`} value={own === null ? 'auto' : String(own)} choices={TRACKS}
          sub={own === null ? `PLAYS T${projectController.recordTrackForPad(padId) + 1}` : undefined}
          onPick={(next) => {
            if (next === 'auto') { projectController.setPadTrackAuto(padId); return; }
            projectController.setPadTargetTrack(padId, Number(next));
            projectController.setSelectedTrackIndex(Number(next));
          }} />
        <Knob look="cell" label="PAD" ariaLabel="Selected pad volume" value={instrument?.volume ?? 1} min={0} max={1} step={0.01} neutral={1}
          format={percent} toText={wholePercent} fromText={percentText}
          onChange={(value) => each((id) => audioEngine.setPadVolume(id, value))}
          onEnd={(value) => each((id) => { projectController.setPadVolume(id, value); audioEngine.setPadVolume(id, value); })} />
        <Knob look="cell" label={`TRK ${track + 1}`} ariaLabel="Selected track volume" value={project.settings.trackVolumes?.[track] ?? 1} min={0} max={1} step={0.01} neutral={1}
          format={percent} toText={wholePercent} fromText={percentText}
          onChange={(value) => audioEngine.setTrackVolume(track, value)}
          onEnd={(value) => { projectController.setTrackVolume(track, value); audioEngine.setTrackVolume(track, value); }} />
        <Knob look="cell" label="PITCH" ariaLabel="Selected pad pitch in semitones" value={pitch} min={-24} max={24} step={1} neutral={0}
          format={(value) => `${plus(value)}${value} st`} toText={whole} fromText={numberText}
          onChange={() => undefined} onEnd={(value) => onPitch(Math.round(value))} />
        <Knob look="cell" label="FINE" ariaLabel="Selected instrument fine tune in cents" value={instrument?.fineTune ?? 0}
          min={-FINE_TUNE_LIMIT_CENTS} max={FINE_TUNE_LIMIT_CENTS} step={1} neutral={0}
          format={(value) => `${plus(value)}${value}c`} toText={whole} fromText={numberText}
          onChange={(value) => each((id) => projectController.setPadFineTune(id, value))} />
        <Knob look="cell" label="PAN" ariaLabel="Selected instrument pan" value={instrument?.pan ?? 0} min={-1} max={1} step={0.02} neutral={0}
          format={formatPan}
          onChange={(value) => each((id) => audioEngine.setPadPan(id, value))}
          onEnd={(value) => each((id) => { projectController.setPadPan(id, value); audioEngine.setPadPan(id, value); })} />
        <Knob look="cell" label="SEND" ariaLabel="Selected pad delay send" value={instrument?.delaySend ?? 0} min={0} max={255} step={1} neutral={0}
          format={(value) => percentUnit(value, 255)}
          onChange={(value) => each((id) => audioEngine.setPadDelaySend(id, value))}
          onEnd={(value) => each((id) => { audioEngine.setPadDelaySend(id, value); projectController.setPadDelaySend(id, value); })} />
      </div>
      <div className="cell-row">
        <Knob look="cell" label="ATTACK" ariaLabel="Envelope attack time" value={envelope.attackTime} min={0} max={2} step={0.005}
          neutral={DEFAULT_AHDSR_PARAMS.attackTime} format={msText} toText={msWhole} fromText={msFromText}
          onChange={(value) => setEnvelope({ attackTime: value })} />
        <Knob look="cell" label="DECAY" ariaLabel="Envelope decay time, off at the bottom" value={decayOn ? envelope.decayTime : 0} min={0} max={3} step={0.005}
          neutral={0} code={(value) => (value > 0 ? null : 'OFF')} format={(value) => (value > 0 ? msText(value) : 'FULL')} toText={msWhole} fromText={msFromText}
          onChange={(value) => setEnvelope(value > 0 ? { decayTime: value, ...(decayOn ? {} : { sustainLevel: 0 }) } : { sustainLevel: 1 })} />
        <Knob look="cell" label="RELEASE" ariaLabel="Envelope release time" value={envelope.releaseTime} min={0.005} max={3} step={0.005}
          neutral={DEFAULT_AHDSR_PARAMS.releaseTime} format={msText} toText={msWhole} fromText={msFromText}
          onChange={(value) => setEnvelope({ releaseTime: value })} />
        <Knob look="cell" label="LPF" ariaLabel="Sample low-pass filter cutoff" value={instrument?.lowpassHz ?? LOWPASS_RANGE_HZ.max} min={LOWPASS_RANGE_HZ.min} max={LOWPASS_RANGE_HZ.max} step={10}
          scale="log" neutral={LOWPASS_RANGE_HZ.max} format={hzText} toText={whole} fromText={numberText}
          onChange={(hz) => each((id) => { projectController.setPadLowpass(id, hz); audioEngine.setPadLowpass(id, hz); })} />
        <Knob look="cell" label="HPF" ariaLabel="Sample high-pass filter cutoff" value={instrument?.highpassHz ?? HIGHPASS_RANGE_HZ.min} min={HIGHPASS_RANGE_HZ.min} max={HIGHPASS_RANGE_HZ.max} step={5}
          scale="log" neutral={HIGHPASS_RANGE_HZ.min} format={hzText} toText={whole} fromText={numberText}
          onChange={(hz) => each((id) => { projectController.setPadHighpass(id, hz); audioEngine.setPadHighpass(id, hz); })} />
        <Knob look="cell" label="RES" ariaLabel="Instrument filter resonance" value={instrument?.resonance ?? 0} min={0} max={1} step={0.01} neutral={0}
          format={percent} toText={wholePercent} fromText={percentText}
          onChange={(value) => each((id) => audioEngine.setPadResonance(id, value))}
          onEnd={(value) => each((id) => { projectController.setPadResonance(id, value); audioEngine.setPadResonance(id, value); })} />
      </div>
    </div>
  );
}

const TYPE_NAMES: Record<ModSlotType, string> = { off: 'OFF', ahd: 'AHD', lfo: 'LFO' };
const TYPES: readonly ListChoice[] = [{ value: 'off', code: 'OFF' }, { value: 'ahd', code: 'AHD', name: 'Envelope' }, { value: 'lfo', code: 'LFO', name: 'Repeating wave' }];
const DESTINATION_NAMES: Record<ModDestination, string> = { volume: 'VOL', pitch: 'PITCH', lowpass: 'LPF', highpass: 'HPF', pan: 'PAN' };
const SHAPE_NAMES: Record<LfoShape, string> = { tri: 'TRI', sin: 'SIN', 'ramp-up': 'RMP+', 'ramp-down': 'RMP-', 'square-up': 'SQU+', 'square-down': 'SQU-', random: 'RAND' };
const TRIGGER_NAMES: Record<LfoTrigger, string> = { free: 'FREE', retrig: 'RTRG', hold: 'HOLD', once: 'ONCE' };
const DEFAULT_SLOT = createModSlot();
/** The pick that carries this text, as its own type. */
const from = <T extends string>(list: readonly T[], text: string): T | undefined => list.find((item) => item === text);
const listOf = <T extends string>(list: readonly T[], names: Record<T, string>): ListChoice[] => list.map((value) => ({ value, code: names[value] }));

export function ModCells({ padId, targets }: { padId: string; targets: readonly string[] }) {
  const project = useProject();
  const instrument = project.sampler.instruments[project.sampler.padInstruments[padId] ?? 0];
  const [index, setIndex] = useState(0);
  const slot = instrument?.modSlots[index];
  if (!instrument || !slot) return null;
  const update = (patch: Partial<ModSlot>) => targets.forEach((id) => projectController.setPadModSlot(id, index, patch));
  const pick = <T extends string>(list: readonly T[], text: string, patch: (value: T) => Partial<ModSlot>) => {
    const value = from(list, text);
    if (value !== undefined) update(patch(value));
  };
  const off = slot.type === 'off';
  const used = instrument.modSlots.flatMap((item, at) => (item.type === 'off' ? [] : [at + 1]));
  const slots = instrument.modSlots.map((item, at) => ({ value: String(at), code: String(at + 1), name: `Mod ${at + 1}: ${TYPE_NAMES[item.type]}` }));
  const ticks = (key: 'attackTicks' | 'holdTicks' | 'decayTicks' | 'releaseTicks', label: string) => (
    <Knob key={`${index}${key}`} look="cell" label={label} ariaLabel={`Mod ${index + 1} ${label.toLowerCase()} ticks`} value={slot[key]} min={0} max={MAX_MOD_TICKS} step={1}
      neutral={DEFAULT_SLOT[key]} disabled={off} format={stepsUnit} onChange={(value) => update({ [key]: value })} />
  );
  return (
    <div className="cell-rows">
      <div className="cell-row">
        <ListCell label="SLOT" ariaLabel="Mod slot" value={String(index)} choices={slots} sub={used.length > 0 ? `ON ${used.join(' ')}` : 'ALL OFF'} onPick={(next) => setIndex(Number(next))} />
        <ListCell label="TYPE" ariaLabel={`Mod ${index + 1} type`} value={slot.type} choices={TYPES} onPick={(next) => pick(['off', 'ahd', 'lfo'] as const, next, (type) => ({ type }))} />
        <ListCell label="DEST" ariaLabel={`Mod ${index + 1} destination`} value={slot.destination} choices={listOf(MOD_DESTINATIONS, DESTINATION_NAMES)} disabled={off}
          onPick={(next) => pick(MOD_DESTINATIONS, next, (destination) => ({ destination }))} />
        <Knob key={`${index}amount`} look="cell" label="AMOUNT" ariaLabel={`Mod ${index + 1} amount`} value={slot.amount} min={-100} max={100} step={1} neutral={0} disabled={off}
          format={(value) => `${plus(value)}${value}%`} onChange={(value) => update({ amount: value })} />
      </div>
      <div className="cell-row">
        {slot.type === 'lfo' ? (
          <>
            <Knob key={`${index}rate`} look="cell" label="RATE" ariaLabel={`Mod ${index + 1} LFO cycle length in ticks`} value={slot.lfoPeriodTicks} min={MIN_LFO_PERIOD_TICKS} max={MAX_MOD_TICKS}
              step={1} neutral={DEFAULT_SLOT.lfoPeriodTicks} format={stepsUnit} onChange={(value) => update({ lfoPeriodTicks: value })} />
            <ListCell label="SHAPE" ariaLabel={`Mod ${index + 1} LFO shape`} value={slot.lfoShape} choices={listOf(LFO_SHAPES, SHAPE_NAMES)} onPick={(next) => pick(LFO_SHAPES, next, (lfoShape) => ({ lfoShape }))} />
            <ListCell label="TRIG" ariaLabel={`Mod ${index + 1} LFO trigger`} value={slot.lfoTrigger} choices={listOf(LFO_TRIGGERS, TRIGGER_NAMES)} onPick={(next) => pick(LFO_TRIGGERS, next, (lfoTrigger) => ({ lfoTrigger }))} />
          </>
        ) : (
          <>
            {ticks('attackTicks', 'ATK')}
            {ticks('holdTicks', 'HOLD')}
            {ticks('decayTicks', 'DEC')}
            <Knob key={`${index}sustain`} look="cell" label="SUS" ariaLabel={`Mod ${index + 1} sustain percent`} value={slot.sustain} min={0} max={100} step={1} neutral={DEFAULT_SLOT.sustain}
              disabled={off} format={(value) => `${value}%`} onChange={(value) => update({ sustain: value })} />
            {ticks('releaseTicks', 'REL')}
          </>
        )}
      </div>
    </div>
  );
}
