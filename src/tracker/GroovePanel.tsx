/**
 * GROOVE page (Stage 6 step 3b-1, M8 grooves): the song groove every track plays until a GGR, and
 * an editor for grooves 00-1F (groove 00 editable, M8, owner 2026-12-18). A row is how many ticks
 * its step lasts, 00 skips the step, and the rows repeat; past the last row the page shows '--'.
 * PPQ per groove (groove parity part 3): ticks of 24, 48, 96 or 192 per quarter note, so a straight
 * row is 06, 0C, 18 or 30. Changing PPQ keeps the rows; the page shows swing and speed. Plain
 * controls for now (restyled in CSS step 5). No presets: grooves are typed by hand.
 */
import { useEffect, useState } from 'react';
import { NudgeValue } from '../components/NudgeValue';
import { projectController } from '../project/projectController';
import { GROOVE_COUNT, GROOVE_PPQS, MAX_GROOVE_ROWS, grooveCycleTicks, grooveSpeed, straightRow, swingPercent } from './grooves';
import { M8_TICKS_PER_STEP } from './timingGrid';
import { trackerEngine } from './trackerEngine';

const hex = (value: number) => value.toString(16).toUpperCase().padStart(2, '0');
const trim = (value: number) => value.toFixed(2).replace(/\.?0+$/, '');

export function GroovePanel({ onClose }: { onClose: () => void }) {
  const [grooves, setGrooves] = useState(() => projectController.getGrooves());
  const [ppqs, setPpqs] = useState(() => projectController.getGroovePpq());
  const [songGroove, setSongGroove] = useState(() => projectController.getDefaultGroove());
  const [editing, setEditing] = useState(() => projectController.getDefaultGroove());
  const [error, setError] = useState('');
  useEffect(() => projectController.subscribe(() => {
    setGrooves(projectController.getGrooves());
    setPpqs(projectController.getGroovePpq());
    setSongGroove(projectController.getDefaultGroove());
  }), []);

  const rows = grooves[editing] ?? [M8_TICKS_PER_STEP, M8_TICKS_PER_STEP];
  const ppq = ppqs[editing] ?? 24;
  const straight = straightRow(ppq);
  const steps = (ticks: number) => trim(ticks / straight);
  const cycle = grooveCycleTicks(rows);
  const swing = swingPercent(rows);
  const speed = grooveSpeed(rows, ppq);
  const beat = straight * 4;

  const saveRows = (next: number[]) => {
    try {
      projectController.setGrooveRows(editing, next);
      trackerEngine.refreshGroove();
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the groove.');
    }
  };
  const savePpq = (next: number) => {
    try {
      projectController.setGroovePpq(editing, next);
      trackerEngine.refreshGroove();
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not set the PPQ.');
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
              onChange={() => undefined}
              onEditEnd={(length) => saveRows(Array.from({ length }, (_, index) => rows[index] ?? straight))} />
          </label>
          <div className="flex items-center gap-1" role="group" aria-label={`Groove ${hex(editing)} PPQ`}
            title="Ticks per quarter note for this groove. Higher = finer swing. The rows stay as typed.">
            <span>PPQ</span>
            {GROOVE_PPQS.map((value) => (
              <button key={value} type="button" aria-pressed={ppq === value}
                className={`compact-block-button px-2 py-1 ${ppq === value ? 'text-amber-300 border-amber-500' : ''}`}
                onClick={() => savePpq(value)}>{value}</button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-8 gap-2" aria-label={`Groove ${hex(editing)} rows`}>
          {Array.from({ length: MAX_GROOVE_ROWS }, (_, index) => (
            <div key={index} className="flex flex-col items-center gap-1">
              <span className="text-zinc-500">{hex(index)}</span>
              {index < rows.length ? (
                <>
                  <NudgeValue label={`Groove ${hex(editing)} row ${hex(index)}`} value={rows[index]} min={0} max={255} digits={2}
                    defaultValue={straight} onChange={() => undefined}
                    onEditEnd={(value) => saveRows(rows.map((row, at) => (at === index ? value : row)))} />
                  <span className="text-zinc-500">{rows[index] === 0 ? 'skip' : `${steps(rows[index])} st`}</span>
                </>
              ) : <span className="text-zinc-600">--</span>}
            </div>
          ))}
        </div>
        <div className="text-zinc-400">
          One pass: {hex(cycle)} ticks = {steps(cycle)} steps{cycle % beat === 0 ? ` (${cycle / beat} beat${cycle === beat ? '' : 's'})` : ''}
          {swing !== null ? ` · swing ${swing}%` : ''}
          <span className={Math.abs(speed - 1) > 1e-9 ? 'text-amber-300' : ''}>
            {Math.abs(speed - 1) > 1e-9 ? ` · ${trim(speed)}x speed` : ' · song tempo'}
          </span>
        </div>
        <div className="text-zinc-500">
          PPQ {ppq}: {hex(straight)} = a straight step · {hex(straight + straight / 6)} {hex(straight - straight / 6)} = 58% swing
          {ppq >= 48 ? ` · ${hex(straight + straight / 12)} ${hex(straight - straight / 12)} = 54%` : ''} · 00 skips the step · GGR XX switches every track from the next step.
        </div>
        {error && <span role="alert" className="text-rose-400">{error}</span>}
      </div>
    </div>
  );
}
