import React, { useEffect, useMemo, useRef, useState } from 'react';
import { sliceTag, toHex } from '../components/hex';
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
import { instrumentIdToPadId, padIdToInstrumentId } from '../sampler/padIds';
import { euclidPattern, euclidPlan, type EuclidTarget } from './euclidPattern';
import { InstrumentTableEditor } from './InstrumentTableEditor';
import { EuclidPanel } from './EuclidPanel';
import { PocketPanel } from './PocketPanel';
import { feelOffset, leastPull, pullAt, rowInBar, type Pocket } from './pocket';
import { LightSelect } from './LightSelect';
import { NudgeLane, type LaneHit, type LaneMarks, type LaneZoom } from './NudgeLane';
import { beatAt, layGroove, meterLabel, oddBars, phraseBars, phraseBeats, phrasePages } from './meter';
import { MeterPicker } from './MeterPicker';
import { firstPass, laneHits, laneMarks, lanePass } from './lanePass';
import { useHeardPass } from './useHeardPass';
import { trackerBridge } from './trackerBridge';
import { MixStrip } from '../panel/MixStrip';
import { usePortrait } from '../panel/usePortrait';
import { MTT_COLUMN, usePhraseCursor } from './usePhraseCursor';
import { useRowClear } from './useRowClear';
import { defaultPatternSeed } from './variation';
import { NudgeValue } from '../components/NudgeValue';
import { DragPick, type DragPickProps } from '../components/DragPick';
import type { PickGroup } from '../components/LcdPicker';
import { passesTrig, trackerEngine } from './trackerEngine';
import { clampMtt, clampMttToRow, MTT_EARLIEST, MTT_LATEST, MTT_PER_STEP, MTT_PER_TICK, mttHex, mttRowLimits, parseMtt, trackSteps } from './timingGrid';
import { normalizeGrooves } from './grooves';
import { CommandHelpLine, CommandOptions, CommandValue, commandHelpHandlers, commandInfo, commandsFor, showCommandHelp, showHelpMessage, type CommandColumn } from './commands';
import { shownCellCode } from './commandRegistry';
import { FREE_TABLE_BASE } from '../project/instruments';
import { plannedSlice, silentSliceReason } from '../sampler/sliceMapping';
import { stackEventForPad } from '../sampler/stackEvent';
import { samplerCommands } from './samplerCommands';
import { noteToSemitoneOffset } from './trackerBridge';
import type { StepEvent } from '../project/stepModel';

const fieldClass = 'phrase-cell-control bg-zinc-950 border border-zinc-700 text-zinc-100 min-w-0';
// Coloured buttons use toolButton alone, so the grey default never fights their colour.
const toolButton = 'border px-2 py-1 shrink-0';
const buttonClass = `${toolButton} border-zinc-700 text-zinc-300`;
const notes = ['C-', 'C#', 'D-', 'D#', 'E-', 'F-', 'F#', 'G-', 'G#', 'A-', 'A#', 'B-'];
const noteName = (midi: number) => `${notes[midi % 12]}${Math.floor(midi / 12) - 1}`;
const stepNumber = (stepIndex: number) => toHex(stepIndex);
/** LCD phrase text (owner 2026-12-22): one digit a step, short codes, FILL as FIL; pads as on the pads, B5 (2026-12-25, was B05). */
const lcdPad = (padId: string) => padId || '---';
const lcdCode = (code: string) => (code === 'OFF' ? '---' : commandInfo(code)?.label ?? code);
const lcdCond = (cond: string) => (cond === '' ? '---' : cond === 'FILL' ? 'FIL' : cond);
const DRAG_NOTES = Array.from({ length: 72 }, (_, i) => noteName(i + 24));
const DRAG_CONDS = ['', 'FILL', '1:2', '2:2', '1:4', '2:4', '3:4', '4:4'] as const;
const dragCodes = (column: CommandColumn) => ['OFF', ...commandsFor('phrase', column).flatMap(({ commands }) => commands.map((command) => command.code))];
/** The LCD drop-downs' contents (owner 2026-12-22): short code and full name, in the picker's own groups. */
const EMPTY_ITEM = { value: '', code: '---', name: 'Empty' };
const codeGroups = (column: CommandColumn): PickGroup[] => commandsFor('phrase', column).map(({ group, commands }) => ({
  label: group.toUpperCase(), items: commands.map((command) => ({ value: command.code, code: command.label ?? command.code, name: command.name })),
}));
const FX_GROUPS = { 1: codeGroups(1), 2: codeGroups(2), 3: codeGroups(3) };
const FX_TOP = [{ value: 'OFF', code: '---', name: 'Empty' }];
const NOTE_GROUPS: PickGroup[] = Array.from({ length: 6 }, (_, octave) => ({
  label: `OCT ${octave + 1}`, items: DRAG_NOTES.slice(octave * 12, octave * 12 + 12).map((note) => ({ value: note, code: note })),
}));
const NOTE_OFF = { value: 'OFF', code: 'OFF', name: 'Note off' };
const COND_GROUPS: PickGroup[] = [
  { label: 'FILL', items: [{ value: 'FILL', code: 'FIL', name: 'Fill only' }] },
  { label: 'EVERY 2 LOOPS', items: [{ value: '1:2', code: '1:2', name: '1st of 2' }, { value: '2:2', code: '2:2', name: '2nd of 2' }] },
  { label: 'EVERY 4 LOOPS', items: [{ value: '1:4', code: '1:4', name: '1st of 4' }, { value: '2:4', code: '2:4', name: '2nd of 4' }, { value: '3:4', code: '3:4', name: '3rd of 4' }, { value: '4:4', code: '4:4', name: '4th of 4' }] },
];
const QUICK_SPANS = [2, 4, 8, 16, 32, 64] as const;

// VOL is a hex cell since the step 6 leftovers (2026-12-16), so its column is narrower and FX gets the room.
const PHRASE_GRID_TEMPLATE: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns:
    '52px 44px minmax(52px, 0.6fr) minmax(52px, 0.6fr) minmax(64px, 0.85fr) minmax(76px, 0.95fr) minmax(52px, 0.55fr) minmax(64px, 0.8fr) minmax(64px, 0.8fr) minmax(64px, 0.8fr) minmax(64px, 0.8fr)',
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

/** Values that open under the rows of the LCD phrase views. */
export type PhraseTool = 'euclid' | 'pocket';

export interface EditorProps {
  slots: Record<string, PadSlot>;
  activeStep: number;
  /** Steps 0-15 the playing groove starts later than straight (step 3b-1). */
  delayedSteps: readonly boolean[];
  transportPlaying: boolean;
  transportPaused: boolean;
  transportBusy: boolean;
  mode: 'phrase' | 'table';
  queuedPatternIndex: number | null;
  onSelectPattern: (index: number) => void;
  linkedPad?: { padId: string; name: string; playMode: string; sliActive?: boolean; sliceMarkers?: number[] };
  recordedTakeTracks?: ReadonlySet<number>;
  onTrackViewed?: (trackIndex: number) => void;
  /** Plays a pad with its instrument table, without recording (Stage 4.4c-2). */
  onAuditionPad?: (padId: string) => void;
  /**
   * 'lcd': the main panel's small PHRASE overlay (CSS step 3b): LCD look, every step in one scroll.
   * 'lcd-full': the full ⤢ phrase view (CSS step 3c): LCD header line (phrase, track, LEN, PAGE,
   * FOLLOW), the step ticks and track keys, then all 11 columns, 16 rows a page.
   */
  look?: 'default' | 'lcd' | 'lcd-full';
  /** The LCD views: the values opened by the small phrase's own keys (EUCLID, step 4f; POCKET, 2026-12-26). */
  openTool?: PhraseTool | null;
  /** A take is recording: EUCLID's APPLY waits, as ABORT would take it back too (owner 2026-12-26). */
  recording?: boolean;
  /** These pads as they are once their audio is loaded (it loads on first use after a reload), for EUCLID's stacks. */
  onReadyPads?: (padIds: readonly string[]) => Promise<Record<string, PadSlot>>;
}

/**
 * EUCLID's stack builder (per pad, 2026-12-21): a hit landing on a step that holds another pad joins
 * it as a stack, stamped from the pads exactly like typing a second pad onto the step. `skipped` gathers why
 * it could not join a step that has room: that step's pad is empty, or its note has no pad.
 */
const euclidStacker = (slots: Record<string, PadSlot>, padId: string, instrumentId: number, skipped: string[] = []) =>
  (_stepIndex: number, step: TrackerStepItem) => {
    const added = stackEventForPad(instrumentId, slots[padId], { note: 'C-4', velocity: 127 });
    if (!added) return null;
    if (step.events?.length) return { added };
    const primaryPad = instrumentIdToPadId(step.instrumentId);
    const seed = primaryPad && step.instrumentId !== null ? stackEventForPad(step.instrumentId, slots[primaryPad], {
      note: step.note, velocity: step.velocity ?? 127, subTickOffset: step.subTickOffset ?? 0, pull: step.pull,
      ...(step.sliceIndex === undefined || step.sliceIndex === null ? {} : { sliceIndex: step.sliceIndex }),
      fx: step.fx, fxValue: step.fxValue, fx2: step.fx2, fx2Value: step.fx2Value, fx3: step.fx3, fx3Value: step.fx3Value,
    }) : null;
    if (!seed) skipped.push(primaryPad ? `${primaryPad} IS EMPTY` : 'NOTE WITHOUT A PAD');
    return seed ? { added, seed } : null;
  };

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
  return clampMtt(raw);
}

/**
 * MTT colours (owner 2026-12-13): early and late each get their own colour; 00 stays plain. Red warns
 * (groove parity A2): past one step of its row on the song groove (it plays at the row's limit), or more
 * than half its row early (at slow tempos the hit can land late, at the moment it is scheduled).
 */
function mttTone(value: number, rowUnits: number): string {
  const { earliest, latest } = mttRowLimits(rowUnits);
  if (value > latest || value < earliest || value < -rowUnits / 2) return 'text-red-400';
  if (value < 0) return 'text-emerald-300';
  if (value > 0) return 'text-yellow-300';
  return '';
}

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
  slots, activeStep, delayedSteps, transportPlaying, transportPaused,
  transportBusy, mode, queuedPatternIndex, onSelectPattern, linkedPad,
  recordedTakeTracks, onTrackViewed, onAuditionPad, look = 'default', openTool = null, recording = false, onReadyPads,
}: EditorProps) {
  // One TABLE view (Stage 4.4d-2): the selected pad's own table, or a free table from the pool.
  const [tableView, setTableView] = useState<'sound' | number>('sound');
  // ⇄ memory (2026-12-08): the last free table opened, so ⇄ can always flip back to it.
  const [lastFreeTable, setLastFreeTable] = useState<number | null>(null);
  useEffect(() => {
    if (typeof tableView === 'number') setLastFreeTable(tableView);
  }, [tableView]);
  const [tableId, setTableId] = useState<number | null>(null);
  const [trackIndex, setTrackIndex] = useState(() => projectController.getSelectedTrackIndex());
  const [selectedClearPadIds, setSelectedClearPadIds] = useState<string[]>([]);
  const [clearStatus, setClearStatus] = useState('');
  const [focusedPhraseStepIndex, setFocusedPhraseStepIndex] = useState<number | null>(null);
  const [focusedPadId, setFocusedPadId] = useState<string | null>(null);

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
  void tableId;
  const populatedPads = useMemo(() => Object.values(slots).filter((slot) => Boolean(slot.sampleKey || slot.buffer)), [slots]);
  // Each track's own row while playing (GRV drift, HOP, RMX, step 3b-2): the cursor follows the track on screen.
  const [trackRow, setTrackRow] = useState(-1);
  useEffect(() => trackerEngine.subscribeTrackRows((rows) => setTrackRow(rows[trackIndex] ?? -1)), [trackIndex]);
  const cursorStep = transportPlaying && trackRow >= 0 ? trackRow : activeStep;
  // Full view (3c): the editor owns the page so the LCD header can show and change it; FOLLOW
  // pages along with the playing step (M8 style) until a page is picked by hand.
  const full = look === 'lcd-full';
  const [fullPage, setFullPage] = useState(0);
  const [follow, setFollow] = useState(true);
  const pageCountNow = pattern ? phrasePages(pattern.length) : 1;
  const followPage = Math.min(pageCountNow - 1, Math.max(0, Math.floor(cursorStep / 16)));
  useEffect(() => {
    if (full && follow && transportPlaying && cursorStep >= 0) setFullPage(followPage);
  }, [full, follow, transportPlaying, cursorStep, followPage]);
  const shownPage = Math.min(fullPage, pageCountNow - 1);
  const pickPage = (next: number) => { setFollow(false); setFullPage(Math.max(0, Math.min(pageCountNow - 1, next))); };
  // The small phrase opens EUCLID and POCKET from its own keys (owner 2026-12-26); it has no pages and no tool line.
  const small = look === 'lcd';
  // Full view bottom line (3d): a bank in both orientations (owner 2026-12-25, landscape 2026-12-26). EDIT, EUCLID
  // and POCKET stay on it, and EUCLID's own settings (per pad, its own pad pick, separate from CLR ONLY; owner 2026-12-21) sit
  // over it.
  const [footTab, setFootPanel] = useState<'tools' | PhraseTool | 'clr'>(openTool ?? 'tools');
  const footPanel = small ? openTool ?? 'tools' : footTab;
  const pocketOpen = footPanel === 'pocket';
  // It works on the pad in use; < and > choose another until a pad is hit (step 4f).
  const [euclidPad, setEuclidPad] = useState<string | null>(null);
  const lastEuclidPad = useRef<string | null>(null);
  const padInUse = linkedPad?.padId ?? null;
  useEffect(() => setEuclidPad(null), [padInUse]);
  const [euclidSteps, setEuclidSteps] = useState(16);
  const [euclidHits, setEuclidHits] = useState(4);
  const [euclidRot, setEuclidRot] = useState(0);
  const [euclidTarget, setEuclidTarget] = useState<EuclidTarget>('phrase');
  const [euclidLoading, setEuclidLoading] = useState(false);
  // The nudge lane's zoom (owner 2026-12-26). Zoomed in it shows the focused step, so lane and rows stay on the same one.
  const [laneZoom, setLaneZoom] = useState<LaneZoom>('bar');
  const [pickedInLane, setPickedInLane] = useState(false);

  const handleFocusPhraseStepPad = (stepIndex: number, padId: string | null) => {
    setPickedInLane(false);
    setFocusedPhraseStepIndex(stepIndex);
    if (padId) setFocusedPadId(padId);
    const step = pattern?.tracks[trackIndex]?.steps[stepIndex];
    if (typeof step?.tableId === 'number') setTableId(step.tableId);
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

  // EUCLID pad: its own pick, else the pad in use. An empty pad says so and leaves EUCLID where it was, else on the
  // phrase's focused pad or the first loaded one.
  const loadedIds = populatedPads.map((slot) => slot.id);
  const euclidPadId = [euclidPad, padInUse, lastEuclidPad.current, focusedPadId, loadedIds[0]].find((id): id is string => Boolean(id && loadedIds.includes(id))) ?? null;
  useEffect(() => { lastEuclidPad.current = euclidPadId; }, [euclidPadId]);
  const emptyPad = padInUse && !euclidPad && !loadedIds.includes(padInUse) ? padInUse : null;
  const euclidOpen = footPanel === 'euclid' && euclidPadId !== null;
  // EUCLID opens on its pad's own track, and follows when the pad changes (owner 2026-12-23), as live pads
  // record there. A pad on AUTO (no track chosen) leaves the track on screen. Pads that share a track stack as usual. The T keys can still choose another track after.
  const euclidTrack = euclidOpen && euclidPadId ? projectController.assignedPadTrack(euclidPadId) : null;
  useEffect(() => {
    if (euclidTrack === null || euclidTrack === projectController.getSelectedTrackIndex()) return;
    projectController.setSelectedTrackIndex(euclidTrack);
    onTrackViewed?.(euclidTrack);
    // Only a pad change moves the view; a T key pressed afterwards stays.
  }, [euclidPadId, euclidTrack]);
  const euclidStepsNow = Math.min(euclidSteps, pattern.length);
  const euclidHitsNow = Math.min(euclidHits, euclidStepsNow);
  const euclidRotNow = Math.min(euclidRot, Math.max(0, euclidStepsNow - 1));
  // The groove this phrase plays, and where the track's POCKET puts each step on it.
  const songGroove = layGroove(normalizeGrooves(state.settings.grooves)[pattern.groove ?? state.settings.defaultGroove ?? 0], pattern);
  const feelBars = oddBars(pattern);
  const clockScale = state.settings.halfTime ? 2 : 1;
  const { pocket } = pattern.tracks[trackIndex];
  const feelAt = (step: number) => feelOffset(pocket, step, songGroove, clockScale, step, feelBars);
  /** How long a step lasts on this track, in MTT units: a nudge reaches that far. */
  const reachAt = (step: number) => (songGroove[step % songGroove.length] ?? 6) * MTT_PER_TICK + feelAt(step + 1) - feelAt(step);
  /** How far back PULL plays a hit of `step` that EUCLID rounded up by `pull`, in MTT units. */
  const pulledAt = (step: number, pull: number | undefined) => {
    if (!pocket?.pull || !pull) return 0;
    const { steps, loop: repeats } = pattern.tracks[trackIndex];
    const { reach, limit } = pullAt(pocket, step, songGroove, clockScale, leastPull(steps[step === 0 ? trackSteps(repeats, pattern.length) - 1 : step - 1]), step, feelBars);
    return -Math.min(limit, pull * reach);
  };
  const pullable = pattern.tracks[trackIndex].steps.slice(0, pattern.length).some((step) => (step.events?.length ? step.events.some((event) => event.pull !== undefined) : step.pull !== undefined));
  const plan = euclidPlan(euclidTarget, euclidStepsNow, euclidHitsNow, euclidRotNow, shownPage, pattern.length);
  const euclidPreview = Array.from({ length: pattern.length }, (_, step) => (plan.hits[step - plan.start] ? feelAt(step) + pulledAt(step, plan.pulls[step - plan.start]) : null));
  const track = pattern.tracks[trackIndex];
  // LOOP: this track's own length, or the phrase's.
  const loop = trackSteps(track.loop, pattern.length);
  // POCKET and EUCLID show the hits where the commands put them: on the pass heard now, or on the first one.
  const [laneHeld, setLaneHeld] = useState(false);
  const passShown = (full || small) && (pocketOpen || euclidOpen);
  const heard = useHeardPass(trackIndex, passShown && transportPlaying, laneHeld);
  // The project is changed in place, so this is worked out on every draw; it takes a fraction of a millisecond.
  const pass = (() => {
    if (!passShown) return null;
    const playing = heard.start?.patternIndex === patternIndex ? heard.start : null;
    const grooves = normalizeGrooves(state.settings.grooves);
    const id = pattern.groove ?? state.settings.defaultGroove ?? 0;
    const view = lanePass({
      start: playing ?? firstPass(patternIndex, { id, rows: songGroove }), trackIndex, pattern, grooves, songGroove: { id, rows: songGroove }, scale: clockScale,
      playsTrig: (trig, count) => passesTrig(trig, count, heard.fill), peek: (at, row, count) => trackerBridge.peekRow(patternIndex, at, row, count),
    });
    const rows = track.steps.slice(0, loop).map((step, index) => laneHits(view, index, step));
    const repeats = new Map(rows.flatMap(({ repeats: at }, index) => (at.length > 0 ? [[index, at] as const] : [])));
    return { view, hits: rows.flatMap(({ hits }) => hits), marks: laneMarks(view, track.steps, loop, playing !== null, repeats) };
  })();
  /** How long a step lasts on this pass, and where EUCLID's hits would play on it. */
  const passReach = (step: number) => pass?.view.rows[step]?.length ?? reachAt(step);
  const passPreview = euclidOpen && pass ? euclidPreview.map((at, step) => {
    const row = pass.view.rows[step];
    if (at === null || !row) return at;
    return row.at - pass.view.columnAt(step) - Math.min(row.limit, (plan.pulls[step - plan.start] ?? 0) * row.reach);
  }) : undefined;

  /** A change to EUCLID's settings takes the last APPLY's message away. */
  const euclidSet = <T,>(set: (value: T) => void) => (value: T) => { setClearStatus(''); set(value); };

  const applyEuclid = async () => {
    if (recording) return;
    const instrumentId = euclidPadId === null ? null : padIdToInstrumentId(euclidPadId);
    if (euclidPadId === null || instrumentId === null) return;
    // A stack is stamped from both its pads, so the pads already on the wanted steps have to be loaded too.
    const beside = plan.hits.flatMap((wanted, at) => (wanted ? getStackedPadIds(track.steps[plan.start + at]) : [])).filter((id) => id !== euclidPadId);
    const waiting = beside.length === 0 ? [] : [...new Set([euclidPadId, ...beside])].filter((id) => slots[id]?.sampleKey && !slots[id].buffer);
    let pads = slots;
    if (waiting.length > 0 && onReadyPads) {
      setEuclidLoading(true);
      setClearStatus(`LOADING ${waiting.join(' ')}`);
      try {
        pads = { ...slots, ...await onReadyPads(waiting) };
      } catch {
        setClearStatus(`COULD NOT LOAD ${waiting.join(' ')}: NOTHING WRITTEN`);
        return;
      } finally {
        setEuclidLoading(false);
      }
    }
    // While the song plays the hits go in on the next bar line, all at once (owner 2026-12-26).
    const write = () => {
      try {
        setClearStatus(writeHits(pads, euclidPadId, instrumentId));
      } catch (cause) {
        setClearStatus(cause instanceof Error ? cause.message.toUpperCase() : 'NOTHING WRITTEN');
      }
    };
    if (transportPlaying) setClearStatus(`${euclidPadId}: GOES IN ON THE NEXT BAR`);
    trackerEngine.atNextBar(`euclid ${patternIndex} ${trackIndex}`, write);
  };

  const writeHits = (pads: Record<string, PadSlot>, padId: string, instrumentId: number): string => {
    if (projectController.isTakeOpen()) return `${padId}: NOT WRITTEN, A TAKE IS RECORDING`;
    const skipped: string[] = [];
    const { placed, full } = projectController.applyEuclideanPattern(patternIndex, trackIndex, plan.hits, instrumentId, euclidStacker(pads, padId, instrumentId, skipped), {
      start: plan.start, pulls: plan.pulls, loop: euclidTarget === 'page' ? undefined : euclidTarget === 'loop' ? euclidStepsNow : null,
    });
    const looped = euclidTarget === 'loop' && euclidStepsNow < pattern.length;
    return [
      `${padId}: ${placed} NEW`,
      euclidTarget === 'page' ? `PAGE ${toHex(plan.start)}` : euclidTarget === 'phrase' ? 'WHOLE PHRASE'
        : looped ? `T${trackIndex + 1} LOOPS EVERY ${euclidStepsNow} STEPS` : `${euclidStepsNow} STEPS IS THE WHOLE PHRASE`,
      euclidTarget === 'phrase' && loop < pattern.length ? 'LOOP OFF' : '',
      euclidTarget === 'page' && plan.start + plan.hits.length > loop ? `SILENT PAST LOOP ${loop}` : '',
      full > skipped.length ? `${full - skipped.length} STEP FULL` : '',
      skipped.length > 0 ? `${skipped.length} SKIPPED: ${[...new Set(skipped)].join(', ')}` : '',
    ].filter(Boolean).join(' · ');
  };

  // The lane shows the focused step when zoomed in; from BAR it zooms onto the page in view.
  const laneStep = Math.min(pattern.length - 1, focusedPhraseStepIndex !== null && (laneZoom !== 'bar' || Math.floor(focusedPhraseStepIndex / 16) === shownPage)
    ? focusedPhraseStepIndex : shownPage * 16);
  const showLaneStep = (step: number, zoom: LaneZoom) => {
    const next = Math.max(0, Math.min(pattern.length - 1, step));
    setLaneZoom(zoom);
    setPickedInLane(true);
    setFocusedPhraseStepIndex(next);
    // The rows turn to its page, unless they are following the song.
    if (!(follow && transportPlaying)) setFullPage(Math.floor(next / 16));
  };
  const turnPage = (next: number) => {
    pickPage(next);
    if (laneZoom !== 'bar') showLaneStep(next * 16 + (laneStep % 16), laneZoom);
  };
  /** An MTT unit is 1/8 tick of the clock, whatever the groove. */
  const mttMs = 60000 / state.settings.bpm / 4 / MTT_PER_STEP;
  const nudgeHit = (hit: LaneHit, offset: number) => {
    projectController.setHitMtt(patternIndex, hit.step, trackIndex, hit.events, offset);
    // The rows' cursor goes along, unless that would move the lane from under the finger.
    if (laneZoom === 'beat' && beatAt(feelBars, hit.step).start === beatAt(feelBars, laneStep).start) showLaneStep(hit.step, 'beat');
    setClearStatus(offset === 0 ? `STEP ${toHex(hit.step)} IS ON TIME`
      : `STEP ${toHex(hit.step)}: MTT ${mttHex(offset)} · ${Math.round(Math.abs(offset) * mttMs)} MS ${offset < 0 ? 'EARLY' : 'LATE'}`);
  };
  const setPocket = (next: Pocket, done: boolean) => {
    setClearStatus('');
    projectController.setTrackPocket(patternIndex, trackIndex, next, done);
  };
  const turnTrack = (direction: 1 | -1) => {
    const next = (trackIndex + direction + pattern.tracks.length) % pattern.tracks.length;
    projectController.setSelectedTrackIndex(next);
    onTrackViewed?.(next);
  };
  const swingKeys = (
    <span className="phr-tools" role="group" aria-label="SWING and LEAN count in">
      {([false, true] as const).map((eighths) => (
        <button key={String(eighths)} type="button" className={(pocket?.eighths ?? false) === eighths ? 'on' : ''} aria-pressed={(pocket?.eighths ?? false) === eighths}
          onClick={() => setPocket({ ...pocket, eighths }, true)}>SWING {eighths ? '8THS' : '16THS'}</button>
      ))}
    </span>
  );
  const openTab = (tab: 'tools' | PhraseTool) => { setClearStatus(''); setFootPanel(tab); };
  const footHint = pocketOpen ? (small ? `ONLY T${trackIndex + 1} MOVES · SAVED WITH PHRASE ${String(patternIndex + 1).padStart(2, '0')}` : 'OUTLINE = THE STEP · SOLID = WHAT YOU HEAR') : euclidOpen
    ? (recording ? 'STOP RECORDING TO APPLY' : small ? 'SET STEPS, HITS AND ROT, THEN APPLY' : 'YELLOW = WHERE THE HITS WILL GO')
    : footPanel === 'euclid' ? 'NO PAD HAS A SAMPLE YET: LOAD ONE FOR EUCLID'
      : laneZoom === 'beat' ? 'DRAG A HIT TO NUDGE IT · TAP A STEP TO GO CLOSER' : laneZoom === 'step' ? 'DRAG THE HIT TO NUDGE IT · DOUBLE-TAP IT FOR 00' : null;

  const footMessage = <span className={`phr-foot-msg ${euclidOpen && emptyPad ? 'is-alert' : ''}`}>{euclidOpen && emptyPad ? <span role="alert">{emptyPad} IS EMPTY · EUCLID STAYS ON {euclidPadId}</span> : clearStatus && !(euclidOpen && recording) ? <span role="status">{clearStatus}</span> : footHint ?? <CommandHelpLine />}</span>;
  const loopKey = loop < pattern.length && (
    <button type="button" className="phr-loop" aria-label={`Track ${trackIndex + 1} loops every ${loop} steps. End the loop`}
      onClick={() => { projectController.setTrackLoop(patternIndex, trackIndex, null); setClearStatus(`T${trackIndex + 1} PLAYS THE WHOLE PHRASE`); }}>T{trackIndex + 1} LOOP {loop} · END</button>
  );

  return (
    // Touching the rows takes the bottom line's last message away, so the help for that cell can show.
    <section {...commandHelpHandlers} onPointerDownCapture={(event) => { if (full && clearStatus && event.target instanceof Element && event.target.closest('.phrase-grid-scroll')) setClearStatus(''); }}
      className={`${mode === 'phrase' ? 'phrase-panel' : 'table-panel'} ${look === 'lcd' ? 'phr-lcd phr-small' : full ? 'phr-lcd phr-full' : ''} ${small && (euclidOpen || pocketOpen) ? 'has-euclid' : ''} relative flex-1 min-h-0 flex flex-col gap-2 p-3 bg-[var(--bg-canvas)] border border-[var(--border-grid)] rounded-xl font-mono text-xs overflow-visible`}>
      <CommandHelpLine />
      <div className="phrase-toolbar flex flex-wrap items-center gap-2">
        <label className="control-block">TRK <select aria-label="Phrase track" className={fieldClass} value={trackIndex}
          onChange={(event) => {
            const nextTrack = Number(event.target.value);
            projectController.setSelectedTrackIndex(nextTrack);
            onTrackViewed?.(nextTrack);
          }}>
          {Array.from({ length: 8 }, (_, index) =>
            <option key={index} value={index}>{index + 1}{recordedTakeTracks?.has(index) ? ' *' : ''}</option>,
          )}
        </select></label>
        {recordedTakeTracks && recordedTakeTracks.size > 0 && (
          <>
            <span role="status" aria-label="Tracks with new recorded hits">REC →</span>
            {[...recordedTakeTracks].sort((a, b) => a - b).map((index) => (
              <button key={index} type="button" className={`${toolButton} border-amber-400 text-amber-300`}
                onClick={() => {
                  projectController.setSelectedTrackIndex(index);
                  onTrackViewed?.(index);
                }}>T{index + 1}</button>
            ))}
          </>
        )}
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
              <LengthOptions pattern={pattern} />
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
              const exists = (id: number | null): id is number => id !== null && tables.some((item) => item.id === id);
              // The focused step's free table wins; otherwise the last free table opened.
              const swapTo: 'sound' | number | null = tableView === 'sound'
                ? (exists(stepFreeTable) ? stepFreeTable : exists(lastFreeTable) ? lastFreeTable : null)
                : 'sound';
              return (
                <>
                  <button type="button" className={buttonClass} disabled={swapTo === null}
                    aria-label={swapTo === 'sound' ? 'Switch to the sound table' : swapTo === null ? 'Open or make a free table first' : `Switch to ${freeTableLabel(swapTo)}`}
                    onClick={() => { if (swapTo !== null) setTableView(swapTo); }}>⇄</button>
                  <button type="button" className={buttonClass}
                    aria-label={focusedPhraseStepIndex === null ? 'New free table' : `New free table in the TBX of step ${focusedPhraseStepIndex + 1}`}
                    onClick={() => {
                      const id = projectController.createTable(trackIndex);
                      // TBX has its own column, so the step keeps any TBL it has.
                      if (focusedPhraseStepIndex !== null && focusedStep) {
                        projectController.updateStep(patternIndex, focusedPhraseStepIndex, { tableId: id }, trackIndex);
                      }
                      setTableView(id);
                    }}>＋</button>
                </>
              );
            })()}
          </>
        )}
      </div>

      <div className="multi-pad-clear-scope flex flex-wrap items-center gap-1 text-[10px]" aria-label="Clear only these pads">
        <span className="text-zinc-400 mr-1">CLR ONLY:</span>
        {populatedPads.length === 0 ? (
          <span className="text-zinc-500">ALL (NO LOADED PADS)</span>
        ) : (
          populatedPads.map((slot) => {
            const active = selectedClearPadIds.includes(slot.id);
            return (
              <button key={slot.id} type="button" aria-pressed={active} aria-label={`Clear only pad ${slot.id}`}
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
            CLR ONLY: ALL
          </button>
        )}
        {clearStatus && <span role="status" className="text-amber-300 ml-1">{clearStatus}</span>}
      </div>

      {full && mode === 'phrase' && (
        <FullHead pattern={pattern} patternIndex={patternIndex} queuedPatternIndex={queuedPatternIndex}
          patterns={state.tracker.patterns} onSelectPattern={onSelectPattern} trackIndex={trackIndex} slots={slots}
          transportBusy={transportBusy} page={shownPage} onPage={turnPage} follow={follow} onFollow={() => setFollow((on) => !on)}
          cursorStep={transportPlaying ? cursorStep : focusedPhraseStepIndex ?? -1}
          recordedTakeTracks={recordedTakeTracks} onTrack={(next) => { projectController.setSelectedTrackIndex(next); onTrackViewed?.(next); }}
          songGroove={songGroove} feelAt={feelAt} pulledAt={pulledAt} reachAt={passReach} preview={passPreview} passHits={pass?.hits} marks={pass?.marks} ticksIn={pass?.view.ticksIn} onHold={setLaneHeld} loop={loop} playing={transportPlaying}
          zoom={laneZoom} laneStep={laneStep} mttMs={mttMs} onLaneZoom={(zoom) => (zoom === 'bar' ? setLaneZoom('bar') : showLaneStep(laneStep, zoom))}
          onLaneStep={showLaneStep} onNudge={nudgeHit} />
      )}
      {mode === 'phrase' ? (
        <PhraseRows
          key={`${pattern.id}-${trackIndex}-${pattern.length}`}
          pattern={pattern} patternIndex={patternIndex} trackIndex={trackIndex} slots={slots}
          reachAt={reachAt}
          activeStep={cursorStep} playing={transportPlaying} delayedSteps={delayedSteps}
          transportBusy={transportBusy} focusedStepIndex={focusedPhraseStepIndex}
          focusedPadId={focusedPadId} onFocusStepPad={handleFocusPhraseStepPad} follow={follow} allSteps={look === 'lcd'}
          page={full ? shownPage : undefined} loop={loop} toolOpen={full && (euclidOpen || pocketOpen)} pickedInLane={pickedInLane} onReadyPads={onReadyPads}
        />
      ) : tableView === 'sound' ? (
        effectiveLinkedPad ? (
          <InstrumentTableEditor key={effectiveLinkedPad.padId}
            target={{ kind: 'pad', padId: effectiveLinkedPad.padId, padName: effectiveLinkedPad.name }}
            auditionPadId={effectiveLinkedPad.padId} onAudition={onAuditionPad} />
        ) : (
          <p className="text-zinc-400">Select a pad to edit its sound table.</p>
        )
      ) : selectedFree ? (
        <InstrumentTableEditor key={`free-${selectedFree.id}`} target={{ kind: 'free', tableId: selectedFree.id }}
          auditionPadId={effectiveLinkedPad?.padId} onAudition={onAuditionPad} />
      ) : (
        <p className="text-zinc-400">Create a reusable table, then assign it to a phrase step.</p>
      )}
      {(full || small) && mode === 'phrase' && euclidOpen && euclidPadId && (
        <EuclidPanel padId={euclidPadId} padName={slots[euclidPadId]?.name ?? ''} trackIndex={trackIndex} length={pattern.length}
          steps={euclidStepsNow} hits={euclidHitsNow} rot={euclidRotNow} target={euclidTarget} pages={full} busy={recording || euclidLoading}
          onPad={euclidSet((direction: 1 | -1) => setEuclidPad(loadedIds[(loadedIds.indexOf(euclidPadId) + direction + loadedIds.length) % loadedIds.length] ?? euclidPadId))}
          onSteps={euclidSet((next: number) => { setEuclidSteps(next); setEuclidHits((hitsNow) => Math.min(hitsNow, next)); })}
          onHits={euclidSet(setEuclidHits)} onRot={euclidSet(setEuclidRot)} onTarget={euclidSet(setEuclidTarget)} onApply={() => { void applyEuclid(); }} />
      )}
      {(full || small) && mode === 'phrase' && pocketOpen && (
        <PocketPanel trackIndex={trackIndex} sound={trackSound(pattern, trackIndex, slots)} pocket={pocket ?? {}} pullable={pullable} unitMs={mttMs * clockScale} onTrack={turnTrack} onPocket={setPocket} charge={pass?.view.charge ?? null} />
      )}
      {small && mode === 'phrase' && openTool && <div className="phr-foot" aria-label={`${openTool.toUpperCase()} message`}>{pocketOpen && swingKeys}{loopKey}{footMessage}</div>}
      {full && mode === 'phrase' && (
        <div className="phr-foot" aria-label="Phrase tools">
          <span className="phr-bank" role="group" aria-label="Phrase tool bank">
            <button type="button" className={euclidOpen || pocketOpen ? '' : 'on'} aria-pressed={!euclidOpen && !pocketOpen} onClick={() => openTab('tools')}>EDIT</button>
            <button type="button" className={euclidOpen ? 'on' : ''} aria-pressed={euclidOpen} onClick={() => openTab('euclid')}>EUCLID</button>
            <button type="button" className={pocketOpen ? 'on' : ''} aria-pressed={pocketOpen} onClick={() => openTab('pocket')}>POCKET</button>
          </span>
          {footPanel === 'clr' ? (
            <span className="phr-tools phr-pick">
              <span>CLR ONLY:</span>
              <button type="button" className={selectedClearPadIds.length === 0 ? 'on' : ''} aria-pressed={selectedClearPadIds.length === 0}
                onClick={() => { setSelectedClearPadIds([]); setClearStatus(''); }}>ALL</button>
              {populatedPads.map((slot) => (
                <button key={slot.id} type="button" className={selectedClearPadIds.includes(slot.id) ? 'on' : ''} aria-pressed={selectedClearPadIds.includes(slot.id)}
                  aria-label={`Clear only pad ${slot.id}`} onClick={() => toggleClearPad(slot.id)}>{slot.id}</button>
              ))}
              <button type="button" onClick={() => setFootPanel('tools')}>DONE</button>
            </span>
          ) : (
            <>
              {pocketOpen && swingKeys}
              {!euclidOpen && !pocketOpen && (
                <span className="phr-tools">
                  <button type="button" aria-label="New phrase" disabled={transportBusy} onClick={() => projectController.createPattern()}>+PHR</button>
                  <button type="button" className={rerollFlash ? 'on' : ''}
                    aria-label={`Re-roll this phrase's random seed (CHA, NTH, RND); seed ends ${seedTag}`} onClick={reroll}>RE-ROLL {seedTag}</button>
                  <button type="button" disabled={transportBusy} aria-label={selectedClearPadIds.length > 0 ? 'Clear selected pads in phrase' : 'Clear full phrase'}
                    onClick={handleClearPhrase}>CLR PHR</button>
                  <button type="button" aria-expanded={false} onClick={() => setFootPanel('clr')}>CLR ONLY: <b>{selectedClearPadIds.length ? selectedClearPadIds.join('+') : 'ALL'}</b></button>
                </span>
              )}
              {loopKey}
              {footMessage}
            </>
          )}
        </div>
      )}
    </section>

  );
}

function PhraseRows({
  pattern, patternIndex, trackIndex, slots, reachAt, activeStep, playing, delayedSteps,
  transportBusy, focusedStepIndex, focusedPadId, onFocusStepPad, allSteps = false, page: controlledPage, follow = false,
  loop, toolOpen = false, pickedInLane = false, onReadyPads,
}: {
  pattern: Pattern; patternIndex: number; trackIndex: number; slots: Record<string, PadSlot>;
  /** The song groove's rows (ticks), for the MTT range warning. */
  /** How long a step lasts on this track, in MTT units (its groove row, or its POCKET). */
  reachAt: (step: number) => number;
  activeStep: number; playing: boolean; delayedSteps: readonly boolean[];
  transportBusy: boolean; focusedStepIndex: number | null; focusedPadId: string | null;
  onFocusStepPad: (stepIndex: number, padId: string | null) => void;
  /** Every step in one scroll (the panel's PHRASE overlay) instead of 16-step pages. */
  allSteps?: boolean;
  /** The full view's page (3c), set from its LCD header; otherwise the rows keep their own. */
  page?: number;
  /** The full view's FOLLOW: the playing row is kept in sight. */
  follow?: boolean;
  /** Steps this track plays before it repeats (LOOP); the rows past it are silent and dim. */
  loop: number;
  /** EUCLID's or POCKET's controls are up (full view); in landscape they lie over the last rows. */
  toolOpen?: boolean;
  /** The focused step was picked in the nudge lane, so the cursor goes to its MTT. */
  pickedInLane?: boolean;
  onReadyPads?: EditorProps['onReadyPads'];
}) {
  const [ownPage, setPage] = useState(0);
  const page = controlledPage ?? ownPage;
  /** Stack editing (Stage 4.6c): the stacked step whose pads are open for editing. */
  const [openStack, setOpenStack] = useState<number | null>(null);
  const [euclideanOpen, setEuclideanOpen] = useState(false);
  const [euclideanSteps, setEuclideanSteps] = useState<number>(pattern.length);
  const [euclideanHits, setEuclideanHits] = useState(Math.min(4, pattern.length));
  const [euclideanRotation, setEuclideanRotation] = useState(0);
  const steps = pattern.tracks[trackIndex].steps;
  // The LCD views draw list cells as short text with hold-and-drag; the small one scrolls, so its drags start with a hold.
  const lcd = allSteps || controlledPage !== undefined;
  // The cell touched last: > and < stand around it (step 4f).
  const [touched, setTouched] = useState<string | null>(null);
  const cursor = usePhraseCursor(lcd, focusedStepIndex, `${page} ${openStack ?? ''}`, pickedInLane ? MTT_COLUMN : undefined);
  // Full view: the row being edited stays clear of the SOUND and pads popups. While the song plays the grid holds
  // still (owner 2026-12-26: it slid a row a step); the step lane shows the playing step.
  const spare = useRowClear(cursor.grid, controlledPage !== undefined, playing ? null : cursor.row, page,
    `${toolOpen ? 'tool' : ''}${pickedInLane ? ' lane' : ''}`);
  const cell = (id: string, select: React.ReactElement<React.SelectHTMLAttributes<HTMLSelectElement>>, pick: Omit<DragPickProps, 'children' | 'hold' | 'marked' | 'onTouch'>) =>
    (lcd ? <DragPick {...pick} hold={allSteps} marked={touched === id} onTouch={() => setTouched(id)}><LightSelect value={String(select.props.value ?? '')}>{select}</LightSelect></DragPick> : select);
  const firstLoadedPad = Object.values(slots).find((slot) => slot.sampleKey)?.id;
  const pads = Object.values(slots).filter((slot) => slot.sampleKey);
  const pageCount = phrasePages(pattern.length);
  const bars = oddBars(pattern);
  const soundTables = listSoundTables();
  const freeTables = projectController.getTables();
  // INST's drop-down: the loaded pads by bank, with their sample names.
  const padGroups: PickGroup[] = [...new Set(pads.map((pad) => pad.id.slice(0, 1)))].map((bank) => ({
    label: `BANK ${bank}`, items: pads.filter((pad) => pad.id.startsWith(bank)).map((pad) => ({ value: pad.id, code: lcdPad(pad.id), name: pad.name })),
  }));
  const fxChoices = useMemo(() => [dragCodes(1), dragCodes(2), dragCodes(3)], []);

  const toggleStep = (index: number) => {
    const step = steps[index];
    const active = step && step.instrumentId !== null && step.note !== '---' && step.note !== 'OFF';
    if (active) {
      // S5: clearing a step clears its whole row (FX, TBL/X, COND and stacked hits too).
      projectController.clearStepRows(patternIndex, [index], trackIndex);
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
  };

  return (
    <div ref={cursor.grid} className="phrase-grid-scroll phrase-sequencer-list flex-1 min-h-0" aria-label="Vertical phrase steps" onPointerDownCapture={cursor.onPointerDownCapture}>
      {cursor.box && (
        <span className="phrase-cursor" aria-hidden="true" style={{ top: cursor.box.top, height: cursor.box.height, left: cursor.box.left, width: cursor.box.right - cursor.box.left }}>
          {/* The font's own tall, bold > and < for the cursor. */}
          <b>{'\uE001'}</b><b>{'\uE002'}</b>
        </span>
      )}
      <div className="phrase-grid-header phrase-sequencer-grid" style={PHRASE_GRID_TEMPLATE}>
        <span>STEP</span><span title="MTT: 1/8 ticks (30 = a straight step). 01-7F late, FF-80 early, up to one step of the row. Red: past the row, or more than half a row early.">MTT</span><span>TBL</span><span>TBX</span><span>NOTE</span><span>INST / POLY</span>
        <span>VOL</span><span>FX1</span><span>FX2</span><span>FX3</span><span>COND</span>
      </div>
      {(allSteps ? steps.slice(0, pattern.length) : steps.slice(page * 16, Math.min(pattern.length, page * 16 + 16))).map((step, row) => {
        const index = allSteps ? row : page * 16 + row;
        const stackedPadIds = getStackedPadIds(step);
        const padId = stackedPadIds[0] ?? null;
        const isPolyStacked = (step.events?.length ?? 0) > 1 || stackedPadIds.length > 1;
        const active = padId !== null && step.note !== '---' && step.note !== 'OFF';
        const occupied = Boolean(step.instrumentId !== null || (step.note && step.note !== '---'));
        const isCurrent = activeStep === index;
        const isFocusedRow = focusedStepIndex === index;
        const isGrooveSubAccent = playing && isCurrent && Boolean(delayedSteps[rowInBar(index, pattern.length, bars)]);
        const fx1 = normalizeVoiceFx(step.fx);
        const fx2 = normalizeVoiceFx(step.fx2);
        const fx3 = normalizePunchFx3(step.fx3);
        const microOffset = clampSubtickOffset(step.subTickOffset);
        const rowUnits = reachAt(index);
        // MTT works on any row with something in it (Stage 6 step 4): a hit, OFF, a bare note or FX.
        const rowUsed = Boolean(padId) || (typeof step.note === 'string' && step.note.trim() !== '' && step.note !== '---')
          || [step.fx, step.fx2, step.fx3].some((code) => typeof code === 'string' && code !== '');
        const stackSummary = step.events && step.events.length > 1
          ? step.events.slice(0, 2).map((ev) => instrumentIdToPadId(ev.instrumentId ?? ev.padId) ?? '?').join('/')
          : stackedPadIds.slice(0, 2).join('/');
        const sliceInputs = (hitPadId: string | null, note: string, ev?: StepEvent, primary = false) => {
          const markers = hitPadId ? slots[hitPadId]?.sliceMarkers : undefined;
          const sliceCount = markers && markers.length >= 2 ? markers.length - 1 : 0;
          const realNote = /^[A-G][-#]\d$/i.test(note.trim());
          return {
            commandSlice: samplerCommands([
              [ev?.fx ?? (primary ? step.fx : undefined), ev?.fxValue ?? (primary ? step.fxValue : undefined)],
              [ev?.fx2 ?? (primary ? step.fx2 : undefined), ev?.fx2Value ?? (primary ? step.fx2Value : undefined)],
              [ev?.fx3 ?? (primary ? step.fx3 : undefined), ev?.fx3Value ?? (primary ? step.fx3Value : undefined)],
            ]).sli,
            storedSlice: ev?.sliceIndex ?? (primary ? step.sliceIndex : undefined),
            sliceNotes: Boolean(hitPadId && projectController.getState().sampler.pads[hitPadId]?.sliceNotes),
            noteOffset: realNote ? noteToSemitoneOffset(note) : undefined,
            sliceCount,
          };
        };
        const sliceForHit = (hitPadId: string | null, note: string, ev?: StepEvent, primary = false) =>
          plannedSlice(sliceInputs(hitPadId, note, ev, primary));
        // S5: tapping a red "--" says why that hit is silent.
        const explainSilent = (hitPadId: string | null, note: string, ev?: StepEvent, primary = false) =>
          showHelpMessage(`${hitPadId ?? 'Pad'}: ${silentSliceReason(sliceInputs(hitPadId, note, ev, primary))}`);
        const slice = active ? sliceForHit(padId, step.events?.[0]?.note ?? step.note, step.events?.[0], true) : undefined;

        const stackEvents = isPolyStacked && Array.isArray(step.events) ? step.events : [];
        const pickTbl = (value: string) => projectController.updateStep(patternIndex, index, { tbl: value === '' ? null : Number(value) }, trackIndex);
        const pickTbx = (value: string) => projectController.updateStep(patternIndex, index, { tableId: value === '' ? null : Number(value) }, trackIndex);
        const pickNote = (value: string) => projectController.updateStep(patternIndex, index, { note: value }, trackIndex);
        const pickFx1 = (value: string) => {
          const nextFx = normalizeVoiceFx(value);
          projectController.updateStep(patternIndex, index, { fx: nextFx, fxValue: startValue(nextFx, step.fxValue) }, trackIndex);
        };
        const pickFx2 = (value: string) => {
          const nextFx2 = normalizeVoiceFx(value);
          projectController.updateStep(patternIndex, index, { fx2: nextFx2, fx2Value: startValue(nextFx2, step.fx2Value) }, trackIndex);
        };
        const pickFx3 = (value: string) => {
          const nextFx3 = normalizePunchFx3(value);
          projectController.updateStep(patternIndex, index, { fx3: nextFx3, fx3Value: startValue(nextFx3, step.fx3Value) }, trackIndex);
        };
        const pickCond = (value: string) => projectController.updateStep(patternIndex, index, {
          trig: value === 'FILL' ? { fillOnly: true } : value ? { cycleCondition: value } : undefined,
        }, trackIndex);
        const stepName = toHex(index % 16, 1);
        const pickInst = (value: string) => {
          const nextPadId = value || null;
          const nextInstrument = nextPadId ? padIdToInstrumentId(nextPadId) : null;
          // Stacking rules (2026-12-08): a different pad on a filled step joins the stack under
          // the primary; clearing the pad of a stacked step removes only the primary hit.
          if (active && padId && nextPadId && nextInstrument !== null && nextPadId !== padId) {
            const stackWith = (pads: Record<string, PadSlot>): boolean => {
              const stack = euclidStacker(pads, nextPadId, nextInstrument)(index, step);
              if (!stack) return false;
              projectController.addStepEvent(patternIndex, index, trackIndex, { ...stack.added, note: step.note }, stack.seed);
              onFocusStepPad(index, nextPadId);
              return true;
            };
            // After a reload a pad's audio loads on first use, and a stack is stamped from both pads' audio.
            const waiting = [padId, nextPadId].filter((id) => slots[id]?.sampleKey && !slots[id].buffer);
            if (waiting.length > 0 && onReadyPads) {
              onReadyPads(waiting).then((pads) => { if (!stackWith({ ...slots, ...pads })) showHelpMessage(`${nextPadId} COULD NOT JOIN THIS STEP`); })
                .catch(() => showHelpMessage(`COULD NOT LOAD ${waiting.join(' ')}: STEP LEFT AS IT WAS`));
              return;
            }
            if (stackWith(slots)) return;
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
        };
        // Dragging INST changes which pad this hit plays (note, VOL and FX stay); picking a pad from the
        // list still stacks it. A stacked step is edited pad by pad (▾), so its INST does not drag.
        const dragPad = (nextPadId: string) => {
          projectController.updateStep(patternIndex, index, {
            instrumentId: padIdToInstrumentId(nextPadId),
            note: step.note && step.note !== '---' ? step.note : 'C-4',
          }, trackIndex);
          onFocusStepPad(index, nextPadId);
        };
        const cond = step.trig?.fillOnly ? 'FILL' : step.trig?.cycleCondition ?? '';
        return (
          <React.Fragment key={index}>
          <div
            className={`phrase-row phrase-sequencer-grid ${index >= loop ? 'is-past-loop' : ''} ${isFocusedRow ? 'is-focused ring-1 ring-emerald-400/60' : ''} ${isCurrent ? 'is-playing' : ''} ${playing && isCurrent && delayedSteps[rowInBar(index, pattern.length, bars)] ? 'is-groove-pulse' : ''} ${isGrooveSubAccent ? 'is-groove-subaccent border-rose-500/80 bg-rose-950/20' : ''}`}
            style={PHRASE_GRID_TEMPLATE} data-row={index} data-step={index + 1} data-poly-count={step.events?.length ?? stackedPadIds.length}
            data-poly-stack={isPolyStacked ? stackSummary : undefined}
            onClick={() => { if (padId) onFocusStepPad(index, padId); }}
          >
            <div className="flex items-center gap-1 min-w-0">
              <span aria-hidden="true" data-poly-notch={isPolyStacked ? 'true' : undefined}
                className={`w-1.5 h-5 rounded-sm shrink-0 ${isPolyStacked ? 'bg-amber-400' : 'bg-transparent'}`} />
              <button type="button" aria-label={`Phrase step ${index + 1}`} aria-pressed={active}
                disabled={transportBusy && !occupied}
                onClick={(e) => { e.stopPropagation(); toggleStep(index); }}
                className={`phrase-step-toggle shrink-0 ${(bars ? bars.beats[index] : index % 4 === 0) ? 'is-beat' : ''} ${active ? 'is-active' : ''} ${isGrooveSubAccent ? 'text-rose-300 border-rose-500' : ''}`}>
                {lcd ? toHex(index % 16, 1) : stepNumber(index)}
              </button>
              {slice !== undefined && (slice === null ? (
                <button type="button" className="text-[8px] font-bold tabular-nums shrink-0 text-rose-400 underline decoration-dotted"
                  aria-label={`Step ${index + 1} is past the last slice: silent. Tap to see why.`}
                  onClick={(event) => { event.stopPropagation(); explainSilent(padId, step.events?.[0]?.note ?? step.note, step.events?.[0], true); }}>
                  --
                </button>
              ) : (
                <span className="text-[8px] font-bold tabular-nums shrink-0 text-amber-300" aria-label={`Step ${index + 1} plays slice ${slice}`}>
                  {sliceTag(slice)}
                </span>
              ))}
            </div>
            {/* MTT (Stage 6 step 3c, was SUB; groove parity A2): 1/8 ticks, M8 wrapped hex (01-7F late, FF-80 early),
                drag up / down for half a tick at a time, sideways for one 1/8 tick, and release to set it; double-tap resets to 00, long-press types it. */}
            <div className="phrase-microtiming-control flex items-center justify-center min-w-0" aria-label={`Phrase MTT step ${index + 1}`}
              onClick={(e) => e.stopPropagation()}>
              <NudgeValue label={`Step ${index + 1} MTT`} value={microOffset} min={MTT_EARLIEST} max={MTT_LATEST} defaultValue={0} digits={2}
                format={mttHex} parse={parseMtt} valueClassName={mttTone(microOffset, rowUnits)}
                disabled={!rowUsed}
                // The step saves once, on release, so a drag is one undo step.
                onChange={() => undefined}
                onEditEnd={(value) => applyMicroOffset(index, value)} />
            </div>
            {/* TBL (this hit uses another table) and TBX (a free table held on the track until TBX 00)
                have their own columns since 2026-12-13, so a step can hold both. */}
            {cell(`${index}.tbl`,
            <select aria-label={`Phrase TBL step ${index + 1}`} className={fieldClass}
              value={typeof step.tbl === 'number' ? String(step.tbl) : ''}
              data-filled={typeof step.tbl === 'number' ? 'true' : undefined}
              disabled={!padId && typeof step.tbl !== 'number'}
              title="TBL: this hit uses another table instead of its sound's own (needs a hit)."
              onChange={(e) => pickTbl(e.target.value)}>
              <option value="">---</option>
              {soundTables.map((item) => <option key={`l${item.number}`} value={String(item.number)}>{item.label}</option>)}
              {freeTables.map((t) => <option key={`l${t.id}`} value={String(freeTableNumber(t.id))}>{freeTableLabel(t.id)}</option>)}
            </select>, {
              value: typeof step.tbl === 'number' ? String(step.tbl) : '', filled: typeof step.tbl === 'number', onPick: pickTbl,
              choices: !padId && typeof step.tbl !== 'number' ? [] : ['', ...soundTables.map((item) => String(item.number)), ...freeTables.map((t) => String(freeTableNumber(t.id)))],
              menu: () => ({ title: `TBL · STEP ${stepName}`, tone: 'var(--ph-text)', top: [EMPTY_ITEM], groups: [
                ...(soundTables.length ? [{ label: 'SOUND TABLES', items: soundTables.map((item) => ({ value: String(item.number), code: lcdPad(item.label), name: slots[item.label]?.name })) }] : []),
                ...(freeTables.length ? [{ label: 'FREE TABLES', items: freeTables.map((t) => ({ value: String(freeTableNumber(t.id)), code: freeTableLabel(t.id) })) }] : []),
              ] }),
              format: (value) => (value === '' ? '---' : soundTables.find((item) => String(item.number) === value)?.label ?? `T${value}`),
            })}
            {cell(`${index}.tbx`,
            <select aria-label={`Phrase TBX step ${index + 1}`} className={fieldClass}
              value={typeof step.tableId === 'number' ? String(step.tableId) : ''}
              data-filled={typeof step.tableId === 'number' ? 'true' : undefined}
              title="TBX: a free table runs on this track's hits from here until TBX 00 (any step)."
              onChange={(e) => pickTbx(e.target.value)}>
              <option value="">---</option>
              <option value="0">00 · stop</option>
              {freeTables.map((t) => <option key={`x${t.id}`} value={String(t.id)}>{freeTableLabel(t.id)}</option>)}
            </select>, {
              value: typeof step.tableId === 'number' ? String(step.tableId) : '', filled: typeof step.tableId === 'number', onPick: pickTbx,
              choices: ['', '0', ...freeTables.map((t) => String(t.id))],
              menu: () => ({ title: `TBX · STEP ${stepName}`, tone: 'var(--ph-text)', top: [EMPTY_ITEM, { value: '0', code: '00', name: 'Stop' }],
                groups: freeTables.length ? [{ label: 'FREE TABLES', items: freeTables.map((t) => ({ value: String(t.id), code: freeTableLabel(t.id) })) }] : [] }),
              format: (value) => (value === '' ? '---' : value === '0' ? '00' : freeTableLabel(Number(value))),
            })}
            {cell(`${index}.note`,
            <select aria-label={`Phrase note step ${index + 1}`} className={fieldClass} value={step.note || '---'}
              data-filled={step.note && step.note !== '---' ? 'true' : undefined}
              onChange={(e) => pickNote(e.target.value)}>
              <option value="---">---</option>
              {Array.from({ length: 72 }, (_, i) => noteName(i + 24)).map((note) => <option key={note} value={note}>{note}</option>)}
              <option value="OFF">OFF</option>
            </select>, {
              // A drag moves through the notes only, so it can never empty a step or turn it into OFF.
              value: step.note || '---', filled: Boolean(step.note && step.note !== '---'), onPick: pickNote,
              choices: DRAG_NOTES, startAt: 'C-4', format: (value) => value,
              menu: () => ({ title: `NOTE · STEP ${stepName}`, tone: 'var(--ph-text)', layout: 'notes', top: [{ value: '---', code: '---', name: 'Empty' }, NOTE_OFF], groups: NOTE_GROUPS }),
            })}
            <div className="phrase-poly-inst-cell flex items-center gap-1 min-w-0" data-poly-stacked={isPolyStacked ? 'true' : undefined}>
              {cell(`${index}.inst`,
              <select aria-label={`Phrase instrument step ${index + 1}`} className={`${fieldClass} flex-1 min-w-0`} value={padId ?? ''} disabled={transportBusy}
                data-filled={padId !== null ? 'true' : undefined}
                onChange={(e) => pickInst(e.target.value)}>
                <option value="">---</option>
                {pads.map((pad) => <option key={pad.id} value={pad.id}>{pad.id}</option>)}
              </select>, {
                value: padId ?? '', filled: padId !== null, onPick: dragPad,
                choices: transportBusy || isPolyStacked ? [] : pads.map((pad) => pad.id), startAt: focusedPadId ?? firstLoadedPad, format: lcdPad,
                disabled: transportBusy, onChoose: pickInst,
                menu: () => ({ title: `INST · STEP ${stepName}`, tone: 'var(--ph-inst)', top: [EMPTY_ITEM], groups: padGroups }),
              })}
              {isPolyStacked && (
                <div className="phrase-poly-badges flex items-center gap-0.5 shrink-0" aria-label={`Stacked pads step ${index + 1}`}>
                  <button type="button" aria-expanded={openStack === index} disabled={stackEvents.length === 0}
                    aria-label={`${openStack === index ? 'Close' : 'Edit'} each pad in the stack on step ${index + 1}`}
                    onClick={(e) => { e.stopPropagation(); setOpenStack(openStack === index ? null : index); }}
                    className="px-1 py-0.5 text-[9px] font-bold text-amber-200 bg-amber-950/70 border border-amber-500/50 rounded">
                    {openStack === index ? '▴' : '▾'} {lcd ? lcdPad(stackedPadIds[1] ?? padId ?? '') : stackSummary}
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
            {/* VOL is an M8 hex cell (step 6 leftover, owner 2026-12-16): 00-7F, drag to edit (saves once on
                release, one undo step), double-tap back to 7F. A closed stack also shows its second hit's VOL. */}
            <div className={`phrase-inline-volume flex items-center justify-center gap-0.5 min-w-0 ${occupied ? 'has-value' : ''}`}
              aria-label={`Phrase volume step ${index + 1}`} onClick={(e) => e.stopPropagation()}>
              <NudgeValue label={`Step ${index + 1} VOL`} value={step.velocity ?? 127} min={0} max={127} defaultValue={127} digits={2}
                format={lcd && !padId ? () => '--' : undefined}
                disabled={!padId}
                onChange={() => undefined}
                onEditEnd={(value) => projectController.updateStep(patternIndex, index, { velocity: value }, trackIndex)}
                onReset={() => projectController.updateStep(patternIndex, index, { velocity: 127 }, trackIndex)} />
              {stackEvents.length > 1 && openStack !== index && (
                <span className="tabular-nums text-amber-300/80 shrink-0" aria-label={`${stackEvents.length - 1} more stacked: VOL ${stackEvents.slice(1).map((ev) => toHex(ev.velocity)).join(', ')}`}>
                  ·{stackEvents.slice(1).map((ev) => toHex(ev.velocity)).join('·')}
                </span>
              )}
            </div>
            <div className="flex items-center gap-0.5 min-w-0">
              {cell(`${index}.fx1`,
              <select aria-label={`Phrase FX1 step ${index + 1}`} className={`${fieldClass} flex-1`} value={fx1} data-filled={fx1 !== 'OFF' ? 'true' : undefined}
                onChange={(e) => pickFx1(e.target.value)}>
                <CommandOptions place="phrase" column={1} />
              </select>, { value: fx1, filled: fx1 !== 'OFF', onPick: pickFx1, onPreview: showCommandHelp, choices: fxChoices[0], format: lcdCode,
                menu: () => ({ title: `FX1 · STEP ${stepName}`, tone: 'var(--ph-fx1)', top: FX_TOP, groups: FX_GROUPS[1] }) })}
              {fx1 !== 'OFF' && <CommandValue place="phrase" code={fx1} value={step.fxValue} label={`Phrase FX1 step ${index + 1}`}
                onChange={(value) => projectController.updateStep(patternIndex, index, { fxValue: value }, trackIndex)} />}
            </div>
            <div className="flex items-center gap-0.5 min-w-0">
              {cell(`${index}.fx2`,
              <select aria-label={`Phrase FX2 step ${index + 1}`} className={`${fieldClass} flex-1`} value={fx2} data-filled={fx2 !== 'OFF' ? 'true' : undefined}
                onChange={(e) => pickFx2(e.target.value)}>
                <CommandOptions place="phrase" column={2} />
              </select>, { value: fx2, filled: fx2 !== 'OFF', onPick: pickFx2, onPreview: showCommandHelp, choices: fxChoices[1], format: lcdCode,
                menu: () => ({ title: `FX2 · STEP ${stepName}`, tone: 'var(--ph-fx2)', top: FX_TOP, groups: FX_GROUPS[2] }) })}
              {fx2 !== 'OFF' && <CommandValue place="phrase" code={fx2} value={step.fx2Value} label={`Phrase FX2 step ${index + 1}`}
                onChange={(value) => projectController.updateStep(patternIndex, index, { fx2Value: value }, trackIndex)} />}
            </div>
            <div className="flex items-center gap-0.5 min-w-0">
              {cell(`${index}.fx3`,
              <select aria-label={`Phrase FX3 step ${index + 1}`} className={`${fieldClass} flex-1`} value={fx3} data-filled={fx3 !== 'OFF' ? 'true' : undefined}
                onChange={(e) => pickFx3(e.target.value)}>
                <CommandOptions place="phrase" column={3} />
              </select>, { value: fx3, filled: fx3 !== 'OFF', onPick: pickFx3, onPreview: showCommandHelp, choices: fxChoices[2], format: lcdCode,
                menu: () => ({ title: `FX3 · STEP ${stepName}`, tone: 'var(--ph-fx3)', top: FX_TOP, groups: FX_GROUPS[3] }) })}
              {fx3 !== 'OFF' && <CommandValue place="phrase" code={fx3} value={step.fx3Value} label={`Phrase FX3 step ${index + 1}`}
                onChange={(value) => projectController.updateStep(patternIndex, index, { fx3Value: value }, trackIndex)} />}
            </div>
            {cell(`${index}.cond`,
            <select aria-label={`Phrase condition step ${index + 1}`} className={fieldClass}
              value={cond}
              onChange={(e) => pickCond(e.target.value)}>
              <option value="">---</option><option value="FILL">FILL</option>
              <option value="1:2">1:2</option><option value="2:2">2:2</option>
              <option value="1:4">1:4</option><option value="2:4">2:4</option>
              <option value="3:4">3:4</option><option value="4:4">4:4</option>
            </select>, { value: cond, filled: cond !== '', onPick: pickCond, choices: DRAG_CONDS, format: lcdCond,
              menu: () => ({ title: `COND · STEP ${stepName}`, tone: 'var(--ph-cond)', top: [EMPTY_ITEM], groups: COND_GROUPS }) })}
          </div>
          {openStack === index && stackEvents.map((ev, eventIndex) => {
            // Stack editing (Stage 4.6c): each pad in the stack has its own note, volume and FX.
            // The step's own FX still apply to the first pad as well. The row has a step row's eleven columns,
            // so it lines up with them and takes the same type and colours (step 4f).
            const evPadId = instrumentIdToPadId(typeof ev.instrumentId === 'number' ? ev.instrumentId : ev.padId) ?? '?';
            const eventSlice = sliceForHit(evPadId, ev.note, ev, eventIndex === 0);
            const update = (patch: Parameters<typeof projectController.updateStepEvent>[4]) =>
              projectController.updateStepEvent(patternIndex, index, trackIndex, eventIndex, patch);
            const cells = [
              { column: 1 as const, code: shownCellCode(ev.fx), value: ev.fxValue, codeKey: 'fx' as const, valueKey: 'fxValue' as const },
              { column: 2 as const, code: shownCellCode(ev.fx2), value: ev.fx2Value, codeKey: 'fx2' as const, valueKey: 'fx2Value' as const },
              { column: 3 as const, code: shownCellCode(ev.fx3), value: ev.fx3Value, codeKey: 'fx3' as const, valueKey: 'fx3Value' as const },
            ];
            return (
              <div key={`${index}-${ev.id}`} className="phrase-stack-row phrase-sequencer-grid" style={PHRASE_GRID_TEMPLATE}
                data-row={`${index}.${eventIndex}`} data-stack-step={index + 1} data-stack-pad={evPadId}>
                <div className="flex items-center gap-1 min-w-0">
                  <span aria-hidden="true" data-poly-notch="true" className="w-1.5 h-5 rounded-sm shrink-0 bg-amber-400" />
                  <button type="button" disabled={transportBusy} aria-label={`Remove ${evPadId} from the stack on step ${index + 1}`}
                    onClick={() => { projectController.removeStepEvent(patternIndex, index, trackIndex, eventIndex); if (stackEvents.length <= 2) setOpenStack(null); }}
                    className="phrase-stack-remove">X</button>
                  {eventSlice !== undefined && (eventSlice === null ? (
                    <button type="button" className="text-[8px] font-bold tabular-nums text-rose-400 underline decoration-dotted"
                      aria-label={`${evPadId} hit ${eventIndex + 1} is past the last slice: silent. Tap to see why.`}
                      onClick={() => explainSilent(evPadId, ev.note, ev, eventIndex === 0)}>
                      --
                    </button>
                  ) : (
                    <span className="text-[8px] font-bold tabular-nums text-amber-300" aria-label={`${evPadId} hit ${eventIndex + 1} plays slice ${eventSlice}`}>
                      {sliceTag(eventSlice)}
                    </span>
                  ))}
                </div>
                <div className="phrase-microtiming-control flex items-center justify-center min-w-0" aria-label={`MTT of ${evPadId} on step ${index + 1}`}>
                  <NudgeValue label={`${evPadId} on step ${index + 1} MTT`} value={clampSubtickOffset(ev.subTickOffset)} min={MTT_EARLIEST} max={MTT_LATEST} defaultValue={0} digits={2}
                    format={mttHex} parse={parseMtt} valueClassName={mttTone(clampSubtickOffset(ev.subTickOffset), rowUnits)}
                    onChange={() => undefined} onEditEnd={(value) => update({ subTickOffset: clampSubtickOffset(value) })} />
                </div>
                <span className="phrase-stack-note">{eventIndex === 0 ? '+STEP FX' : ''}</span>
                <span />
                {cell(`${index}.${eventIndex}.note`,
                <select aria-label={`Note of ${evPadId} on step ${index + 1}`} className={fieldClass} value={ev.note}
                  onChange={(e) => update({ note: e.target.value })}>
                  {Array.from({ length: 72 }, (_, i) => noteName(i + 24)).map((note) => <option key={note} value={note}>{note}</option>)}
                  <option value="OFF">OFF</option>
                </select>, { value: ev.note, filled: true, onPick: (value) => update({ note: value }), choices: DRAG_NOTES, startAt: 'C-4', format: (value) => value,
                  menu: () => ({ title: `NOTE · ${lcdPad(evPadId)} · STEP ${stepName}`, tone: 'var(--ph-text)', layout: 'notes', top: [NOTE_OFF], groups: NOTE_GROUPS }) })}
                <span className="phrase-stack-pad truncate">{lcd ? lcdPad(evPadId) : evPadId}</span>
                <div className="phrase-inline-volume flex items-center justify-center min-w-0" aria-label={`Volume of ${evPadId} on step ${index + 1}`}>
                  <NudgeValue label={`${evPadId} on step ${index + 1} VOL`} value={ev.velocity} min={0} max={127} defaultValue={127} digits={2}
                    onChange={() => undefined} onEditEnd={(value) => update({ velocity: value })} onReset={() => update({ velocity: 127 })} />
                </div>
                {cells.map((fxCell) => {
                  const pickCode = (value: string) => {
                    const code: CellCode = fxCell.column === 3 ? normalizePunchFx3(value) : normalizeVoiceFx(value);
                    update({ [fxCell.codeKey]: code, [fxCell.valueKey]: code === 'OFF' ? undefined : startValue(code, fxCell.value) });
                  };
                  return (
                  <div key={fxCell.column} className="flex items-center gap-0.5 min-w-0">
                    {cell(`${index}.${eventIndex}.${fxCell.column}`,
                    <select aria-label={`FX${fxCell.column} of ${evPadId} on step ${index + 1}`} className={`${fieldClass} flex-1`} value={fxCell.code}
                      onChange={(e) => pickCode(e.target.value)}>
                      <CommandOptions place="phrase" column={fxCell.column} />
                    </select>, { value: fxCell.code, filled: fxCell.code !== 'OFF', onPick: pickCode, onPreview: showCommandHelp, choices: fxChoices[fxCell.column - 1], format: lcdCode,
                      menu: () => ({ title: `FX${fxCell.column} · ${lcdPad(evPadId)} · STEP ${stepName}`, tone: `var(--ph-fx${fxCell.column})`, top: FX_TOP, groups: FX_GROUPS[fxCell.column] }) })}
                    {fxCell.code !== 'OFF' && <CommandValue place="phrase" code={fxCell.code} value={fxCell.value} label={`FX${fxCell.column} of ${evPadId} on step ${index + 1}`}
                      onChange={(value) => update({ [fxCell.valueKey]: value })} />}
                  </div>
                  );
                })}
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
          const { hits, pulls } = euclidPlan('loop', euclideanSteps, euclideanHits, euclideanRotation, 0, pattern.length);
          const instrumentId = padIdToInstrumentId(currentPadId);
          if (instrumentId === null) return;
          projectController.applyEuclideanPattern(patternIndex, trackIndex, hits, instrumentId, euclidStacker(slots, currentPadId, instrumentId), { pulls });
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
          onClick={() => setPage(index)}>{stepNumber(index * 16)}-{stepNumber(Math.min(pattern.length, index * 16 + 16) - 1)}</button>)}
        {transportBusy && <span className="text-amber-300">Stop to change instrument assignments.</span>}
      </div>
      {spare > 0 && <div aria-hidden="true" style={{ height: spare }} />}
    </div>
  );
}

/** LEN's choices: whole bars of 4/4, and the length an odd METER gives. */
function LengthOptions({ pattern }: { pattern: Pattern }) {
  const lengths = [...new Set([pattern.length, 16, 32, 48, 64])].sort((a, b) => a - b);
  return <>{lengths.map((length) => <option key={length} value={length}>{length}</option>)}</>;
}

/** A track's sound: the first pad it plays (the M8 shows an instrument name the same way). */
function trackSound(pattern: Pattern, trackIndex: number, slots: Record<string, PadSlot>): string {
  const firstPad = pattern.tracks[trackIndex].steps.slice(0, pattern.length).map((step) => instrumentIdToPadId(step.instrumentId)).find((id) => id && slots[id]);
  return firstPad ? (slots[firstPad].name || firstPad).toUpperCase().slice(0, 12) : '';
}

/** The full ⤢ view's LCD header (step 3c; finished in 4f): phrase, track and its sound, LEN, the pages, the
 * track keys and FOLLOW in the phrase's own type, then the nudge lane. */
function FullHead({
  pattern, patternIndex, queuedPatternIndex, patterns, onSelectPattern, trackIndex, slots, transportBusy,
  page, onPage, follow, onFollow, cursorStep, recordedTakeTracks, onTrack, songGroove, feelAt, pulledAt, reachAt, preview, passHits, marks, ticksIn, onHold,
  loop, playing, zoom, laneStep, mttMs, onLaneZoom, onLaneStep, onNudge,
}: {
  pattern: Pattern; patternIndex: number; queuedPatternIndex: number | null; patterns: readonly Pattern[];
  onSelectPattern: (index: number) => void; trackIndex: number; slots: Record<string, PadSlot>; transportBusy: boolean;
  page: number; onPage: (page: number) => void; follow: boolean; onFollow: () => void; cursorStep: number;
  recordedTakeTracks?: ReadonlySet<number>; onTrack: (trackIndex: number) => void;
  songGroove: readonly number[];
  /** Where the track's POCKET puts a step, and how long the step then lasts, in MTT units. */
  feelAt: (step: number) => number; reachAt: (step: number) => number;
  /** Where PULL moves a hit of a step, given its pull distance; 0 or less. */
  pulledAt: (step: number, pull: number | undefined) => number;
  /** EUCLID open (3d): its hits, shown in the lane over the track's own. */
  preview?: readonly (number | null)[];
  /** With POCKET or EUCLID open: the hits on the pass in view, what its commands do, and the ticks in its columns. */
  passHits?: readonly LaneHit[]; marks?: LaneMarks; ticksIn?: (step: number) => number; onHold: (held: boolean) => void;
  /** Steps this track plays before it repeats (LOOP). */
  loop: number;
  playing: boolean;
  /** The nudge lane: how close it looks, at which step, and what a drag does. */
  zoom: LaneZoom; laneStep: number; mttMs: number;
  onLaneZoom: (zoom: LaneZoom) => void; onLaneStep: (step: number, zoom: LaneZoom) => void;
  onNudge: (hit: LaneHit, offset: number) => void;
}) {
  const steps = pattern.tracks[trackIndex].steps;
  const pageCount = phrasePages(pattern.length);
  const number = (index: number) => String(index + 1).padStart(2, '0');
  // The lane starts on the page shown; < and > move it a beat at a time until the page changes.
  const portrait = usePortrait();
  const [shift, setShift] = useState(0);
  const [meterOpen, setMeterOpen] = useState(false);
  useEffect(() => setShift(0), [page, pattern.length]);
  const laneStart = Math.max(0, Math.min(pattern.length - 16, page * 16 + shift));
  const rowTicks = ticksIn ?? ((step: number) => songGroove[step % songGroove.length] ?? 6);
  const hits: readonly LaneHit[] = passHits ?? steps.slice(0, pattern.length).flatMap((step, index) => {
    if (step.instrumentId === null || step.note === '---' || step.note === 'OFF') return [];
    // Stacked hits that play at the same moment are one block, and a drag moves them together.
    const blocks = new Map<string, LaneHit & { events: number[] }>();
    (step.events?.length ? step.events : [step]).forEach(({ subTickOffset, pull }, event) => {
      const offset = clampMttToRow(subTickOffset ?? 0, reachAt(index));
      const feel = feelAt(index) + pulledAt(index, pull);
      const block = blocks.get(`${offset} ${feel}`);
      if (block) block.events.push(event);
      else blocks.set(`${offset} ${feel}`, { step: index, events: [event], offset, feel });
    });
    return [...blocks.values()];
  });
  const sound = trackSound(pattern, trackIndex, slots);
  return (
    <div className="phr-head">
      <div className="phr-title">
        <label className="phr-field">PHRASE <select aria-label="Active phrase" value={queuedPatternIndex ?? patternIndex} onChange={(event) => onSelectPattern(Number(event.target.value))}>
          {patterns.map((item, index) => <option key={item.id} value={index}>{number(index)}</option>)}
        </select></label>
        {queuedPatternIndex !== null && <span role="status" className="phr-field">QUEUED</span>}
        <span className="phr-field phr-sound"><b>T{trackIndex + 1}</b> <em>{sound}</em></span>
        <label className="phr-field">LEN <select aria-label="Phrase length" value={pattern.length} disabled={transportBusy}
          onChange={(event) => projectController.setPatternLength(patternIndex, Number(event.target.value) as PhraseLength)}>
          <LengthOptions pattern={pattern} />
        </select></label>
        <span className="phr-field phr-meter">METER <button type="button" aria-haspopup="dialog" aria-label={`Meter: ${meterLabel(phraseBars(pattern))}`} disabled={transportBusy}
          onClick={() => setMeterOpen(true)}>{meterLabel(phraseBars(pattern))}</button></span>
        <span className="phr-field phr-pages">PAGE
          {Array.from({ length: 4 }, (_, index) => (
            <button key={index} type="button" className={index === page ? 'on' : ''} disabled={index >= pageCount} aria-pressed={index === page}
              aria-label={`Phrase page ${index + 1}${cursorStep >= index * 16 && cursorStep < index * 16 + 16 ? ', playing' : ''}`}
              onClick={() => onPage(index)}>{toHex(index * 16)}</button>
          ))}
        </span>
        {!portrait && <span className="phr-field phr-tracks">
          {Array.from({ length: 8 }, (_, index) => (
            <button key={index} type="button" aria-pressed={index === trackIndex} aria-label={`Track ${index + 1}${recordedTakeTracks?.has(index) ? ', new recorded hits' : ''}`}
              className={`${index === trackIndex ? 'on' : ''} ${recordedTakeTracks?.has(index) ? 'rec' : ''}`} onClick={() => onTrack(index)}>T{index + 1}</button>
          ))}
        </span>}
        <button type="button" className={`phr-follow ${follow ? 'on' : ''}`} aria-pressed={follow} onClick={onFollow}>FOLLOW</button>
      </div>
      {meterOpen && !transportBusy && <MeterPicker pattern={pattern} patternIndex={patternIndex} onClose={() => setMeterOpen(false)} />}
      {portrait && <MixStrip inline recorded={recordedTakeTracks} onTrack={onTrack} />}
      <NudgeLane bars={oddBars(pattern)} start={laneStart} length={pattern.length} loop={loop} hits={hits} rowTicks={rowTicks} reachAt={reachAt} cursorStep={cursorStep} playing={playing} preview={preview} marks={marks} onHold={onHold}
        zoom={zoom} at={laneStep} unitMs={mttMs} onZoom={onLaneZoom} onPick={onLaneStep} onNudge={onNudge}
        onMove={(by) => {
          if (zoom === 'bar') setShift(Math.max(0, Math.min(pattern.length - 16, laneStart + by)) - page * 16);
          else onLaneStep(laneStep + by, zoom);
        }} />
    </div>
  );
}
