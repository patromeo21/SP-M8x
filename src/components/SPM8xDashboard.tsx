import { MainPanel } from '../panel/MainPanel';
import type { MenuPage } from '../panel/MenuFrame';
import { SidechainPanel } from '../fx/SidechainPanel';
import { silentMode } from '../audio/silentMode';
import { SendDelayPanel } from '../fx/SendDelayPanel';
import { DjFilterPanel, MixerTrackFaders } from '../fx/MixerPanels';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { setDisplaySubtick, useDisplaySubtick } from '../tracker/subtickReadout';
import { SamplerWorkspace } from '../sampler/SamplerWorkspace';
import { usePadBank, useEngineStatus } from '../sampler/usePadBank';
import { useInputRecorder } from '../sampler/useInputRecorder';
import { audioEngine } from '../audio/audioEngine';
import { MasterOutput, MasterVolume, StorageStatus } from '../audio/MasterOutput';
import { trackerEngine, type RecordedPosition } from '../tracker/trackerEngine';
import { NOTICE_MS, noticeStays } from '../lcd/lcdReadout';
import { GroovePanel } from '../tracker/GroovePanel';
import { grooveDelayedSteps, phraseRows } from '../tracker/grooves';
import { CLOCK_BPM, feelBpm, straightTicks } from '../tracker/halfTime';
import { trackerBridge } from '../tracker/trackerBridge';
import { projectController, type PhraseTrack } from '../project/projectController';
import { toHex } from './hex';
import { isOpenTrack, phraseSlot, phrasesOfPlan, savedPhrase, type PlayPlan, type TrackPlace } from '../tracker/songGrid';
import { ChainScreen, SongScreen } from '../tracker/SongScreens';
import { PhraseTableEditor, type EditorProps } from '../tracker/PhraseTableEditor';
import { chromaticNote } from '../sampler/chromatic';
import { instrumentIdToPadId, padIdToInstrumentId } from '../sampler/padIds';
import { rangeFromPercent } from '../sampler/sampleRange';
import { stackEventForPad } from '../sampler/stackEvent';
import { sliceRange } from '../sampler/gridSlices';
import { liveSliceCapture } from '../sampler/sliceMapping';
import { exportSp8Bundle, importSp8Bundle } from '../project/sp8Bundle';
import { legacyPlaybackMode, readStoredAudio } from '../sampler/padStorage';
import type { StoredPad } from '../sampler/padStorage';
import { createRecordedStepEvent } from '../project/stepModel';
import {
  createInitialPausedPadTargetState,
  resolvePausedPadTarget,
  type PausedPadTargetState,
  type TriggeredInstStep,
} from '../tracker/pausedPadTargetSnap';
import {
  canLiveErasePad,
  createInitialLivePadEraseState,
  setPadHold,
  type LivePadEraseState,
} from '../tracker/padEraseAndClear';
import type { FxBus } from '../fx/fxEngine';
import { NeutralRange } from './NeutralRange';
import { emptyPadsMessage } from '../sampler/emptyPads';
import { SamplerPage, type SamplerParts } from '../sampler/SamplerPage';
import { currentHitVelocity, fixedVelocity, isVelocityMode, setFixedVelocity, setVelocityMode, velocityMode, type VelocityMode } from '../tracker/recordVelocity';
import { isRecQuant, quantizeOnRows, REC_QUANT_OPTIONS, replaceWindowFor, saveRecBars, saveRecQuant, savedRecBars, savedRecQuant, type RecBars, type RecQuant } from '../tracker/recordQuantize';
import { CALIBRATION_BEATS, CALIBRATION_LISTEN_BEATS, calibrationOffsetMs, recordOffsetSeconds, saveRecordOffsetMs, savedRecordOffsetMs } from '../tracker/recordOffset';

export type WorkspaceTab = 'panel' | 'phrase' | 'table' | 'song' | 'mixer' | 'sampler';

export interface SPM8xDashboardProps {
  initialTab?: WorkspaceTab;
  activeStep?: number;
}

const MIN_BPM = CLOCK_BPM.min;
const MAX_BPM = CLOCK_BPM.max;
const clampBpm = (value: number): number => Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(value * 10) / 10));

function collectPadIds(phrases: readonly PhraseTrack[]): string[] {
  const padIds = new Set<string>();
  for (const { steps } of phrases) {
    for (const step of steps) {
      const primaryPadId = instrumentIdToPadId(step.instrumentId);
      if (primaryPadId) padIds.add(primaryPadId);
      for (const event of step.events ?? []) {
        const eventPadId = instrumentIdToPadId(event.instrumentId ?? event.padId);
        if (eventPadId) padIds.add(eventPadId);
      }
    }
  }
  return [...padIds];
}

export const SPM8xDashboard: React.FC<SPM8xDashboardProps> = ({ initialTab = 'panel', activeStep = -1 }) => {
  const [currentTab, setCurrentTab] = useState<WorkspaceTab>(initialTab);
  const [moreOpen, setMoreOpen] = useState(false);
  const [sidechainOpen, setSidechainOpen] = useState(false);
  // Stage 5: Silent setting (PLAY = heard on Silent, MIX = other apps keep playing), per device.
  const [silent, setSilent] = useState(silentMode.getMode());
  useEffect(() => silentMode.subscribe(setSilent), []);
  const [tubeWarmth, setTubeWarmth] = useState(() => audioEngine.getTubeWarmth());
  const padBank = usePadBank();
  const selectedPadContext: EditorProps['linkedPad'] = padBank.selectedPad ? {
    padId: padBank.selectedPadId,
    name: padBank.selectedPad.name,
    playMode: padBank.selectedPad.triggerMode,
    sliActive: projectController.getState().sampler.pads[padBank.selectedPadId]?.sliActive,
    sliceMarkers: padBank.selectedPad.sliceMarkers,
  } : undefined;
  const linkedPad = selectedPadContext;
  const recorder = useInputRecorder(padBank.loadSample);
  const engineStatus = useEngineStatus();
  const [audioError, setAudioError] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [paused, setPaused] = useState(false);
  const [starting, setStarting] = useState(false);
  const [armed, setArmed] = useState(false);
  const [recordedTakeTracks, setRecordedTakeTracks] = useState<Set<number>>(() => new Set());
  const [transportCursorVisible, setTransportCursorVisible] = useState(false);
  const [countInEnabled, setCountInEnabled] = useState(false);
  // Recording delay compensation (step 5a): calibrated on this device, or the browser's estimate.
  const [recOffsetMs, setRecOffsetMs] = useState<number | null>(() => savedRecordOffsetMs());
  const [calibrating, setCalibrating] = useState(false);
  const calibrationRef = useRef<{ beats: number[]; taps: number[] } | null>(null);
  // REC QUANT (step 5b): saved on this device; 1/16 by default.
  const [recQuant, setRecQuant] = useState<RecQuant>(() => savedRecQuant());
  const recQuantRef = useRef<RecQuant>(recQuant);
  recQuantRef.current = recQuant;
  // REC BARS (owner 2026-12-31): the length a recording gives a track with nothing in it.
  const [recBars, setRecBars] = useState<RecBars>(() => savedRecBars());
  // VEL (step 6): FIXED level or ZONE (touch position), saved on this device; FIXED 7F by default.
  const [velMode, setVelMode] = useState<VelocityMode>(() => velocityMode());
  const [velFixed, setVelFixed] = useState<number>(() => fixedVelocity());
  /** A recorded position snapped to REC QUANT (hits and let-go OFFs; live erase stays raw). */
  const quantized = useCallback(<T extends RecordedPosition>(position: T): T => {
    const { subTickOffset, rowUnits, gridStep, near, nearPhrases } = position;
    // In a chain the row it snaps to can be in the phrase before or after.
    const snapped = quantizeOnRows(subTickOffset, gridStep, near.map((_, index) => index), recQuantRef.current, rowUnits);
    return { ...position, ...snapped, step: near[snapped.step], ...(nearPhrases ? phraseSlot(nearPhrases[snapped.step]) : {}) };
  }, []);
  const [metronomeEnabled, setMetronomeEnabled] = useState(false);
  const [metronomeVolume, setMetronomeVolume] = useState(0.15);
  // M8 grooves (step 3b-1): the playing groove's late steps, for the phrase view's swing marks.
  const [delayedSteps, setDelayedSteps] = useState(() => grooveDelayedSteps(phraseRows(trackerEngine.getGroove().rows), straightTicks(projectController.getState().settings)));
  const [grooveOpen, setGrooveOpen] = useState(false);
  const [grooveId, setGrooveId] = useState(() => trackerEngine.getGroove().id);
  useEffect(() => trackerEngine.subscribeGroove((id, rows) => {
    setGrooveId(id);
    setDelayedSteps(grooveDelayedSteps(phraseRows(rows), straightTicks(projectController.getState().settings)));
  }), []);
  // A stopped transport shows the song groove of whatever project is loaded.
  useEffect(() => projectController.subscribe(() => { if (!trackerEngine.isPlaying()) trackerEngine.refreshGroove(); }), []);
  const [fillActive, setFillActive] = useState(false);
  const [playhead, setPlayhead] = useState(-1);
  const [pausedPadTarget, setPausedPadTarget] = useState<PausedPadTargetState>(() => createInitialPausedPadTargetState());
  const [liveEraseState, setLiveEraseState] = useState<LivePadEraseState>(() => createInitialLivePadEraseState('A'));
  const [transportMessage, setTransportMessage] = useState('');
  const [projectRevision, refreshProject] = useState(0);
  const [bundleStatus, setBundleStatus] = useState('');
  const [bundleBusy, setBundleBusy] = useState(false);
  const bpmInputRef = useRef<HTMLInputElement>(null);
  const currentBpm = projectController.getState().settings.bpm;
  const [bpmDraft, setBpmDraft] = useState(() => String(currentBpm));
  const bundleInputRef = useRef<HTMLInputElement>(null);
  const startGeneration = useRef(0);
  const tapTempoRef = useRef<{ times: Float64Array; count: number; next: number } | null>(null);
  if (tapTempoRef.current === null) tapTempoRef.current = { times: new Float64Array(8), count: 0, next: 0 };
  const recordingRef = useRef(false);
  recordingRef.current = armed && playing;
  useEffect(() => trackerEngine.setRecordBars(armed ? recBars : 0), [armed, recBars]);
  const recordingTakeRef = useRef(false);
  const pausedTakeRef = useRef(false);

  // Takes (step 5c, owner 2026-12-15): each loop pass while recording is one take and one undo step.
  const [takeChoice, setTakeChoice] = useState(false);
  const sessionTakesRef = useRef(0);
  const lastPlayheadRef = useRef(-1);

  useEffect(() => {
    const taking = armed && playing;
    if (taking && !recordingTakeRef.current && !pausedTakeRef.current) setRecordedTakeTracks(new Set());
    if (taking && !recordingTakeRef.current) {
      if (!pausedTakeRef.current) sessionTakesRef.current = 0;
      setTakeChoice(false);
      projectController.openTake();
    } else if (!taking && recordingTakeRef.current) {
      if (projectController.closeTake()) sessionTakesRef.current++;
      // KEEP / DISCARD after STOP (not after a pause or a disarm mid-play).
      if (!playing && !paused && sessionTakesRef.current > 0 && projectController.lastChangeIsTake()) setTakeChoice(true);
    }
    recordingTakeRef.current = taking;
    pausedTakeRef.current = paused;
  }, [armed, paused, playing]);

  // KEEP is the default: any later change (an edit, UNDO, a new take) closes the choice.
  useEffect(() => {
    if (!takeChoice) return undefined;
    return projectController.subscribe(() => {
      if (!projectController.lastChangeIsTake()) setTakeChoice(false);
    });
  }, [takeChoice]);

  // A phrase wrap while recording ends the pass: what it recorded becomes one take.
  useEffect(() => {
    const previous = lastPlayheadRef.current;
    lastPlayheadRef.current = playhead;
    if (recordingRef.current && playhead >= 0 && previous > playhead && projectController.commitTake()) sessionTakesRef.current++;
  }, [playhead]);

  const markTakeTrack = useCallback((trackIndex: number) => {
    setRecordedTakeTracks((tracks) => {
      if (tracks.has(trackIndex)) return tracks;
      const next = new Set(tracks);
      next.add(trackIndex);
      return next;
    });
  }, []);

  const clearViewedTakeTrack = useCallback((trackIndex: number) => {
    setRecordedTakeTracks((tracks) => {
      if (!tracks.has(trackIndex)) return tracks;
      const next = new Set(tracks);
      next.delete(trackIndex);
      return next;
    });
  }, []);

  const resolveActiveBus = useCallback((): FxBus => {
    const targetTrack =
      projectController.getState().sampler.pads[padBank.selectedPadId]?.targetTrack ??
      projectController.getSelectedTrackIndex();
    return targetTrack < 4 ? 'A' : 'B';
  }, [padBank.selectedPadId]);

  useEffect(() => {
    projectController.syncLiveEraseTransport({ isRecording: recordingRef.current, activeBus: resolveActiveBus() });
    setLiveEraseState(projectController.getLiveEraseState());
  }, [armed, playing, resolveActiveBus]);

  useEffect(() => {
    projectController.setLiveEraseTargetPad(padBank.selectedPadId);
    setLiveEraseState(projectController.getLiveEraseState());
  }, [padBank.selectedPadId]);


  const handleClearSelectedPad = useCallback((padId: string) => {
    // Clearing steps also resets the envelope; the engine reads it from the instrument (Stage 4.1c).
    const cleared = projectController.clearPadHere(padId);
    if (cleared === 0) projectController.resetPadAdsr(padId, 'pad-cleared');
  }, []);

  useEffect(() => {
    if (document.activeElement !== bpmInputRef.current) setBpmDraft(String(currentBpm));
  }, [currentBpm]);

  const buildTriggeredInstSteps = useCallback((maxStep: number): TriggeredInstStep[] => {
    const number = trackerEngine.heardPlaces()[projectController.getSelectedTrackIndex()]?.phrase ?? projectController.getViewedPhrase()?.number;
    const steps = (number && savedPhrase(projectController.getState().tracker, number)?.track.steps) || [];
    const limit = Math.min(steps.length, Math.max(0, maxStep + 1));
    const items: TriggeredInstStep[] = [];
    for (let i = 0; i < limit; i++) {
      const step = steps[i];
      const padId = step ? instrumentIdToPadId(step.instrumentId) : null;
      const hasInstrument = step?.instrumentId !== null && step?.instrumentId !== undefined;
      const activeNote = step?.note !== undefined && step?.note !== '---' && step?.note !== 'OFF';
      items.push({ stepIndex: i, padId, instrumentId: hasInstrument ? String(step.instrumentId) : null, triggered: Boolean(activeNote && (padId !== null || hasInstrument)) });
    }
    return items;
  }, []);

  const clearPausedPadTarget = useCallback(() => setPausedPadTarget(createInitialPausedPadTargetState()), []);

  const stopTransport = useCallback(() => {
    startGeneration.current++;
    trackerEngine.stop();
    clearPausedPadTarget();
    padBank.stopGatedVoices();
    setStarting(false);
    setPlaying(false);
    setPaused(false);
    setPlayhead(0);
    setDisplaySubtick(0);
    setTransportCursorVisible(true);
    setFillActive(false);
    trackerEngine.setFillActive(false);
  }, [clearPausedPadTarget, padBank.stopGatedVoices]);

  /**
   * CALIBRATE (step 5a): one bar of click to listen, then two bars to tap any pad on each beat.
   * The median gap between your taps and the beats becomes this device's recording offset.
   */
  const startCalibration = useCallback(async () => {
    if (calibrationRef.current) return;
    if (playing || paused || starting) {
      setTransportMessage('STOP the transport to CALIBRATE.');
      return;
    }
    let context: AudioContext;
    try {
      context = await audioEngine.initialize();
    } catch {
      setTransportMessage('Audio is blocked: tap to start audio, then CALIBRATE.');
      return;
    }
    const beat = 60 / feelBpm(projectController.getState().settings);
    const first = context.currentTime + 0.3;
    const beats = Array.from({ length: CALIBRATION_BEATS }, (_, i) => first + i * beat);
    beats.forEach((time, i) => audioEngine.scheduleMetronomeClick(time, 0.9, i % 4 === 0));
    calibrationRef.current = { beats, taps: [] };
    setCalibrating(true);
    setTransportMessage(`CALIBRATE: listen for ${CALIBRATION_LISTEN_BEATS} clicks, then tap any pad on every click.`);
    const finishAt = (beats[beats.length - 1] + beat - context.currentTime) * 1000;
    window.setTimeout(() => {
      const run = calibrationRef.current;
      calibrationRef.current = null;
      setCalibrating(false);
      if (!run) return;
      const ms = calibrationOffsetMs(run.taps, run.beats);
      if (ms === null) {
        setTransportMessage('CALIBRATE: not enough steady taps. Try again, tapping on every click.');
        return;
      }
      saveRecordOffsetMs(ms);
      setRecOffsetMs(savedRecordOffsetMs());
      setTransportMessage(`REC OFFSET SET: ${ms} ms on this device.`);
    }, Math.max(0, finishAt));
  }, [paused, playing, starting]);

  const resetRecordOffset = useCallback(() => {
    saveRecordOffsetMs(null);
    setRecOffsetMs(null);
    setTransportMessage('REC OFFSET: back to the browser estimate.');
  }, []);

  const pauseTransport = useCallback(() => {
    if (!playing) return;
    trackerEngine.pause();
    const state = projectController.getState();
    // A track pauses on its own row, which a HOP can have moved off the others'.
    const snapStep = trackerEngine.heardRow(projectController.getSelectedTrackIndex()) ?? (playhead >= 0 ? playhead : 0);
    const resolved = resolvePausedPadTarget(pausedPadTarget, {
      isPlaying: false,
      steps: buildTriggeredInstSteps(snapStep),
      fallbackPhraseStep: snapStep,
      maxStepIndex: snapStep,
    });
    setPausedPadTarget(resolved);
    if (resolved.lockedPadId && padBank.slots[resolved.lockedPadId]?.sampleKey) padBank.selectPad(resolved.lockedPadId);
    setPlaying(false);
    setPaused(true);
    padBank.stopGatedVoices();
  }, [buildTriggeredInstSteps, padBank, pausedPadTarget, playhead, playing]);

  // UNDO, REDO and REVERT can bring back another tempo or groove, so the transport follows. HALF moves both
  // at once, which only a stopped transport can take.
  const stepHistory = useCallback((step: () => boolean): boolean => {
    const wasHalf = projectController.getState().settings.halfTime;
    if (!step()) return false;
    const { bpm, halfTime } = projectController.getState().settings;
    if (halfTime !== wasHalf && (trackerEngine.isPlaying() || trackerEngine.isPaused())) {
      stopTransport();
      setTransportMessage(halfTime ? 'HALF IS ON AGAIN: PRESS PLAY' : 'HALF IS OFF AGAIN: PRESS PLAY');
    }
    trackerEngine.setBpm(bpm);
    trackerEngine.refreshGroove();
    return true;
  }, [stopTransport]);
  const handleRevert = useCallback(() => stepHistory(() => projectController.revertToSnapshot()), [stepHistory]);
  const handleUndo = useCallback(() => { stepHistory(() => projectController.undo()); }, [stepHistory]);
  const handleRedo = useCallback(() => { stepHistory(() => projectController.redo()); }, [stepHistory]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const isEditable = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      if (!isEditable && !event.metaKey && !event.ctrlKey && !event.altKey && event.key === 'Backspace') {
        event.preventDefault();
        setLiveEraseState(projectController.setLiveEraseHold(true, padBank.selectedPadId));
        return;
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey || isEditable) return;
      const key = event.key.toLowerCase();
      if (key === 'z') {
        event.preventDefault();
        if (event.shiftKey) handleRedo();
        else handleUndo();
      } else if (key === 'y' && !event.shiftKey) {
        event.preventDefault();
        handleRedo();
      }
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Backspace') setLiveEraseState(projectController.setLiveEraseHold(false));
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [handleRedo, handleUndo, padBank.selectedPadId]);

  const exportBundle = useCallback(async () => {
    if (!padBank.storageReady || bundleBusy) return;
    setBundleBusy(true);
    setBundleStatus('');
    try {
      const pads: Array<{ pad: StoredPad; audio: Blob }> = [];
      for (const slot of Object.values(padBank.slots)) {
        if (!slot.sampleKey) continue;
        const audio = await readStoredAudio(slot.id, slot.sampleKey);
        pads.push({
          pad: {
            id: slot.id, sampleKey: slot.sampleKey, name: slot.name,
            startPct: slot.startPct, endPct: slot.endPct, pitch: slot.pitch,
            loop: slot.plyMode.endsWith('-loop'), playbackMode: legacyPlaybackMode(slot.triggerMode),
            triggerMode: slot.triggerMode, plyMode: slot.plyMode, loopStartFrame: slot.loopStartFrame,
            sliceMarkers: slot.sliceMarkers,
          },
          audio,
        });
      }
      const bundle = await exportSp8Bundle(JSON.stringify(projectController.getState()), pads);
      const url = URL.createObjectURL(bundle);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `sp-m8x-${Date.now()}.sp8`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setBundleStatus('PROJECT EXPORTED');
    } catch (error) {
      setBundleStatus(error instanceof Error ? error.message : 'BUNDLE EXPORT FAILED');
    } finally {
      setBundleBusy(false);
    }
  }, [bundleBusy, padBank.slots, padBank.storageReady]);

  const importBundle = useCallback(async (file: File) => {
    setBundleBusy(true);
    setBundleStatus('');
    try {
      const imported = await importSp8Bundle(file);
      projectController.importProjectJson(JSON.parse(imported.projectJson));
      await padBank.refreshFromStorage();
      setBundleStatus(`IMPORTED ${imported.projectId}`);
    } catch (error) {
      setBundleStatus(error instanceof Error ? error.message : 'BUNDLE IMPORT FAILED');
    } finally {
      setBundleBusy(false);
      if (bundleInputRef.current) bundleInputRef.current.value = '';
    }
  }, [padBank.refreshFromStorage]);

  useEffect(() => {
    (projectController.getState().settings.trackVolumes ?? Array.from({ length: 8 }, () => 1))
      .forEach((volume, index) => audioEngine.setTrackVolume(index, volume));
    trackerBridge.setPadSettingsProvider(padBank.getPadSettings);
    trackerEngine.setCallbacks(setPlayhead, (reason) => {
      clearPausedPadTarget();
      setPlaying(false);
      setPaused(false);
      setPlayhead(0);
      setDisplaySubtick(0);
      setTransportCursorVisible(true);
      if (reason) setTransportMessage(reason);
    }, undefined, (_step, nextSubtick) => setDisplaySubtick(nextSubtick));
    const unsubscribe = projectController.subscribe(() => {
      setLiveEraseState(projectController.getLiveEraseState());
      refreshProject((value) => value + 1);
    });
    const unsubscribeOverload = audioEngine.subscribeOverload(setTransportMessage);
    return () => {
      startGeneration.current++;
      trackerEngine.stop();
      trackerBridge.setPadSettingsProvider(null);
      unsubscribe();
      unsubscribeOverload();
    };
  }, [clearPausedPadTarget, padBank.getPadSettings]);

  /** PLAY plays what is on screen (M8): the song from the row of the >, or the chain or phrase shown, round and round. */
  const startTransport = useCallback((mode: PlayPlan['mode'] = 'song') => {
    if (starting) {
      startGeneration.current++;
      trackerEngine.stop();
      clearPausedPadTarget();
      setStarting(false);
      setPlaying(false);
      setPaused(false);
      setPlayhead(0);
      setDisplaySubtick(0);
      setTransportCursorVisible(true);
      return;
    }
    if (playing) return;
    const generation = ++startGeneration.current;
    setStarting(true);
    setTransportCursorVisible(true);
    setTransportMessage('');
    void (async () => {
      try {
        if (paused) {
          await trackerEngine.resume();
        } else {
          clearPausedPadTarget();
          await audioEngine.initialize();
          const state = projectController.getState();
          const view = projectController.getView();
          // Recording on a track with nothing in it: the phrase screen goes round all of REC BARS.
          const plays = mode === 'phrase' && armed && isOpenTrack(state.tracker, view.row, view.track) ? 'chain' : mode;
          const plan: PlayPlan = { mode: plays, ...view, chainRow: projectController.getViewedPhrase()?.chainRow ?? 0 };
          const phrases = phrasesOfPlan(state.tracker, plan);
          if (phrases.length === 0 && !armed) throw new Error(mode === 'song' ? `SONG ROW ${toHex(view.row)} IS EMPTY` : `T${view.track + 1} HAS NOTHING TO PLAY ON SONG ROW ${toHex(view.row)}`);
          // An empty pad stays silent and is named on the LCD; the rest plays (owner 2026-12-25).
          const empty = await padBank.preparePads(collectPadIds(phrases.flatMap((number) => savedPhrase(state.tracker, number)?.track ?? [])));
          if (generation !== startGeneration.current) return;
          if (empty.length > 0) setTransportMessage(emptyPadsMessage(empty));
          await trackerEngine.start(state.settings.bpm, armed && countInEnabled, plan);
        }
        if (generation !== startGeneration.current) return;
        clearPausedPadTarget();
        setPlaying(true);
        setPaused(false);
      } catch (error) {
        if (generation !== startGeneration.current) return;
        setTransportMessage(error instanceof Error ? error.message : 'Could not start transport.');
      } finally {
        if (generation === startGeneration.current) setStarting(false);
      }
    })();
  }, [armed, clearPausedPadTarget, countInEnabled, padBank.preparePads, paused, playing, starting]);

  const handleBpmChange = useCallback((bpm: number) => {
    if (!Number.isFinite(bpm)) return;
    const clamped = clampBpm(bpm);
    projectController.setBpm(clamped);
    trackerEngine.setBpm(clamped);
    setBpmDraft(String(clamped));
  }, []);

  const commitBpmDraft = useCallback(() => {
    const trimmed = bpmDraft.trim();
    const parsed = Number(trimmed);
    if (!trimmed || !Number.isFinite(parsed)) { setBpmDraft(String(projectController.getState().settings.bpm)); return; }
    handleBpmChange(parsed);
  }, [bpmDraft, handleBpmChange]);

  const stepBpm = useCallback((delta: number) => handleBpmChange(projectController.getState().settings.bpm + delta), [handleBpmChange]);

  const handleTapTempo = useCallback(() => {
    const ring = tapTempoRef.current;
    if (!ring) return;
    const now = performance.now();
    ring.times[ring.next] = now;
    ring.next = (ring.next + 1) % ring.times.length;
    ring.count = Math.min(ring.count + 1, ring.times.length);
    if (ring.count < 2) return;
    let intervalTotal = 0;
    const intervalCount = ring.count - 1;
    const oldest = (ring.next - ring.count + ring.times.length) % ring.times.length;
    for (let index = 0; index < intervalCount; index++) {
      const current = (oldest + index) % ring.times.length;
      const next = (current + 1) % ring.times.length;
      intervalTotal += ring.times[next] - ring.times[current];
    }
    const averageInterval = intervalTotal / intervalCount;
    if (averageInterval < 200 || averageInterval > 1500) return;
    // You tap the beat you feel: with HALF on the clock is twice that.
    const clock = projectController.getState().settings.halfTime ? 2 : 1;
    handleBpmChange(Math.round((60000 / averageInterval) * clock * 10) / 10);
  }, [handleBpmChange]);

  const handleMetronomeChange = useCallback((enabled: boolean, volume = metronomeVolume) => {
    setMetronomeEnabled(enabled);
    setMetronomeVolume(volume);
    trackerEngine.setMetronome(enabled, volume);
  }, [metronomeVolume]);

  const triggerPad = useCallback((padId: string, _onTriggered?: (time: number) => number | void, semitoneOffset = 0, pointerTime?: number, sliceIndex?: number, playThrough = false) => {
    // Step 6: the recorded VOL is this press's velocity, read now while the touch is live.
    const hitVelocity = currentHitVelocity();
    const context = audioEngine.getContext();
    const captureTime = context && pointerTime !== undefined && Number.isFinite(pointerTime)
      ? context.currentTime + (pointerTime - performance.now()) / 1000 : undefined;
    // CALIBRATE (step 5a): every pad tap during the run counts, measured the same way a recorded hit is.
    if (calibrationRef.current && context) calibrationRef.current.taps.push(captureTime ?? context.currentTime);
    // Count-in bypass (step 5c, SP-404 style): a pad hit during the count-in starts the take at once.
    if (recordingRef.current && context && trackerEngine.isCountingIn()) trackerEngine.skipCountIn(captureTime ?? context.currentTime);

    const syncedErase = projectController.syncLiveEraseTransport({ isRecording: recordingRef.current, activeBus: resolveActiveBus() });
    const eraseCandidate: LivePadEraseState = syncedErase.isEraseHeld
      ? setPadHold({ ...syncedErase, targetPadId: padId }, true, padId)
      : { ...syncedErase, targetPadId: padId };
    if (eraseCandidate.isEraseHeld) {
      projectController.setLiveErasePadHold(true, padId);
      const liveAfterHold = projectController.getLiveEraseState();
      setLiveEraseState(liveAfterHold);
      if (!canLiveErasePad(liveAfterHold)) {
        if (liveAfterHold.isRecording && liveAfterHold.activeBus === 'MST') {
          setTransportMessage('Live erase blocked while recording on MST bus.');
        }
        return () => { setLiveEraseState(projectController.setLiveErasePadHold(false)); };
      }
      const state = projectController.getState();
      {
        const trackIndex = projectController.recordTrackForPad(padId);
        const heardPos = trackerEngine.recordPositionHeard(captureTime ?? context?.currentTime ?? 0, context ? recordOffsetSeconds(context) : 0, trackIndex);
        // Erase on the same grid the hits were recorded on (REC QUANT, step 5b).
        const pos = heardPos ? quantized(heardPos) : null;
        // Stopped: the phrase on screen for its track.
        const at = pos ? { patternIndex: pos.patternIndex, slot: pos.slot ?? trackIndex } : projectController.getViewedPhrase(trackIndex);
        const stepIdx = pos ? pos.step : playhead >= 0 ? playhead : 0;
        const didErase = at !== null && state.tracker.patterns[at.patternIndex] !== undefined && projectController.erasePadAtStep(at.patternIndex, stepIdx, padId, undefined, at.slot);
        setLiveEraseState(projectController.getLiveEraseState());
        if (didErase) setTransportMessage(`ERASED ${padId} AT STEP ${stepIdx + 1}`);
      }
      return () => { setLiveEraseState(projectController.setLiveErasePadHold(false)); };
    }

    let captured: { track: number; instrumentId: number; generation: number } | null = null;
    // GATE and LEGATO holds record their let-go as an OFF (Stage 4.7b).
    const heldMode = padBank.getPadSettings(padId)?.triggerMode;
    const gated = heldMode === 'gate' || heldMode === 'legato';
    const release = padBank.triggerPad(padId, (time) => {
      if (!recordingRef.current) return;
      // A track on its own groove (GRV) records onto its own rows.
      // Placed where it was heard (step 5a: this device's recording offset).
      const heardOn = (track: number) => trackerEngine.recordPositionHeard(captureTime ?? time, context ? recordOffsetSeconds(context) : 0, track);
      const heard = heardOn(projectController.recordTrackForPad(padId));
      const heardAt = (captureTime ?? time) - (context ? recordOffsetSeconds(context) : 0);
      const open = trackerEngine.openRow(projectController.recordTrackForPad(padId), heardAt) !== null;
      if (!heard && !open) {
        if (trackerEngine.isPlaying() && !trackerEngine.isCountingIn()) setTransportMessage(`T${projectController.recordTrackForPad(padId) + 1} HAS NO PHRASE PLAYING: ${padId} NOT RECORDED`);
        return;
      }
      const instrumentId = padIdToInstrumentId(padId);
      if (instrumentId === null) return;
      const padSettings = padBank.getPadSettings(padId);
      const buffer = padSettings?.buffer;
      if (!padSettings || !buffer) { setTransportMessage(`Pad ${padId} is unavailable — hit not recorded.`); return; }
      const resolvedSlice = sliceIndex === undefined ? undefined : Math.min(sliceIndex, padSettings.sliceMarkers.length - 1);
      const range = resolvedSlice === undefined
        ? rangeFromPercent(padSettings.startPct, padSettings.endPct, buffer.length)
        : sliceRange(padSettings.sliceMarkers, resolvedSlice, buffer.length);
      if (!range) { setTransportMessage(`Pad ${padId} has no valid slice — hit not recorded.`); return; }
      // Third-hit rule (step 5d): a new pad on a full step (2 hits) spills to the bank partner track on
      // the same step; if that is full too, nothing is recorded (STEP FULL).
      const homeTrack = projectController.recordTrackForPad(padId);
      // Same pad: replaces near its own MTT (same grid point, or ±06 raw), stacks further apart.
      /** A track with nothing in it gets its chain and phrases with its first hit; false = the numbers ran out. */
      let made = '';
      const ready = (on: number): boolean => {
        const row = trackerEngine.openRow(on, heardAt);
        if (row === null) return true;
        const filled = projectController.fillTrack(row, on, recBars, trackerEngine.sharedPhraseGroove);
        if (!filled) {
          setTransportMessage(`NO PHRASE OR CHAIN NUMBERS LEFT: ${padId} NOT RECORDED`);
          return false;
        }
        trackerEngine.trackFilled(on, row);
        made = `T${on + 1}: CHAIN ${toHex(filled.chain)}, ${filled.bars} BAR${filled.bars > 1 ? 'S' : ''}`;
        return true;
      };
      if (!ready(homeTrack)) return;
      const landed = heardOn(homeTrack);
      if (!landed) return;
      let position = quantized(landed);
      const replaceWithin = replaceWindowFor(recQuantRef.current, projectController.getState().settings.halfTime);
      /** The phrase a track's hit goes into. */
      const slotOf = (track: number) => position.slot ?? track;
      const roomOn = (track: number) =>
        projectController.hasStackRoom(position.patternIndex, position.step, slotOf(track), instrumentId, position.subTickOffset, replaceWithin);
      let recordTrack = homeTrack;
      if (!roomOn(homeTrack)) {
        const partner = projectController.spillTrackFor(homeTrack);
        const home = position;
        // The same moment, on the row the partner plays: it may loop at another length (LOOP).
        if (!ready(partner)) return;
        const beside = heardOn(partner);
        if (beside) position = quantized(beside);
        if (!beside || !roomOn(partner)) {
          position = home;
          setTransportMessage(`⚠️ STEP FULL: T${homeTrack + 1} and T${partner + 1} already hold 2 hits on step ${position.step.toString(16).toUpperCase().padStart(2, '0')}. Not recorded.`);
          return;
        }
        recordTrack = partner;
      }
      const spilled = recordTrack !== homeTrack;
      const target = projectController.getState().tracker.patterns[position.patternIndex]?.tracks[slotOf(recordTrack)]?.steps[position.step];
      const capture = resolvedSlice === undefined ? undefined : liveSliceCapture(
        resolvedSlice,
        Boolean(projectController.getState().sampler.pads[padId]?.sliceNotes),
        [target?.fx, target?.fx2, target?.fx3],
      );
      const typedSliOnEmptyStep = !target?.events?.length &&
        (target?.instrumentId === null || target?.instrumentId === undefined || !target.note || target.note === '---' || target.note === 'OFF') &&
        [target?.fx, target?.fx2, target?.fx3].includes('SLI');
      const sliceCapture = capture?.kind === 'command' && typedSliOnEmptyStep
        ? { kind: 'stored' as const, slice: capture.slice }
        : capture;
      const recordedEvent = createRecordedStepEvent({
          note: chromaticNote(sliceCapture?.kind === 'note' ? sliceCapture.semitoneOffset : semitoneOffset),
          instrumentId,
          padId: instrumentId,
          velocity: hitVelocity,
          subTickOffset: position.subTickOffset,
          playMode: legacyPlaybackMode(padSettings.triggerMode),
          triggerMode: padSettings.triggerMode,
          plyMode: padSettings.plyMode,
          ...(resolvedSlice === undefined && padSettings.loopStartFrame !== undefined
            ? { loopStartFrame: padSettings.loopStartFrame }
            : {}),
          sliceStartFrame: range.start,
          sliceEndFrame: playThrough && resolvedSlice !== undefined ? buffer.length : range.end,
          isReversed: padSettings.plyMode.startsWith('rev'),
          ...(sliceCapture?.kind === 'stored' ? { sliceIndex: sliceCapture.slice } : {}),
          ...(sliceCapture?.kind === 'command' ? { recordedSliceLane: sliceCapture.lane } : {}),
          ...(sliceCapture?.kind === 'command' && sliceCapture.lane === 1 ? { fx: 'SLI', fxValue: sliceCapture.slice } : {}),
          ...(sliceCapture?.kind === 'command' && sliceCapture.lane === 2 ? { fx2: 'SLI', fx2Value: sliceCapture.slice } : {}),
          ...(sliceCapture?.kind === 'command' && sliceCapture.lane === 3 ? { fx3: 'SLI', fx3Value: sliceCapture.slice } : {}),
        });
      // Stacking rules (2026-12-08): a typed note already on this step stays as the stack's primary hit.
      const typedPad = target && !target.events?.length ? instrumentIdToPadId(target.instrumentId) : null;
      const seed = target && typedPad !== null && target.instrumentId !== null
        ? stackEventForPad(target.instrumentId, padBank.getPadSettings(typedPad) ?? undefined, {
            note: target.note, velocity: target.velocity ?? 127, subTickOffset: target.subTickOffset ?? 0, pull: target.pull,
            ...(target.sliceIndex === undefined || target.sliceIndex === null ? {} : { sliceIndex: target.sliceIndex }),
            fx: target.fx, fxValue: target.fxValue, fx2: target.fx2, fx2Value: target.fx2Value, fx3: target.fx3, fx3Value: target.fx3Value,
          }) ?? undefined
        : undefined;
      if (target && typedPad && target.note !== '---' && target.note !== 'OFF' && !seed) {
        setTransportMessage(`Pad ${typedPad} is unavailable — existing note preserved; hit not recorded.`);
        return;
      }
      const track = recordTrack;
      if (projectController.isPadPolyphonic(padId)) projectController.recordPadHit(position.patternIndex, position.step, slotOf(track), recordedEvent, seed, replaceWithin);
      else projectController.recordLiveHit(position.patternIndex, position.step, slotOf(track), {
            note: recordedEvent.note, instrumentId, subTickOffset: position.subTickOffset, velocity: recordedEvent.velocity,
            ...(recordedEvent.sliceIndex === undefined ? {} : { sliceIndex: recordedEvent.sliceIndex }),
          }, recordedEvent, seed, replaceWithin);
      if (track !== projectController.getSelectedTrackIndex() || spilled) markTakeTrack(track);
      setTransportMessage(spilled ? `⚠️ SPILL: ${padId} → T${track + 1} (T${homeTrack + 1} step full).` : made);
      if (gated) captured = { track, instrumentId, generation: startGeneration.current };
      return track;
    }, semitoneOffset, pointerTime, sliceIndex, playThrough);
    return (releasePointerTime?: number) => {
      release(releasePointerTime);
      if (!captured || !recordingRef.current || captured.generation !== startGeneration.current) return;
      const currentContext = audioEngine.getContext();
      const time = currentContext && releasePointerTime !== undefined && Number.isFinite(releasePointerTime)
        ? currentContext.currentTime + (releasePointerTime - performance.now()) / 1000 : currentContext?.currentTime;
      if (time === undefined) return;
      const heard = trackerEngine.recordPositionHeard(time, currentContext ? recordOffsetSeconds(currentContext) : 0, captured.track);
      if (!heard) return;
      const position = quantized(heard);
      projectController.recordRelease(position.patternIndex, position.step, position.slot ?? captured.track, captured.instrumentId, position.subTickOffset);
    };
  }, [markTakeTrack, padBank.getPadSettings, padBank.triggerPad, playhead, quantized, recBars, resolveActiveBus]);

  /** The pads as they are once their audio is loaded; after a reload it loads on first use. */
  const readyPads = useCallback(async (padIds: readonly string[]) => {
    await padBank.preparePads([...padIds]);
    return Object.fromEntries(padIds.flatMap((id) => { const slot = padBank.getPadSettings(id); return slot ? [[id, slot]] : []; }));
  }, [padBank.getPadSettings, padBank.preparePads]);

  /** Plays a pad with its table from the table window; never records. Loops and gates end after a moment. */
  const auditionPad = useCallback((padId: string) => {
    const release = padBank.triggerPad(padId);
    window.setTimeout(() => release(), 1500);
  }, [padBank.triggerPad]);

  const changeTubeWarmth = (percent: number) => {
    audioEngine.setTubeWarmth(percent);
    setTubeWarmth(audioEngine.getTubeWarmth());
  };

  // MORE closes on any press outside it: another key, another screen, the panel itself (owner 2026-12-23).
  useEffect(() => {
    if (!moreOpen) return undefined;
    const close = (event: Event) => {
      if (event.target instanceof Element && !event.target.closest('.pu-menu, .more-key')) setMoreOpen(false);
    };
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('click', close, true);
    return () => { document.removeEventListener('pointerdown', close, true); document.removeEventListener('click', close, true); };
  }, [moreOpen]);

  if (projectController.isReadOnly()) {
    return <main className="app-shell bg-black text-rose-300 p-6 font-mono" role="alert">PROJECT COULD NOT BE LOADED — EDITING DISABLED. EXISTING DATA WAS NOT OVERWRITTEN. CHECK BROWSER STORAGE AND RELOAD.</main>;
  }

  const baseStep = playing || paused || transportCursorVisible ? playhead : activeStep;
  const visibleStep = paused && pausedPadTarget.snappedPhraseStep !== null ? pausedPadTarget.snappedPhraseStep : baseStep;
  const displayStepNumber = Math.max(0, visibleStep % 16).toString(16).toUpperCase().padStart(2, '0');

  /** The existing views, shared by their tabs and the PANEL's MENU frame (CSS step 3a, 2026-12-20). */
  const viewFor = (view: MenuPage, parts?: SamplerParts): React.ReactNode => {
    if (view === 'table') return (
      <PhraseTableEditor slots={padBank.slots} activeStep={visibleStep} delayedSteps={delayedSteps}
        transportPlaying={playing} transportPaused={paused} transportBusy={playing || starting} mode="table"
        linkedPad={linkedPad} onAuditionPad={auditionPad} />
    );
    if (view === 'sampler' && parts) return <SamplerPage padBank={padBank} recorder={recorder} parts={parts} />;
    if (view === 'sampler') return <SamplerWorkspace padBank={padBank} recorder={recorder} triggerPad={triggerPad} />;
    if (view === 'song') return <SongScreen onOpenChain={() => undefined} />;
    if (view === 'groove') return null;
    return (
      <>
        <MixerTrackFaders />
        <SendDelayPanel />
        <DjFilterPanel />
        {/* T5: the sidechain lives in a pop-up (bus 1). */}
        <div className="mt-3">
          <button type="button" className="compact-block-button px-3 py-1 text-cyan-300 font-bold"
            title="Sidechain: a pad or track dips the target tracks." onClick={() => setSidechainOpen(true)}>SIDECHAIN</button>
        </div>
        {sidechainOpen && <SidechainPanel onClose={() => setSidechainOpen(false)} />}
      </>
    );
  };

  const panelView = currentTab === 'panel';
  const savedLocally = padBank.storageReady && !padBank.storageError && !projectController.hasSaveError() && !['SAVING', 'DELETING'].includes(padBank.storageStatus);
  /**
   * Screen fit (owner 2026-12-20): on the PANEL view the old header and footer give way to one slim
   * utility strip. Everything the panel doesn't already have stays here; rarely used keys and the
   * other views sit behind ⋯ MORE until steps 3-5 give them homes. The footer stays mounted (hidden).
   */
  const startAudio = () => {
    setAudioError(false);
    void audioEngine.initialize().catch(() => setAudioError(true));
  };
  const setFill = (held: boolean) => { setFillActive(held); trackerEngine.setFillActive(held); };
  // Messages leave by themselves, on the LCD and in the menu frame alike; the ones that ask for something stay.
  useEffect(() => {
    if (!transportMessage || noticeStays(transportMessage)) return undefined;
    const timer = window.setTimeout(() => setTransportMessage(''), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [transportMessage]);
  useEffect(() => {
    if (!bundleStatus) return undefined;
    const timer = window.setTimeout(() => setBundleStatus(''), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [bundleStatus]);
  const panelNotice = padBank.storageError ? padBank.storageStatus : projectController.hasSaveError() ? 'PHRASE SAVE FAILED' : transportMessage || bundleStatus;
  const takeKeys = (armed && playing) || takeChoice ? (
      <>
        {armed && playing && (
          <button type="button" className="btn red" aria-label="Abort the pass in progress"
            onClick={() => { projectController.abortTake(); stopTransport(); setTransportMessage('ABORT: the pass in progress was removed.'); }}>ABORT</button>
        )}
        {takeChoice && (
          <>
            <button type="button" className="btn" onClick={() => setTakeChoice(false)}>KEEP TAKE</button>
            <button type="button" className="btn red" onClick={() => {
              setTakeChoice(false);
              setTransportMessage(projectController.discardLastTake() ? 'DISCARD: the last pass was removed.' : 'Nothing to discard: the last pass was already changed.');
            }}>DISCARD</button>
          </>
        )}
      </>
  ) : null;
  /** ⋯ MORE: the rarely used keys, opened from the panel or the MENU frame. */
  const renderPanelMore = () => (
    <div className="panel-utility is-dock">
      {moreOpen && (
        <div className="pu-menu" role="menu" aria-label="More">
          <div className="pu-menu-row"><span className="pu-label">EDIT</span>
            <button type="button" className="pu-btn" onClick={handleRedo} disabled={!projectController.canRedo()}>REDO</button>
            <button type="button" className="pu-btn" onClick={() => handleClearSelectedPad(padBank.selectedPadId)} aria-label={`Clear pad ${padBank.selectedPadId} and reset ADSR`}>CLR PAD {padBank.selectedPadId}</button>
          </div>
          <div className="pu-menu-row"><span className="pu-label">PROJECT</span>
            <button type="button" className="pu-btn" onClick={() => void exportBundle()} disabled={bundleBusy || !padBank.storageReady}>EXPORT .SP8</button>
            <button type="button" className="pu-btn" onClick={() => bundleInputRef.current?.click()} disabled={bundleBusy || !padBank.storageReady}>IMPORT .SP8</button>
            <button type="button" className="pu-btn" aria-pressed={silent === 'play'}
              title={silent === 'play' ? 'Heard on Silent; other apps pause' : 'Other apps keep playing; Silent mutes SP-M8x'}
              onClick={() => silentMode.setMode(silent === 'play' ? 'mix' : 'play')}>SILENT: {silent === 'play' ? 'PLAY' : 'MIX'}</button>
          </div>
          <div className="pu-menu-row"><span className="pu-label">MASTER</span>
            <label className="pu-read">TUBE WARMTH
              <NeutralRange aria-label="Tube warmth" min={0} max={100} step={1} value={tubeWarmth} className="w-20"
                onNeutral={() => changeTubeWarmth(0)} onChange={(e) => changeTubeWarmth(Number(e.target.value))} />
              {tubeWarmth}%
            </label>
          </div>
          <div className="pu-menu-row"><span className="pu-label">REC</span>
            <button type="button" aria-pressed={calibrating} disabled={calibrating} onClick={() => { setMoreOpen(false); void startCalibration(); }}
              className={`pu-btn ${calibrating ? 'is-amber' : ''}`}>{calibrating ? 'CALIBRATING…' : 'CALIBRATE'}</button>
            <span className="pu-read">OFFSET {recOffsetMs !== null ? `${recOffsetMs} ms`
              : `${Math.round(recordOffsetSeconds(audioEngine.getContext() ?? { currentTime: 0 }) * 1000)} ms est.`}</span>
            {recOffsetMs !== null && <button type="button" onClick={resetRecordOffset} className="pu-btn" aria-label="Reset recording offset">RESET</button>}
            {velMode === 'fixed' && (
              <label className="pu-read">FIXED VEL
                <NeutralRange min={1} max={127} aria-label="Fixed velocity" value={velFixed} className="w-20"
                  onNeutral={() => { setFixedVelocity(0x7f); setVelFixed(fixedVelocity()); }}
                  onChange={(e) => { setFixedVelocity(Number(e.target.value)); setVelFixed(fixedVelocity()); }} />
                {velFixed.toString(16).toUpperCase().padStart(2, '0')}
              </label>
            )}
            <label className="pu-read">CLICK LEVEL
              <NeutralRange aria-label="Metronome level" min="0" max="1" step="0.01" value={metronomeVolume} className="w-20"
                onNeutral={() => handleMetronomeChange(metronomeEnabled, 0.15)} onChange={(e) => handleMetronomeChange(metronomeEnabled, Number(e.target.value))} />
            </label>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className={`app-shell chassis flex flex-col w-full text-[var(--text-primary)] font-mono overflow-hidden select-none ${panelView ? 'is-panel-view' : ''}`}>
      <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-[var(--bg-canvas)] border-b border-[var(--border-grid)] shrink-0">
        <h1 className="text-xs font-black tracking-widest text-[var(--accent-phrase)]">SP-M8x <span className="text-zinc-500 font-normal">v0.9.2</span></h1>
        <nav className="workspace-nav flex items-center space-x-1 bg-zinc-950 p-1 rounded-lg border border-[var(--border-grid)]">
          {(['panel', 'phrase', 'table', 'song', 'mixer', 'sampler'] as const).map((tab) => (
            <button key={tab} type="button" aria-current={currentTab === tab ? 'page' : undefined} onClick={() => setCurrentTab(tab)}
              className={`px-3 py-1 text-[10px] font-bold tracking-wider rounded uppercase border ${currentTab === tab ? 'text-[var(--accent-phrase)] border-[var(--accent-phrase)] bg-cyan-950/40' : 'text-zinc-500 border-transparent'}`}>[ {tab} ]</button>
          ))}
        </nav>
        <div className="app-header-actions flex flex-wrap items-center gap-1">
          <button type="button" className="transport-control" onClick={handleUndo} disabled={!projectController.canUndo()} aria-label="Undo" title="Undo (Ctrl/Cmd+Z)">UNDO</button>
          <button type="button" className="transport-control" onClick={handleRedo} disabled={!projectController.canRedo()} aria-label="Redo" title="Redo (Ctrl/Cmd+Shift+Z)">REDO</button>
          {/* SNAPSHOT / REVERT (step 9): one slot for this session; REVERT is one undo step. */}
          <button type="button" aria-label="Snapshot the arrangement" aria-pressed={projectController.hasSnapshot()}
            title="Keep the arrangement as it is now (phrases, tables, grooves, BPM). This session only."
            onClick={() => { projectController.takeSnapshot(); setTransportMessage('SNAPSHOT kept: REVERT comes back here.'); }}
            className={`transport-control ${projectController.hasSnapshot() ? 'border-cyan-300 text-cyan-200 shadow-[0_0_10px_2px_rgba(34,211,238,0.5)]' : ''}`}>SNAPSHOT</button>
          <button type="button" className="transport-control" aria-label="Revert to the snapshot" disabled={!projectController.hasSnapshot()}
            title="Back to the SNAPSHOT (UNDO brings your edits back)."
            onClick={() => { if (handleRevert()) setTransportMessage('REVERT: back to the SNAPSHOT. UNDO brings your edits back.'); }}>REVERT</button>
          <button type="button" className="transport-control" onClick={() => handleClearSelectedPad(padBank.selectedPadId)} aria-label={`Clear pad ${padBank.selectedPadId} and reset ADSR`}>CLR PAD</button>
          <button type="button" className="transport-control" aria-pressed={silent === 'play'}
            title={silent === 'play' ? 'Heard on Silent; other apps pause' : 'Other apps keep playing; Silent mutes SP-M8x'}
            onClick={() => silentMode.setMode(silent === 'play' ? 'mix' : 'play')}>SILENT: {silent === 'play' ? 'PLAY' : 'MIX'}</button>
          <button type="button" className="transport-control" onClick={() => void exportBundle()} disabled={bundleBusy || !padBank.storageReady}>EXPORT .SP8</button>
          <button type="button" className="transport-control" onClick={() => bundleInputRef.current?.click()} disabled={bundleBusy || !padBank.storageReady}>IMPORT .SP8</button>
          <input ref={bundleInputRef} className="hidden" type="file" accept=".sp8,application/json" aria-label="Import SP8 project bundle"
            onChange={(event) => { const file = event.target.files?.[0]; if (file) void importBundle(file); }} />
          {bundleStatus && <span role={bundleStatus.includes('FAILED') ? 'alert' : 'status'} className="text-[9px] text-cyan-300">{bundleStatus}</span>}
        </div>
      </header>
      {panelView && moreOpen && renderPanelMore()}
      <main className={`workspace-main relative ${currentTab === 'table' ? 'workspace-main-table' : ''} ${panelView ? 'is-panel-main' : ''} flex-1 flex overflow-hidden p-3 gap-3 bg-[var(--bg-shell-deep)]`}>
        {currentTab === 'panel' ? (
          // CSS stage step 2: the v5 main panel, opened first; the other tabs stay until step 3 swaps the views.
          <MainPanel bpm={currentBpm} onBpmChange={handleBpmChange} onRevert={handleRevert} onTapTempo={handleTapTempo}
            playing={playing || starting} onPlayStop={(mode) => (playing || starting ? stopTransport() : startTransport(mode))}
            onOpenGroove={() => setGrooveOpen(true)}
            canUndo={projectController.canUndo()} onUndo={handleUndo}
            eraseHeld={liveEraseState.isEraseHeld} eraseTarget={liveEraseState.isPadHeld ? liveEraseState.targetPadId : null}
            onEraseHold={(held) => setLiveEraseState(held ? projectController.setLiveEraseHold(true, padBank.selectedPadId) : projectController.setLiveEraseHold(false))}
            recQuant={recQuant} onRecQuant={(next) => { setRecQuant(next); saveRecQuant(next); }}
            recBars={recBars} onRecBars={(next) => { setRecBars(next); saveRecBars(next); }}
            velMode={velMode} onVelMode={(next) => { setVelMode(next); setVelocityMode(next); }}
            padBank={padBank} triggerPad={triggerPad}
            armed={armed} onToggleArm={() => setArmed(!armed)} renderMenuPage={viewFor}
            audioState={engineStatus.state} audioBlocked={audioError} onStartAudio={startAudio}
            paused={paused} onPause={pauseTransport} fillActive={fillActive} onFill={setFill}
            countIn={countInEnabled} onCountIn={() => setCountInEnabled(!countInEnabled)}
            click={metronomeEnabled} onClickToggle={() => handleMetronomeChange(!metronomeEnabled)}
            moreOpen={moreOpen} onMore={() => setMoreOpen((open) => !open)} takeKeys={takeKeys} notice={panelNotice}
            step={visibleStep}
            audioHint={engineStatus.state === 'running' ? '' : engineStatus.state === 'closed' ? 'AUDIO CLOSED — RELOAD' : 'TAP THE LED FOR AUDIO'}
            displayStatus={<>{engineStatus.state === 'running' && <span>{engineStatus.voices} V</span>}<StorageStatus savedLocally={savedLocally} /></>}
            masterVolume={<MasterVolume />}
            renderSong={(onOpenChain) => <SongScreen onOpenChain={onOpenChain} />}
            renderChain={(onOpenPhrase) => <ChainScreen onOpenPhrase={onOpenPhrase} />}
            renderPhrase={(openTool, place) => (
              <PhraseTableEditor look="lcd" place={place} openTool={openTool} recording={armed && (playing || starting)} onReadyPads={readyPads} slots={padBank.slots} activeStep={visibleStep} delayedSteps={delayedSteps}
                transportPlaying={playing} transportPaused={paused} transportBusy={playing || starting} mode="phrase"
                linkedPad={linkedPad}
                recordedTakeTracks={recordedTakeTracks} onTrackViewed={clearViewedTakeTrack} />
            )}
            renderPhraseFull={(openTool) => (
              <PhraseTableEditor look="lcd-full" openTool={openTool} recording={armed && (playing || starting)} slots={padBank.slots} activeStep={visibleStep} delayedSteps={delayedSteps}
                transportPlaying={playing} transportPaused={paused} transportBusy={playing || starting} mode="phrase"
                linkedPad={linkedPad}
                recordedTakeTracks={recordedTakeTracks} onTrackViewed={clearViewedTakeTrack} onReadyPads={readyPads} />
            )} />
        ) : currentTab === 'phrase' ? (
          <div className="phrase-workspace">
            <PhraseTableEditor slots={padBank.slots} activeStep={visibleStep} delayedSteps={delayedSteps}
              transportPlaying={playing} transportPaused={paused} transportBusy={playing || starting} mode="phrase"
              linkedPad={linkedPad}
              recordedTakeTracks={recordedTakeTracks} onTrackViewed={clearViewedTakeTrack} />
            <SamplerWorkspace padBank={padBank} recorder={recorder} triggerPad={triggerPad} compact />
          </div>
        ) : (currentTab === 'table' || currentTab === 'sampler') ? viewFor(currentTab) : (
          <section className="workspace-secondary flex-1 p-4 bg-[var(--bg-canvas)] border border-[var(--border-grid)] rounded-xl">
            <h2 className="text-sm text-cyan-300 uppercase">{currentTab}</h2>
            {viewFor(currentTab === 'song' ? 'song' : 'mixer')}
          </section>
        )}
      </main>
      <footer className="flex items-center justify-between px-4 py-2 bg-[var(--bg-canvas)] border-t border-[var(--border-grid)] text-[10px] text-zinc-400 shrink-0">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="flex items-center space-x-1.5">
            <span className={`w-2 h-2 rounded-full ${engineStatus.state === 'running' ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
            {engineStatus.state === 'running' ? <span className="text-zinc-300 font-bold">ENGINE READY</span>
              : engineStatus.state === 'closed' ? <span role="alert" className="text-rose-300 font-bold">AUDIO CLOSED — RELOAD</span>
                : <button type="button" className="text-amber-300 font-bold" onClick={() => {
                  setAudioError(false);
                  void audioEngine.initialize().catch(() => setAudioError(true));
                }}>{audioError ? 'AUDIO BLOCKED — TAP TO RETRY' : engineStatus.state === 'idle' ? 'TAP TO START AUDIO' : 'AUDIO PAUSED — TAP TO RESUME'}</button>}
          </span>
          <span>VOICES: <strong className="text-zinc-200">{engineStatus.voices}</strong></span>
          <button type="button" aria-pressed={playing || paused} onClick={() => startTransport()} className="transport-control text-cyan-300">{starting ? 'CANCEL' : paused ? 'RESUME' : playing ? 'PLAYING' : 'PLAY'}</button>
          <button type="button" aria-pressed={paused} disabled={!playing} onClick={pauseTransport} className="transport-control text-amber-300">PAUSE</button>
          <button type="button" onClick={stopTransport} className="transport-control text-rose-300">STOP</button>
          <button type="button" aria-pressed={armed} onClick={() => setArmed(!armed)} className={`transport-control ${armed ? 'text-rose-300' : 'text-zinc-400'}`}>{armed ? 'PHRASE REC ARMED' : 'PHRASE REC'}</button>
          {/* ABORT (step 5c): stops and removes only the pass in progress. */}
          {armed && playing && (
            <button type="button" onClick={() => { projectController.abortTake(); stopTransport(); setTransportMessage('ABORT: the pass in progress was removed.'); }}
              className="transport-control text-rose-300" aria-label="Abort the pass in progress">ABORT</button>
          )}
          {takeChoice && (
            <span className="flex items-center gap-1 text-amber-300" aria-label="Last take">TAKE:
              <button type="button" className="transport-control text-zinc-200" onClick={() => setTakeChoice(false)}>KEEP</button>
              <button type="button" className="transport-control text-rose-300" onClick={() => {
                setTakeChoice(false);
                setTransportMessage(projectController.discardLastTake() ? 'DISCARD: the last pass was removed.' : 'Nothing to discard: the last pass was already changed.');
              }}>DISCARD</button>
            </span>
          )}
          {/* REC QUANT (step 5b): snaps recorded hits and let-go OFFs to the grid; follows the groove. */}
          <label className="flex items-center gap-1 text-zinc-400">REC QUANT
            <select aria-label="Record quantize" value={recQuant} className="bg-zinc-900 text-zinc-200 border border-zinc-700 px-1"
              onChange={(e) => { const next = e.target.value; if (isRecQuant(next)) { setRecQuant(next); saveRecQuant(next); } }}>
              {REC_QUANT_OPTIONS.map((option) => <option key={option} value={option}>{option === 'off' ? 'OFF' : option}</option>)}
            </select>
          </label>
          {/* VEL (step 6): FIXED level, or ZONE (top of a pad 7F, bottom 20). Sets the VOL of live and recorded hits. */}
          <label className="flex items-center gap-1 text-zinc-400">VEL
            <select aria-label="Pad velocity mode" value={velMode} className="bg-zinc-900 text-zinc-200 border border-zinc-700 px-1"
              onChange={(e) => { const next = e.target.value; if (isVelocityMode(next)) { setVelMode(next); setVelocityMode(next); } }}>
              <option value="fixed">FIXED</option>
              <option value="zone">ZONE</option>
            </select>
          </label>
          {velMode === 'fixed' && (
            <label className="flex items-center gap-1 text-zinc-400">
              <NeutralRange min={1} max={127} aria-label="Fixed velocity" value={velFixed} className="w-16"
                onNeutral={() => { setFixedVelocity(0x7f); setVelFixed(fixedVelocity()); }}
                onChange={(e) => { setFixedVelocity(Number(e.target.value)); setVelFixed(fixedVelocity()); }} />
              <span className="tabular-nums text-zinc-200">{velFixed.toString(16).toUpperCase().padStart(2, '0')}</span>
            </label>
          )}
          <button type="button" aria-pressed={liveEraseState.isEraseHeld}
            onPointerDown={() => setLiveEraseState(projectController.setLiveEraseHold(true, padBank.selectedPadId))}
            onPointerUp={() => setLiveEraseState(projectController.setLiveEraseHold(false))}
            onPointerCancel={() => setLiveEraseState(projectController.setLiveEraseHold(false))}
            onBlur={() => setLiveEraseState(projectController.setLiveEraseHold(false))}
            className={`transport-control ${liveEraseState.isEraseHeld ? 'text-amber-300' : 'text-zinc-400'}`}>ERASE</button>
          {liveEraseState.isEraseHeld && (
            <span role="status" className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${
              liveEraseState.isRecording && liveEraseState.activeBus === 'MST' ? 'border-zinc-700 text-zinc-500'
                : liveEraseState.isPadHeld && liveEraseState.targetPadId ? 'border-rose-400/70 bg-rose-950/50 text-rose-200'
                  : 'border-amber-400/70 bg-amber-950/40 text-amber-300'
            }`}>
              {liveEraseState.isPadHeld && liveEraseState.targetPadId ? `PAD LOCK · ${liveEraseState.targetPadId}` : 'ERASE ARM · --'}
            </span>
          )}
          <label className="flex items-center gap-1"><input aria-label="One bar count-in" type="checkbox" checked={countInEnabled} onChange={(e) => setCountInEnabled(e.target.checked)} />COUNT IN</label>
          {/* Recording delay compensation (step 5a): measured per device; the estimate until then. */}
          <button type="button" aria-pressed={calibrating} disabled={calibrating} onClick={() => { void startCalibration(); }}
            className={`transport-control ${calibrating ? 'text-amber-300' : 'text-zinc-400'}`}>{calibrating ? 'CALIBRATING…' : 'CALIBRATE'}</button>
          <span aria-label="Recording offset" className="text-zinc-500">
            REC OFFSET {recOffsetMs !== null ? `${recOffsetMs} ms`
              : `${Math.round(recordOffsetSeconds(audioEngine.getContext() ?? { currentTime: 0 }) * 1000)} ms est.`}
          </span>
          {recOffsetMs !== null && (
            <button type="button" onClick={resetRecordOffset} className="transport-control text-zinc-500" aria-label="Reset recording offset">RESET</button>
          )}
          <button type="button" aria-pressed={fillActive}
            onPointerDown={() => { setFillActive(true); trackerEngine.setFillActive(true); }}
            onPointerUp={() => { setFillActive(false); trackerEngine.setFillActive(false); }}
            onPointerCancel={() => { setFillActive(false); trackerEngine.setFillActive(false); }}
            onBlur={() => { setFillActive(false); trackerEngine.setFillActive(false); }}
            className={`transport-control ${fillActive ? 'text-amber-300' : 'text-zinc-500'}`}>FILL</button>
          <div className="flex items-center gap-1">
            <label className="flex items-center gap-1">BPM
              <input ref={bpmInputRef} aria-label="Tempo BPM" type="number" min={MIN_BPM} max={MAX_BPM} step="0.1" value={bpmDraft}
                onChange={(e) => setBpmDraft(e.target.value)} onBlur={commitBpmDraft}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitBpmDraft(); e.currentTarget.blur(); } }}
                className="w-16 bg-zinc-950 border border-zinc-700 text-zinc-100 px-1" />
            </label>
            <button type="button" aria-label="Decrease BPM" onClick={() => stepBpm(-1)} className="transport-control px-2">-</button>
            <button type="button" aria-label="Increase BPM" onClick={() => stepBpm(1)} className="transport-control px-2">+</button>
            <input aria-label="Tempo BPM slider" type="range" min={MIN_BPM} max={MAX_BPM} step="0.1" value={currentBpm} onChange={(e) => handleBpmChange(Number(e.target.value))} />
          </div>
          <button type="button" className="transport-control" onClick={handleTapTempo}>TAP TEMPO</button>
          <label className="flex items-center gap-1"><input aria-label="Metronome" type="checkbox" checked={metronomeEnabled} onChange={(e) => handleMetronomeChange(e.target.checked)} />CLICK</label>
          <label className="flex items-center gap-1">LEVEL<NeutralRange aria-label="Metronome level" min="0" max="1" step="0.01" value={metronomeVolume} onNeutral={() => handleMetronomeChange(metronomeEnabled, 0.15)} onChange={(e) => handleMetronomeChange(metronomeEnabled, Number(e.target.value))} /></label>
          <button type="button" className="transport-control" title="M8 grooves: the song groove and grooves 01-1F."
            onClick={() => setGrooveOpen(true)}>GROOVE {grooveId.toString(16).toUpperCase().padStart(2, '0')}</button>
          <span role="status">STEP {displayStepNumber} · SUB <SubtickNumber /></span>
          <LiveEraseSweep playing={playing} playhead={playhead} liveEraseState={liveEraseState} onErased={setLiveEraseState} />
          {paused && pausedPadTarget.isPadLocked && pausedPadTarget.lockedPadId && <span role="status" className="text-amber-300">SNAP PAD: {pausedPadTarget.lockedPadId}</span>}
          {!panelView && <MasterOutput savedLocally={padBank.storageReady && !padBank.storageError && !projectController.hasSaveError() && !['SAVING', 'DELETING'].includes(padBank.storageStatus)} />}
          {padBank.storageError && <span role="alert" className="text-rose-400">{padBank.storageStatus}</span>}
          {projectController.hasSaveError() && <span role="alert" className="text-rose-400">PHRASE SAVE FAILED</span>}
          {transportMessage && <span role="alert" className="text-rose-400">{transportMessage}</span>}
          <span className="sr-only" aria-live="polite">Project revision {projectRevision}</span>
        </div>
      </footer>
      {grooveOpen && <GroovePanel onClose={() => setGrooveOpen(false)} onHalf={() => setTransportMessage('')} />}
    </div>
  );
};

export default SPM8xDashboard;
/** SUB readout: the only part of the footer that redraws on every sub-tick (jitter fix J1). */
function SubtickNumber() {
  return <>{useDisplaySubtick()}</>;
}

/**
 * Continuous playhead + subtick sweep while ERASE + Pad are both held during playback. Its own
 * component, so only it re-runs on each sub-tick, not the whole dashboard (jitter fix J1).
 */
function LiveEraseSweep({ playing, playhead, liveEraseState, onErased }: {
  playing: boolean;
  playhead: number;
  liveEraseState: LivePadEraseState;
  onErased: (state: LivePadEraseState) => void;
}) {
  const subtick = useDisplaySubtick();
  const lastSweepKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!playing || playhead < 0 || !canLiveErasePad(liveEraseState) || !liveEraseState.targetPadId) {
      lastSweepKeyRef.current = null;
      return;
    }
    const padId = liveEraseState.targetPadId;
    const trackIndex = projectController.recordTrackForPad(padId);
    // The phrase and step its track is on.
    const heard = trackerEngine.heardPlaces()[trackIndex];
    if (!heard) return;
    const { patternIndex, slot } = phraseSlot(heard.phrase);
    const step = trackerEngine.heardRow(trackIndex) ?? playhead;
    const sweepKey = `${heard.phrase}:${trackIndex}:${step}:${subtick}:${padId}`;
    if (lastSweepKeyRef.current === sweepKey) return;
    lastSweepKeyRef.current = sweepKey;

    const didErase = projectController.erasePadAtStep(patternIndex, step, padId, subtick, slot);
    if (!didErase) {
      projectController.erasePadAtStep(patternIndex, step, padId, undefined, slot);
    }
    onErased(projectController.getLiveEraseState());
  }, [liveEraseState, onErased, playhead, playing, subtick]);
  return null;
}
