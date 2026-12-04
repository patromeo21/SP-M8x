/**
 * MOD drawer (Stage 4.3a): the selected instrument's four modulation slots.
 * Each slot is OFF or an AHD envelope sent to one destination, with tempo-synced
 * times in ticks (8 per 16th step) like the M8.
 */

import React from 'react';
import { projectController } from '../project/projectController';
import { MAX_MOD_TICKS, type Instrument, type ModSlot } from '../project/instruments';
import { MOD_DESTINATIONS, type ModDestination } from '../audio/modulation';

const DESTINATION_LABELS: Record<ModDestination, string> = {
  volume: 'VOL',
  pitch: 'PITCH',
  lowpass: 'LPF',
  highpass: 'HPF',
  pan: 'PAN',
};

interface ModSlotsDrawerProps {
  padId: string;
  instrument: Instrument;
  instrumentName: string;
}

export const ModSlotsDrawer: React.FC<ModSlotsDrawerProps> = ({ padId, instrument, instrumentName }) => {
  const update = (index: number, patch: Partial<ModSlot>) => {
    projectController.setPadModSlot(padId, index, patch);
  };
  const tickSlider = (index: number, slot: ModSlot, key: 'attackTicks' | 'holdTicks' | 'decayTicks', label: string) => (
    <label className="flex flex-col gap-1">
      <span>{label} {slot[key]}t</span>
      <input
        aria-label={`Mod ${index + 1} ${label.toLowerCase()} ticks`}
        type="range"
        min="0"
        max={MAX_MOD_TICKS}
        step="1"
        value={slot[key]}
        disabled={slot.type === 'off'}
        onChange={(event) => update(index, { [key]: Number(event.target.value) })}
      />
    </label>
  );

  return (
    <div
      className="mod-drawer flex flex-col gap-2 p-2 rounded border border-zinc-800 bg-zinc-950/90 text-[10px]"
      aria-label={`Modulation slots for ${instrumentName}`}
    >
      <span className="text-zinc-500">MOD {instrumentName} · times in ticks (8 per step)</span>
      {instrument.modSlots.map((slot, index) => (
        <div key={index} className="grid grid-cols-6 gap-2 items-end">
          <label className="flex flex-col gap-1">
            <span>MOD{index + 1}</span>
            <select
              aria-label={`Mod ${index + 1} type`}
              value={slot.type}
              onChange={(event) => update(index, { type: event.target.value as ModSlot['type'] })}
            >
              <option value="off">OFF</option>
              <option value="ahd">AHD ENV</option>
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
            <span>AMT {slot.amount > 0 ? '+' : ''}{slot.amount}%</span>
            <input
              aria-label={`Mod ${index + 1} amount`}
              type="range"
              min="-100"
              max="100"
              step="1"
              value={slot.amount}
              disabled={slot.type === 'off'}
              onChange={(event) => update(index, { amount: Number(event.target.value) })}
            />
          </label>
          {tickSlider(index, slot, 'attackTicks', 'ATK')}
          {tickSlider(index, slot, 'holdTicks', 'HOLD')}
          {tickSlider(index, slot, 'decayTicks', 'DEC')}
        </div>
      ))}
    </div>
  );
};
