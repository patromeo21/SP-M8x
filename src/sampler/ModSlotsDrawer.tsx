/**
 * MOD drawer (Stage 4.3): the selected instrument's four modulation slots.
 * Each slot is OFF, an AHD envelope or an LFO sent to one destination, with
 * tempo-synced times in M8 ticks (6 per 16th step) like the M8. Envelopes have SU and RE
 * (Stage 4.4e-5): they hold at SU while the note is held and fall over RE on let-go or OFF.
 */

import { ticMode } from '../tracker/tableModulation';
import { NeutralRange } from '../components/NeutralRange';
import React from 'react';
import { stepsUnit } from '../components/units';
import { NudgeValue } from '../components/NudgeValue';
import { projectController } from '../project/projectController';
import { feelBpm } from '../tracker/halfTime';
import {
  DEFAULT_TABLE_LENGTH,
  MAX_MOD_TICKS,
  MAX_TABLE_ROWS,
  MIN_LFO_PERIOD_TICKS,
  DEFAULT_TABLE_TIC,
  TABLE_TIC_RANGE,
  createModSlot,
  instrumentTableLength,
  type Instrument,
  type ModSlot,
  TICKS_PER_STEP,
} from '../project/instruments';
import { LFO_SHAPES, LFO_TRIGGERS, MOD_DESTINATIONS, type LfoShape, type LfoTrigger, type ModDestination } from '../audio/modulation';

const DESTINATION_LABELS: Record<ModDestination, string> = {
  volume: 'VOL',
  pitch: 'PITCH',
  lowpass: 'LPF',
  highpass: 'HPF',
  pan: 'PAN',
};

const SHAPE_LABELS: Record<LfoShape, string> = {
  tri: 'TRI',
  sin: 'SIN',
  'ramp-up': 'RAMP UP',
  'ramp-down': 'RAMP DN',
  'square-up': 'SQU UP',
  'square-down': 'SQU DN',
  random: 'RANDOM',
};

const TRIGGER_LABELS: Record<LfoTrigger, string> = {
  free: 'FREE',
  retrig: 'RETRIG',
  hold: 'HOLD',
  once: 'ONCE',
};

interface ModSlotsDrawerProps {
  padId: string;
  instrument: Instrument;
  instrumentName: string;
}

const DEFAULT_SLOT = createModSlot();

export const ModSlotsDrawer: React.FC<ModSlotsDrawerProps> = ({ padId, instrument, instrumentName }) => {
  const update = (index: number, patch: Partial<ModSlot>) => {
    projectController.setPadModSlot(padId, index, patch);
  };
  const tickSlider = (index: number, slot: ModSlot, key: 'attackTicks' | 'holdTicks' | 'decayTicks' | 'releaseTicks', label: string) => (
    <label className="flex flex-col gap-1">
      <span className="flex items-center justify-between gap-1">{label} {stepsUnit(slot[key])}
        <NudgeValue label={`Mod ${index + 1} ${label.toLowerCase()}`} value={slot[key]} min={0} max={MAX_MOD_TICKS}
          defaultValue={DEFAULT_SLOT[key]} disabled={slot.type === 'off'} onChange={(value) => update(index, { [key]: value })} /></span>
      <NeutralRange
        aria-label={`Mod ${index + 1} ${label.toLowerCase()} ticks`}
        onNeutral={() => update(index, { [key]: DEFAULT_SLOT[key] })}
        min="0"
        max={MAX_MOD_TICKS}
        step="1"
        value={slot[key]}
        disabled={slot.type === 'off'}
        onChange={(event) => update(index, { [key]: Number(event.target.value) })}
      />
    </label>
  );

  const table = instrument.table;
  const tableLength = table ? instrumentTableLength(table) : DEFAULT_TABLE_LENGTH;
  const bpm = feelBpm(projectController.getState().settings);
  const rowMilliseconds = Math.round((60 / bpm / 4 / TICKS_PER_STEP) * instrument.tableTic * 1000);
  const tableSettings = (
    <div className="grid grid-cols-5 gap-2 items-end" aria-label={`Table settings for ${instrumentName}`}>
      <label className="flex flex-col gap-1">
        <span className="flex items-center justify-between gap-1">TIC {ticMode(instrument.tableTic) || `${stepsUnit(instrument.tableTic)}/row · ${rowMilliseconds}ms`}
          <NudgeValue label="Table tick rate" value={instrument.tableTic} min={TABLE_TIC_RANGE.min} max={TABLE_TIC_RANGE.max}
            defaultValue={DEFAULT_TABLE_TIC} onChange={(value) => projectController.setPadTableTic(padId, value)} /></span>
        <NeutralRange
          aria-label="Table tick rate"
          onNeutral={() => projectController.setPadTableTic(padId, DEFAULT_TABLE_TIC)}
          min={TABLE_TIC_RANGE.min}
          max={TABLE_TIC_RANGE.max}
          step="1"
          value={instrument.tableTic}
          onChange={(event) => projectController.setPadTableTic(padId, Number(event.target.value))}
        />
      </label>
      <div className="flex flex-col gap-1" aria-label="Table length">
        <span>ROWS {tableLength}</span>
        <span className="text-zinc-400">shorten with HOP</span>
      </div>
    </div>
  );

  return (
    <div
      className="mod-drawer flex flex-col gap-2 p-2 rounded border border-zinc-800 bg-zinc-950/90 text-[10px]"
      aria-label={`Modulation slots for ${instrumentName}`}
    >
      <span className="text-zinc-500">MOD {instrumentName} · times in ticks ({TICKS_PER_STEP} per step)</span>
      {instrument.modSlots.map((slot, index) => (
        <div key={index} className="grid grid-cols-8 gap-2 items-end">
          <label className="flex flex-col gap-1">
            <span>MOD{index + 1}</span>
            <select
              aria-label={`Mod ${index + 1} type`}
              value={slot.type}
              onChange={(event) => update(index, { type: event.target.value as ModSlot['type'] })}
            >
              <option value="off">OFF</option>
              <option value="ahd">AHD ENV</option>
              <option value="lfo">LFO</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span>DEST</span>
            <select
              aria-label={`Mod ${index + 1} destination`}
              value={slot.destination}
              disabled={slot.type === 'off'}
              onChange={(event) => update(index, { destination: event.target.value as ModDestination })}
            >
              {MOD_DESTINATIONS.map((destination) => (
                <option key={destination} value={destination}>{DESTINATION_LABELS[destination]}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="flex items-center justify-between gap-1">AMT {slot.amount > 0 ? '+' : ''}{slot.amount}%
              <NudgeValue label={`Mod ${index + 1} amount`} value={slot.amount} min={-100} max={100} defaultValue={0}
                disabled={slot.type === 'off'} onChange={(value) => update(index, { amount: value })} /></span>
            <NeutralRange
              aria-label={`Mod ${index + 1} amount`}
              onNeutral={() => update(index, { amount: 0 })}
              min="-100"
              max="100"
              step="1"
              value={slot.amount}
              disabled={slot.type === 'off'}
              onChange={(event) => update(index, { amount: Number(event.target.value) })}
            />
          </label>
          {slot.type === 'lfo' ? (
            <>
              <label className="flex flex-col gap-1">
                <span>SHAPE</span>
                <select
                  aria-label={`Mod ${index + 1} LFO shape`}
                  value={slot.lfoShape}
                  onChange={(event) => update(index, { lfoShape: event.target.value as LfoShape })}
                >
                  {LFO_SHAPES.map((shape) => <option key={shape} value={shape}>{SHAPE_LABELS[shape]}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span>TRIG</span>
                <select
                  aria-label={`Mod ${index + 1} LFO trigger`}
                  value={slot.lfoTrigger}
                  onChange={(event) => update(index, { lfoTrigger: event.target.value as LfoTrigger })}
                >
                  {LFO_TRIGGERS.map((trigger) => <option key={trigger} value={trigger}>{TRIGGER_LABELS[trigger]}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="flex items-center justify-between gap-1">RATE {stepsUnit(slot.lfoPeriodTicks)}
                  <NudgeValue label={`Mod ${index + 1} LFO cycle`} value={slot.lfoPeriodTicks} min={MIN_LFO_PERIOD_TICKS} max={MAX_MOD_TICKS}
                    defaultValue={DEFAULT_SLOT.lfoPeriodTicks} onChange={(value) => update(index, { lfoPeriodTicks: value })} /></span>
                <NeutralRange
                  aria-label={`Mod ${index + 1} LFO cycle length in ticks`}
                  onNeutral={() => update(index, { lfoPeriodTicks: DEFAULT_SLOT.lfoPeriodTicks })}
                  min={MIN_LFO_PERIOD_TICKS}
                  max={MAX_MOD_TICKS}
                  step="1"
                  value={slot.lfoPeriodTicks}
                  onChange={(event) => update(index, { lfoPeriodTicks: Number(event.target.value) })}
                />
              </label>
            </>
          ) : (
            <>
              {tickSlider(index, slot, 'attackTicks', 'ATK')}
              {tickSlider(index, slot, 'holdTicks', 'HOLD')}
              {tickSlider(index, slot, 'decayTicks', 'DEC')}
              <label className="flex flex-col gap-1">
                <span className="flex items-center justify-between gap-1">SU {slot.sustain}%
                  <NudgeValue label={`Mod ${index + 1} sustain`} value={slot.sustain} min={0} max={100} defaultValue={DEFAULT_SLOT.sustain}
                    disabled={slot.type === 'off'} onChange={(value) => update(index, { sustain: value })} /></span>
                <NeutralRange
                  aria-label={`Mod ${index + 1} sustain percent`}
                  onNeutral={() => update(index, { sustain: DEFAULT_SLOT.sustain })}
                  min="0"
                  max="100"
                  step="1"
                  value={slot.sustain}
                  disabled={slot.type === 'off'}
                  onChange={(event) => update(index, { sustain: Number(event.target.value) })}
                />
              </label>
              {tickSlider(index, slot, 'releaseTicks', 'RE')}
            </>
          )}
        </div>
      ))}
      {tableSettings}
    </div>
  );
};
