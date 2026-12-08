import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  projectController,
  type Pattern,
  type PhraseLength,
  type PunchInSlotFxCode,
  type NoteCommandCode,
  type TrackerStepItem,
  type TrackerTable,
  type VoiceSlotFxCode,
  freeTableLabel,
  freeTableNumber,
} from '../project/projectController';
import type { PadSlot } from '../sampler/usePadBank';
import { getGrooveDelayedSteps, type GroovePreset } from './groovePresets';
import { instrumentIdToPadId, padIdToInstrumentId } from '../sampler/padIds';
import { generateEuclideanSteps } from './euclideanGenerator';
import { InstrumentTableEditor } from './InstrumentTableEditor';
import { defaultPatternSeed } from './variation';
import { CommandHelpLine, CommandOptions, CommandValue, commandHelpHandlers, commandInfo } from './commands';
import { shownCellCode } from './commandRegistry';
import { FREE_TABLE_BASE } from '../project/instruments';
import { plannedSlice } from '../sampler/sliceMapping';
import { stackEventForPad } from '../sampler/stackEvent';
import { samplerCommands } from './samplerCommands';
import { noteToSemitoneOffset } from './trackerBridge';
import {
  buildMagnifierSubticks,
  closeMagnifier,
  computeFocusedEightTickWindow,
  createInitialTableWindowState,
  latchTableRowToMicroOffset,
  openSubtickMagnifier,
  setTablePage,
  snapTableWindowToTick,
  syncPlayheadToTableWindow,
  type TableWindowState,
} from '../table/tableWindowState';

const fieldClass = 'phrase-cell-control bg-zinc-950 border border-zinc-700 text-zinc-100 min-w-0';
// Coloured buttons use toolButton alone, so the grey default never fights their colour.
const toolButton = 'border px-2 py-1 shrink-0';
const buttonClass = `${toolButton} border-zinc-700 text-zinc-300`;
const notes = ['C-', 'C#', 'D-', 'D#', 'E-', 'F-', 'F#', 'G-', 'G#', 'A-', 'A#', 'B-'];
const noteName = (midi: number) => `${notes[midi % 12]}${Math.floor(midi / 12) - 1}`;
const stepNumber = (stepIndex: number) => String(stepIndex + 1).padStart(2, '0');
const QUICK_SPANS = [2, 4, 8, 16, 32, 64] as const;

const PHRASE_GRID_TEMPLATE: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns:
    '52px minmax(84px, 1fr) minmax(68px, 0.9fr) minmax(64px, 0.85fr) minmax(76px, 0.95fr) minmax(86px, 1fr) minmax(64px, 0.8fr) minmax(64px, 0.8fr) minmax(64px, 0.8fr) minmax(64px, 0.8fr)',
  columnGap: '4px',
  alignItems: 'center',
};

const TABLE_GRID_TEMPLATE: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns:
    '88px minmax(72px, 0.9fr) minmax(96px, 1.1fr) minmax(110px, 1.4fr) minmax(76px, 0.9fr) minmax(76px, 0.9fr)',
  columnGap: '6px',
  alignItems: 'center',
};

export interface EditorProps {
  slots: Record<string, PadSlot>;
  activeStep: number;
  activeSubtick: number;
  groovePreset: GroovePreset;
  transportPlaying: boolean;
  transportPaused: boolean;
  transportBusy: boolean;
  mode: 'phrase' | 'table';
  queuedPatternIndex: number | null;
  onSelectPattern: (index: number) => void;
  linkedPad?: { padId: string; name: string; playMode: string; sliActive?: boolean; sliceMarkers?: number[] };
  contextLock?: boolean;
  onToggleContextLock?: () => void;
  tableWindow?: TableWindowState;
  onTableWindowChange?: (next: TableWindowState) => void;
  /** Plays a pad with its instrument table, without recording (Stage 4.4c-2). */
  onAuditionPad?: (padId: string) => void;
}

/** Any built command fits in any FX cell; the registry decides what a cell shows (Stage 4.4e-6a). */
type CellCode = Exclude<TrackerStepItem['fx2'] | TrackerStepItem['fx3'], undefined | ''>;
type VoiceCellCode = Exclude<TrackerStepItem['fx2'], undefined | ''>;
type PunchCellCode = Exclude<TrackerStepItem['fx3'], undefined | ''>;

function normalizeVoiceFx(raw: unknown): VoiceCellCode {
  return shownCellCode(typeof raw === 'string' ? raw.toUpperCase() : raw) as VoiceCellCode;
}

function normalizePunchFx3(raw: unknown): PunchCellCode {
  return shownCellCode(typeof raw === 'string' ? raw.toUpperCase() : raw) as PunchCellCode;
}

/** A new command's starting value: its registry default (Stage 4.4e-3). */
const startValue = (code: CellCode, previous: number | undefined): number | undefined =>
  code === 'OFF' ? undefined : commandInfo(code)?.defaultValue ?? previous ?? 64;

function clampSubtickOffset(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  return Math.max(-8, Math.min(8, Math.round(raw)));
}

const SUBTICK_GROUP_PALETTE = [
  { badge: 'text-cyan-300 border-cyan-500/70', band: 'bg-cyan-950/20 border-l-2 border-l-cyan-400' },
  { badge: 'text-amber-300 border-amber-500/70', band: 'bg-amber-950/20 border-l-2 border-l-amber-400' },
  { badge: 'text-emerald-300 border-emerald-500/70', band: 'bg-emerald-950/20 border-l-2 border-l-emerald-400' },
  { badge: 'text-fuchsia-300 border-fuchsia-500/70', band: 'bg-fuchsia-950/20 border-l-2 border-l-fuchsia-400' },
] as const;

const getEightSubtickGroupStyle = (subtickIndex: number) =>
  SUBTICK_GROUP_PALETTE[Math.floor(subtickIndex / 8) % SUBTICK_GROUP_PALETTE.length];

function getStackedPadIds(step: TrackerStepItem): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const pushId = (id: string | null) => {
    if (id && !seen.has(id)) {
      seen.add(id);
      ordered.push(id);
    }
  };
  pushId(instrumentIdToPadId(step.instrumentId));
  if (Array.isArray(step.events)) {
    for (const ev of step.events) {
      pushId(typeof ev.instrumentId === 'number' ? instrumentIdToPadId(ev.instrumentId) : instrumentIdToPadId(ev.padId));
    }
  }
  return ordered;
}

/** Sound tables a TBL can point at: pads whose instrument has a table (pool numbers 0-127). */
function listSoundTables(): { number: number; label: string }[] {
  return Object.keys(projectController.getState().sampler.pads)
    .map((pad) => ({ pad, number: padIdToInstrumentId(pad) }))
    .filter((item): item is { pad: string; number: number } => item.number !== null && projectController.getPadInstrument(item.pad).table !== null)
    .sort((a, b) => a.number - b.number)
    .map((item) => ({ number: item.number, label: item.pad }));
}

export function PhraseTableEditor({
  slots, activeStep, activeSubtick, groovePreset, transportPlaying, transportPaused,
  transportBusy, mode, queuedPatternIndex, onSelectPattern, linkedPad,
  contextLock = false, onToggleContextLock, tableWindow: externalTableWindow, onTableWindowChange, onAuditionPad,
}: EditorProps) {
  // One TABLE view (Stage 4.4d-2): the selected pad's own table, or a free table from the pool.
  const [tableView, setTableView] = useState<'sound' | number>('sound');
  const [tableId, setTableId] = useState<number | null>(null);
  const [trackIndex, setTrackIndex] = useState(() => projectController.getSelectedTrackIndex());
  const [selectedClearPadIds, setSelectedClearPadIds] = useState<string[]>([]);
  const [clearStatus, setClearStatus] = useState('');
  const [focusedPhraseStepIndex, setFocusedPhraseStepIndex] = useState<number | null>(null);
  const [focusedPadId, setFocusedPadId] = useState<string | null>(null);
  const [internalTableWindow, setInternalTableWindow] = useState<TableWindowState>(() => createInitialTableWindowState(0));
  const sectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => projectController.subscribe(() => setTrackIndex(projectController.getSelectedTrackIndex())), []);

  const state = projectController.getState();
  const patternIndex = state.settings.activePatternIndex;
  const pattern = state.tracker.patterns[patternIndex];
  // RE-ROLL is one-shot: a short amber flash plus the seed's last two hex digits show it changed.
  const [rerollFlash, setRerollFlash] = useState(false);
  const rerollTimer = useRef<number | null>(null);
  useEffect(() => () => { if (rerollTimer.current !== null) window.clearTimeout(rerollTimer.current); }, []);
  const seedTag = ((pattern.seed ?? defaultPatternSeed(patternIndex)) & 0xff).toString(16).toUpperCase().padStart(2, '0');
  const reroll = () => {
    projectController.setPatternSeed(patternIndex);
    setRerollFlash(true);
    if (rerollTimer.current !== null) window.clearTimeout(rerollTimer.current);
    rerollTimer.current = window.setTimeout(() => { rerollTimer.current = null; setRerollFlash(false); }, 450);
  };
  const tables = projectController.getTables();
  const selectedFree = typeof tableView === 'number' ? tables.find((item) => item.id === tableView) : undefined;
  const freeIsGrid = selectedFree !== undefined && (selectedFree.start ?? 'grid') === 'grid';
  // The old track-table window still edits tables saved as GRID; it no longer picks tables itself.
  const table = freeIsGrid ? selectedFree : undefined;
  void tableId;
  const delayedSteps = useMemo(() => getGrooveDelayedSteps(groovePreset), [groovePreset]);
  const populatedPads = useMemo(() => Object.values(slots).filter((slot) => Boolean(slot.sampleKey || slot.buffer)), [slots]);

  const tableWindow = externalTableWindow ?? internalTableWindow;
  const updateTableWindow = (updater: (prev: TableWindowState) => TableWindowState) => {
    if (onTableWindowChange) onTableWindowChange(updater(tableWindow));
    else setInternalTableWindow((prev) => updater(prev));
  };

  useEffect(() => {
    if (mode !== 'table' && tableWindow.magnifier.isOpen) {
      updateTableWindow((prev) => closeMagnifier(prev));
    }
  }, [mode, tableWindow.magnifier.isOpen]);

  useEffect(() => {
    if (mode !== 'table' || contextLock || focusedPhraseStepIndex === null) return;
    const totalSteps = table?.steps.length;
    if (typeof totalSteps === 'number' && totalSteps <= 0) return;
    const phraseStep = pattern?.tracks[trackIndex]?.steps[focusedPhraseStepIndex];
    const hasTriggeredEvent = Boolean(
      phraseStep &&
      ((phraseStep.instrumentId !== null && phraseStep.note !== '---' && phraseStep.note !== 'OFF') ||
        (phraseStep.events && phraseStep.events.length > 0)),
    );
    const stepOffset = hasTriggeredEvent ? clampSubtickOffset(phraseStep?.subTickOffset) : 0;
    updateTableWindow((prev) => latchTableRowToMicroOffset(prev, focusedPhraseStepIndex, stepOffset, 8, totalSteps));
  }, [mode, contextLock, focusedPhraseStepIndex, table?.id, table?.steps.length, pattern, trackIndex]);

  const handleFocusPhraseStepPad = (stepIndex: number, padId: string | null) => {
    setFocusedPhraseStepIndex(stepIndex);
    if (padId) setFocusedPadId(padId);
    const step = pattern?.tracks[trackIndex]?.steps[stepIndex];
    if (typeof step?.tableId === 'number') setTableId(step.tableId);
    const hasTriggeredEvent = Boolean(
      step &&
      ((step.instrumentId !== null && step.note !== '---' && step.note !== 'OFF') ||
        (step.events && step.events.length > 0)),
    );
    const stepOffset = hasTriggeredEvent ? clampSubtickOffset(step?.subTickOffset) : 0;
    const totalSteps = table?.steps.length;
    updateTableWindow((prev) => (contextLock || mode !== 'table' ? prev : latchTableRowToMicroOffset(prev, stepIndex, stepOffset, 8, totalSteps)));
  };

  const toggleClearPad = (padId: string) => {
    setSelectedClearPadIds((prev) => (prev.includes(padId) ? prev.filter((id) => id !== padId) : [...prev, padId]));
  };

  const handleClearPhrase = () => {
    if (!pattern) return;
    if (selectedClearPadIds.length > 0) {
      const cleared = projectController.clearTrackSteps(patternIndex, trackIndex, selectedClearPadIds);
      setClearStatus(`CLEARED ${cleared} STEP(S) FOR ${selectedClearPadIds.join(', ')} ON TRK ${trackIndex + 1}`);
      return;
    }
    const cleared = projectController.clearTrackSteps(patternIndex, trackIndex);
    setClearStatus(`CLEARED FULL PHRASE TRK ${trackIndex + 1} (${cleared} STEP(S))`);
  };

  const handleClearTable = () => {
    if (!table) return;
    if (selectedClearPadIds.length > 0) {
      const targetTableIds = new Set<number>([table.id]);
      for (const padId of selectedClearPadIds) {
        const instId = padIdToInstrumentId(padId);
        if (instId === null) continue;
        for (const phraseStep of pattern?.tracks[trackIndex]?.steps ?? []) {
          if (phraseStep.instrumentId === instId && typeof phraseStep.tableId === 'number') {
            targetTableIds.add(phraseStep.tableId);
          }
        }
      }
      let totalCleared = 0;
      for (const id of targetTableIds) totalCleared += projectController.clearAllTableSteps(id, trackIndex);
      setClearStatus(`CLEARED ${totalCleared} TABLE ROW(S) FOR ${selectedClearPadIds.join(', ')}`);
      return;
    }
    const cleared = projectController.clearAllTableSteps(table.id, trackIndex);
    setClearStatus(`CLEARED FULL TABLE ${table.name} (${cleared} ROW(S))`);
  };

  if (!pattern) return <p role="alert">Active phrase is unavailable.</p>;

  const effectiveLinkedPad = focusedPadId && slots[focusedPadId]
    ? {
        padId: focusedPadId,
        name: slots[focusedPadId].name || focusedPadId,
        playMode: linkedPad?.playMode ?? 'one-shot',
        sliActive: linkedPad?.sliActive,
        sliceMarkers: linkedPad?.sliceMarkers,
      }
    : linkedPad;

  const totalTableSteps = table?.steps.length;
  const activeOffset = focusedPhraseStepIndex !== null
    ? clampSubtickOffset(pattern.tracks[trackIndex]?.steps[focusedPhraseStepIndex]?.subTickOffset)
    : (tableWindow.latchedOffset ?? 0);

  const focusedSubtickRange = tableWindow.anchorTableStep !== null
    ? computeFocusedEightTickWindow(tableWindow.anchorTableStep, totalTableSteps)
    : focusedPhraseStepIndex !== null
      ? computeFocusedEightTickWindow(focusedPhraseStepIndex * 8 + activeOffset, totalTableSteps)
      : null;

  return (
    <section ref={sectionRef} {...commandHelpHandlers} className={`${mode === 'phrase' ? 'phrase-panel' : 'table-panel'} relative flex-1 min-h-0 flex flex-col gap-2 p-3 bg-[var(--bg-canvas)] border border-[var(--border-grid)] rounded-xl font-mono text-xs overflow-visible`}>
      <CommandHelpLine />
      <div className="phrase-toolbar flex flex-wrap items-center gap-2">
        <label className="control-block">TRK <select aria-label="Phrase track" className={fieldClass} value={trackIndex}
          onChange={(event) => projectController.setSelectedTrackIndex(Number(event.target.value))}>
          {Array.from({ length: 8 }, (_, index) => <option key={index} value={index}>{index + 1}</option>)}
        </select></label>
        {mode === 'phrase' ? (
          <>
            <label className="control-block">PHR <select aria-label="Active phrase" className={fieldClass} value={queuedPatternIndex ?? patternIndex}
              onChange={(event) => onSelectPattern(Number(event.target.value))}>
              {state.tracker.patterns.map((item, index) => <option key={item.id} value={index}>{item.name}</option>)}
            </select></label>
            {queuedPatternIndex !== null && <span role="status" className="text-cyan-300">QUEUED</span>}
            <button type="button" className={buttonClass} aria-label="New phrase" disabled={transportBusy} onClick={() => projectController.createPattern()}>＋</button>
            <label className="control-block">LEN <select aria-label="Phrase length" className={fieldClass} value={pattern.length} disabled={transportBusy}
              onChange={(event) => projectController.setPatternLength(patternIndex, Number(event.target.value) as PhraseLength)}>
              {[16, 32, 48, 64].map((length) => <option key={length} value={length}>{length}</option>)}
            </select></label>
            <button type="button" className={rerollFlash ? `${toolButton} border-amber-400 bg-amber-900/60 text-amber-200` : buttonClass}
              aria-label={`Re-roll this phrase's random seed (CHA, NTH, RND); seed ends ${seedTag}`}
              title={pattern.seed === undefined ? 'Seed: default' : `Seed ${pattern.seed.toString(16).toUpperCase().padStart(8, '0')}`}
              onClick={reroll}>RE-ROLL · {seedTag}</button>
            <button type="button" className={`${toolButton} border-amber-500/70 text-amber-300`}
              aria-label={selectedClearPadIds.length > 0 ? 'Clear selected pads in phrase' : 'Clear full phrase'}
              disabled={transportBusy} onClick={handleClearPhrase}>
              {selectedClearPadIds.length > 0 ? `CLR PHR (${selectedClearPadIds.length})` : 'CLR PHR'}
            </button>
          </>
        ) : (
          <>
            <label className="control-block">TABLE <select aria-label="Table" className={fieldClass} value={String(tableView)}
              onChange={(event) => setTableView(event.target.value === 'sound' ? 'sound' : Number(event.target.value))}>
              <option value="sound">SOUND{effectiveLinkedPad ? ` ${effectiveLinkedPad.padId}` : ''}</option>
              {tables.map((item) => (
                <option key={item.id} value={item.id}>{freeTableLabel(item.id)}{(item.start ?? 'grid') === 'grid' ? ' GRID' : ''}</option>
              ))}
            </select></label>
            {(() => {
              // Table identity (Stage 4.6d): ⇄ jumps between the sound table and the free table the
              // focused step runs; ＋ makes a new free table and puts it in the focused step's TBX.
              const focusedStep = focusedPhraseStepIndex === null ? undefined : pattern?.tracks[trackIndex]?.steps[focusedPhraseStepIndex];
              const stepFreeTable = typeof focusedStep?.tableId === 'number'
                ? focusedStep.tableId
                : typeof focusedStep?.tbl === 'number' && focusedStep.tbl >= FREE_TABLE_BASE ? focusedStep.tbl - FREE_TABLE_BASE + 1 : null;
              const swapTo: 'sound' | number | null = tableView === 'sound'
                ? (stepFreeTable !== null && tables.some((item) => item.id === stepFreeTable) ? stepFreeTable : null)
                : 'sound';
              return (
                <>
                  <button type="button" className={buttonClass} disabled={swapTo === null}
                    aria-label={swapTo === 'sound' ? 'Switch to the sound table' : swapTo === null ? 'Focus a step that runs a free table to switch to it' : `Switch to ${freeTableLabel(swapTo)}, run by the focused step`}
                    onClick={() => { if (swapTo !== null) setTableView(swapTo); }}>⇄</button>
                  <button type="button" className={buttonClass}
                    aria-label={focusedPhraseStepIndex === null ? 'New free table' : `New free table in the TBX of step ${focusedPhraseStepIndex + 1}`}
                    onClick={() => {
                      const id = projectController.createTable(trackIndex);
                      if (focusedPhraseStepIndex !== null && focusedStep && focusedStep.instrumentId !== null) {
                        projectController.updateStep(patternIndex, focusedPhraseStepIndex, { tableId: id, tbl: null }, trackIndex);
                      }
                      setTableView(id);
                    }}>＋</button>
                </>
              );
            })()}
            {freeIsGrid && (<>
            <button type="button" className={`${toolButton} border-amber-500/70 text-amber-300`}
              aria-label={selectedClearPadIds.length > 0 ? 'Clear table for selected pads' : 'Clear full table'}
              disabled={!table} onClick={handleClearTable}>
              {selectedClearPadIds.length > 0 ? `CLR TBL (${selectedClearPadIds.length})` : 'CLR TBL'}
            </button>
            <button type="button" className={buttonClass} aria-label="Toggle table context lock"
              aria-pressed={contextLock} disabled={!effectiveLinkedPad} onClick={onToggleContextLock}>
              {contextLock ? 'PAD LOCK' : 'LINK PAD'}
            </button>
            {effectiveLinkedPad && <span role="status" className="text-cyan-300">
              {effectiveLinkedPad.padId} · {effectiveLinkedPad.name} · {effectiveLinkedPad.playMode.toUpperCase()}
              {effectiveLinkedPad.sliActive ? ` · SLI ${effectiveLinkedPad.sliceMarkers?.length ?? 0}` : ''}
              {contextLock ? ' · PINNED' : ''}
            </span>}
            {focusedSubtickRange && <span role="status" className="text-emerald-300">
              8-SUB FOCUS{focusedPhraseStepIndex !== null ? ` S${focusedPhraseStepIndex + 1}` : ''}: {String(focusedSubtickRange.start + 1).padStart(3, '0')}-{String(focusedSubtickRange.end + 1).padStart(3, '0')}
            </span>}
            </>)}
          </>
        )}
      </div>

      <div className="multi-pad-clear-scope flex flex-wrap items-center gap-1 text-[10px]" aria-label="Multi-pad clear selection">
        <span className="text-zinc-400 mr-1">PAD SCOPE:</span>
        {populatedPads.length === 0 ? (
          <span className="text-zinc-500">ALL PADS (NO LOADED PADS)</span>
        ) : (
          populatedPads.map((slot) => {
            const active = selectedClearPadIds.includes(slot.id);
            return (
              <button key={slot.id} type="button" aria-pressed={active} aria-label={`Select pad ${slot.id} for clear`}
                onClick={() => toggleClearPad(slot.id)}
                className={`px-1.5 py-0.5 border rounded font-bold ${active ? 'border-amber-400 bg-amber-950/60 text-amber-200' : 'border-zinc-800 bg-zinc-950 text-zinc-400'}`}>
                {slot.id}
              </button>
            );
          })
        )}
        {selectedClearPadIds.length > 0 && (
          <button type="button" className="px-1.5 py-0.5 border border-zinc-700 rounded text-zinc-300"
            onClick={() => { setSelectedClearPadIds([]); setClearStatus(''); }}>
            CLEAR PAD SCOPE
          </button>
        )}
        {clearStatus && <span role="status" className="text-amber-300 ml-1">{clearStatus}</span>}
      </div>

      {mode === 'phrase' ? (
        <PhraseRows
          key={`${pattern.id}-${trackIndex}-${pattern.length}`}
          pattern={pattern} patternIndex={patternIndex} trackIndex={trackIndex} slots={slots}
          activeStep={activeStep} groovePreset={groovePreset} playing={transportPlaying} delayedSteps={delayedSteps}
          transportBusy={transportBusy} contextLock={contextLock} focusedStepIndex={focusedPhraseStepIndex}
          focusedPadId={focusedPadId} onFocusStepPad={handleFocusPhraseStepPad}
          onLatchMicroStep={(phraseStepIndex, microOffset) =>
            updateTableWindow((prev) => (contextLock ? prev : latchTableRowToMicroOffset(prev, phraseStepIndex, microOffset, 8, totalTableSteps)))
          }
        />
      ) : tableView === 'sound' ? (
        effectiveLinkedPad ? (
          <InstrumentTableEditor key={effectiveLinkedPad.padId}
            target={{ kind: 'pad', padId: effectiveLinkedPad.padId, padName: effectiveLinkedPad.name }}
            auditionPadId={effectiveLinkedPad.padId} onAudition={onAuditionPad} />
        ) : (
          <p className="text-zinc-400">Select a pad to edit its sound table.</p>
        )
      ) : selectedFree && !freeIsGrid ? (
        <InstrumentTableEditor key={`free-${selectedFree.id}`} target={{ kind: 'free', tableId: selectedFree.id }}
          auditionPadId={effectiveLinkedPad?.padId} onAudition={onAuditionPad} />
      ) : table ? (
        <TableRows
          key={`${table.id}-${trackIndex}`}
          containerRef={sectionRef}
          table={table} trackIndex={trackIndex} activeStep={activeStep} activeSubtick={activeSubtick}
          groovePreset={groovePreset} delayedSteps={delayedSteps} paused={transportPaused} playing={transportPlaying}
          tableWindow={tableWindow} focusedSubtickRange={focusedSubtickRange} onUpdateTableWindow={updateTableWindow}
        />
      ) : (
        <p className="text-zinc-400">Create a reusable table, then assign it to a phrase step.</p>
      )}
    </section>
  );
}

function PhraseRows({
  pattern, patternIndex, trackIndex, slots, activeStep, groovePreset, playing, delayedSteps,
  transportBusy, contextLock, focusedStepIndex, focusedPadId, onFocusStepPad, onLatchMicroStep,
}: {
  pattern: Pattern; patternIndex: number; trackIndex: number; slots: Record<string, PadSlot>;
  activeStep: number; groovePreset: GroovePreset; playing: boolean; delayedSteps: boolean[];
  transportBusy: boolean; contextLock: boolean; focusedStepIndex: number | null; focusedPadId: string | null;
  onFocusStepPad: (stepIndex: number, padId: string | null) => void;
  onLatchMicroStep: (phraseStepIndex: number, microOffset: number) => void;
}) {
  const [page, setPage] = useState(0);
  /** Stack editing (Stage 4.6c): the stacked step whose pads are open for editing. */
  const [openStack, setOpenStack] = useState<number | null>(null);
  const [euclideanOpen, setEuclideanOpen] = useState(false);
  const [euclideanSteps, setEuclideanSteps] = useState<number>(pattern.length);
  const [euclideanHits, setEuclideanHits] = useState(Math.min(4, pattern.length));
  const [euclideanRotation, setEuclideanRotation] = useState(0);
  const steps = pattern.tracks[trackIndex].steps;
  const firstLoadedPad = Object.values(slots).find((slot) => slot.sampleKey)?.id;
  const pads = Object.values(slots).filter((slot) => slot.sampleKey);
  const pageCount = pattern.length / 16;

  const toggleStep = (index: number) => {
    if (contextLock) return;
    const step = steps[index];
    const active = step && step.instrumentId !== null && step.note !== '---' && step.note !== 'OFF';
    if (active) {
      projectController.clearStepNotes(patternIndex, [index], trackIndex);
      onFocusStepPad(index, null);
    } else {
      const padId = focusedPadId ?? instrumentIdToPadId(step?.instrumentId) ?? firstLoadedPad;
      if (!padId) return;
      projectController.updateStep(patternIndex, index, {
        instrumentId: padIdToInstrumentId(padId),
        note: 'C-4',
        velocity: step?.velocity ?? 127,
      }, trackIndex);
      onFocusStepPad(index, padId);
    }
  };

  const applyMicroOffset = (index: number, rawOffset: number) => {
    const nextOffset = clampSubtickOffset(rawOffset);
    projectController.updateStep(patternIndex, index, { subTickOffset: nextOffset }, trackIndex);
    onFocusStepPad(index, instrumentIdToPadId(steps[index]?.instrumentId));
    onLatchMicroStep(index, nextOffset);
  };

  return (
    <div className="phrase-grid-scroll phrase-sequencer-list flex-1 min-h-0" aria-label="Vertical phrase steps">
      <div className="phrase-grid-header phrase-sequencer-grid" style={PHRASE_GRID_TEMPLATE}>
        <span>STEP</span><span>SUB</span><span>TBL/X</span><span>NOTE</span><span>INST / POLY</span>
        <span>VOL</span><span>FX1</span><span>FX2</span><span>FX3</span><span>COND</span>
      </div>
      {steps.slice(page * 16, page * 16 + 16).map((step, row) => {
        const index = page * 16 + row;
        const stackedPadIds = getStackedPadIds(step);
        const padId = stackedPadIds[0] ?? null;
        const isPolyStacked = stackedPadIds.length > 1;
        const active = padId !== null && step.note !== '---' && step.note !== 'OFF';
        const occupied = Boolean(step.instrumentId !== null || (step.note && step.note !== '---'));
        const isCurrent = activeStep === index;
        const isFocusedRow = focusedStepIndex === index;
        const isDimmedByLock = contextLock && focusedPadId !== null && !stackedPadIds.includes(focusedPadId);
        const isGrooveSubAccent = playing && isCurrent && groovePreset !== '8-8' && Boolean(delayedSteps[index % 16]);
        const fx1 = normalizeVoiceFx(step.fx);
        const fx2 = normalizeVoiceFx(step.fx2);
        const fx3 = normalizePunchFx3(step.fx3);
        const microOffset = clampSubtickOffset(step.subTickOffset);
        const stackSummary = stackedPadIds.slice(0, 2).join('/');
        // Slice readout (Stage 4.5e): which slice this step will play, the same way playback picks it.
        const slot = padId ? slots[padId] : undefined;
        const sliceCount = slot?.sliceMarkers && slot.sliceMarkers.length >= 2 ? slot.sliceMarkers.length - 1 : 0;
        const realNote = typeof step.note === 'string' && /^[A-G][-#]\d$/i.test(step.note.trim());
        const slice = active ? plannedSlice({
          commandSlice: samplerCommands([[step.fx, step.fxValue], [step.fx2, step.fx2Value], [step.fx3, step.fx3Value]]).sli,
          storedSlice: step.sliceIndex,
          sliceNotes: Boolean(padId && projectController.getState().sampler.pads[padId]?.sliceNotes),
          noteOffset: realNote ? noteToSemitoneOffset(step.note) : undefined,
          sliceCount,
        }) : undefined;

        const stackEvents = isPolyStacked && Array.isArray(step.events) ? step.events : [];
        return (
          <React.Fragment key={index}>
          <div
            className={`phrase-row phrase-sequencer-grid ${isFocusedRow ? 'is-focused ring-1 ring-emerald-400/60' : ''} ${isCurrent ? 'is-playing' : ''} ${isDimmedByLock ? 'opacity-45' : ''} ${playing && isCurrent && delayedSteps[index % 16] ? 'is-groove-pulse' : ''} ${isGrooveSubAccent ? 'is-groove-subaccent border-rose-500/80 bg-rose-950/20' : ''}`}
            style={PHRASE_GRID_TEMPLATE} data-step={index + 1} data-poly-count={stackedPadIds.length}
            data-poly-stack={isPolyStacked ? stackSummary : undefined}
            onClick={() => { if (padId) onFocusStepPad(index, padId); }}
          >
            <div className="flex items-center gap-1 min-w-0">
              <span aria-hidden="true" data-poly-notch={isPolyStacked ? 'true' : undefined}
                className={`w-1.5 h-5 rounded-sm shrink-0 ${isPolyStacked ? 'bg-amber-400' : 'bg-transparent'}`} />
              <button type="button" aria-label={`Phrase step ${index + 1}`} aria-pressed={active}
                disabled={contextLock || (transportBusy && !occupied)}
                onClick={(e) => { e.stopPropagation(); toggleStep(index); }}
                className={`phrase-step-toggle shrink-0 ${active ? 'is-active' : ''} ${isCurrent && isDimmedByLock ? 'opacity-45' : ''} ${isGrooveSubAccent ? 'text-rose-300 border-rose-500' : ''}`}>
                {stepNumber(index)}
              </button>
              {slice !== undefined && (
                <span className={`text-[8px] font-bold tabular-nums shrink-0 ${slice === null ? 'text-rose-400' : 'text-amber-300'}`}
                  aria-label={slice === null ? `Step ${index + 1} is past the last slice: silent` : `Step ${index + 1} plays slice ${slice}`}>
                  {slice === null ? '--' : `S${String(slice).padStart(2, '0')}`}
                </span>
              )}
            </div>
            <div className="phrase-microtiming-control flex items-center justify-between gap-0.5 min-w-0" aria-label={`Phrase subtick step ${index + 1}`}>
              <button type="button" className="px-1 shrink-0" aria-label={`Move step ${index + 1} earlier`} disabled={!padId}
                onClick={(e) => { e.stopPropagation(); applyMicroOffset(index, microOffset - 1); }}>−</button>
              <button type="button" className="phrase-micro-zero px-1 tabular-nums min-w-0 truncate" aria-label={`Reset step ${index + 1} subtick to zero`} disabled={!padId}
                onClick={(e) => { e.stopPropagation(); applyMicroOffset(index, 0); }}>
                {microOffset === 0 ? '0' : microOffset > 0 ? `+${microOffset}` : String(microOffset)}
              </button>
              <button type="button" className="px-1 shrink-0" aria-label={`Move step ${index + 1} later`} disabled={!padId}
                onClick={(e) => { e.stopPropagation(); applyMicroOffset(index, microOffset + 1); }}>+</button>
            </div>
            <select aria-label={`Phrase table step ${index + 1}`} className={fieldClass}
              value={typeof step.tbl === 'number' ? `l:${step.tbl}` : typeof step.tableId === 'number' ? `x:${step.tableId}` : ''} disabled={!padId}
              data-filled={typeof step.tbl === 'number' || typeof step.tableId === 'number' ? 'true' : undefined}
              onChange={(e) => {
                // TBL swaps the sound's table for this hit; TBX runs a free table alongside it (Stage 4.4d-4).
                const [kind, raw] = e.target.value.split(':');
                const value = Number(raw);
                projectController.updateStep(patternIndex, index, {
                  tbl: kind === 'l' ? value : null,
                  tableId: kind === 'x' ? value : null,
                }, trackIndex);
              }}>
              <option value="">---</option>
              <optgroup label="TBL · this hit uses">
                {listSoundTables().map((item) => <option key={`l${item.number}`} value={`l:${item.number}`}>TBL {item.label}</option>)}
                {projectController.getTables().map((t) => <option key={`l${t.id}`} value={`l:${freeTableNumber(t.id)}`}>TBL {freeTableLabel(t.id)}</option>)}
              </optgroup>
              <optgroup label="TBX · also runs">
                {projectController.getTables().map((t) => <option key={`x${t.id}`} value={`x:${t.id}`}>TBX {freeTableLabel(t.id)}</option>)}
              </optgroup>
            </select>
            <select aria-label={`Phrase note step ${index + 1}`} className={fieldClass} value={step.note || '---'}
              data-filled={step.note && step.note !== '---' ? 'true' : undefined}
              onChange={(e) => projectController.updateStep(patternIndex, index, { note: e.target.value }, trackIndex)}>
              <option value="---">---</option>
              {Array.from({ length: 72 }, (_, i) => noteName(i + 24)).map((note) => <option key={note} value={note}>{note}</option>)}
              <option value="OFF">OFF</option>
            </select>
            <div className="phrase-poly-inst-cell flex items-center gap-1 min-w-0" data-poly-stacked={isPolyStacked ? 'true' : undefined}>
              <select aria-label={`Phrase instrument step ${index + 1}`} className={`${fieldClass} flex-1 min-w-0`} value={padId ?? ''} disabled={transportBusy}
                data-filled={padId !== null ? 'true' : undefined}
                onChange={(e) => {
                  const nextPadId = e.target.value || null;
                  const nextInstrument = nextPadId ? padIdToInstrumentId(nextPadId) : null;
                  // Stacking rules (2026-12-08): a different pad on a filled step joins the stack under
                  // the primary; clearing the pad of a stacked step removes only the primary hit.
                  if (active && padId && nextPadId && nextInstrument !== null && nextPadId !== padId) {
                    const added = stackEventForPad(nextInstrument, slots[nextPadId], { note: step.note, velocity: 127 });
                    const primaryInstrument = padIdToInstrumentId(padId);
                    const seed = step.events?.length || primaryInstrument === null ? undefined : stackEventForPad(primaryInstrument, slots[padId] ?? undefined, {
                      note: step.note, velocity: step.velocity ?? 127, subTickOffset: step.subTickOffset ?? 0,
                      ...(step.sliceIndex === undefined || step.sliceIndex === null ? {} : { sliceIndex: step.sliceIndex }),
                      fx: step.fx, fxValue: step.fxValue, fx2: step.fx2, fx2Value: step.fx2Value, fx3: step.fx3, fx3Value: step.fx3Value,
                    }) ?? undefined;
                    if (added && (seed || step.events?.length)) {
                      projectController.addStepEvent(patternIndex, index, trackIndex, added, seed);
                      onFocusStepPad(index, nextPadId);
                      return;
                    }
                  }
                  if (!nextPadId && isPolyStacked) {
                    projectController.removeStepEvent(patternIndex, index, trackIndex, 0);
                    return;
                  }
                  projectController.updateStep(patternIndex, index, {
                    instrumentId: nextInstrument,
                    note: nextPadId ? (step.note && step.note !== '---' ? step.note : 'C-4') : '---',
                  }, trackIndex);
                  onFocusStepPad(index, nextPadId);
                }}>
                <option value="">---</option>
                {pads.map((pad) => <option key={pad.id} value={pad.id}>{pad.id}</option>)}
              </select>
              {isPolyStacked && (
                <div className="phrase-poly-badges flex items-center gap-0.5 shrink-0" aria-label={`Stacked pads step ${index + 1}`}>
                  <button type="button" aria-expanded={openStack === index} disabled={stackEvents.length === 0}
                    aria-label={`${openStack === index ? 'Close' : 'Edit'} each pad in the stack on step ${index + 1}`}
                    onClick={(e) => { e.stopPropagation(); setOpenStack(openStack === index ? null : index); }}
                    className="px-1 py-0.5 text-[9px] font-bold text-amber-200 bg-amber-950/70 border border-amber-500/50 rounded">
                    {openStack === index ? '▴' : '▾'} {stackSummary}
                  </button>
                  {stackedPadIds.map((stackPadId) => {
                    const isSelectedStackPad = focusedPadId === stackPadId && isFocusedRow;
                    return (
                      <button key={stackPadId} type="button" aria-pressed={isSelectedStackPad}
                        aria-label={`Focus pad ${stackPadId} subticks on step ${index + 1}`}
                        onClick={(e) => { e.stopPropagation(); onFocusStepPad(index, stackPadId); }}
                        className={`px-1 py-0.5 text-[9px] font-bold border rounded ${isSelectedStackPad ? 'border-emerald-300 bg-emerald-950 text-emerald-200' : 'border-cyan-500/60 bg-cyan-950/60 text-cyan-200'}`}>
                        {stackPadId}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <label className={`phrase-inline-volume flex items-center gap-1 min-w-0 ${occupied ? 'has-value' : ''}`}>
              <input aria-label={`Phrase volume step ${index + 1}`} type="range" min="0" max="127" className="w-full min-w-0"
                value={step.velocity ?? 127} disabled={!padId}
                onChange={(e) => projectController.updateStep(patternIndex, index, { velocity: Number(e.target.value) }, trackIndex)} />
              <span className="tabular-nums shrink-0">{step.velocity ?? 127}</span>
            </label>
            <div className="flex items-center gap-0.5 min-w-0">
              <select aria-label={`Phrase FX1 step ${index + 1}`} className={`${fieldClass} flex-1`} value={fx1} data-filled={fx1 !== 'OFF' ? 'true' : undefined}
                onChange={(e) => {
                  const nextFx = normalizeVoiceFx(e.target.value);
                  projectController.updateStep(patternIndex, index, { fx: nextFx, fxValue: startValue(nextFx, step.fxValue) }, trackIndex);
                }}>
                <CommandOptions place="phrase" column={1} />
              </select>
              {fx1 !== 'OFF' && <CommandValue code={fx1} value={step.fxValue} label={`Phrase FX1 step ${index + 1}`}
                onChange={(value) => projectController.updateStep(patternIndex, index, { fxValue: value }, trackIndex)} />}
            </div>
            <div className="flex items-center gap-0.5 min-w-0">
              <select aria-label={`Phrase FX2 step ${index + 1}`} className={`${fieldClass} flex-1`} value={fx2} data-filled={fx2 !== 'OFF' ? 'true' : undefined}
                onChange={(e) => {
                  const nextFx2 = normalizeVoiceFx(e.target.value);
                  projectController.updateStep(patternIndex, index, { fx2: nextFx2, fx2Value: startValue(nextFx2, step.fx2Value) }, trackIndex);
                }}>
                <CommandOptions place="phrase" column={2} />
              </select>
              {fx2 !== 'OFF' && <CommandValue code={fx2} value={step.fx2Value} label={`Phrase FX2 step ${index + 1}`}
                onChange={(value) => projectController.updateStep(patternIndex, index, { fx2Value: value }, trackIndex)} />}
            </div>
            <div className="flex items-center gap-0.5 min-w-0">
              <select aria-label={`Phrase FX3 step ${index + 1}`} className={`${fieldClass} flex-1`} value={fx3} data-filled={fx3 !== 'OFF' ? 'true' : undefined}
                onChange={(e) => {
                  const nextFx3 = normalizePunchFx3(e.target.value);
                  projectController.updateStep(patternIndex, index, { fx3: nextFx3, fx3Value: startValue(nextFx3, step.fx3Value) }, trackIndex);
                }}>
                <CommandOptions place="phrase" column={3} />
              </select>
              {fx3 !== 'OFF' && <CommandValue code={fx3} value={step.fx3Value} label={`Phrase FX3 step ${index + 1}`}
                onChange={(value) => projectController.updateStep(patternIndex, index, { fx3Value: value }, trackIndex)} />}
            </div>
            <select aria-label={`Phrase condition step ${index + 1}`} className={fieldClass}
              value={step.trig?.fillOnly ? 'FILL' : step.trig?.cycleCondition ?? ''}
              onChange={(e) => {
                const value = e.target.value;
                projectController.updateStep(patternIndex, index, {
                  trig: value === 'FILL' ? { fillOnly: true } : value ? { cycleCondition: value } : undefined,
                }, trackIndex);
              }}>
              <option value="">---</option><option value="FILL">FILL</option>
              <option value="1:2">1:2</option><option value="2:2">2:2</option>
              <option value="1:4">1:4</option><option value="2:4">2:4</option>
              <option value="3:4">3:4</option><option value="4:4">4:4</option>
            </select>
          </div>
          {openStack === index && stackEvents.map((ev, eventIndex) => {
            // Stack editing (Stage 4.6c): each pad in the stack has its own note, volume and FX.
            // The step's own FX still apply to the first pad as well.
            const evPadId = instrumentIdToPadId(typeof ev.instrumentId === 'number' ? ev.instrumentId : ev.padId) ?? '?';
            const update = (patch: Parameters<typeof projectController.updateStepEvent>[4]) =>
              projectController.updateStepEvent(patternIndex, index, trackIndex, eventIndex, patch);
            const cells = [
              { column: 1 as const, code: shownCellCode(ev.fx), value: ev.fxValue, codeKey: 'fx' as const, valueKey: 'fxValue' as const },
              { column: 2 as const, code: shownCellCode(ev.fx2), value: ev.fx2Value, codeKey: 'fx2' as const, valueKey: 'fx2Value' as const },
              { column: 3 as const, code: shownCellCode(ev.fx3), value: ev.fx3Value, codeKey: 'fx3' as const, valueKey: 'fx3Value' as const },
            ];
            return (
              <div key={`${index}-${ev.id}`} className="phrase-stack-row phrase-sequencer-grid bg-amber-950/20 text-[9px]" style={PHRASE_GRID_TEMPLATE}
                data-stack-step={index + 1} data-stack-pad={evPadId}>
                <div className="flex items-center gap-1 min-w-0">
                  <span className="font-bold text-amber-200">└{evPadId}</span>
                  <button type="button" disabled={transportBusy} aria-label={`Remove ${evPadId} from the stack on step ${index + 1}`}
                    onClick={() => { projectController.removeStepEvent(patternIndex, index, trackIndex, eventIndex); if (stackEvents.length <= 2) setOpenStack(null); }}
                    className="px-1 text-rose-300">✕</button>
                </div>
                <span className="text-zinc-500">{eventIndex === 0 ? '+STEP FX' : ''}</span>
                <span />
                <select aria-label={`Note of ${evPadId} on step ${index + 1}`} className={fieldClass} value={ev.note}
                  onChange={(e) => update({ note: e.target.value })}>
                  {Array.from({ length: 72 }, (_, i) => noteName(i + 24)).map((note) => <option key={note} value={note}>{note}</option>)}
                  <option value="OFF">OFF</option>
                </select>
                <span className="text-zinc-400 truncate">{evPadId}</span>
                <label className="flex items-center gap-1 min-w-0">
                  <input aria-label={`Volume of ${evPadId} on step ${index + 1}`} type="range" min="0" max="127" className="w-full min-w-0"
                    value={ev.velocity} onChange={(e) => update({ velocity: Number(e.target.value) })} />
                  <span className="tabular-nums shrink-0">{ev.velocity}</span>
                </label>
                {cells.map((cell) => (
                  <div key={cell.column} className="flex items-center gap-0.5 min-w-0">
                    <select aria-label={`FX${cell.column} of ${evPadId} on step ${index + 1}`} className={`${fieldClass} flex-1`} value={cell.code}
                      onChange={(e) => {
                        const code: CellCode = cell.column === 3 ? normalizePunchFx3(e.target.value) : normalizeVoiceFx(e.target.value);
                        update({ [cell.codeKey]: code, [cell.valueKey]: code === 'OFF' ? undefined : startValue(code, cell.value) });
                      }}>
                      <CommandOptions place="phrase" column={cell.column} />
                    </select>
                    {cell.code !== 'OFF' && <CommandValue code={cell.code} value={cell.value} label={`FX${cell.column} of ${evPadId} on step ${index + 1}`}
                      onChange={(value) => update({ [cell.valueKey]: value })} />}
                  </div>
                ))}
                <span />
              </div>
            );
          })}
          </React.Fragment>
        );
      })}
      <div className="phrase-page-controls flex flex-wrap items-center gap-1.5 mt-1">
        <button type="button" className={buttonClass} disabled={transportBusy || !firstLoadedPad} aria-expanded={euclideanOpen} onClick={() => setEuclideanOpen((o) => !o)}>EUCLID</button>
        {euclideanOpen && <form className="euclidean-controls flex items-center gap-1.5" onSubmit={(e) => {
          e.preventDefault();
          const currentPadId = instrumentIdToPadId(steps.find((step) => step.instrumentId !== null)?.instrumentId ?? null) ?? firstLoadedPad;
          if (!currentPadId) return;
          const hits = generateEuclideanSteps(euclideanSteps, euclideanHits, euclideanRotation);
          const instrumentId = padIdToInstrumentId(currentPadId);
          if (instrumentId === null) return;
          projectController.applyEuclideanPattern(patternIndex, trackIndex, hits, instrumentId);
          setEuclideanOpen(false);
        }}>
          <label>STEPS <input aria-label="Euclidean steps" type="number" min="1" max={pattern.length} value={euclideanSteps}
            onChange={(e) => { const next = Math.max(1, Math.min(pattern.length, Number(e.target.value))); setEuclideanSteps(next); setEuclideanHits((h) => Math.min(h, next)); }} /></label>
          <label>HITS <input aria-label="Euclidean hits" type="number" min="0" max={euclideanSteps} value={euclideanHits}
            onChange={(e) => setEuclideanHits(Math.max(0, Math.min(euclideanSteps, Number(e.target.value))))} /></label>
          <label>ROT <input aria-label="Euclidean rotation" type="number" value={euclideanRotation}
            onChange={(e) => setEuclideanRotation(Number(e.target.value) || 0)} /></label>
          <button type="submit" className={buttonClass}>APPLY</button>
        </form>}
        {Array.from({ length: pageCount }, (_, index) => <button key={index} type="button"
          className={`${page === index ? `${toolButton} border-cyan-400 text-cyan-300` : buttonClass}`}
          aria-label={`Phrase page ${index + 1}${activeStep >= index * 16 && activeStep < (index + 1) * 16 ? ', playing' : ''}`}
          onClick={() => setPage(index)}>{stepNumber(index * 16)}-{stepNumber(index * 16 + 15)}</button>)}
        {transportBusy && <span className="text-amber-300">Stop to change instrument assignments.</span>}
      </div>
    </div>
  );
}

function TableRows({
  containerRef, table, trackIndex, activeStep, activeSubtick, groovePreset, delayedSteps, paused, playing,
  tableWindow, focusedSubtickRange, onUpdateTableWindow,
}: {
  containerRef: React.RefObject<HTMLElement | null>;
  table: TrackerTable; trackIndex: number; activeStep: number; activeSubtick: number;
  groovePreset: GroovePreset; delayedSteps: boolean[]; paused: boolean; playing: boolean;
  tableWindow: TableWindowState; focusedSubtickRange: { start: number; end: number } | null;
  onUpdateTableWindow: (updater: (prev: TableWindowState) => TableWindowState) => void;
}) {
  const [pitchSlidePopup, setPitchSlidePopup] = useState<number | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const totalSteps = table.steps.length;
  const pageCount = Math.max(1, Math.ceil(totalSteps / 16));
  const currentTick = activeStep < 0 || totalSteps === 0 ? -1 : (activeStep * 8 + activeSubtick) % totalSteps;
  const cursorPage = currentTick < 0 ? -1 : Math.floor(currentTick / 16);
  const page = (playing || paused) && cursorPage >= 0 ? Math.max(0, Math.min(pageCount - 1, cursorPage)) : Math.max(0, Math.min(pageCount - 1, tableWindow.pageIndex));

  useEffect(() => {
    if (!(playing || paused) || currentTick < 0) return;
    onUpdateTableWindow((prev) => syncPlayheadToTableWindow(prev, currentTick, playing, totalSteps));
  }, [playing, paused, currentTick, totalSteps, onUpdateTableWindow]);

  useEffect(() => { setPitchSlidePopup(null); }, [page]);

  const setOpcodeParamValue = (subtickIndex: number, fx: 'ECH', rawValue: number) => {
    const clamped = Number.isFinite(rawValue) ? Math.max(0, Math.min(127, Math.round(rawValue))) : 64;
    projectController.updateTableStep(table.id, subtickIndex, { reset: false, fx, fxValue: clamped }, trackIndex);
  };

  const setSlideValue = (subtickIndex: number, rawSemitones: number) => {
    const next = Math.max(-24, Math.min(24, Math.round(rawSemitones)));
    projectController.updateTableStep(table.id, subtickIndex, { reset: false, fx: 'BND', fxValue: next }, trackIndex);
  };

  const applyQuickSpan = (startSubtickIndex: number, spanTicks: number, semitones: number) => {
    if (startSubtickIndex < 0 || startSubtickIndex >= totalSteps) return;
    const clampedValue = Math.max(-24, Math.min(24, Math.round(semitones)));
    const safeSpan = Math.max(1, Math.min(64, Math.round(spanTicks)));
    const endExclusive = Math.min(totalSteps, startSubtickIndex + safeSpan);
    for (let idx = startSubtickIndex; idx < endExclusive; idx++) {
      projectController.updateTableStep(table.id, idx, { reset: false, fx: 'BND', fxValue: clampedValue }, trackIndex);
    }
  };

  const updateSlideFromClientX = (subtickIndex: number, clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    setSlideValue(subtickIndex, Math.round((ratio * 2 - 1) * 24));
  };

  const handleToggleMagnifier = (subtickIndex: number, triggerEl: HTMLElement) => {
    if (tableWindow.magnifier.isOpen && tableWindow.magnifier.anchorStep === subtickIndex) {
      onUpdateTableWindow((prev) => closeMagnifier(prev));
      return;
    }
    const triggerRect = triggerEl.getBoundingClientRect();
    const containerRect = containerRef.current?.getBoundingClientRect();
    const viewport = containerRect
      ? { width: containerRect.width, height: containerRect.height }
      : { width: typeof window !== 'undefined' ? window.innerWidth : 1024, height: typeof window !== 'undefined' ? window.innerHeight : 768 };
    const anchorRect = containerRect
      ? {
          left: triggerRect.left - containerRect.left,
          top: triggerRect.top - containerRect.top,
          right: triggerRect.right - containerRect.left,
          bottom: triggerRect.bottom - containerRect.top,
          width: triggerRect.width,
          height: triggerRect.height,
        }
      : {
          left: triggerRect.left,
          top: triggerRect.top,
          right: triggerRect.right,
          bottom: triggerRect.bottom,
          width: triggerRect.width,
          height: triggerRect.height,
        };
    onUpdateTableWindow((prev) => openSubtickMagnifier(prev, subtickIndex, anchorRect, viewport, totalSteps));
  };

  const hasLatchedIndicator = tableWindow.latchedTableStep !== null && tableWindow.latchedOffset !== null;
  const magnifierItems = tableWindow.magnifier.isOpen
    ? buildMagnifierSubticks(tableWindow.magnifier.anchorStep, totalSteps)
    : [];

  return (
    <div className="table-grid-scroll table-sequencer-list relative flex-1 min-h-0 overflow-y-auto" aria-label="Vertical table ticks"
      onScroll={(event) => {
        const el = event.currentTarget;
        const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
        const ratio = Math.max(0, Math.min(1, el.scrollTop / maxScroll));
        const pageStart = page * 16;
        const pageEnd = Math.min(totalSteps - 1, pageStart + 15);
        const tickInPage = pageStart + Math.round(ratio * Math.max(0, pageEnd - pageStart));
        onUpdateTableWindow((prev) => snapTableWindowToTick(prev, tickInPage, totalSteps));
      }}>
      <div className="table-page-controls flex flex-wrap items-center gap-2">
        <label className="control-block">PAGE <select aria-label="Table page" className={fieldClass} value={page}
          onChange={(e) => onUpdateTableWindow((prev) => closeMagnifier(setTablePage(prev, Number(e.target.value), totalSteps)))}>
          {Array.from({ length: pageCount }, (_, index) => <option key={index} value={index}>{index + 1} · {index * 16 + 1}-{Math.min((index + 1) * 16, totalSteps)}</option>)}
        </select></label>
        <span className="text-zinc-400">SUBTICKS {page * 16 + 1}-{Math.min((page + 1) * 16, totalSteps)}</span>
        {hasLatchedIndicator && tableWindow.latchedTableStep !== null && tableWindow.latchedOffset !== null && (
          <span role="status" className="text-cyan-300">
            LATCHED ({tableWindow.latchedOffset >= 0 ? `+${tableWindow.latchedOffset}` : tableWindow.latchedOffset}) -&gt; TBL {tableWindow.latchedTableStep + 1}
          </span>
        )}
      </div>
      <div className="table-grid-header table-sequencer-grid" style={TABLE_GRID_TEMPLATE}>
        <span>SUB</span><span>PITCH</span><span>VOL</span><span>FX1</span><span>FX2</span><span>FX3</span>
      </div>
      {table.steps.slice(page * 16, page * 16 + 16).map((step, row) => {
        const index = page * 16 + row;
        const current = (playing || paused) && index === currentTick;
        const isGrooveSubAccent = playing && current && groovePreset !== '8-8' && activeStep >= 0 && Boolean(delayedSteps[activeStep % 16]);
        const activeFx = normalizeVoiceFx(step.reset ? 'OFF' : step.fx ?? 'OFF');
        const activeFx2 = normalizeVoiceFx(step.fx2);
        const activeFx3 = normalizePunchFx3(step.fx3);
        const opcodeValue = Math.max(0, Math.min(127, Math.round(step.fxValue ?? 64)));
        const fx2Value = Math.max(0, Math.min(127, Math.round(step.fx2Value ?? 64)));
        const fx3Value = Math.max(0, Math.min(127, Math.round(step.fx3Value ?? 64)));
        const slideValue = step.fxValue ?? 0;
        const formattedSlide = `${slideValue > 0 ? '+' : ''}${slideValue}`;
        const thumbPercent = ((slideValue + 24) / 48) * 100;
        const isOpen = pitchSlidePopup === index && activeFx === 'BND';
        const isLatchedRow = tableWindow.latchedTableStep === index;
        const eightGroupIndex = Math.floor(index / 8);
        const groupStyle = getEightSubtickGroupStyle(index);
        const isInFocused8Block = focusedSubtickRange !== null && index >= focusedSubtickRange.start && index <= focusedSubtickRange.end;
        const isMagAnchor = tableWindow.magnifier.isOpen && tableWindow.magnifier.anchorStep === index;

        return (
          <div
            className={`table-row table-sequencer-grid relative ${isInFocused8Block ? 'is-focused-subtick-block bg-emerald-950/25 ring-1 ring-emerald-400/60' : groupStyle.band} ${isOpen ? 'z-30' : ''} ${current ? 'is-playing' : ''} ${playing && current && activeStep >= 0 && delayedSteps[activeStep % 16] ? 'is-groove-pulse' : ''} ${isGrooveSubAccent ? 'is-groove-subaccent border-rose-500/80 bg-rose-950/20' : ''}`}
            style={{ ...TABLE_GRID_TEMPLATE, overflow: 'visible' }} key={index} data-subtick={index + 1}
            data-subtick-group={eightGroupIndex + 1} data-latched={isLatchedRow ? 'true' : undefined}
            data-focused-8={isInFocused8Block ? 'true' : undefined}
            onClick={() => onUpdateTableWindow((prev) => snapTableWindowToTick(prev, index, totalSteps))}
          >
            <div className="flex items-center gap-1 min-w-0">
              <span className={`table-step-address tabular-nums shrink-0 px-1 border rounded ${groupStyle.badge} ${isGrooveSubAccent ? 'text-rose-300 border-rose-500' : ''}`}
                aria-label={`Table subtick ${index + 1}`} data-subtick-group={eightGroupIndex + 1}>
                {String(index + 1).padStart(3, '0')}
              </span>
              <button type="button" aria-pressed={isMagAnchor} aria-label={`Inspect subtick ${index + 1} magnifier`}
                onClick={(e) => { e.stopPropagation(); handleToggleMagnifier(index, e.currentTarget); }}
                className={`px-1 py-0.5 text-[9px] font-bold border rounded shrink-0 ${isMagAnchor ? 'border-cyan-300 bg-cyan-950 text-cyan-200' : 'border-zinc-700 bg-zinc-900 text-zinc-400'}`}>
                MAG
              </button>
            </div>
            <select aria-label={`Table pitch subtick ${index + 1}`} className={fieldClass} value={step.pitch ?? ''}
              onChange={(e) => projectController.updateTableStep(table.id, index, { pitch: e.target.value === '' ? null : Number(e.target.value) }, trackIndex)}>
              <option value="">HOLD</option>
              {Array.from({ length: 49 }, (_, i) => i - 24).map((value) => <option key={value} value={value}>{value > 0 ? `+${value}` : value}</option>)}
            </select>
            <label className="flex items-center gap-1 min-w-0" aria-label={`Table volume subtick ${index + 1}`}>
              <input aria-label={`Table volume subtick ${index + 1}`} type="range" min="0" max="127" step="1" className="w-full min-w-0"
                value={step.volume ?? 127}
                onChange={(e) => projectController.updateTableStep(table.id, index, { volume: Number(e.target.value) }, trackIndex)} />
              <button type="button" className="tabular-nums shrink-0" aria-label={`Set table volume subtick ${index + 1} to hold`}
                onClick={() => projectController.updateTableStep(table.id, index, { volume: null }, trackIndex)}>
                {step.volume ?? 'H'}
              </button>
            </label>
            <div className="table-fx-cell relative flex items-center gap-1 min-w-0" style={{ overflow: 'visible', position: 'relative' }}>
              <select aria-label={`Table FX1 subtick ${index + 1}`} className={`${fieldClass} flex-1 min-w-0`} value={activeFx}
                onChange={(e) => {
                  const fx = normalizeVoiceFx(e.target.value);
                  const defaultValue = fx === 'BND'
                    ? (step.fx === 'BND' ? (step.fxValue ?? 0) : 0)
                    : fx === 'ECH'
                      ? (step.fx === 'ECH' && step.fxValue !== undefined ? opcodeValue : 64)
                      : fx === 'OFF' ? undefined : commandInfo(fx)?.defaultValue;
                  projectController.updateTableStep(table.id, index, { reset: false, fx, fxValue: defaultValue }, trackIndex);
                  setPitchSlidePopup(fx === 'BND' ? index : null);
                }}>
                <CommandOptions place="table" column={1} />
              </select>
              {activeFx === 'ECH' && (
                <>
                  <button type="button" className={buttonClass} aria-label={`Decrease echo value subtick ${index + 1}`}
                    onClick={() => setOpcodeParamValue(index, activeFx, opcodeValue - 8)}>-</button>
                  <input type="number" min={0} max={127} step={1} aria-label={`Echo value subtick ${index + 1}`}
                    className={`${fieldClass} w-12 tabular-nums`} value={opcodeValue}
                    onChange={(e) => setOpcodeParamValue(index, activeFx, Number(e.target.value))} />
                  <button type="button" className={buttonClass} aria-label={`Increase echo value subtick ${index + 1}`}
                    onClick={() => setOpcodeParamValue(index, activeFx, opcodeValue + 8)}>+</button>
                </>
              )}
              {activeFx === 'BND' && (
                <button type="button" className="table-pitch-slide-button px-1.5 py-0.5 border-2 border-cyan-400 bg-cyan-950 text-cyan-200 text-[10px] font-bold shrink-0"
                  aria-label={`Edit pitch slide subtick ${index + 1}`} aria-expanded={isOpen}
                  onClick={() => setPitchSlidePopup((open) => (open === index ? null : index))}>
                  {formattedSlide}
                </button>
              )}
              {isOpen && (
                <div className="table-pitch-slide-popup absolute left-0 top-1/2 -translate-y-1/2 z-40 flex items-center gap-1 p-1 border-2 border-cyan-400 bg-zinc-950 shadow-xl w-max max-w-[360px]"
                  role="dialog" aria-label={`Pitch slide subtick ${index + 1}`}>
                  <button type="button" aria-label={`Decrease pitch slide subtick ${index + 1}`}
                    className="w-6 h-7 border border-cyan-500/70 bg-zinc-900 text-cyan-200 font-black shrink-0"
                    onClick={() => setSlideValue(index, slideValue - 1)}>-</button>
                  <div ref={trackRef} role="slider" tabIndex={0} aria-label={`Pitch slide semitones subtick ${index + 1}`}
                    aria-valuemin={-24} aria-valuemax={24} aria-valuenow={slideValue}
                    onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); updateSlideFromClientX(index, e.clientX); }}
                    onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) updateSlideFromClientX(index, e.clientX); }}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); setSlideValue(index, slideValue - 1); }
                      else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); setSlideValue(index, slideValue + 1); }
                    }}
                    className="relative flex-1 min-w-[60px] h-7 border border-zinc-600 bg-zinc-900 touch-none select-none cursor-ew-resize overflow-hidden">
                    <div className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-zinc-500/80" aria-hidden="true" />
                    <div className="absolute inset-y-0.5 w-3 -translate-x-1/2 border border-cyan-200 bg-cyan-400" style={{ left: `${thumbPercent}%` }} aria-hidden="true" />
                  </div>
                  <button type="button" aria-label={`Increase pitch slide subtick ${index + 1}`}
                    className="w-6 h-7 border border-cyan-500/70 bg-zinc-900 text-cyan-200 font-black shrink-0"
                    onClick={() => setSlideValue(index, slideValue + 1)}>+</button>
                  {QUICK_SPANS.map((spanTicks) => (
                    <button key={spanTicks} type="button"
                      aria-label={`Apply pitch slide across ${spanTicks} subticks starting at subtick ${index + 1}`}
                      title={`Start at subtick ${index + 1} for ${spanTicks} ticks (${formattedSlide} ST)`}
                      className="px-1 h-7 border border-amber-500/60 bg-zinc-900 text-amber-200 text-[9px] font-bold shrink-0"
                      onClick={() => applyQuickSpan(index, spanTicks, slideValue)}>
                      {spanTicks}T
                    </button>
                  ))}
                  <span className="px-1 text-[10px] font-bold text-cyan-200 shrink-0">{formattedSlide}</span>
                  <button type="button" aria-label="Close pitch slide scrubber"
                    className="w-5 h-7 border border-zinc-700 bg-zinc-900 text-zinc-300 text-[10px] shrink-0"
                    onClick={() => setPitchSlidePopup(null)}>×</button>
                </div>
              )}
            </div>
            <div className="table-fx2-cell flex items-center gap-1 min-w-0">
              <select aria-label={`Table FX2 subtick ${index + 1}`} className={`${fieldClass} w-full`} value={activeFx2}
                onChange={(e) => {
                  const nextFx2 = normalizeVoiceFx(e.target.value);
                  projectController.updateTableStep(table.id, index, { fx2: nextFx2, fx2Value: nextFx2 === 'OFF' ? undefined : fx2Value }, trackIndex);
                }}>
                <CommandOptions place="table" column={2} />
              </select>
            </div>
            <div className="table-fx3-cell flex items-center gap-1 min-w-0">
              <select aria-label={`Table FX3 subtick ${index + 1}`} className={`${fieldClass} w-full`} value={activeFx3}
                onChange={(e) => {
                  const nextFx3 = normalizePunchFx3(e.target.value);
                  projectController.updateTableStep(table.id, index, { fx3: nextFx3, fx3Value: nextFx3 === 'OFF' ? undefined : fx3Value }, trackIndex);
                }}>
                <CommandOptions place="table" column={3} />
              </select>
            </div>
          </div>
        );
      })}

      {tableWindow.magnifier.isOpen && (
        <aside
          role="dialog"
          aria-label="Right-side vertical subtick magnifier"
          className="subtick-magnifier-drawer fixed right-3 top-20 bottom-14 z-50 w-52 flex flex-col gap-1 p-2 rounded-xl border border-cyan-400/80 bg-zinc-950/95 shadow-2xl overflow-y-auto"
        >
          <div className="flex items-center justify-between border-b border-zinc-800 pb-1">
            <span className="text-[10px] font-bold text-cyan-300">
              SUB MAG · {String(tableWindow.magnifier.anchorStep + 1).padStart(3, '0')}
            </span>
            <button type="button" aria-label="Close subtick magnifier"
              onClick={() => onUpdateTableWindow((prev) => closeMagnifier(prev))}
              className="px-1.5 py-0.5 text-[9px] border border-zinc-700 rounded text-zinc-300">
              ×
            </button>
          </div>
          <div className="flex flex-col gap-1">
            {magnifierItems.map(({ tick, relOffset, inBounds }) => {
              const rowItem = inBounds ? table.steps[tick] : undefined;
              const isAnchor = tick === tableWindow.magnifier.anchorStep;
              return (
                <button
                  key={`${relOffset}-${tick}`}
                  type="button"
                  disabled={!inBounds}
                  onClick={() => {
                    if (!inBounds) return;
                    onUpdateTableWindow((prev) => closeMagnifier(snapTableWindowToTick(prev, tick, totalSteps)));
                  }}
                  className={`flex items-center justify-between px-1.5 py-1 rounded border text-[10px] font-mono tabular-nums ${
                    !inBounds
                      ? 'border-zinc-900 bg-zinc-950 text-zinc-600 cursor-not-allowed'
                      : isAnchor
                        ? 'border-cyan-400 bg-cyan-950/70 text-cyan-200 font-bold'
                        : 'border-zinc-800 bg-zinc-900/90 text-zinc-200'
                  }`}
                >
                  <span>{inBounds ? String(tick + 1).padStart(3, '0') : '---'}</span>
                  <span className="text-zinc-400">{relOffset >= 0 ? `+${relOffset}` : relOffset}</span>
                  <span className="text-amber-300 truncate max-w-[64px]">
                    {rowItem?.fx && rowItem.fx !== 'OFF' ? rowItem.fx : rowItem?.pitch !== null && rowItem?.pitch !== undefined ? `${rowItem.pitch > 0 ? '+' : ''}${rowItem.pitch}st` : '--'}
                  </span>
                </button>
              );
            })}
          </div>
        </aside>
      )}
    </div>
  );
}