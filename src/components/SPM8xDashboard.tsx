import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SamplerWorkspace } from '../sampler/SamplerWorkspace';
import { usePadBank, useEngineStatus } from '../sampler/usePadBank';
import { useInputRecorder } from '../sampler/useInputRecorder';
import { audioEngine } from '../audio/audioEngine';
import { MasterOutput } from '../audio/MasterOutput';
import { GROOVE_PRESETS, trackerEngine } from '../tracker/trackerEngine';
import { trackerBridge } from '../tracker/trackerBridge';
import { projectController, type Pattern, type TrackerStepItem } from '../project/projectController';
import { PhraseTableEditor, type EditorProps } from '../tracker/PhraseTableEditor';
import { SongArrangementView } from '../tracker/SongArrangementView';
import { chromaticNote } from '../sampler/chromatic';
import { instrumentIdToPadId, padIdToInstrumentId } from '../sampler/padIds';
import { rangeFromPercent } from '../sampler/sampleRange';
import { sliceRange } from '../sampler/gridSlices';
import { exportSp8Bundle, importSp8Bundle } from '../project/sp8Bundle';
import { readStoredAudio } from '../sampler/padStorage';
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
  clearPadScope,
  createInitialLivePadEraseState,
  erasePadAtStepAndSubtick,
  resolveAdsrOnPadEvent,
  setEraseHold,
  setLiveEraseTargetPad,
  setPadHold,
  syncLiveEraseTransport,
  type LivePadEraseState,
  type SequencerStepRecord,
} from '../tracker/padEraseAndClear';
import type { FxBus } from '../fx/fxEngine';

export type WorkspaceTab = 'phrase' | 'table' | 'song' | 'mixer' | 'sampler';

export interface SPM8xDashboardProps {
  initialTab?: WorkspaceTab;
  activeStep?: number;
}

const MIN_BPM = 40;
const MAX_BPM = 300;

function clampBpm(value: number): number {
  return Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(value * 10) / 10));
}

function collectPatternPadIds(pattern: Pattern): string[] {
  const padIds = new Set<string>();
  for (const track of pattern.tracks) {
    for (let stepIndex = 0; stepIndex < pattern.length; stepIndex++) {
      const step = track.steps[stepIndex];
      if (!step) continue;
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

function toSequencerStepRecords(pattern: Pattern, trackIndex: number): SequencerStepRecord[] {
  const trackSteps = pattern.tracks[trackIndex]?.steps ?? [];
  return Array.from({ length: pattern.length }, (_, stepIndex) => {
    const step = trackSteps[stepIndex];
    const events = step?.events ?? [];
    const subticks = events
      .map((ev, idx) => ({
        subtickIndex: typeof ev.subTickOffset === 'number' ? ev.subTickOffset : idx,
        padId: instrumentIdToPadId(ev.instrumentId ?? ev.padId),
        instrumentId: ev.instrumentId !== undefined ? String(ev.instrumentId) : null,
        value: ev.velocity,
      }))
      .filter((entry) => entry.padId !== null || entry.instrumentId !== null);

    return {
      stepIndex,
      trackIndex,
      padId: instrumentIdToPadId(step?.instrumentId),
      instrumentId:
        step?.instrumentId !== null && step?.instrumentId !== undefined
          ? String(step.instrumentId)
          : null,
      note: step?.note ?? '---',
      fx1: step?.fx ?? null,
      fx2: step?.fx2 ?? null,
      fx3: step?.fx3 ?? null,
      subticks,
    };
  });
}

function applyClearedStepRecords(
  patternIndex: number,
  trackIndex: number,
  prevSteps: readonly TrackerStepItem[],
  nextRecords: readonly SequencerStepRecord[],
): void {
  const count = Math.min(prevSteps.length, nextRecords.length);
  for (let stepIndex = 0; stepIndex < count; stepIndex++) {
    const prevStep = prevSteps[stepIndex];
    const nextRec = nextRecords[stepIndex];
    if (!prevStep || !nextRec) continue;

    const prevPadId = instrumentIdToPadId(prevStep.instrumentId);
    const nextPadId = nextRec.padId;
    if (prevPadId === nextPadId && (prevStep.note ?? '---') === (nextRec.note ?? prevStep.note ?? '---')) {
      continue;
    }

   const parsedInstrumentId =
      nextRec.instrumentId !== null && nextRec.instrumentId !== undefined
        ? Number(nextRec.instrumentId)
        : null;
    const nextInstrumentId =
      parsedInstrumentId !== null && Number.isFinite(parsedInstrumentId)
        ? parsedInstrumentId
        : typeof nextRec.padId === 'string'
          ? padIdToInstrumentId(nextRec.padId)
          : null;

    const nextPatch: Partial<TrackerStepItem> = {
      instrumentId: nextInstrumentId,
      note: nextPadId === null ? '---' : (nextRec.note ?? prevStep.note ?? '---'),
    };
    if (nextPadId === null) {
      nextPatch.events = [];
    }
    projectController.updateStep(patternIndex, stepIndex, nextPatch, trackIndex);
  }
}

export const SPM8xDashboard: React.FC<SPM8xDashboardProps> = ({ initialTab = 'phrase', activeStep = -1 }) => {
  const [currentTab, setCurrentTab] = useState<WorkspaceTab>(initialTab);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [stagedCtrl, setStagedCtrl] = useState<[number, number, number]>([0, 0, 0]);
  const [confirmedCtrl, setConfirmedCtrl] = useState<[number, number, number]>(() => audioEngine.getConfirmedCtrl());
  const [tubeWarmthStaged, setTubeWarmthStaged] = useState(() => audioEngine.getTubeWarmth());
  const [tubeWarmthConfirmed, setTubeWarmthConfirmed] = useState(() => audioEngine.getTubeWarmth());
  const [contextLock, setContextLock] = useState(false);
  const padBank = usePadBank();
  const selectedPadContext: EditorProps['linkedPad'] = padBank.selectedPad ? {
    padId: padBank.selectedPadId,
    name: padBank.selectedPad.name,
    playMode: padBank.selectedPad.playbackMode,
    sliActive: projectController.getState().sampler.pads[padBank.selectedPadId]?.sliActive,
    sliceMarkers: padBank.selectedPad.sliceMarkers,
  } : undefined;
  const [lockedPadContext, setLockedPadContext] = useState<EditorProps['linkedPad']>();
  const linkedPad = contextLock ? lockedPadContext : selectedPadContext;
  const toggleContextLock = useCallback(() => {
    if (contextLock) {
      setLockedPadContext(undefined);
      setContextLock(false);
    } else {
      setLockedPadContext(selectedPadContext);
      setContextLock(true);
    }
  }, [contextLock, selectedPadContext]);
  const recorder = useInputRecorder(padBank.loadSample);
  const engineStatus = useEngineStatus();
  const [audioError, setAudioError] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [paused, setPaused] = useState(false);
  const [starting, setStarting] = useState(false);
  const [armed, setArmed] = useState(false);
  const [transportCursorVisible, setTransportCursorVisible] = useState(false);
  const [countInEnabled, setCountInEnabled] = useState(false);
  const [metronomeEnabled, setMetronomeEnabled] = useState(false);
  const [metronomeVolume, setMetronomeVolume] = useState(0.15);
  const [groovePreset, setGroovePreset] = useState(trackerEngine.getGroovePreset());
  const [subtick, setSubtick] = useState(0);
  const [fillActive, setFillActive] = useState(false);
  const [playhead, setPlayhead] = useState(-1);
  const [pausedPadTarget, setPausedPadTarget] = useState<PausedPadTargetState>(() =>
    createInitialPausedPadTargetState(),
  );
  const [liveEraseState, setLiveEraseState] = useState<LivePadEraseState>(() =>
    createInitialLivePadEraseState('A'),
  );
  const [transportMessage, setTransportMessage] = useState('');
  const [queuedPatternIndex, setQueuedPatternIndex] = useState<number | null>(null);
  const [projectRevision, refreshProject] = useState(0);
  const [bundleStatus, setBundleStatus] = useState('');
  const [bundleBusy, setBundleBusy] = useState(false);
  const bpmInputRef = useRef<HTMLInputElement>(null);
  const currentBpm = projectController.getState().settings.bpm;
  const [bpmDraft, setBpmDraft] = useState(() => String(currentBpm));
  const bundleInputRef = useRef<HTMLInputElement>(null);
  const startGeneration = useRef(0);
  const queueGeneration = useRef(0);
  const tapTempoRef = useRef<{ times: Float64Array; count: number; next: number } | null>(null);
  if (tapTempoRef.current === null) tapTempoRef.current = { times: new Float64Array(8), count: 0, next: 0 };
  const recordingRef = useRef(false);
  recordingRef.current = armed && playing;

  const resolveActiveBus = useCallback((): FxBus => {
    const targetTrack =
      projectController.getState().sampler.pads[padBank.selectedPadId]?.targetTrack ??
      projectController.getSelectedTrackIndex();
    return targetTrack < 4 ? 'A' : 'B';
  }, [padBank.selectedPadId]);

  useEffect(() => {
    projectController.syncLiveEraseTransport({
      isRecording: recordingRef.current,
      activeBus: resolveActiveBus(),
    });
    setLiveEraseState(projectController.getLiveEraseState());
  }, [armed, playing, resolveActiveBus]);

  useEffect(() => {
    projectController.setLiveEraseTargetPad(padBank.selectedPadId);
    setLiveEraseState(projectController.getLiveEraseState());
  }, [padBank.selectedPadId]);

  const resetPadAdsrToDefault = useCallback(
    (padId: string, eventType: 'pad-cleared' | 'sample-loaded' | 'manual-reset') => {
      const resolution = resolveAdsrOnPadEvent(eventType);
      if (resolution.shouldReset) {
        audioEngine.setPadAdsr(padId, null);
      }
    },
    [],
  );

  const handleClearSelectedPad = useCallback(
    (padId: string) => {
      const state = projectController.getState();
      const patternIndex = state.settings.activePatternIndex;
      const pattern = state.tracker.patterns[patternIndex];
      const trackIndex = projectController.getSelectedTrackIndex();
      if (pattern) {
        const records = toSequencerStepRecords(pattern, trackIndex);
        const result = clearPadScope(records, padId);
        if (result.clearedCount > 0) {
          applyClearedStepRecords(patternIndex, trackIndex, pattern.tracks[trackIndex]?.steps ?? [], result.items);
        }
        if (result.adsrResetRequired) {
          resetPadAdsrToDefault(padId, 'pad-cleared');
        }
      } else {
        resetPadAdsrToDefault(padId, 'pad-cleared');
      }
    },
    [resetPadAdsrToDefault],
  );

  useEffect(() => {
    if (document.activeElement !== bpmInputRef.current) {
      setBpmDraft(String(currentBpm));
    }
  }, [currentBpm]);

  const buildTriggeredInstSteps = useCallback((maxStep: number): TriggeredInstStep[] => {
    const state = projectController.getState();
    const pattern = state.tracker.patterns[state.settings.activePatternIndex];
    const trackIndex = projectController.getSelectedTrackIndex();
    const steps = pattern?.tracks[trackIndex]?.steps ?? [];
    const limit = Math.min(steps.length, Math.max(0, maxStep + 1));
    const items: TriggeredInstStep[] = [];
    for (let i = 0; i < limit; i++) {
      const step = steps[i];
      const padId = step ? instrumentIdToPadId(step.instrumentId) : null;
      const hasInstrument = step?.instrumentId !== null && step?.instrumentId !== undefined;
      const activeNote = step?.note !== undefined && step?.note !== '---' && step?.note !== 'OFF';
      items.push({
        stepIndex: i,
        padId,
        instrumentId: hasInstrument ? String(step.instrumentId) : null,
        triggered: Boolean(activeNote && (padId !== null || hasInstrument)),
      });
    }
    return items;
  }, []);

  const clearPausedPadTarget = useCallback(() => {
    setPausedPadTarget(createInitialPausedPadTargetState());
  }, []);

  const stopTransport = useCallback(() => {
    startGeneration.current++;
    queueGeneration.current++;
    trackerEngine.stop();
    clearPausedPadTarget();
    setQueuedPatternIndex(null);
    padBank.stopGatedVoices();
    setStarting(false);
    setPlaying(false);
    setPaused(false);
    setPlayhead(0);
    setSubtick(0);
    setTransportCursorVisible(true);
    setFillActive(false);
    trackerEngine.setFillActive(false);
  }, [clearPausedPadTarget, padBank.stopGatedVoices]);

  const pauseTransport = useCallback(() => {
    if (!playing) return;
    trackerEngine.pause();
    const snapStep = playhead >= 0 ? playhead : 0;
    const resolved = resolvePausedPadTarget(pausedPadTarget, {
      isPlaying: false,
      steps: buildTriggeredInstSteps(snapStep),
      fallbackPhraseStep: snapStep,
      maxStepIndex: snapStep,
    });
    setPausedPadTarget(resolved);
    if (resolved.lockedPadId && padBank.slots[resolved.lockedPadId]?.sampleKey) {
      padBank.selectPad(resolved.lockedPadId);
    }
    setPlaying(false);
    setPaused(true);
    padBank.stopGatedVoices();
  }, [buildTriggeredInstSteps, padBank, pausedPadTarget, playhead, playing]);

  const handleUndo = useCallback(() => {
    projectController.undo();
  }, []);

  const handleRedo = useCallback(() => {
    projectController.redo();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const isEditable =
        target instanceof HTMLElement &&
        (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

      if (!isEditable && !event.metaKey && !event.ctrlKey && !event.altKey && event.key === 'Backspace') {
        event.preventDefault();
        setLiveEraseState(projectController.setLiveEraseHold(true, padBank.selectedPadId));
        return;
      }

      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (isEditable) return;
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
      if (event.key === 'Backspace') {
        setLiveEraseState(projectController.setLiveEraseHold(false));
      }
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
            id: slot.id,
            sampleKey: slot.sampleKey,
            name: slot.name,
            startPct: slot.startPct,
            endPct: slot.endPct,
            pitch: slot.pitch,
            loop: slot.playbackMode === 'loop',
            playbackMode: slot.playbackMode,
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
      console.error('[SP-M8x] Could not export project bundle:', error);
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
      console.error('[SP-M8x] Could not import project bundle:', error);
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
      queueGeneration.current++;
      clearPausedPadTarget();
      setQueuedPatternIndex(null);
      setPlaying(false);
      setPaused(false);
      setPlayhead(0);
      setSubtick(0);
      setTransportCursorVisible(true);
      if (reason) setTransportMessage(reason);
    }, (index) => {
      projectController.setActivePattern(index);
      setQueuedPatternIndex((queued) => queued === index ? null : queued);
    }, (_step, nextSubtick) => setSubtick(nextSubtick));
    const unsubscribe = projectController.subscribe(() => refreshProject((value) => value + 1));
    const unsubscribeOverload = audioEngine.subscribeOverload(setTransportMessage);
    return () => {
      startGeneration.current++;
      trackerEngine.stop();
      trackerBridge.setPadSettingsProvider(null);
      unsubscribe();
      unsubscribeOverload();
    };
  }, [clearPausedPadTarget, padBank.getPadSettings]);

  const startTransport = useCallback(() => {
    if (starting) {
      startGeneration.current++;
      trackerEngine.stop();
      clearPausedPadTarget();
      setStarting(false);
      setPlaying(false);
      setPaused(false);
      setPlayhead(0);
      setSubtick(0);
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
          const pattern = state.tracker.patterns[state.settings.activePatternIndex];
          if (!pattern) throw new Error('Active phrase is unavailable.');
          await padBank.preparePads(collectPatternPadIds(pattern));
          if (generation !== startGeneration.current) return;
          await trackerEngine.start(state.settings.bpm, armed && countInEnabled);
        }
        if (generation !== startGeneration.current) return;
        clearPausedPadTarget();
        setPlaying(true);
        setPaused(false);
      } catch (error) {
        if (generation !== startGeneration.current) return;
        console.error('[SP-M8x] Could not start transport:', error);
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
    if (!trimmed || !Number.isFinite(parsed)) {
      setBpmDraft(String(projectController.getState().settings.bpm));
      return;
    }
    handleBpmChange(parsed);
  }, [bpmDraft, handleBpmChange]);

  const stepBpm = useCallback((delta: number) => {
    const base = projectController.getState().settings.bpm;
    handleBpmChange(base + delta);
  }, [handleBpmChange]);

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
    handleBpmChange(Math.round(60000 / averageInterval * 10) / 10);
  }, [handleBpmChange]);

  const handleMetronomeChange = useCallback((enabled: boolean, volume = metronomeVolume) => {
    setMetronomeEnabled(enabled);
    setMetronomeVolume(volume);
    trackerEngine.setMetronome(enabled, volume);
  }, [metronomeVolume]);

  const selectPattern = useCallback((index: number) => {
    const request = ++queueGeneration.current;
    if (starting) {
      setTransportMessage('Wait for playback to start before cueing a phrase.');
      return;
    }
    if (!playing) {
      projectController.setActivePattern(index);
      setQueuedPatternIndex(null);
      return;
    }
    const pattern = projectController.getState().tracker.patterns[index];
    if (!pattern) { setTransportMessage('Phrase is unavailable.'); return; }
    trackerEngine.queuePattern(null);
    setQueuedPatternIndex(index);
    setTransportMessage('PREPARING QUEUED PHRASE');
    const ids = collectPatternPadIds(pattern);
    void padBank.preparePads(ids).then(() => {
      if (request !== queueGeneration.current) return;
      const queued = trackerEngine.queuePattern(index);
      setTransportMessage('');
      if (!queued) setQueuedPatternIndex(null);
    }).catch((error: unknown) => {
      if (request !== queueGeneration.current) return;
      console.error('[SP-M8x] Could not cue phrase:', error);
      setQueuedPatternIndex(null);
      setTransportMessage(error instanceof Error ? error.message : 'Could not cue phrase.');
    });
  }, [padBank.preparePads, playing, starting]);

  const triggerPad = useCallback((padId: string, _onTriggered?: (time: number) => number | void, semitoneOffset = 0, pointerTime?: number, sliceIndex?: number, playThrough = false) => {
    const context = audioEngine.getContext();
    const captureTime = context && pointerTime !== undefined && Number.isFinite(pointerTime)
      ? context.currentTime + (pointerTime - performance.now()) / 1000 : undefined;

    const syncedErase = projectController.syncLiveEraseTransport({
      isRecording: recordingRef.current,
      activeBus: resolveActiveBus(),
    });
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
        return () => {
          setLiveEraseState(projectController.setLiveErasePadHold(false));
        };
      }
      const state = projectController.getState();
      const patternIndex = state.settings.activePatternIndex;
      const pattern = state.tracker.patterns[patternIndex];
      if (pattern) {
        const trackIndex = projectController.getSelectedTrackIndex();
        const pos = trackerEngine.recordPosition(captureTime ?? context?.currentTime ?? 0);
        const stepIdx = pos ? pos.step : playhead >= 0 ? playhead : 0;
        const didErase = projectController.erasePadAtStep(patternIndex, stepIdx, padId, undefined, trackIndex);
        setLiveEraseState(projectController.getLiveEraseState());
        if (didErase) {
          setTransportMessage(`ERASED ${padId} AT STEP ${stepIdx}`);
        }
      }
      return () => {
        setLiveEraseState(projectController.setLiveErasePadHold(false));
      };
    }

    let captured: { patternIndex: number; track: number; instrumentId: number; generation: number } | null = null;
    const gated = padBank.getPadSettings(padId)?.playbackMode === 'gate';
    const release = padBank.triggerPad(padId, (time) => {
      if (!recordingRef.current) return;
      const position = trackerEngine.recordPosition(captureTime ?? time);
      if (!position) return;
      const instrumentId = padIdToInstrumentId(padId);
      if (instrumentId === null) return;
      const padSettings = padBank.getPadSettings(padId);
      const buffer = padSettings?.buffer;
      if (!padSettings || !buffer) {
        setTransportMessage(`Pad ${padId} is unavailable — hit not recorded.`);
        return;
      }
      const resolvedSlice = sliceIndex === undefined ? undefined : Math.min(sliceIndex, padSettings.sliceMarkers.length - 1);
      const range = resolvedSlice === undefined
        ? rangeFromPercent(padSettings.startPct, padSettings.endPct, buffer.length)
        : sliceRange(padSettings.sliceMarkers, resolvedSlice, buffer.length);
      if (!range) {
        setTransportMessage(`Pad ${padId} has no valid slice — hit not recorded.`);
        return;
      }
      const recordedEvent = {
        ...createRecordedStepEvent({
          note: chromaticNote(semitoneOffset),
          instrumentId,
          padId: instrumentId,
          velocity: 127,
          subTickOffset: position.subTickOffset,
          playMode: padSettings.playbackMode,
          sliceStartFrame: range.start,
          sliceEndFrame: playThrough && resolvedSlice !== undefined ? buffer.length : range.end,
          isReversed: false,
        }),
        ...(resolvedSlice === undefined ? {} : { sliceIndex: resolvedSlice }),
      };
      if (resolvedSlice !== undefined) {
        projectController.updateStep(
          position.patternIndex,
          position.step,
          { sliceIndex: resolvedSlice },
          projectController.getSelectedTrackIndex(),
        );
      }
      const isPolyphonicPad = projectController.isPadPolyphonic(padId);
      const track = isPolyphonicPad
        ? (projectController.recordPadHit(position.patternIndex, position.step, projectController.getSelectedTrackIndex(), recordedEvent) ??
            projectController.getSelectedTrackIndex())
        : projectController.recordLiveHit(position.patternIndex, position.step, {
            note: recordedEvent.note,
            instrumentId,
            subTickOffset: position.subTickOffset,
            velocity: recordedEvent.velocity,
            ...(resolvedSlice === undefined ? {} : { sliceIndex: resolvedSlice }),
          }, recordedEvent);
      setTransportMessage('');
      if (gated) captured = { patternIndex: position.patternIndex, track, instrumentId, generation: startGeneration.current };
      return track;
    }, semitoneOffset, pointerTime, sliceIndex, playThrough);
    return (releasePointerTime?: number) => {
      release(releasePointerTime);
      if (!captured || !recordingRef.current || captured.generation !== startGeneration.current) return;
      const currentContext = audioEngine.getContext();
      const time = currentContext && releasePointerTime !== undefined && Number.isFinite(releasePointerTime)
        ? currentContext.currentTime + (releasePointerTime - performance.now()) / 1000 : currentContext?.currentTime;
      if (time === undefined) return;
      const position = trackerEngine.recordPosition(time);
      if (!position) return;
      if (position.patternIndex !== captured.patternIndex) return;
      projectController.recordRelease(captured.patternIndex, position.step, captured.track, captured.instrumentId, position.subTickOffset);
    };
  }, [liveEraseState, padBank.getPadSettings, padBank.triggerPad, playhead, resolveActiveBus]);

  const setStagedCtrlValue = useCallback((index: 0 | 1 | 2, rawValue: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(rawValue)));
    setStagedCtrl((prev) => {
      const next: [number, number, number] = [...prev] as [number, number, number];
      next[index] = clamped;
      return next;
    });
  }, []);

  const confirmStagedDrawerValues = useCallback(() => {
    const nextCtrl: [number, number, number] = [...stagedCtrl] as [number, number, number];
    const nextWarmth = Math.max(0, Math.min(100, Math.round(tubeWarmthStaged)));
    audioEngine.setConfirmedCtrl(nextCtrl);
    audioEngine.setTubeWarmth(nextWarmth);
    setConfirmedCtrl(audioEngine.getConfirmedCtrl());
    setTubeWarmthConfirmed(audioEngine.getTubeWarmth());
  }, [stagedCtrl, tubeWarmthStaged]);

  if (projectController.isReadOnly()) {
    return <main className="app-shell bg-black text-rose-300 p-6 font-mono" role="alert">
      PROJECT COULD NOT BE LOADED — EDITING DISABLED. EXISTING DATA WAS NOT OVERWRITTEN.
      CHECK BROWSER STORAGE AND RELOAD.
    </main>;
  }

  const baseStep = playing || paused || transportCursorVisible ? playhead : activeStep;
  const visibleStep = paused && pausedPadTarget.snappedPhraseStep !== null
    ? pausedPadTarget.snappedPhraseStep
    : baseStep;
  const displayStepNumber = Math.max(0, visibleStep % 16).toString(16).toUpperCase().padStart(2, '0');

  return (
    <div className="app-shell flex flex-col w-full bg-[var(--bg-shell-deep)] text-[var(--text-primary)] font-mono overflow-hidden select-none">
      <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-[var(--bg-canvas)] border-b border-[var(--border-grid)] shrink-0">
        <h1 className="text-xs font-black tracking-widest text-[var(--accent-phrase)]">SP-M8x <span className="text-zinc-500 font-normal">v0.9.2</span></h1>
        <nav className="workspace-nav flex items-center space-x-1 bg-zinc-950 p-1 rounded-lg border border-[var(--border-grid)]">
          {(['phrase', 'table', 'song', 'mixer', 'sampler'] as const).map((tab) => <button key={tab} type="button" aria-current={currentTab === tab ? 'page' : undefined} onClick={() => setCurrentTab(tab)}
            className={`px-3 py-1 text-[10px] font-bold tracking-wider rounded uppercase border ${currentTab === tab ? 'text-[var(--accent-phrase)] border-[var(--accent-phrase)] bg-cyan-950/40' : 'text-zinc-500 border-transparent'}`}>[ {tab} ]</button>)}
        </nav>
        <div className="flex flex-wrap items-center gap-1">
          <button type="button" className="transport-control" aria-expanded={drawerOpen} aria-label="Toggle FX and menu drawer"
            onClick={() => setDrawerOpen((open) => !open)}>{drawerOpen ? 'CLOSE DRAWER' : 'DRAWER'}</button>
          <button type="button" className="transport-control" onClick={handleUndo}
            disabled={!projectController.canUndo()} aria-label="Undo" title="Undo (Ctrl/Cmd+Z)">UNDO</button>
          <button type="button" className="transport-control" onClick={handleRedo}
            disabled={!projectController.canRedo()} aria-label="Redo" title="Redo (Ctrl/Cmd+Shift+Z)">REDO</button>
          <button type="button" className="transport-control" onClick={() => handleClearSelectedPad(padBank.selectedPadId)}
            aria-label={`Clear pad ${padBank.selectedPadId} and reset ADSR`}>CLR PAD</button>
          <button type="button" className="transport-control" onClick={() => void exportBundle()}
            disabled={bundleBusy || !padBank.storageReady}>EXPORT .SP8</button>
          <button type="button" className="transport-control" onClick={() => bundleInputRef.current?.click()}
            disabled={bundleBusy || !padBank.storageReady}>IMPORT .SP8</button>
          <input ref={bundleInputRef} className="hidden" type="file" accept=".sp8,application/json"
            aria-label="Import SP8 project bundle"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void importBundle(file);
            }} />
          {bundleStatus && <span role={bundleStatus.includes('FAILED') ? 'alert' : 'status'} className="text-[9px] text-cyan-300">{bundleStatus}</span>}
        </div>
      </header>
      <main className={`workspace-main relative ${currentTab === 'table' ? 'workspace-main-table' : ''} flex-1 flex overflow-hidden p-3 gap-3 bg-[var(--bg-shell-deep)]`}>
        {currentTab === 'phrase'
          ? <div className="phrase-workspace">
              <PhraseTableEditor slots={padBank.slots} activeStep={visibleStep}
                activeSubtick={subtick} groovePreset={groovePreset} transportPlaying={playing} transportPaused={paused}
                transportBusy={playing || starting} mode="phrase" queuedPatternIndex={queuedPatternIndex}
                onSelectPattern={selectPattern} linkedPad={linkedPad} contextLock={contextLock} onToggleContextLock={toggleContextLock} />
              <SamplerWorkspace padBank={padBank} recorder={recorder} triggerPad={triggerPad} compact />
            </div>
          : currentTab === 'table'
            ? <PhraseTableEditor slots={padBank.slots} activeStep={visibleStep}
                activeSubtick={subtick} groovePreset={groovePreset} transportPlaying={playing} transportPaused={paused}
                transportBusy={playing || starting} mode="table" queuedPatternIndex={queuedPatternIndex}
                onSelectPattern={selectPattern} linkedPad={linkedPad} contextLock={contextLock} onToggleContextLock={toggleContextLock} />
          : currentTab === 'sampler'
            ? <SamplerWorkspace padBank={padBank} recorder={recorder} triggerPad={triggerPad} />
            : <section className="workspace-secondary flex-1 p-4 bg-[var(--bg-canvas)] border border-[var(--border-grid)] rounded-xl">
                <h2 className="text-sm text-cyan-300 uppercase">{currentTab}</h2>
                {currentTab === 'song' ? <SongArrangementView isPlaying={playing} currentStep={visibleStep} /> :
                  <div className="mixer-tracks flex gap-4 mt-4">
                    {(projectController.getState().settings.trackVolumes ?? Array.from({ length: 8 }, () => 1)).map((volume, index) =>
                      <label key={index} className="flex flex-col gap-2 text-xs">TRACK {index + 1}
                        <input aria-label={`Track ${index + 1} volume`} type="range" min="0" max="1" step="0.01" value={volume}
                          onChange={(event) => {
                            const value = Number(event.target.value);
                            projectController.setTrackVolume(index, value);
                            audioEngine.setTrackVolume(index, value);
                          }} />
                        <span>{Math.round(volume * 100)}%</span>
                      </label>)}
                  </div>}
              </section>}
        {drawerOpen && (
          <aside aria-label="FX and menu drawer" className="spm8x-popout-drawer">
            <div>
              <strong>FX / MENU DRAWER</strong>
              <button type="button" onClick={() => setDrawerOpen(false)}>HIDE</button>
            </div>
            <div>
              {([0, 1, 2] as const).map((idx) => (
                <label key={idx}>
                  CTRL {idx + 1} (STAGED {stagedCtrl[idx]} / LIVE {confirmedCtrl[idx]})
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={stagedCtrl[idx]}
                    onChange={(event) => setStagedCtrlValue(idx, Number(event.target.value))}
                  />
                </label>
              ))}
            </div>
            <div>
              <label>
                TUBE AMP WARMTH (STAGED {tubeWarmthStaged} / LIVE {tubeWarmthConfirmed})
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={tubeWarmthStaged}
                  onChange={(event) => setTubeWarmthStaged(Math.max(0, Math.min(100, Number(event.target.value))))}
                />
              </label>
            </div>
            <div>
              <span>MASTER BUS CHAIN: GLUE -&gt; TAPE -&gt; LIMITER -&gt; SAFETY</span>
              <button type="button" onClick={confirmStagedDrawerValues}>CONFIRM STAGED</button>
            </div>
          </aside>
        )}
      </main>
      <footer className="flex items-center justify-between px-4 py-2 bg-[var(--bg-canvas)] border-t border-[var(--border-grid)] text-[10px] text-zinc-400 shrink-0">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="flex items-center space-x-1.5">
            <span className={`w-2 h-2 rounded-full ${engineStatus.state === 'running' ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
            {engineStatus.state === 'running' ? <span className="text-zinc-300 font-bold">ENGINE READY</span> :
              engineStatus.state === 'closed' ? <span role="alert" className="text-rose-300 font-bold">AUDIO CLOSED — RELOAD</span> :
              <button type="button" className="text-amber-300 font-bold" onClick={() => {
                setAudioError(false);
                void audioEngine.initialize().catch((error: unknown) => {
                  console.error('[SP-M8x] Could not resume audio:', error);
                  setAudioError(true);
                });
              }}>{audioError ? 'AUDIO BLOCKED — TAP TO RETRY' : engineStatus.state === 'idle' ? 'TAP TO START AUDIO' : 'AUDIO PAUSED — TAP TO RESUME'}</button>}
          </span>
          <span>VOICES: <strong className="text-zinc-200">{engineStatus.voices}</strong></span>
          <button type="button" aria-pressed={playing || paused} onClick={startTransport} className="transport-control text-cyan-300">
            {starting ? 'CANCEL' : paused ? 'RESUME' : playing ? 'PLAYING' : 'PLAY'}
          </button>
          <button type="button" aria-pressed={paused} disabled={!playing} onClick={pauseTransport}
            className="transport-control text-amber-300">PAUSE</button>
          <button type="button" onClick={stopTransport} className="transport-control text-rose-300">STOP</button>
          <button type="button" aria-pressed={armed} onClick={() => setArmed(!armed)} className={`transport-control ${armed ? 'text-rose-300' : 'text-zinc-400'}`}>{armed ? 'PHRASE REC ARMED' : 'PHRASE REC'}</button>
          <button
            type="button"
            aria-pressed={liveEraseState.isEraseHeld}
            onPointerDown={() => setLiveEraseState(projectController.setLiveEraseHold(true, padBank.selectedPadId))}
            onPointerUp={() => setLiveEraseState(projectController.setLiveEraseHold(false))}
            onPointerCancel={() => setLiveEraseState(projectController.setLiveEraseHold(false))}
            onBlur={() => setLiveEraseState(projectController.setLiveEraseHold(false))}
            className={`transport-control ${liveEraseState.isEraseHeld ? 'text-amber-300' : 'text-zinc-400'}`}
          >
            ERASE
          </button>
          {liveEraseState.isEraseHeld && (
            <span
              role="status"
              className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${
                liveEraseState.isRecording && liveEraseState.activeBus === 'MST'
                  ? 'border-zinc-700 text-zinc-500'
                  : liveEraseState.isPadHeld && liveEraseState.targetPadId
                    ? 'border-rose-400/70 bg-rose-950/50 text-rose-200'
                    : 'border-amber-400/70 bg-amber-950/40 text-amber-300'
              }`}
            >
              {liveEraseState.isPadHeld && liveEraseState.targetPadId
                ? `PAD LOCK · ${liveEraseState.targetPadId}`
                : 'ERASE ARM · --'}
            </span>
          )}
          <label className="flex items-center gap-1">
            <input aria-label="One bar count-in" type="checkbox" checked={countInEnabled}
              onChange={(event) => setCountInEnabled(event.target.checked)} />
            COUNT IN
          </label>
          <button type="button" aria-pressed={fillActive} onPointerDown={() => {
            setFillActive(true);
            trackerEngine.setFillActive(true);
          }} onPointerUp={() => {
            setFillActive(false);
            trackerEngine.setFillActive(false);
          }} onPointerCancel={() => {
            setFillActive(false);
            trackerEngine.setFillActive(false);
          }} onBlur={() => {
            setFillActive(false);
            trackerEngine.setFillActive(false);
          }} className={`transport-control ${fillActive ? 'text-amber-300' : 'text-zinc-500'}`}>FILL</button>
          <div className="flex items-center gap-1">
            <label className="flex items-center gap-1">BPM
              <input ref={bpmInputRef} aria-label="Tempo BPM" type="number" min={MIN_BPM} max={MAX_BPM} step="0.1"
                value={bpmDraft}
                onChange={(event) => setBpmDraft(event.target.value)}
                onBlur={commitBpmDraft}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitBpmDraft();
                    event.currentTarget.blur();
                  }
                }}
                className="w-16 bg-zinc-950 border border-zinc-700 text-zinc-100 px-1" />
            </label>
            <button type="button" aria-label="Decrease BPM" onClick={() => stepBpm(-1)}
              className="transport-control px-2">-</button>
            <button type="button" aria-label="Increase BPM" onClick={() => stepBpm(1)}
              className="transport-control px-2">+</button>
            <input aria-label="Tempo BPM slider" type="range" min={MIN_BPM} max={MAX_BPM} step="0.1"
              value={currentBpm}
              onChange={(event) => handleBpmChange(Number(event.target.value))} />
          </div>
          <button type="button" className="transport-control" onClick={handleTapTempo}>TAP TEMPO</button>
          <label className="flex items-center gap-1">
            <input aria-label="Metronome" type="checkbox" checked={metronomeEnabled}
              onChange={(event) => handleMetronomeChange(event.target.checked)} />
            CLICK
          </label>
          <label className="flex items-center gap-1">LEVEL
            <input aria-label="Metronome level" type="range" min="0" max="1" step="0.01"
              value={metronomeVolume}
              onChange={(event) => handleMetronomeChange(metronomeEnabled, Number(event.target.value))} />
          </label>
          <label className="flex items-center gap-1">GROOVE
            <select aria-label="Groove preset" value={groovePreset} className="bg-zinc-950 border border-zinc-700 text-zinc-100"
              onChange={(event) => {
                const preset = GROOVE_PRESETS.find((item) => item === event.target.value);
                if (!preset) return;
                setGroovePreset(preset);
                trackerEngine.setGroovePreset(preset);
              }}>
              {GROOVE_PRESETS.map((preset) => <option key={preset} value={preset}>{preset}</option>)}
            </select>
          </label>
          <span role="status">STEP {displayStepNumber} · SUB {subtick}</span>
          {paused && pausedPadTarget.isPadLocked && pausedPadTarget.lockedPadId && (
            <span role="status" className="text-amber-300">SNAP PAD: {pausedPadTarget.lockedPadId}</span>
          )}
          <MasterOutput savedLocally={padBank.storageReady && !padBank.storageError && !projectController.hasSaveError() && !['SAVING', 'DELETING'].includes(padBank.storageStatus)} />
          {padBank.storageError && <span role="alert" className="text-rose-400">{padBank.storageStatus}</span>}
          {projectController.hasSaveError() && <span role="alert" className="text-rose-400">PHRASE SAVE FAILED</span>}
          {transportMessage && <span role="alert" className="text-rose-400">{transportMessage}</span>}
          <span className="sr-only" aria-live="polite">Project revision {projectRevision}</span>
        </div>
      </footer>
    </div>
  );
};

export default SPM8xDashboard;