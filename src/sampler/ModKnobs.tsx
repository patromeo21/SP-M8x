/**
 * The four MOD slots on the panel's knobs (step 4e): pick a slot, tap TYPE / DEST / SHAPE / TRIG for the
 * next choice, turn the rest. Same slots and ranges as SAMPLER's MOD drawer (ModSlotsDrawer), which
 * also holds the table's TIC.
 */
import { useState } from 'react';
import { Knob } from '../components/Knob';
import { stepsUnit } from '../components/units';
import { LFO_SHAPES, LFO_TRIGGERS, MOD_DESTINATIONS, type LfoShape, type LfoTrigger, type ModDestination } from '../audio/modulation';
import { MAX_MOD_TICKS, MIN_LFO_PERIOD_TICKS, createModSlot, type Instrument, type ModSlot, type ModSlotType } from '../project/instruments';
import { projectController } from '../project/projectController';

const TYPES: readonly ModSlotType[] = ['off', 'ahd', 'lfo'];
const TYPE_NAMES: Record<ModSlotType, string> = { off: 'OFF', ahd: 'AHD', lfo: 'LFO' };
const DESTINATIONS: Record<ModDestination, string> = { volume: 'VOL', pitch: 'PITCH', lowpass: 'LPF', highpass: 'HPF', pan: 'PAN' };
const SHAPES: Record<LfoShape, string> = { tri: 'TRI', sin: 'SIN', 'ramp-up': 'RAMP+', 'ramp-down': 'RAMP−', 'square-up': 'SQU+', 'square-down': 'SQU−', random: 'RAND' };
const TRIGGERS: Record<LfoTrigger, string> = { free: 'FREE', retrig: 'RETRIG', hold: 'HOLD', once: 'ONCE' };
const DEFAULT_SLOT = createModSlot();
const next = <T,>(list: readonly T[], value: T): T => list[(list.indexOf(value) + 1) % list.length];

export function ModKnobs({ targets, instrument }: { targets: readonly string[]; instrument: Instrument }) {
  const [index, setIndex] = useState(0);
  const slot = instrument.modSlots[index];
  if (!slot) return null;
  const update = (patch: Partial<ModSlot>) => targets.forEach((id) => projectController.setPadModSlot(id, index, patch));
  const off = slot.type === 'off';
  const pick = (label: string, value: string, onPick: () => void, disabled = false) => (
    <button type="button" className="btn mod-pick" disabled={disabled} aria-label={`Mod ${index + 1} ${label.toLowerCase()}: ${value}, tap for the next`} onClick={onPick}>
      <small>{label}</small>{value}
    </button>
  );
  const ticks = (key: 'attackTicks' | 'holdTicks' | 'decayTicks' | 'releaseTicks', label: string) => (
    <Knob key={`${index}${key}`} look="cap" label={label} ariaLabel={`Mod ${index + 1} ${label.toLowerCase()} ticks`} value={slot[key]} min={0} max={MAX_MOD_TICKS} step={1}
      neutral={DEFAULT_SLOT[key]} disabled={off} format={(v) => stepsUnit(v)} onChange={(value) => update({ [key]: value })} />
  );
  return (
    <div className="mod-knobs">
      <div className="mod-slots" role="group" aria-label="Mod slot">
        {instrument.modSlots.map((item, at) => (
          <button key={at} type="button" className={`btn icy ${at === index ? 'active' : ''}`} aria-pressed={at === index}
            aria-label={`Mod ${at + 1}, ${TYPE_NAMES[item.type]}`} onClick={() => setIndex(at)}>{at + 1}{item.type === 'off' ? '' : ' ●'}</button>
        ))}
      </div>
      <div className="mod-picks">
        {pick('TYPE', TYPE_NAMES[slot.type], () => update({ type: next(TYPES, slot.type) }))}
        {pick('DEST', DESTINATIONS[slot.destination], () => update({ destination: next(MOD_DESTINATIONS, slot.destination) }), off)}
        {slot.type === 'lfo' && pick('SHAPE', SHAPES[slot.lfoShape], () => update({ lfoShape: next(LFO_SHAPES, slot.lfoShape) }))}
        {slot.type === 'lfo' && pick('TRIG', TRIGGERS[slot.lfoTrigger], () => update({ lfoTrigger: next(LFO_TRIGGERS, slot.lfoTrigger) }))}
      </div>
      <div className="sound-knobs">
        <Knob key={`${index}amount`} look="cap" label="AMT" ariaLabel={`Mod ${index + 1} amount`} value={slot.amount} min={-100} max={100} step={1} neutral={0} disabled={off}
          format={(v) => `${v > 0 ? '+' : ''}${v}%`} onChange={(value) => update({ amount: value })} />
        {slot.type === 'lfo' ? (
          <Knob key={`${index}rate`} look="cap" label="RATE" ariaLabel={`Mod ${index + 1} LFO cycle length in ticks`} value={slot.lfoPeriodTicks} min={MIN_LFO_PERIOD_TICKS} max={MAX_MOD_TICKS}
            step={1} neutral={DEFAULT_SLOT.lfoPeriodTicks} format={(v) => stepsUnit(v)} onChange={(value) => update({ lfoPeriodTicks: value })} />
        ) : (
          <>
            {ticks('attackTicks', 'ATK')}
            {ticks('holdTicks', 'HOLD')}
            {ticks('decayTicks', 'DEC')}
            <Knob key={`${index}sustain`} look="cap" label="SU" ariaLabel={`Mod ${index + 1} sustain percent`} value={slot.sustain} min={0} max={100} step={1} neutral={DEFAULT_SLOT.sustain}
              disabled={off} format={(v) => `${v}%`} onChange={(value) => update({ sustain: value })} />
            {ticks('releaseTicks', 'RE')}
          </>
        )}
      </div>
    </div>
  );
}
