/**
 * GROOVE page (Stage 6 step 3b-1, M8 grooves): the song groove every track plays until a GGR, a groove for the
 * phrase on screen (owner 2026-12-26; -- follows the song), and
 * an editor for grooves 01-1F. A row is how many M8 ticks its step lasts (06 = straight), 00 skips
 * the step, and the rows repeat; past the last row the page shows '--'. PRESET (owner 2026-12-30)
 * fills the rows in with a known feel; they stay typed numbers after that.
 * HALF (owner 2026-12-25) doubles the clock and these rows together, so a straight step is 0C.
 */
import { useEffect, useState } from 'react';
import { NudgeValue } from '../components/NudgeValue';
import { parseHex } from '../components/hex';
import { projectController } from '../project/projectController';
import { GROOVE_COUNT, GROOVE_PRESETS, MAX_GROOVE_ROWS, grooveCycleTicks, presetRows, swingPercent } from './grooves';
import { feelBpm, halfTimeBlocked, straightTicks } from './halfTime';
import { trackerEngine } from './trackerEngine';

const hex = (value: number) => value.toString(16).toUpperCase().padStart(2, '0');
const stepsOf = (ticks: number, straight: number) => (ticks / straight).toFixed(2).replace(/\.?0+$/, '');

/** A BPM without a needless .0 (85, 85.7). */
const bpmText = (bpm: number) => String(Math.round(bpm * 100) / 100);

/** The phrase on screen and its own groove, null while it follows the song's. */
const phraseGroove = () => {
  const viewed = projectController.getViewedPhrase();
  const pattern = viewed && projectController.getState().tracker.patterns[viewed.patternIndex];
  return viewed && pattern ? { ...viewed, groove: pattern.tracks[viewed.slot].groove ?? pattern.groove ?? null } : null;
};

/** The groove edited last, so the page opens on it again (owner 2026-12-30). */
let lastEdited: number | null = null;

export function GroovePanel({ onClose, onHalf }: {
  onClose: () => void;
  /** HALF changed: an older transport message about it no longer holds. */
  onHalf?: () => void;
}) {
  const [grooves, setGrooves] = useState(() => projectController.getGrooves());
  const [songGroove, setSongGroove] = useState(() => projectController.getDefaultGroove());
  const [phrase, setPhrase] = useState(phraseGroove);
  const [editing, setEditing] = useState(() => lastEdited ?? phraseGroove()?.groove ?? projectController.getDefaultGroove());
  useEffect(() => { lastEdited = editing; }, [editing]);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [tempo, setTempo] = useState(() => projectController.getState().settings);
  useEffect(() => projectController.subscribe(() => {
    setGrooves(projectController.getGrooves());
    setSongGroove(projectController.getDefaultGroove());
    setPhrase(phraseGroove());
    setTempo({ ...projectController.getState().settings });
  }), []);
  const half = tempo.halfTime === true;
  const straight = straightTicks(tempo);
  const steps = (ticks: number) => stepsOf(ticks, straight);

  const rows = grooves[editing] ?? [straight, straight];
  const cycle = grooveCycleTicks(rows);
  const swing = swingPercent(rows);
  const preset = GROOVE_PRESETS.find((item) => presetRows(item.rows, straight).join() === rows.join())?.name ?? '';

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
      // Phrases with a groove of their own keep playing that.
      trackerEngine.useGroove(id);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not set the song groove.');
    }
  };
  /** The value before 00 is --: back to the song groove. */
  const savePhraseGroove = (id: number) => {
    try {
      if (phrase) projectController.setPhraseGroove(phrase.patternIndex, id < 0 ? null : id, phrase.slot);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not set the phrase groove.');
    }
  };

  const toggleHalf = () => {
    setError('');
    setNote('');
    // The tempo, the grooves and the hits change together, which only a stopped transport can take.
    if (trackerEngine.isPlaying() || trackerEngine.isPaused()) { setError('PRESS STOP FIRST, THEN HALF.'); return; }
    const blocked = halfTimeBlocked(projectController.getState().settings);
    if (blocked) { setError(`${blocked}.`); return; }
    try {
      const rounded = projectController.setHalfTime(!half);
      const { settings } = projectController.getState();
      trackerEngine.setBpm(settings.bpm);
      trackerEngine.refreshGroove();
      onHalf?.();
      const done = half ? `HALF OFF: ${bpmText(settings.bpm)} BPM, SAME BEAT.` : `HALF ON: CLOCK ${bpmText(settings.bpm)}, FEELS LIKE ${bpmText(feelBpm(settings))}. SAME BEAT, TWICE THE TICKS.`;
      setNote(rounded > 0 ? `${done} ${rounded} VALUE${rounded === 1 ? '' : 'S'} ROUNDED: UNDO BRINGS ${rounded === 1 ? 'IT' : 'THEM'} BACK.` : done);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not change HALF.');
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
          <button type="button" className={`min-h-11 min-w-16 border px-3 font-bold ${half ? 'border-cyan-300 bg-cyan-300 text-zinc-950' : 'border-zinc-600 bg-zinc-900 text-zinc-200'}`} aria-pressed={half} onClick={toggleHalf}
            title="The clock runs at double BPM and the beat keeps its feel: 12 ticks a step instead of 6.">HALF</button>
          <label className="flex items-center gap-2" title="What every track plays until a GGR command. STOP comes back here.">
            <span>SONG GROOVE</span>
            <NudgeValue label="Song groove" value={songGroove} min={0} max={GROOVE_COUNT - 1} digits={2} defaultValue={0}
              onChange={() => undefined} onEditEnd={saveSongGroove} />
          </label>
          {phrase && <label className="flex items-center gap-2" title="A groove for this phrase only, heard from its next start. -- follows the song groove.">
            <span>PHRASE {hex(phrase.number)}</span>
            <NudgeValue label="Phrase groove" value={phrase.groove ?? -1} min={-1} max={GROOVE_COUNT - 1} digits={2} defaultValue={-1}
              format={(value) => (value < 0 ? '--' : hex(value))} parse={(text) => (/^-+$/.test(text.trim()) ? -1 : parseHex(text))}
              onChange={() => undefined} onEditEnd={savePhraseGroove} />
          </label>}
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
          <label className="flex items-center gap-2" title="Fills the rows of the groove under EDIT with a known feel. -- is a groove of your own.">
            <span>PRESET</span>
            <select aria-label={`Preset for groove ${hex(editing)}`} className="min-h-8 px-1 bg-zinc-950 border border-zinc-700 text-zinc-100" value={preset}
              onChange={(event) => {
                const picked = GROOVE_PRESETS.find((item) => item.name === event.target.value);
                if (picked) saveRows(presetRows(picked.rows, straight));
              }}>
              <option value="" disabled>--</option>
              {GROOVE_PRESETS.map(({ name }) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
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
          One pass: {hex(cycle)} ticks = {steps(cycle)} steps{cycle % (straight * 4) === 0 ? ` (${cycle / (straight * 4)} beat${cycle === straight * 4 ? '' : 's'})` : ''}
          {swing !== null ? ` · swing ${swing}%` : ''}
        </div>
        <div className="text-zinc-500">{half
          ? '0C = a straight step · 0D 0B = 54% swing · 0E 0A = 58% · 0F 09 = 63% · 10 10 10 00 = triplets · 00 skips the step.'
          : '06 = a straight step · 07 05 = 58% swing · 08 08 08 00 = triplets · 00 skips the step.'} GGR XX switches every track from its own row on.</div>
        {note && <span role="status" className="text-cyan-300">{note}</span>}
        {error && <span role="alert" className="text-rose-400">{error}</span>}
      </div>
    </div>
  );
}
