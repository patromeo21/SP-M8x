import { SLICE_PAGES, noteSliceNumber, padSliceNumber, sliceAtFrame, sliceIfPresent, CHR_PARKED } from './sliceMapping';
import { audioEngine } from '../audio/audioEngine';
import { sliceTag } from '../components/hex';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type PadBankApi, type PadSlot } from './usePadBank';
import type { BankId } from '../project/projectController';
import type { PadPlayMode } from './chromatic';
import { projectController } from '../project/projectController';
import { padIdToInstrumentId } from './padIds';
import { clearPads, isPadSoloedOut, latchOrHold, padIsOn, withPad, type MuteKind } from '../audio/performanceMutes';
import { dimLitClass, litClass, setPadPerfMode, usePadPerfMode, usePerformanceMutes } from '../components/MuteSolo';
import { withTouchPosition } from '../tracker/recordVelocity';

export type { PadPlayMode };

/** Long-press on a lit MUTE / SOLO key clears all its pads. */
const CLEAR_HOLD_MS = 500;

export interface PadBankManagerProps {
  slots: Record<string, PadSlot>;
  activeBank: BankId;
  selectedPadId: string;
  padPlayMode: PadPlayMode;
  chromaticRootOffset: number;
  setPadPlayMode: (mode: PadPlayMode) => void;
  setChromaticRootOffset: (offset: number) => void;
  triggerPad: PadBankApi['triggerPad'];
  deletePads: PadBankApi['deletePads'];
  /** Panel DELETE key (3e): while set, a pad press picks or unpicks the pad instead of playing it. */
  deletePick?: { selected: readonly string[]; onToggle: (padId: string) => void };
  /** Panel COPY key (4i): while set, a pad press pastes on that pad instead of playing it. */
  copyPick?: { source: string; onPaste: (padId: string) => void };
  copyPad: PadBankApi['copyPad'];
  storageReady: boolean;
  updatePad: PadBankApi['updatePad'];
  sliActive: boolean;
  /** T5: the sidechain source pad, shown with an SC tag (null = none). */
  sidechainSourcePad?: string | null;
  setSliActive: (active: boolean) => void;
  /** SLICE NOTES on the selected pad (Stage 4.5b): the chromatic keys play its slices, C-1 = 1. */
  sliceNotes?: boolean;
  setSliceNotes?: (on: boolean) => void;
  /** SLI page: 0 = slices 1-64 across banks A-D, 1 = 65-128. */
  slicePage?: number;
  setSlicePage?: (page: number) => void;
  /** LINK (Stage 4.6a): the pad whose sound each pad plays, or null for its own. */
  padLinks?: Record<string, string | null>;
  /** MULTI (Stage 4.6b): pads whose sound edits move together. */
  multiActive?: boolean;
  multiPadIds?: string[];
  setMultiActive?: (on: boolean) => void;
  onToggleMulti?: (padId: string) => void;
  onClearPad?: (padId: string) => void;
  onCropPad?: (padId: string) => void;
  isEraseHeld?: boolean;
  onToggleEraseHold?: (held: boolean, targetPadId?: string | null) => void;
  isTransportPlaying?: boolean;
  isRecording?: boolean;
  activePatternIndex?: number;
  activeStepIndex?: number;
  activeSubtickIndex?: number;
  /** 'panel': only the 4x4 pads in the main panel's v5 look (CSS step 2e, 2026-12-20), MPC order (1 bottom-left). */
  look?: 'workspace' | 'panel';
}

const BANK_PAD_INDICES = Array.from({ length: 16 }, (_, index) => index + 1);
const getBankPadIds = (bank: BankId): string[] => BANK_PAD_INDICES.map((i) => `${bank}${i}`);
const formatSemitoneLabel = (offset: number): string =>
  offset === 0 ? 'ROOT 0' : offset > 0 ? `+${offset} ST` : `${offset} ST`;
const formatPadPitchLabel = (pitch: number): string =>
  pitch === 0 ? '0 ST' : pitch > 0 ? `+${pitch} ST` : `${pitch} ST`;
const clampPitchSemitones = (pitch: number): number =>
  Number.isFinite(pitch) ? Math.max(-24, Math.min(24, Math.round(pitch))) : 0;

export const PadBankManager: React.FC<PadBankManagerProps> = ({
  slots, activeBank, selectedPadId, padPlayMode, chromaticRootOffset,
  setPadPlayMode, setChromaticRootOffset, triggerPad, deletePads, copyPad, deletePick, copyPick,
  storageReady, updatePad, sliActive, setSliActive, sidechainSourcePad = null, onClearPad, onCropPad,
  sliceNotes = false, setSliceNotes, slicePage = 0, setSlicePage,
  padLinks = {}, multiActive = false, multiPadIds = [], setMultiActive, onToggleMulti,
  isEraseHeld = false, onToggleEraseHold, isTransportPlaying = false, isRecording = false,
  activePatternIndex, activeStepIndex, activeSubtickIndex, look = 'workspace',
}) => {
  const [deleteMode, setDeleteMode] = useState(false);
  // Step 8: MPC Pad Mute-style modes. While MUTE or SOLO is on, pads mute / solo instead of playing
  // (tap = latch, hold = momentary). Performance only, never saved.
  // The mode survives page switches (owner 2026-12-16); long-press a mode key to clear its pads.
  const perfMode = usePadPerfMode();
  const clearHoldRef = useRef<{ timer: number; cleared: boolean } | null>(null);
  const mutes = usePerformanceMutes();
  const pressPerf = (kind: MuteKind, padId: string) => latchOrHold(
    () => padIsOn(audioEngine.getPerformanceMutes(), kind, padId),
    (on) => audioEngine.setPerformanceMutes(withPad(audioEngine.getPerformanceMutes(), kind, padId, on)),
  );
  const [selectedForDelete, setSelectedForDelete] = useState<string[]>([]);
  const [confirmPending, setConfirmPending] = useState(false);
  const [copySourcePadId, setCopySourcePadId] = useState<string | null>(null);
  const [copyTargetPadIds, setCopyTargetPadIds] = useState<string[]>([]);
  /** LINK (Stage 4.6a): the pad waiting for the tap on the pad whose sound it should share. */
  const [linkSourcePadId, setLinkSourcePadId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [localEraseHeld, setLocalEraseHeld] = useState(false);
  const activePadPointersRef = useRef(new Map<number, () => void>());

  const effectiveEraseHeld = onToggleEraseHold ? isEraseHeld : localEraseHeld;
  // CHR is parked (2026-12-07): the grid always plays in bank mode.
  const effectivePlayMode: PadPlayMode = CHR_PARKED || padPlayMode === ('CHORD' as PadPlayMode) ? 'BANK_64' : padPlayMode;
  const bankPadIds = useMemo(() => getBankPadIds(activeBank), [activeBank]);
  const selectedSlot = slots[selectedPadId];
  // NOTES needs slices: greyed and shown off on a pad with none (smoke test 2026-12-07).
  const selectedHasSlices = Boolean(selectedSlot?.sliceMarkers && selectedSlot.sliceMarkers.length >= 3);
  const notesOn = sliceNotes && selectedHasSlices;
  const selectedPadPitch = clampPitchSemitones(selectedSlot?.pitch ?? 0);

  useEffect(() => {
    if (padPlayMode === ('CHORD' as PadPlayMode)) setPadPlayMode('BANK_64');
  }, [padPlayMode, setPadPlayMode]);

  useEffect(() => { setConfirmPending(false); }, [selectedForDelete]);

  useEffect(() => {
    setDeleteMode(false);
    setSelectedForDelete([]);
    setConfirmPending(false);
    // COPY stays armed across banks so a pad can be pasted onto another bank.
  }, [activeBank]);

  const setEraseState = useCallback((held: boolean, targetPadId?: string | null) => {
    if (onToggleEraseHold) onToggleEraseHold(held, targetPadId);
    else setLocalEraseHeld(held);
    projectController.setLiveEraseHold(held, targetPadId ?? null);
    if (!held) projectController.setLiveErasePadHold(false);
  }, [onToggleEraseHold]);

  const releasePadHold = useCallback(() => {
    if (projectController.getLiveEraseState().isPadHeld) {
      projectController.setLiveErasePadHold(false);
    }
  }, []);

  const releasePadPointer = useCallback((pointerId: number) => {
    const release = activePadPointersRef.current.get(pointerId);
    if (!release) return;
    activePadPointersRef.current.delete(pointerId);
    release();
  }, []);

  const releaseAllPadPointers = useCallback(() => {
    for (const pointerId of activePadPointersRef.current.keys()) releasePadPointer(pointerId);
  }, [releasePadPointer]);

  useEffect(() => {
    const releaseInterruptedPads = () => {
      releaseAllPadPointers();
      releasePadHold();
    };
    const releaseHiddenPads = () => {
      if (document.visibilityState === 'hidden') releaseInterruptedPads();
    };
    window.addEventListener('blur', releaseInterruptedPads);
    document.addEventListener('visibilitychange', releaseHiddenPads);
    return () => {
      window.removeEventListener('blur', releaseInterruptedPads);
      document.removeEventListener('visibilitychange', releaseHiddenPads);
      releaseAllPadPointers();
    };
  }, [releaseAllPadPointers, releasePadHold]);

  const adjustSelectedPadPitch = useCallback((delta: number) => {
    if (!selectedPadId) return;
    const nextPitch = clampPitchSemitones(selectedPadPitch + delta);
    updatePad(selectedPadId, { pitch: nextPitch });
    setStatusMessage(`PAD ${selectedPadId} PITCH ${formatPadPitchLabel(nextPitch)}`);
  }, [selectedPadId, selectedPadPitch, updatePad]);

  const handleCropClick = useCallback(() => {
    const targetPadId = selectedPadId || bankPadIds[0];
    if (!targetPadId) return;
    if (onCropPad) {
      onCropPad(targetPadId);
      setStatusMessage(`CROPPED ${targetPadId} TO S/E FULL VIEW`);
      return;
    }
    const targetSlot = slots[targetPadId];
    const bufferLength = targetSlot?.buffer?.length ?? 0;
    if (bufferLength > 0) {
      const startFrame = Math.max(0, Math.min(bufferLength - 1, Math.round((targetSlot.startPct / 100) * bufferLength)));
      const endFrame = Math.max(startFrame + 1, Math.min(bufferLength, Math.round((targetSlot.endPct / 100) * bufferLength)));
      updatePad(targetPadId, { startPct: (startFrame / bufferLength) * 100, endPct: (endFrame / bufferLength) * 100 });
    }
    setStatusMessage(`CROPPED ${targetPadId} TO S/E FULL VIEW`);
  }, [bankPadIds, onCropPad, selectedPadId, slots, updatePad]);

  const toggleDeleteSelection = useCallback((padId: string) => {
    setSelectedForDelete((prev) => (prev.includes(padId) ? prev.filter((id) => id !== padId) : [...prev, padId]));
  }, []);

  const toggleCopyTarget = useCallback((padId: string) => {
    setCopyTargetPadIds((prev) => (prev.includes(padId) ? prev.filter((id) => id !== padId) : [...prev, padId]));
  }, []);

  const handleApplyMultiCopy = useCallback(async () => {
    if (!copySourcePadId || copyTargetPadIds.length === 0) return;
    const sourceId = copySourcePadId;
    const targets = copyTargetPadIds.filter((id) => id !== sourceId);
    const copied: string[] = [];
    for (const destId of targets) {
      await Promise.resolve(copyPad(sourceId, destId));
      projectController.copyPadSound(sourceId, destId);
      copied.push(destId);
    }
    setCopySourcePadId(null);
    setCopyTargetPadIds([]);
    if (copied.length > 0) setStatusMessage(`COPIED ${sourceId} -> ${copied.join(', ')}`);
  }, [copyPad, copySourcePadId, copyTargetPadIds]);

  const handleConfirmDelete = useCallback(async () => {
    if (selectedForDelete.length === 0) return;
    const targets = [...selectedForDelete];
    await deletePads(targets);
    setSelectedForDelete([]);
    setConfirmPending(false);
    setDeleteMode(false);
    setStatusMessage(`DELETED ${targets.join(', ')}`);
  }, [deletePads, selectedForDelete]);

  const handleClearPadClick = useCallback(() => {
    const targetPadId = selectedPadId || bankPadIds[0];
    if (!targetPadId) return;
    if (onClearPad) {
      onClearPad(targetPadId);
      setStatusMessage(`CLEARED ${targetPadId} & RESET AHDSR`);
      return;
    }
    const patternIndex = activePatternIndex ?? projectController.getState().settings.activePatternIndex;
    const cleared = projectController.clearPadSteps(patternIndex, targetPadId);
    projectController.resetPadAdsr(targetPadId, 'pad-cleared');
    setStatusMessage(`CLEARED ${cleared} ON ${targetPadId} & RESET AHDSR`);
  }, [activePatternIndex, bankPadIds, onClearPad, selectedPadId]);

  const handlePadPress = useCallback((padId: string, padIndex: number) => {
    if (deleteMode) return toggleDeleteSelection(padId);
    if (linkSourcePadId) {
      const source = linkSourcePadId;
      setLinkSourcePadId(null);
      if (source === padId) { setStatusMessage('LINK CANCELLED'); return; }
      try {
        projectController.linkPad(source, padId);
        setStatusMessage(`${source} NOW SHARES ${projectController.getPadLinkOwner(source) ?? padId}'S SOUND`);
      } catch (error) {
        setStatusMessage(error instanceof Error ? error.message.toUpperCase() : 'LINK FAILED');
      }
      return;
    }
    if (multiActive && onToggleMulti) return onToggleMulti(padId);
    if (copySourcePadId) {
      if (copySourcePadId === padId) { setCopySourcePadId(null); setCopyTargetPadIds([]); return; }
      return toggleCopyTarget(padId);
    }

    const instrumentId = padIdToInstrumentId(padId);
    const semitoneOffset = effectivePlayMode === 'CHROMATIC_16' ? chromaticRootOffset + (padIndex - 1) : 0;

    if (effectiveEraseHeld) {
      const state = projectController.getState();
      const patternIndex = activePatternIndex ?? state.settings.activePatternIndex;
      const eraseState = projectController.setLiveEraseHold(true, padId);
      const recordingActive = isRecording || eraseState.isRecording;
      if (recordingActive && eraseState.activeBus === 'MST') {
        setStatusMessage('MST BUS ACTIVE — LIVE STEP ERASE BLOCKED');
        return;
      }
      if (isTransportPlaying && typeof activeStepIndex === 'number' && activeStepIndex >= 0) {
        const erased = projectController.erasePadAtStep(patternIndex, activeStepIndex, padId, activeSubtickIndex);
        const subtickLabel = typeof activeSubtickIndex === 'number' && activeSubtickIndex >= 0 ? ` SUB ${activeSubtickIndex + 1}` : '';
        setStatusMessage(
          erased
            ? `ERASED ${padId} @ STEP ${activeStepIndex + 1}${subtickLabel}${recordingActive ? ' (LIVE REC)' : ''}`
            : `NO ${padId} EVENT AT STEP ${activeStepIndex + 1}${subtickLabel}`,
        );
        return;
      }
      if (instrumentId !== null) projectController.setLiveEraseTargetPad(padId);
      setStatusMessage(isTransportPlaying ? `ERASE ARMED FOR ${padId} — WAITING FOR ACTIVE STEP` : `ERASE ARMED FOR ${padId} (TRANSPORT STOPPED)`);
      return;
    }

    const activeSliceCount = selectedSlot?.sliceMarkers && selectedSlot.sliceMarkers.length >= 2 ? selectedSlot.sliceMarkers.length - 1 : 0;
    const canPlayActivePadSlices = sliActive && effectivePlayMode === 'BANK_64' && activeSliceCount >= 1 && Boolean(selectedSlot?.buffer);
    // SLICE NOTES on the chromatic keys (Stage 4.5b): the key's note picks the selected pad's slice.
    const canPlayNoteSlices = sliceNotes && effectivePlayMode === 'CHROMATIC_16' && activeSliceCount >= 1 && Boolean(selectedSlot?.buffer);
    if (canPlayNoteSlices && selectedPadId) {
      const slice = sliceIfPresent(noteSliceNumber(semitoneOffset), activeSliceCount);
      if (slice === null) return undefined;
      return triggerPad(selectedPadId, undefined, 0, undefined, slice, false);
    }
    const targetPadId = canPlayActivePadSlices && selectedPadId ? selectedPadId : padId;
    // A pad with a track of its own brings that track up, stopped or playing (owner 2026-12-23).
    const ownTrack = projectController.assignedPadTrack(targetPadId);
    if (ownTrack !== null) projectController.setSelectedTrackIndex(ownTrack);
    // SLI mode (Stage 4.5b): A1-D16 are slices 1-64, PAGE 2 is 65-128; pads past the last slice are silent.
    const resolvedSliceIndex = canPlayActivePadSlices ? padSliceNumber(padId, slicePage) ?? undefined : undefined;
    if (canPlayActivePadSlices && sliceIfPresent(resolvedSliceIndex, activeSliceCount) === null) return undefined;
    return triggerPad(targetPadId, undefined, semitoneOffset, undefined, resolvedSliceIndex, false);
  }, [
    activePatternIndex, activeStepIndex, activeSubtickIndex, chromaticRootOffset, copySourcePadId,
    deleteMode, effectiveEraseHeld, effectivePlayMode, isRecording, isTransportPlaying, linkSourcePadId, multiActive, onToggleMulti,
    selectedPadId, selectedSlot?.buffer, selectedSlot?.sliceMarkers, sliActive, sliceNotes, slicePage,
    toggleCopyTarget, toggleDeleteSelection, triggerPad,
  ]);

  const labelSliceCount = selectedSlot?.sliceMarkers && selectedSlot.sliceMarkers.length >= 2 ? selectedSlot.sliceMarkers.length - 1 : 0;
  /** S5: with SLI on, the grid shows the selected pad's slices (number on each pad, sounding slice lit). */
  const sliView = sliActive && effectivePlayMode === 'BANK_64' && labelSliceCount >= 1 && Boolean(selectedSlot?.buffer);
  const [soundingSlice, setSoundingSlice] = useState<number | null>(null);
  useEffect(() => {
    const buffer = selectedSlot?.buffer;
    const markers = selectedSlot?.sliceMarkers;
    if (!sliView || !buffer || !markers || !selectedPadId) {
      setSoundingSlice(null);
      return undefined;
    }
    let frame = 0;
    const tick = () => {
      const position = audioEngine.getPadPlaybackPosition(selectedPadId, buffer);
      const next = position === null ? null : sliceAtFrame(markers, Math.floor(position * buffer.sampleRate));
      setSoundingSlice((current) => (current === next ? current : next));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [sliView, selectedPadId, selectedSlot?.buffer, selectedSlot?.sliceMarkers]);
  /** Pad corner label: the note, the SLICE NOTES slice, or the SLI slice (blank past the last). */
  const padLabel = (padId: string, idx: number): string => {
    if (effectivePlayMode === 'CHROMATIC_16') {
      const offset = chromaticRootOffset + idx;
      if (!sliceNotes || labelSliceCount < 1) return formatSemitoneLabel(offset);
      const slice = sliceIfPresent(noteSliceNumber(offset), labelSliceCount);
      return slice === null ? '--' : sliceTag(slice);
    }
    if (!sliActive || labelSliceCount < 1) return '';
    const slice = sliceIfPresent(padSliceNumber(padId, slicePage), labelSliceCount);
    return slice === null ? '' : sliceTag(slice);
  };


  /** One pad's touch handlers (play, MUTE / SOLO modes, erase, edit modes), shared by both looks. */
  const padHandlers = (padId: string, padIndex: number) => ({
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (deletePick || copyPick) return;
      if (perfMode) {
        releasePadPointer(event.pointerId);
        event.currentTarget.setPointerCapture(event.pointerId);
        activePadPointersRef.current.set(event.pointerId, pressPerf(perfMode, padId));
        return;
      }
      if (effectiveEraseHeld) projectController.setLiveErasePadHold(true, padId);
      if (!deleteMode && !copySourcePadId && !linkSourcePadId && !multiActive && !effectiveEraseHeld) {
        releasePadPointer(event.pointerId);
        event.currentTarget.setPointerCapture(event.pointerId);
        // Step 6: where the pad is touched (0 = top edge) sets VOL in ZONE mode.
        const rect = event.currentTarget.getBoundingClientRect();
        const fromTop = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0;
        const release = withTouchPosition(fromTop, () => handlePadPress(padId, padIndex));
        if (release) activePadPointersRef.current.set(event.pointerId, release);
      }
    },
    onPointerUp: (event: React.PointerEvent<HTMLButtonElement>) => {
      releasePadPointer(event.pointerId);
      releasePadHold();
    },
    onPointerCancel: (event: React.PointerEvent<HTMLButtonElement>) => {
      releasePadPointer(event.pointerId);
      releasePadHold();
    },
    onLostPointerCapture: (event: React.PointerEvent<HTMLButtonElement>) => releasePadPointer(event.pointerId),
    onPointerLeave: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) releasePadPointer(event.pointerId);
      releasePadHold();
    },
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      if (copyPick) { copyPick.onPaste(padId); return; }
      if (deletePick) { deletePick.onToggle(padId); return; }
      if (perfMode) {
        // Keyboard press in a MUTE / SOLO mode: toggle (pointer presses are handled on down).
        if (event.detail === 0) audioEngine.setPerformanceMutes(withPad(audioEngine.getPerformanceMutes(), perfMode, padId, !padIsOn(audioEngine.getPerformanceMutes(), perfMode, padId)));
        return;
      }
      if (event.detail !== 0 && !deleteMode && !copySourcePadId && !linkSourcePadId && !multiActive && !effectiveEraseHeld) return;
      handlePadPress(padId, padIndex);
    },
  });

  // A pad that acts on the press itself; the pick / erase / copy modes wait for the click instead.
  const pressPlays = !deletePick && !copyPick && !deleteMode && !copySourcePadId && !linkSourcePadId && !multiActive && !effectiveEraseHeld;
  if (look === 'panel') {
    // v5 / MPC order: 13-16 on top, 1-4 at the bottom; rows alternate pink / blue from the top.
    const panelOrder = [13, 14, 15, 16, 9, 10, 11, 12, 5, 6, 7, 8, 1, 2, 3, 4];
    return (
      <div className="pad-matrix-host">
        <div className="pad-matrix">
          {panelOrder.map((padIndex, position) => {
            const padId = `${activeBank}${padIndex}`;
            const slot = slots[padId];
            const padMuted = padIsOn(mutes, 'mute', padId);
            const padSoloed = padIsOn(mutes, 'solo', padId);
            const hasSample = Boolean(slot?.buffer || slot?.sampleKey);
            const padSlice = sliView ? sliceIfPresent(padSliceNumber(padId, slicePage), labelSliceCount) : null;
            const state = [
              Math.floor(position / 4) % 2 === 0 ? 'theme-pink' : 'theme-blue',
              padId === selectedPadId ? 'is-selected' : '',
              deletePick?.selected.includes(padId) ? 'is-del' : '',
              copyPick?.source === padId ? 'is-copy' : '',
              sliView ? (padSlice === null ? 'is-off' : padSlice === soundingSlice ? 'is-sounding' : '') : hasSample ? '' : 'is-empty',
              padMuted ? 'is-muted' : padSoloed ? 'is-soloed' : isPadSoloedOut(mutes, padId) ? 'is-out' : '',
            ].filter(Boolean).join(' ');
            return (
              <button key={padId} type="button" className={`sp-pad ${state}`} {...padHandlers(padId, padIndex)} data-performance-touch={pressPlays ? '' : undefined}
                aria-label={sliView ? (padSlice !== null ? `Pad ${padId}: slice ${sliceTag(padSlice)} of ${selectedPadId}` : `Pad ${padId}: past the last slice`) : `Pad ${padId}`}>
                <span className="pad-key">{padId}{padMuted ? ' M' : padSoloed ? ' S' : ''}{sidechainSourcePad === padId ? ' SC' : ''}</span>
                <span className="pad-num">{sliView ? (padSlice !== null ? sliceTag(padSlice) : '—') : padIndex}</span>
                <span className="pad-name">{sliView ? `${selectedPadId} SLICE` : slot?.name || 'EMPTY'}</span>
              </button>
            );
          })}
        </div>
        {statusMessage && <div role="status" className="pad-status">{statusMessage}</div>}
      </div>
    );
  }

  return (
    <div className="pad-bank-manager flex flex-col gap-2 min-h-0">
      <div className="pad-utility-bar flex flex-wrap items-center justify-between gap-1 text-[9px] font-mono">
        <div className="flex items-center gap-1">
          {(['mute', 'solo'] as const).map((kind) => {
            const count = (kind === 'mute' ? mutes.padMute : mutes.padSolo).length;
            const look = perfMode === kind ? litClass(kind, true) : count > 0 ? dimLitClass(kind) : litClass(kind, false);
            const endHold = () => {
              if (clearHoldRef.current) window.clearTimeout(clearHoldRef.current.timer);
            };
            return (
              <button key={kind} type="button" aria-pressed={perfMode === kind}
                aria-label={kind === 'mute' ? 'Pad mute mode' : 'Pad solo mode'}
                title={kind === 'mute' ? 'Pads mute instead of playing. Tap a pad: latch. Hold: only while held. Long-press this key: unmute all pads.' : 'Pads solo instead of playing. Tap a pad: latch. Hold: only while held. Long-press this key: clear all pad solos.'}
                onPointerDown={() => {
                  endHold();
                  const hold = { timer: 0, cleared: false };
                  hold.timer = window.setTimeout(() => {
                    hold.cleared = true;
                    audioEngine.setPerformanceMutes(clearPads(audioEngine.getPerformanceMutes(), kind));
                  }, CLEAR_HOLD_MS);
                  clearHoldRef.current = hold;
                }}
                onPointerUp={endHold} onPointerCancel={endHold} onPointerLeave={endHold}
                onClick={() => {
                  // A long-press already cleared the pads; it doesn't also flip the mode.
                  if (clearHoldRef.current?.cleared) { clearHoldRef.current = null; return; }
                  setPadPerfMode(perfMode === kind ? null : kind);
                }}
                className={`rounded border px-2 py-0.5 font-bold transition-[background-color,box-shadow] duration-75 ${look}`}>
                {kind === 'mute' ? 'MUTE' : 'SOLO'}{count > 0 ? ` ${count}` : ''}
              </button>
            );
          })}
          <button type="button" disabled={!storageReady || !selectedPadId} aria-label={`Clear pad ${selectedPadId}`} onClick={handleClearPadClick} className="compact-block-button px-2 py-0.5 font-bold text-amber-300 disabled:opacity-40">CLR</button>
          <button type="button" aria-pressed={effectiveEraseHeld} aria-label="Hold to erase pad steps or subticks"
            onClick={() => setEraseState(!effectiveEraseHeld, selectedPadId || null)}
            className={`compact-block-button px-2 py-0.5 font-bold ${effectiveEraseHeld ? 'bg-rose-900 text-rose-200' : 'text-zinc-300'}`}>ERASE</button>
          <button type="button" disabled={!storageReady} onClick={() => { setDeleteMode((p) => !p); setConfirmPending(false); setSelectedForDelete([]); }}
            className={`compact-block-button px-2 py-0.5 font-bold ${deleteMode ? 'bg-rose-950 text-rose-300' : 'text-zinc-300'}`}>{deleteMode ? 'CANCEL DEL' : 'DEL'}</button>
          {deleteMode && selectedForDelete.length > 0 && !confirmPending && (
            <button type="button" onClick={() => setConfirmPending(true)} className="compact-block-button px-2 py-0.5 font-bold text-rose-300">DELETE {selectedForDelete.length}</button>
          )}
          {deleteMode && confirmPending && (
            <button type="button" onClick={() => void handleConfirmDelete()} className="compact-block-button bg-rose-900 px-2 py-0.5 font-bold text-rose-100">CONFIRM DELETE</button>
          )}
          <button type="button" disabled={!storageReady || !selectedPadId}
            onClick={() => {
              if (copySourcePadId === selectedPadId) { setCopySourcePadId(null); setCopyTargetPadIds([]); }
              else { setCopySourcePadId(selectedPadId); setCopyTargetPadIds([]); setStatusMessage(`SELECT 1+ TARGET PADS TO COPY ${selectedPadId}`); }
            }}
            className={`compact-block-button px-2 py-0.5 font-bold ${copySourcePadId ? 'bg-cyan-900 text-cyan-200' : 'text-zinc-300'}`}>
            {copySourcePadId ? `COPY ${copySourcePadId}…` : 'COPY'}
          </button>
          {padLinks[selectedPadId] ? (
            <button type="button" disabled={!selectedPadId}
              aria-label={`Unlink ${selectedPadId}: give it its own sound, starting as a copy`}
              onClick={() => {
                try {
                  projectController.unlinkPad(selectedPadId);
                  setStatusMessage(`${selectedPadId} HAS ITS OWN SOUND AGAIN`);
                } catch (error) {
                  setStatusMessage(error instanceof Error ? error.message.toUpperCase() : 'UNLINK FAILED');
                }
              }}
              className="compact-block-button px-2 py-0.5 font-bold text-violet-300">UNLINK</button>
          ) : (
            <button type="button" disabled={!selectedPadId} aria-pressed={linkSourcePadId !== null}
              aria-label={`Link ${selectedPadId}: tap the pad whose sound it should share`}
              onClick={() => {
                if (linkSourcePadId) { setLinkSourcePadId(null); setStatusMessage('LINK CANCELLED'); return; }
                setLinkSourcePadId(selectedPadId);
                setStatusMessage(`TAP THE PAD WHOSE SOUND ${selectedPadId} SHOULD SHARE`);
              }}
              className={`compact-block-button px-2 py-0.5 font-bold ${linkSourcePadId ? 'bg-violet-900 text-violet-200' : 'text-zinc-300'}`}>
              {linkSourcePadId ? `LINK ${linkSourcePadId}…` : 'LINK'}
            </button>
          )}
          {setMultiActive && (
            <button type="button" aria-pressed={multiActive}
              aria-label={multiActive ? `Multi edit on: ${multiPadIds.length} pads` : 'Multi edit: tap pads to edit their sound together'}
              onClick={() => setMultiActive(!multiActive)}
              className={`compact-block-button px-2 py-0.5 font-bold ${multiActive ? 'bg-emerald-900 text-emerald-200' : 'text-zinc-300'}`}>
              {multiActive ? `MULTI ${multiPadIds.length}` : 'MULTI'}
            </button>
          )}
          {copySourcePadId && copyTargetPadIds.length > 0 && (
            <button type="button" onClick={() => void handleApplyMultiCopy()} className="compact-block-button bg-cyan-900 px-2 py-0.5 font-bold text-cyan-100">PASTE ({copyTargetPadIds.length})</button>
          )}
          <button type="button" disabled={!storageReady || !selectedPadId || !selectedSlot?.buffer} aria-label={`Crop pad ${selectedPadId} to S/E markers`} onClick={handleCropClick} className="compact-block-button px-2 py-0.5 font-bold text-cyan-300 disabled:opacity-40">CROP</button>
          <button type="button" aria-pressed={sliActive} onClick={() => setSliActive(!sliActive)} className={`compact-block-button px-2 py-0.5 font-bold ${sliActive ? 'bg-cyan-900 text-cyan-200' : 'text-zinc-400'}`}>SLI</button>
          {sliActive && setSlicePage && (
            <button type="button" aria-label={`Slice page ${slicePage + 1}: slices ${slicePage * 64 + 1} to ${slicePage * 64 + 64}`}
              onClick={() => setSlicePage((slicePage + 1) % SLICE_PAGES)}
              className="compact-block-button px-2 py-0.5 font-bold text-cyan-300">PG {slicePage + 1}</button>
          )}
          {setSliceNotes && (
            <button type="button" aria-pressed={notesOn} disabled={!selectedPadId || !selectedHasSlices}
              aria-label={selectedHasSlices ? `Slice notes ${notesOn ? 'on' : 'off'} for ${selectedPadId}: notes from C-1 play slices` : `Slice notes need slices: ${selectedPadId} has none`}
              onClick={() => setSliceNotes(!notesOn)}
              className={`compact-block-button px-2 py-0.5 font-bold disabled:opacity-40 ${notesOn ? 'bg-amber-900 text-amber-200' : 'text-zinc-400'}`}>NOTES</button>
          )}
          <div className="flex items-center gap-0.5 ml-1" aria-label="Pad semitone pitch">
            <button type="button" disabled={!storageReady || !selectedPadId} aria-label="Tune selected pad pitch down 1 semitone" onClick={() => adjustSelectedPadPitch(-1)} className="px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-300 disabled:opacity-40">-</button>
            <span className="text-zinc-300 px-1 tabular-nums">{selectedPadId} {formatPadPitchLabel(selectedPadPitch)}</span>
            <button type="button" disabled={!storageReady || !selectedPadId} aria-label="Tune selected pad pitch up 1 semitone" onClick={() => adjustSelectedPadPitch(1)} className="px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-300 disabled:opacity-40">+</button>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {!CHR_PARKED && (['BANK_64', 'CHROMATIC_16'] as PadPlayMode[]).map((mode) => (
            <button key={mode} type="button" onClick={() => { if (mode === 'CHROMATIC_16' && sliActive) setSliActive(false); setPadPlayMode(mode); }}
              className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${effectivePlayMode === mode ? 'bg-zinc-700 text-zinc-100' : 'bg-zinc-900 text-zinc-400'}`}>
              {mode === 'BANK_64' ? 'PAD' : 'CHR'}
            </button>
          ))}
          {effectivePlayMode === 'CHROMATIC_16' && (
            <div className="flex items-center gap-1 ml-1">
              <button type="button" aria-label="Transpose chromatic root down" onClick={() => setChromaticRootOffset(chromaticRootOffset - 1)} className="px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-300">-</button>
              <span className="text-zinc-300">{formatSemitoneLabel(chromaticRootOffset)}</span>
              <button type="button" aria-label="Transpose chromatic root up" onClick={() => setChromaticRootOffset(chromaticRootOffset + 1)} className="px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-300">+</button>
            </div>
          )}
        </div>
      </div>

      {/* The frame sizes a square 4x4 that fills the free panel space (hardware UI 2026-12-16). */}
      <div className="pad-grid-frame">
      <div className="pad-grid grid grid-cols-4 gap-1.5">
        {bankPadIds.map((padId, idx) => {
          const padIndex = idx + 1;
          const slot = slots[padId];
          const isSelected = padId === selectedPadId;
          const isMarkedForDelete = selectedForDelete.includes(padId);
          const isCopySource = copySourcePadId === padId;
          const isCopyTarget = copyTargetPadIds.includes(padId);
          const isMultiPicked = multiActive && multiPadIds.includes(padId);
          const linkOwner = padLinks[padId] ?? null;
          // Step 8: muted pads glow red and dim, soloed pads glow amber, pads a solo leaves out fade.
          const padMuted = padIsOn(mutes, 'mute', padId);
          const padSoloed = padIsOn(mutes, 'solo', padId);
          const perfLook = padSoloed ? ' ring-2 ring-amber-300 shadow-[0_0_14px_3px_rgba(251,191,36,0.6)]'
            : padMuted ? ' ring-2 ring-rose-500 shadow-[0_0_12px_2px_rgba(244,63,94,0.55)] opacity-60'
            : isPadSoloedOut(mutes, padId) ? ' opacity-35'
            : perfMode ? ' border-dashed' : '';
          const sharedBy = Object.values(padLinks).some((owner) => owner === padId);
          const hasSample = Boolean(slot?.buffer || slot?.sampleKey);
          const padSlice = sliView ? sliceIfPresent(padSliceNumber(padId, slicePage), labelSliceCount) : null;
          const sliceLit = padSlice !== null && padSlice === soundingSlice;
          return (
            <button key={padId} type="button"
              {...padHandlers(padId, padIndex)}
              aria-label={`Pad ${padId}`}
              className={`pad-tile rounded border p-2 text-left font-mono transition ${
                isMarkedForDelete ? 'border-rose-500 bg-rose-950/60 text-rose-200'
                  : isCopySource || isCopyTarget ? 'border-cyan-400 bg-cyan-950/60 text-cyan-200'
                    : isMultiPicked ? 'border-emerald-400 bg-emerald-950/50 text-emerald-100'
                    : sliView ? (sliceLit ? 'border-cyan-300 bg-cyan-800/70 text-cyan-50'
                      : padSlice !== null ? 'border-cyan-800 bg-cyan-950/50 text-cyan-100' : 'border-zinc-900 bg-zinc-950/40 text-zinc-700')
                    : isSelected ? 'border-amber-400 bg-zinc-800/90 text-zinc-100'
                      : hasSample ? 'border-zinc-700 bg-zinc-900/90 text-zinc-200' : 'border-zinc-800 bg-zinc-950/70 text-zinc-500'
              }${perfLook}`}>
              <div className="flex items-center justify-between text-[9px] font-bold">
                <span>{padId}{sidechainSourcePad === padId && <span className="ml-1 text-cyan-300" aria-label={`${padId} is the sidechain source`}>SC</span>}
                  {padMuted && <span className="ml-1 rounded bg-rose-600 px-1 text-white" aria-label={`${padId} muted`}>M</span>}
                  {padSoloed && <span className="ml-1 rounded bg-amber-400 px-1 text-black" aria-label={`${padId} soloed`}>S</span>}</span>
                <span>{sliView ? '' : padLabel(padId, idx)}</span>
              </div>
              {sliView ? (
                <div className="text-[13px] font-bold mt-0.5 tabular-nums"
                  aria-label={padSlice !== null ? `Plays slice ${sliceTag(padSlice)} of ${selectedPadId}` : `Past the last slice of ${selectedPadId}`}>
                  {padSlice !== null ? sliceTag(padSlice) : '—'}
                </div>
              ) : (
                <div className="truncate text-[9px] mt-0.5">{slot?.name || `EMPTY ${padId}`}</div>
              )}
              {(linkOwner || sharedBy) && (
                <div className="text-[8px] font-bold text-violet-300"
                  aria-label={linkOwner ? `${padId} shares ${linkOwner}'s sound` : `Other pads share ${padId}'s sound`}>
                  {linkOwner ? `⛓${linkOwner}` : '⛓'}
                </div>
              )}
            </button>
          );
        })}
      </div>
      </div>

      {statusMessage && <div role="status" className="text-[9px] font-mono text-amber-300">{statusMessage}</div>}
    </div>
  );
};

export default PadBankManager;