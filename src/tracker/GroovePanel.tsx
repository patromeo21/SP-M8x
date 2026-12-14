/**
 * GROOVE page (Stage 6 step 3b-1, M8 grooves): the song groove every track plays until a GGR, and
 * an editor for grooves 01-1F. A row is how many M8 ticks its step lasts (06 = straight), 00 skips
 * the step, and the rows repeat; past the last row the page shows '--'. Groove 00 is always
 * straight. No presets: grooves are typed by hand.
 */
import { useEffect, useState } from 'react';
import { NudgeValue } from '../components/NudgeValue';
import { projectController } from '../project/projectController';
import { GROOVE_COUNT, MAX_GROOVE_ROWS, grooveCycleTicks, swingPercent } from './grooves';
import { M8_TICKS_PER_STEP } from './timingGrid';
import { trackerEngine } from './trackerEngine';

const hex = (value: number) => value.toString(16).toUpperCase().padStart(2, '0');
const steps = (ticks: number) => (ticks / M8_TICKS_PER_STEP).toFixed(2).replace(/\.?0+$/, '');

export function GroovePanel({ onClose }: { onClose: () => void }) {
  const [grooves, setGrooves] = useState(() => projectController.getGrooves());
  const [songGroove, setSongGroove] = useState(() => projectController.getDefaultGroove());
  const [editing, setEditing] = useState(() => Math.max(1, projectController.getDefaultGroove()));
  const [error, setError] = useState('');
  useEffect(() => projectController.subscribe(() => {
    setGrooves(projectController.getGrooves());
    setSongGroove(projectController.getDefaultGroove());
  }), []);

  const rows = grooves[editing] ?? [M8_TICKS_PER_STEP, M8_TICKS_PER_STEP];
  const locked = editing === 0;
  const cycle = grooveCycleTicks(rows);
  const swing = swingPercent(rows);

  const saveRows = (next: number[]) => {
    try {
      projectController.setGrooveRows(editing, next);
      trackerEngine.refreshGroove();
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the groove.');
    }
  };
  const saveSongGroove = (id: number) => {
    try {
      projectController.setDefaultGroove(id);
      trackerEngine.useGroove(id);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not set the song groove.');
    }
  };

  return (
    <div role="dialog" aria-modal="true" aria-label="Groove settings"
      className="groove-panel fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60" onClick={onClose}>
      <div className="w-full max-w-2xl rounded-t-lg sm:rounded-lg border border-cyan-800 bg-zinc-950 p-4 font-mono text-xs text-zinc-200 flex flex-col gap-3"
        onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center justify-between">
          <span className="text-cyan-300 font-bold">GROOVE</span>
          <button type="button" className="compact-block-button px-3 py-1" onClick={onClose}>CLOSE</button>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2" title="What every track plays until a GGR command. STOP comes back here.">
            <span>SONG GROOVE</span>
            <NudgeValue label="Song groove" value={songGroove} min={0} max={GROOVE_COUNT - 1} digits={2} defaultValue={0}
              onChange={() => undefined} onEditEnd={saveSongGroove} />
          </label>
          <label className="flex items-center gap-2" title="The groove shown below.">
            <span>EDIT</span>
            <NudgeValue label="Groove to edit" value={editing} min={0} max={GROOVE_COUNT - 1} digits={2} defaultValue={1}
              onChange={setEditing} onEditEnd={setEditing} />
          </label>
          <label className="flex items-center gap-2" title="How many rows before the groove repeats ('--' after the last).">
            <span>ROWS</span>
            <NudgeValue label="Groove rows" value={rows.length} min={1} max={MAX_GROOVE_ROWS} digits={2} defaultValue={2}
              disabled={locked} onChange={() => undefined}
              onEditEnd={(length) => saveRows(Array.from({ length }, (_, index) => rows[index] ?? M8_TICKS_PER_STEP))} />
          </label>
        </div>
        <div className="grid grid-cols-8 gap-2" aria-label={`Groove ${hex(editing)} rows`}>
          {Array.from({ length: MAX_GROOVE_ROWS }, (_, index) => (
            <div key={index} className="flex flex-col items-center gap-1">
              <span className="text-zinc-500">{hex(index)}</span>
              {index < rows.length ? (
                <>
                  <NudgeValue label={`Groove ${hex(editing)} row ${hex(index)}`} value={rows[index]} min={0} max={255} digits={2}
                    defaultValue={M8_TICKS_PER_STEP} disabled={locked} onChange={() => undefined}
                    onEditEnd={(value) => saveRows(rows.map((row, at) => (at === index ? value : row)))} />
                  <span className="text-zinc-500">{rows[index] === 0 ? 'skip' : `${steps(rows[index])} st`}</span>
                </>
              ) : <span className="text-zinc-600">--</span>}
            </div>
          ))}
        </div>
        <div className="text-zinc-400">
          {locked ? 'Groove 00 is always straight (06 06). ' : ''}
          One pass: {hex(cycle)} ticks = {steps(cycle)} steps{cycle % 24 === 0 ? ` (${cycle / 24} beat${cycle === 24 ? '' : 's'})` : ''}
          {swing !== null ? ` · swing ${swing}%` : ''}
        </div>
        <div className="text-zinc-500">06 = a straight step · 07 05 = 58% swing · 08 08 08 00 = triplets · 00 skips the step · GGR XX switches every track from the next step.</div>
        {error && <span role="alert" className="text-rose-400">{error}</span>}
      </div>
    </div>
  );
}
