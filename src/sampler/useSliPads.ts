import { useCallback, useEffect, useRef, useState } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { projectController } from '../project/projectController';
import { gridSliceMarkers, sliceRange } from './gridSlices';
import { SLICE_NOTES_ROOT_OFFSET, SLICE_PAGES, padSliceNumber, sliceIfPresent } from './sliceMapping';
import type { PadBankApi } from './usePadBank';

export function getSliceCountFromMarkers(markers: readonly number[] | undefined): number {
  if (!Array.isArray(markers) || markers.length < 2) return 0;
  return markers.length - 1;
}

/**
 * SLI pad playing shared by the SAMPLER pads and the main panel's pads (CSS step 2e, 2026-12-20):
 * SLI on / off, slice page, NOTES root, and the trigger that routes A1-D16 to the selected pad's
 * slices. Mount one user at a time (the panel and the sampler are separate tabs).
 */
export function useSliPads(padBank: PadBankApi, triggerPad: PadBankApi['triggerPad']) {
  const selectedPadId = padBank.selectedPadId;
  const selectedPad = projectController.getState().sampler.pads[selectedPadId];
  const selectedPadSlot = padBank.slots[selectedPadId];
  const selectedPadSliEnabled = Boolean(selectedPad?.sliActive);
  const selectedPadSliceNotes = Boolean(selectedPad?.sliceNotes);
  // CHR root before NOTES moved it to C-1, so turning NOTES off can put it back.
  const rootBeforeNotes = useRef<number | null>(null);
  /** SLI page (Stage 4.5b): page 1 = slices 1-64 across banks A-D, page 2 = 65-128. */
  const [slicePage, setSlicePage] = useState(0);
  const selectedPadSliceCount = getSliceCountFromMarkers(selectedPadSlot?.sliceMarkers);
  const effectiveSliActive =
    selectedPadSliEnabled &&
    selectedPadSliceCount >= 1 &&
    Boolean(selectedPadSlot?.buffer) &&
    padBank.padPlayMode === 'BANK_64';

  // SLI lays slices from A1 (slice 1) on, whichever bank the pad lives in, so when SLI turns on for a
  // pad (or a pad with SLI on is selected) the pads jump to bank A, page 1, where slice 1 lands (owner 2026-12-20).
  const setActiveBank = padBank.setActiveBank;
  useEffect(() => {
    if (!effectiveSliActive) return;
    setActiveBank('A');
    setSlicePage(0);
  }, [effectiveSliActive, selectedPadId, setActiveBank]);

  // NOTES (owner 2026-12-20, option B, unparks CHR/NOTES): however NOTES came on (the NOTES button, or
  // automatically when a pad first gets slices: SLICE, CHOP or RESAMPLE SLICES), the CHR keys start at
  // C-1 so the first key plays slice 1. Runs when the selected pad or its NOTES setting changes, so a
  // root moved by hand afterwards stays where it was put.
  const { chromaticRootOffset, setChromaticRootOffset } = padBank;
  useEffect(() => {
    if (!selectedPadSliceNotes || chromaticRootOffset === SLICE_NOTES_ROOT_OFFSET) return;
    rootBeforeNotes.current = chromaticRootOffset;
    setChromaticRootOffset(SLICE_NOTES_ROOT_OFFSET);
  }, [selectedPadId, selectedPadSliceNotes]);

  const handleSetSliActive = useCallback(
    (active: boolean) => {
      projectController.updatePadMetadata(selectedPadId, { sliActive: active });
      if (active) {
        if (padBank.padPlayMode !== 'BANK_64') {
          padBank.setPadPlayMode('BANK_64');
        }
        const currentMarkers = selectedPadSlot?.sliceMarkers ?? [];
        const bufferLength = selectedPadSlot?.buffer?.length ?? 0;
        if (getSliceCountFromMarkers(currentMarkers) < 1 && bufferLength > 0) {
          if (typeof padBank.generateSliceMarkers === 'function') {
            void padBank.generateSliceMarkers(selectedPadId, 16);
          } else {
            const generated = gridSliceMarkers(0, bufferLength, 16, bufferLength);
            padBank.updatePad(selectedPadId, { sliceMarkers: generated });
          }
        }
      }
    },
    [
      padBank,
      selectedPadId,
      selectedPadSlot?.buffer?.length,
      selectedPadSlot?.sliceMarkers,
    ],
  );

  const handleSetPadPlayMode = useCallback(
    (mode: typeof padBank.padPlayMode) => {
      if (mode === 'CHROMATIC_16' && selectedPadSliEnabled) {
        projectController.updatePadMetadata(selectedPadId, { sliActive: false });
      }
      padBank.setPadPlayMode(mode);
    },
    [padBank, selectedPadId, selectedPadSliEnabled],
  );

  const handleTriggerPad = useCallback<PadBankApi['triggerPad']>(
    (triggerKeyPadId, onTriggered, semitoneOffset = 0, pointerTime, sliceIndex, playThrough = false) => {
      // Keep physical trigger-key identity distinct from the source pad/sample identity when SLI is active.
      const sourcePadMeta = projectController.getState().sampler.pads[selectedPadId];
      const sourcePadSlot = padBank.slots[selectedPadId];
      const sourceMarkers = sourcePadSlot?.sliceMarkers;
      const sourceSliceCount = getSliceCountFromMarkers(sourceMarkers);
      const canRouteSourceSlices =
        Boolean(sourcePadMeta?.sliActive) &&
        sourceSliceCount >= 1 &&
        Boolean(sourcePadSlot?.buffer) &&
        padBank.padPlayMode === 'BANK_64';

      const targetPadId = canRouteSourceSlices ? selectedPadId : triggerKeyPadId;
      const targetSlot = padBank.slots[targetPadId];
      const targetMarkers = targetSlot?.sliceMarkers;
      const targetSliceCount = getSliceCountFromMarkers(targetMarkers);

      let resolvedSliceIndex =
        sliceIndex !== undefined
          ? sliceIndex
          : canRouteSourceSlices
            ? padSliceNumber(triggerKeyPadId, slicePage) ?? undefined
            : undefined;

      // A pad or note past the last slice plays nothing (Stage 4.5b), so the layout never shifts.
      if (resolvedSliceIndex !== undefined && targetSliceCount >= 1 && sliceIfPresent(resolvedSliceIndex, targetSliceCount) === null) {
        return () => {};
      }

      if (
        resolvedSliceIndex !== undefined &&
        targetMarkers &&
        targetSlot?.buffer &&
        sliceRange(targetMarkers, resolvedSliceIndex, targetSlot.buffer.length) === null
      ) {
        resolvedSliceIndex = undefined;
      }

      const effectiveSemitoneOffset = canRouteSourceSlices ? 0 : semitoneOffset;

      const release = triggerPad(
        targetPadId,
        onTriggered,
        effectiveSemitoneOffset,
        pointerTime,
        resolvedSliceIndex,
        playThrough,
      );
      const context = audioEngine.getContext();
      if (context && context.state === 'running') {
        const buffer = targetSlot?.buffer as AudioBuffer | undefined;
        if (buffer) {
          audioEngine.getPadPlaybackPosition(targetPadId, buffer);
        }
      }
      return release;
    },
    [
      slicePage,
      padBank.padPlayMode,
      padBank.slots,
      selectedPadId,
      triggerPad,
    ],
  );

  const setSliceNotes = (on: boolean) => {
    projectController.updatePadMetadata(selectedPadId, { sliceNotes: on });
    // NOTES on: the CHR keys start at C-1, so the first key plays slice 1 (Stage 4.5c).
    if (on) {
      if (padBank.chromaticRootOffset !== SLICE_NOTES_ROOT_OFFSET) rootBeforeNotes.current = padBank.chromaticRootOffset;
      padBank.setChromaticRootOffset(SLICE_NOTES_ROOT_OFFSET);
    } else if (padBank.chromaticRootOffset === SLICE_NOTES_ROOT_OFFSET) {
      // NOTES off: back to where the root was (C-4 if unknown), unless it was moved since.
      padBank.setChromaticRootOffset(rootBeforeNotes.current ?? 0);
      rootBeforeNotes.current = null;
    }
  };
  const setClampedSlicePage = (page: number) => setSlicePage(Math.max(0, Math.min(SLICE_PAGES - 1, page)));

  return {
    slicePage, setSlicePage: setClampedSlicePage, effectiveSliActive, selectedPadSliEnabled, selectedPadSliceNotes,
    handleSetSliActive, handleSetPadPlayMode, handleTriggerPad, setSliceNotes,
  };
}
