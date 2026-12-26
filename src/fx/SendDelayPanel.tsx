/**
 * Stage 5 T3: the shared delay's settings in the MIXER tab, M8 style (TIME L:R, FEEDBACK, RETURN).
 * Dragging plays live; the project saves once when the edit ends.
 */
import React, { useEffect, useState } from 'react';
import { percentUnit } from '../components/units';
import { audioEngine } from '../audio/audioEngine';
import { NudgeValue } from '../components/NudgeValue';
import { projectController } from '../project/projectController';
import { feelBpm } from '../tracker/halfTime';
import { DEFAULT_SEND_DELAY, sendDelayBeats, type SendDelaySettings } from './sendDelay';

const FIELDS: readonly { key: keyof SendDelaySettings; label: string; help: string }[] = [
  { key: 'timeL', label: 'TIME L', help: 'Left echo time: first digit beats, second sixteenths (08 = half a beat, 40 = 4 beats).' },
  { key: 'timeR', label: 'TIME R', help: 'Right echo time, same format. Echoes bounce between left and right.' },
  { key: 'feedback', label: 'FEEDBACK', help: 'How many repeats: 00 = one echo each side, FF = long tails.' },
  { key: 'ret', label: 'RETURN', help: 'Delay volume in the mix (the M8 VDE).' },
];

const formatBeats = (time: number): string => `${sendDelayBeats(time).toFixed(3).replace(/\.?0+$/, '')} BT`;

export function SendDelayPanel() {
  const [settings, setSettings] = useState<SendDelaySettings>(() => projectController.getSendDelay());
  useEffect(() => projectController.subscribe(() => setSettings(projectController.getSendDelay())), []);

  const preview = (key: keyof SendDelaySettings, value: number) => {
    audioEngine.setSendDelay({ ...projectController.getSendDelay(), [key]: value }, feelBpm(projectController.getState().settings));
  };
  const commit = (key: keyof SendDelaySettings, value: number) => {
    try {
      projectController.setSendDelay(key, value);
    } catch (error) {
      console.error('[SendDelayPanel] Could not save the delay setting:', error);
    }
  };

  return (
    <section aria-label="Shared delay send" className="send-delay-panel mt-4 flex flex-wrap items-center gap-4 text-xs">
      <span className="text-cyan-300 font-bold" title="One delay for the whole song. Each pad feeds it with its DEL SEND (VOL panel).">DELAY SEND</span>
      {FIELDS.map(({ key, label, help }) => (
        <label key={key} className="flex items-center gap-2" title={help}>
          <span>{label}</span>
          <NudgeValue label={`Delay ${label.toLowerCase()}`} value={settings[key]} min={0} max={255} digits={2} defaultValue={DEFAULT_SEND_DELAY[key]}
            onChange={(value) => preview(key, value)}
            onEditEnd={(value) => commit(key, value)}
            onReset={() => { preview(key, DEFAULT_SEND_DELAY[key]); commit(key, DEFAULT_SEND_DELAY[key]); }} />
          <span className="text-zinc-500">{key === 'timeL' || key === 'timeR' ? formatBeats(settings[key]) : percentUnit(settings[key], 255)}</span>
        </label>
      ))}
    </section>
  );
}
