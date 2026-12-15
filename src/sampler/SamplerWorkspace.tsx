/**
 * SP-M8x Hybrid Music Production Suite
 * SamplerWorkspace.tsx — Sampler view with workbench above the pad bank
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { percentUnit } from '../components/units';
import { BANKS, type PadBankApi, type PadSlot } from './usePadBank';
import { chopToBankReplacingSingleSource } from './chopToBank';
import { encodePcm16Wav } from './encodeWav';
import { PadBankManager } from './PadBankManager';
import { ModSlotsDrawer } from './ModSlotsDrawer';
import { SliceStrip } from './SliceStrip';
import SamplerWorkbench from './SamplerWorkbench';
import { useInputRecorder } from './useInputRecorder';
import { projectController } from '../project/projectController';
import { FINE_TUNE_LIMIT_CENTS, HIGHPASS_RANGE_HZ, LOWPASS_RANGE_HZ, instrumentLabel } from '../project/instruments';
import { audioEngine } from '../audio/audioEngine';
import { DEFAULT_AHDSR_PARAMS, normalizeAHDSR, type AHDSRParams } from '../audio/ahdsr';
import { NudgeValue } from '../components/NudgeValue';
import { RangeNudge } from '../components/RangeNudge';
import { gridSliceMarkers, sliceRange } from './gridSlices';
import { SLICE_NOTES_ROOT_OFFSET, SLICE_PAGES, padSliceNumber, sliceIfPresent } from './sliceMapping';
import { FxStrip } from '../fx/FxStrip';
import { AudioWaveformCanvas, type AudioWaveformCanvasProps } from './AudioWaveformCanvas';

export interface SamplerWorkspaceProps {
  padBank: PadBankApi;
  recorder: ReturnType<typeof useInputRecorder>;
  triggerPad?: PadBankApi['triggerPad'];
  compact?: boolean;
  pad?: PadSlot;
}

/** DECAY switched on from a short decay starts at half a second, so the sample doesn't vanish at once. */
const DECAY_SWITCH_ON_SECONDS = 0.5;

function getSliceCountFromMarkers(markers: readonly number[] | undefined): number {
  if (!Array.isArray(markers) || markers.length < 2) return 0;
  return markers.length - 1;
}

/** Pan display: L50 / C / R50, like the SP-404 PAN control. */
function formatPan(pan: number): string {
  const amount = Math.round(Math.abs(pan) * 50);
  if (amount === 0) return 'C';
  return `${pan < 0 ? 'L' : 'R'}${amount}`;
}

export const SamplerWorkspace: React.FC<SamplerWorkspaceProps> = ({
  padBank,
  recorder,
  triggerPad = padBank.triggerPad,
  compact = false,
  pad,
}) => {
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [ahdsrOpen, setAhdsrOpen] = useState(false);
  const [modOpen, setModOpen] = useState(false);
  const [, setProjectRevision] = useState(0);

  useEffect(() => {
    return projectController.subscribe(() => {
      setProjectRevision((rev) => rev + 1);
    });
  }, []);

  const project = projectController.getState();
  const selectedPadId = padBank.selectedPadId;
  const selectedPad = project.sampler.pads[selectedPadId];
  const selectedInstrumentId = project.sampler.padInstruments[selectedPadId] ?? 0;
  const selectedInstrument = project.sampler.instruments[selectedInstrumentId];
  const selectedPadSlot = padBank.slots[selectedPadId];

  // MULTI (Stage 4.6b): sound edits go to every selected pad at once, as the same value.
  const [multiActive, setMultiActive] = useState(false);
  const [multiPadIds, setMultiPadIds] = useState<string[]>([]);
  const soundTargets = multiActive && multiPadIds.length > 0 ? multiPadIds : [selectedPadId];
  const soundTargetsKey = soundTargets.join(',');
  // LINK (Stage 4.6a): which pad's sound each linked pad plays.
  const padLinks: Record<string, string | null> = {};
  for (const padId of Object.keys(project.sampler.padInstruments)) padLinks[padId] = projectController.getPadLinkOwner(padId);
  const activePadSlot = pad ?? padBank.selectedPad;
  const trackVolume = project.settings.trackVolumes?.[selectedPad?.targetTrack ?? 0] ?? 1;
  const activeAhdsr: AHDSRParams = normalizeAHDSR(
    selectedInstrument?.adsr ?? projectController.getPadAdsr(selectedPadId),
  );

  // Simple envelope (Stage 6 step 4): DECAY is on when the sound fades (sustain below full).
  const decayOn = activeAhdsr.sustainLevel < 1;

  // The envelope lives on the instrument; every note reads it from there (Stage 4.1c).
  const updateAhdsr = useCallback(
    (patch: Partial<AHDSRParams>) => {
      for (const padId of soundTargetsKey.split(',')) projectController.setPadAdsr(padId, patch);
    },
    [soundTargetsKey],
  );

  const resetPadAdsr = useCallback(
    (padId: string, reason: 'pad-cleared' | 'sample-loaded' | 'manual-reset' = 'manual-reset') => {
      projectController.resetPadAdsr(padId, reason);
    },
    [],
  );

  const resetPadsAdsr = useCallback(
    (padIds: readonly string[], reason: 'pad-cleared' | 'sample-loaded' | 'manual-reset' = 'manual-reset') => {
      for (const padId of padIds) {
        resetPadAdsr(padId, reason);
      }
    },
    [resetPadAdsr],
  );

  const handleDeletePads = useCallback<PadBankApi['deletePads']>(
    async (padIds) => {
      await padBank.deletePads(padIds);
      // Deleting the sample gives a fresh pad: whole sound to defaults, link ended, hits removed (2026-12-07).
      for (const padId of padIds) projectController.resetPadSound(padId);
    },
    [padBank],
  );

  const handleLoadSample = useCallback<PadBankApi['loadSample']>(
    (padId, buffer, name, audio, options) => {
      const result = padBank.loadSample(padId, buffer, name, audio, options);
      resetPadAdsr(padId, 'sample-loaded');
      return result;
    },
    [padBank, resetPadAdsr],
  );

  const handleClearPad = useCallback(
    (padId: string) => {
      const activePatternIndex = projectController.getState().settings.activePatternIndex;
      projectController.clearPadSteps(activePatternIndex, padId);
      resetPadAdsr(padId, 'pad-cleared');
    },
    [resetPadAdsr],
  );

  const handleCropPad = useCallback(
    (padId: string) => {
      const slot = padBank.slots[padId];
      if (!slot) return;
      const startPct = Math.max(0, Math.min(99.9, Number.isFinite(slot.startPct) ? slot.startPct : 0));
      const endPct = Math.max(startPct + 0.1, Math.min(100, Number.isFinite(slot.endPct) ? slot.endPct : 100));
      const buffer: AudioBuffer | null = slot.buffer ?? null;

      if (buffer && buffer.length > 0 && typeof AudioBuffer !== 'undefined') {
        const startFrame = Math.max(0, Math.min(buffer.length - 1, Math.floor((startPct / 100) * buffer.length)));
        const endFrame = Math.max(startFrame + 1, Math.min(buffer.length, Math.ceil((endPct / 100) * buffer.length)));
        const croppedLength = endFrame - startFrame;

        try {
          const croppedBuffer = new AudioBuffer({
            numberOfChannels: buffer.numberOfChannels,
            length: croppedLength,
            sampleRate: buffer.sampleRate,
          });
          for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
            croppedBuffer.copyToChannel(buffer.getChannelData(ch).subarray(startFrame, endFrame), ch);
          }
          // Store the cropped audio itself, so the pad is not silent after a reload.
          const croppedAudio = encodePcm16Wav(croppedBuffer);
          padBank.loadSample(padId, croppedBuffer, slot.name, croppedAudio, { keepNormalization: true });
          padBank.updatePad(padId, {
            startPct: 0,
            endPct: 100,
          });
          return;
        } catch {
          // Fallback: keep the full sample and trim by range if a buffer cannot be created
        }
      }

      padBank.updatePad(padId, {
        startPct,
        endPct,
      });
    },
    [padBank],
  );

  // Instrument filter (Stage 4.2): each instrument keeps its own cutoffs.
  const lpfCutoff = selectedInstrument?.lowpassHz ?? LOWPASS_RANGE_HZ.max;
  const hpfCutoff = selectedInstrument?.highpassHz ?? HIGHPASS_RANGE_HZ.min;
  const setLpfCutoff = useCallback((hz: number) => {
    for (const padId of soundTargetsKey.split(',')) {
      projectController.setPadLowpass(padId, hz);
      audioEngine.setPadLowpass(padId, hz);
    }
  }, [soundTargetsKey]);
  const setHpfCutoff = useCallback((hz: number) => {
    for (const padId of soundTargetsKey.split(',')) {
      projectController.setPadHighpass(padId, hz);
      audioEngine.setPadHighpass(padId, hz);
    }
  }, [soundTargetsKey]);

  const selectedPadSliEnabled = Boolean(selectedPad?.sliActive);
  // T5: which pad is the sidechain source (for its SC tag).
  const sidechain = projectController.getSidechain();
  const sidechainSourcePad = sidechain.sourceKind === 'pad' ? sidechain.sourcePad : null;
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

  const renderWaveform = useCallback(
    (props: Omit<AudioWaveformCanvasProps, 'audioBuffer'>) => (
      <AudioWaveformCanvas
        audioBuffer={activePadSlot.buffer}
        padId={activePadSlot.id}
        {...props}
      />
    ),
    [activePadSlot.buffer, activePadSlot.id],
  );

  const chopToBank = useCallback(
    (padId: string, bank: (typeof BANKS)[number], count: number) =>
      chopToBankReplacingSingleSource(padBank, padId, bank, count),
    [padBank],
  );

  return (
    <div className={`${compact ? 'sampler-compact' : 'sampler-full'} flex-1 grid gap-3 overflow-hidden min-h-0`}>
      <div className="sampler-full-pads bg-[var(--bg-canvas)] border border-[var(--border-grid)] rounded-xl p-3 shadow-xl flex flex-col gap-2 min-h-0">
        <div className="flex items-center justify-between border-b border-[var(--border-grid)] pb-2">
          <span className="text-[10px] font-bold text-[var(--accent-phrase)] tracking-wider">PAD BANKS</span>
          <label className="control-block">
            TRK
            <select
              aria-label="Selected pad target track"
              className="bg-zinc-950 text-zinc-300"
              value={selectedPad?.targetTrack ?? 0}
              onChange={(event) =>
                projectController.setPadTargetTrack(selectedPadId, Number(event.target.value))
              }
            >
              {Array.from({ length: 8 }, (_, index) => (
                <option key={index} value={index}>
                  {index + 1}
                </option>
              ))}
            </select>
          </label>
          <label className="control-block">
            CHOKE
            <select
              aria-label="Pad choke group"
              className="bg-zinc-950 text-zinc-300"
              value={selectedPad?.chokeGroup ?? ''}
              onChange={(event) =>
                projectController.setPadChokeGroup(
                  selectedPadId,
                  event.target.value ? Number(event.target.value) : null,
                )
              }
            >
              <option value="">OFF</option>
              {Array.from({ length: 8 }, (_, index) => (
                <option key={index} value={index + 1}>
                  {index + 1}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="compact-block-button"
            aria-label="Toggle pad and track volume controls"
            aria-expanded={volumeOpen}
            onClick={() => setVolumeOpen((open) => !open)}
          >
            VOL
          </button>
          <button
            type="button"
            className="compact-block-button"
            aria-label="Toggle AHDSR envelope controls"
            aria-expanded={ahdsrOpen}
            onClick={() => setAhdsrOpen((open) => !open)}
          >
            ENV
          </button>
          <button
            type="button"
            className="compact-block-button"
            aria-label="Toggle modulation slots"
            aria-expanded={modOpen}
            onClick={() => setModOpen((open) => !open)}
          >
            MOD
          </button>
          <div className="flex gap-1">
            {BANKS.map((bank) => (
              <button
                key={bank}
                type="button"
                onClick={() => padBank.setActiveBank(bank)}
                aria-label={`Bank ${bank}`}
                title={`Bank ${bank}`}
                className={`bank-block text-[9px] px-2 py-0.5 font-bold ${
                  padBank.activeBank === bank ? 'bg-cyan-900 text-cyan-200' : 'bg-zinc-900 text-zinc-400'
                }`}
              >
                {bank}
              </button>
            ))}
          </div>
        </div>
        <FxStrip />
        {!compact && (
          <div className="sample-filter-strip flex flex-wrap items-center gap-3 px-2 py-1 rounded border border-zinc-800 bg-zinc-950/80 text-[10px]">
            <span className="text-zinc-500">FILTER {instrumentLabel(selectedInstrumentId)}</span>
            <label className="flex items-center gap-2">
              <span className="text-zinc-400 flex items-center gap-1">LPF <RangeNudge label="Sample low-pass filter cutoff" value={lpfCutoff} min={80} max={20000} step={10} defaultValue={20000} onChange={setLpfCutoff} /> {lpfCutoff >= 1000 ? `${(lpfCutoff / 1000).toFixed(1)}kHz` : `${Math.round(lpfCutoff)}Hz`}</span>
              <input
                aria-label="Sample low-pass filter cutoff"
                type="range"
                min="80"
                max="20000"
                step="10"
                value={lpfCutoff}
                onChange={(event) => setLpfCutoff(Number(event.target.value))}
              />
            </label>
            <label className="flex items-center gap-2">
              <span className="text-zinc-400 flex items-center gap-1">HPF <RangeNudge label="Sample high-pass filter cutoff" value={hpfCutoff} min={20} max={8000} step={5} defaultValue={20} onChange={setHpfCutoff} /> {hpfCutoff >= 1000 ? `${(hpfCutoff / 1000).toFixed(1)}kHz` : `${Math.round(hpfCutoff)}Hz`}</span>
              <input
                aria-label="Sample high-pass filter cutoff"
                type="range"
                min="20"
                max="8000"
                step="5"
                value={hpfCutoff}
                onChange={(event) => setHpfCutoff(Number(event.target.value))}
              />
            </label>
            <label className="flex items-center gap-2">
              <span className="text-zinc-400 flex items-center gap-1">RES <RangeNudge label="Instrument filter resonance" value={selectedInstrument?.resonance ?? 0} min={0} max={1} step={0.01} defaultValue={0}
                onChange={(value) => { soundTargets.forEach((padId) => projectController.setPadResonance(padId, value)); soundTargets.forEach((padId) => audioEngine.setPadResonance(padId, value)); }} /> {Math.round((selectedInstrument?.resonance ?? 0) * 100)}%</span>
              <input
                aria-label="Instrument filter resonance"
                type="range"
                min="0"
                max="1"
                step="0.01"
                value={selectedInstrument?.resonance ?? 0}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  soundTargets.forEach((padId) => projectController.setPadResonance(padId, value));
                  soundTargets.forEach((padId) => audioEngine.setPadResonance(padId, value));
                }}
              />
            </label>
          </div>
        )}
        {volumeOpen && (
          <div
            className="pad-sound-drawer grid grid-cols-2 gap-x-4 gap-y-1 px-2 py-1 border-y border-zinc-800 text-[9px] text-zinc-300"
            aria-label="Pad and track level controls"
          >
            {/* Two-column grid so all four sliders stay inside the pad panel (no shared CSS changes). */}
            <label className="flex items-center gap-2 min-w-0">
              <span className="w-24 shrink-0 whitespace-nowrap">PAD {selectedPadId} · {instrumentLabel(selectedInstrumentId)}</span>
              <RangeNudge label="Selected pad volume" value={selectedInstrument?.volume ?? 1} min={0} max={1} step={0.01} defaultValue={1}
                onChange={(value) => { soundTargets.forEach((padId) => projectController.setPadVolume(padId, value)); soundTargets.forEach((padId) => audioEngine.setPadVolume(padId, value)); }} />
              <input
                aria-label="Selected pad volume"
                className="w-full min-w-0"
                type="range"
                min="0"
                max="1"
                step="0.01"
                value={selectedInstrument?.volume ?? 1}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  soundTargets.forEach((padId) => projectController.setPadVolume(padId, value));
                  soundTargets.forEach((padId) => audioEngine.setPadVolume(padId, value));
                }}
              />
            </label>
            <label className="flex items-center gap-2 min-w-0">
              <span className="w-24 shrink-0 whitespace-nowrap">TRACK {(selectedPad?.targetTrack ?? 0) + 1}</span>
              <input
                aria-label="Selected track volume"
                className="w-full min-w-0"
                type="range"
                min="0"
                max="1"
                step="0.01"
                value={trackVolume}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  projectController.setTrackVolume(selectedPad?.targetTrack ?? 0, value);
                  audioEngine.setTrackVolume(selectedPad?.targetTrack ?? 0, value);
                }}
              />
            </label>
            <label className="flex items-center gap-2 min-w-0">
              <span className="w-24 shrink-0 whitespace-nowrap">FINE {(selectedInstrument?.fineTune ?? 0) > 0 ? '+' : ''}{selectedInstrument?.fineTune ?? 0}c</span>
              <NudgeValue label="Selected instrument fine tune" value={selectedInstrument?.fineTune ?? 0} min={-FINE_TUNE_LIMIT_CENTS} max={FINE_TUNE_LIMIT_CENTS} defaultValue={0}
                onChange={(value) => soundTargets.forEach((padId) => projectController.setPadFineTune(padId, value))} />
              <input
                aria-label="Selected instrument fine tune in cents"
                className="w-full min-w-0"
                type="range"
                min={-FINE_TUNE_LIMIT_CENTS}
                max={FINE_TUNE_LIMIT_CENTS}
                step="1"
                value={selectedInstrument?.fineTune ?? 0}
                onChange={(event) => soundTargets.forEach((padId) => projectController.setPadFineTune(padId, Number(event.target.value)))}
                onDoubleClick={() => soundTargets.forEach((padId) => projectController.setPadFineTune(padId, 0))}
              />
            </label>
            <label className="flex items-center gap-2 min-w-0">
              <span className="w-24 shrink-0 whitespace-nowrap">PAN {formatPan(selectedInstrument?.pan ?? 0)}</span>
              <RangeNudge label="Selected instrument pan" value={selectedInstrument?.pan ?? 0} min={-1} max={1} step={0.02} defaultValue={0}
                onChange={(value) => { soundTargets.forEach((padId) => projectController.setPadPan(padId, value)); soundTargets.forEach((padId) => audioEngine.setPadPan(padId, value)); }} />
              <input
                aria-label="Selected instrument pan"
                className="w-full min-w-0"
                type="range"
                min="-1"
                max="1"
                step="0.02"
                value={selectedInstrument?.pan ?? 0}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  soundTargets.forEach((padId) => projectController.setPadPan(padId, value));
                  soundTargets.forEach((padId) => audioEngine.setPadPan(padId, value));
                }}
                onDoubleClick={() => {
                  soundTargets.forEach((padId) => projectController.setPadPan(padId, 0));
                  soundTargets.forEach((padId) => audioEngine.setPadPan(padId, 0));
                }}
              />
            </label>
            <label className="flex items-center gap-2 min-w-0" title="DEL send: how much of this pad goes to the shared delay (00 = none). Set the delay itself in MIXER.">
              <span className="w-24 shrink-0 whitespace-nowrap">DEL SEND</span>
              {/* T3: drag plays live; the project saves once when the edit ends. */}
              <NudgeValue label="Selected pad delay send" value={selectedInstrument?.delaySend ?? 0} min={0} max={255} digits={2} defaultValue={0}
                onChange={(value) => soundTargets.forEach((padId) => audioEngine.setPadDelaySend(padId, value))}
                onEditEnd={(value) => soundTargets.forEach((padId) => projectController.setPadDelaySend(padId, value))}
                onReset={() => soundTargets.forEach((padId) => { audioEngine.setPadDelaySend(padId, 0); projectController.setPadDelaySend(padId, 0); })} />
              <span className="text-zinc-500">{percentUnit(selectedInstrument?.delaySend ?? 0, 255)}</span>
            </label>
          </div>
        )}
        {ahdsrOpen && (
          // Simple sample envelope (Stage 6 step 4, owner 2026-12-14): ATTACK, DECAY and RELEASE only,
          // SP-404 style. DECAY off: the sample plays at full level until OFF, let-go or its end.
          // DECAY on: it fades to silence over the DECAY time (sustain 0). HOLD stays 0 and is hidden;
          // sustain is set by the DECAY switch. Saved envelopes keep sounding the same.
          <div
            className="ahdsr-drawer flex flex-col gap-2 p-2 rounded border border-zinc-800 bg-zinc-950/90 text-[10px]"
            aria-label="Pad AHDSR envelope controls"
          >
            <div className="flex items-center justify-between gap-2 text-zinc-400" aria-label="Envelope pad">
              <span>
                ENVELOPE · {multiActive && multiPadIds.length > 1 ? `MULTI ${multiPadIds.length} pads` : selectedPadId}
                {!multiActive && padLinks[selectedPadId] ? ` (shared with ${padLinks[selectedPadId]})` : ''}
              </span>
              {activeAhdsr.holdTime > 0 && (
                <span className="text-amber-300" aria-label="Saved hold">saved HOLD {Math.round(activeAhdsr.holdTime * 1000)}ms · RESET clears it</span>
              )}
            </div>
            <div className="grid grid-cols-4 gap-2">
              <label className="flex flex-col gap-1">
                <span className="flex items-center justify-between gap-1">ATTACK {Math.round(activeAhdsr.attackTime * 1000)}ms <RangeNudge label="Envelope attackTime" value={activeAhdsr.attackTime} min={0} max={2} step={0.005} defaultValue={DEFAULT_AHDSR_PARAMS.attackTime} onChange={(value) => updateAhdsr({ attackTime: value })} /></span>
                <input
                  aria-label="Envelope attack time"
                  type="range"
                  min="0"
                  max="2"
                  step="0.005"
                  value={activeAhdsr.attackTime}
                  onChange={(event) => updateAhdsr({ attackTime: Number(event.target.value) })}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="flex items-center justify-between gap-1">
                  <button
                    type="button"
                    aria-pressed={decayOn}
                    aria-label="Envelope decay on or off"
                    className={`rounded border px-1 ${decayOn ? 'border-cyan-400 text-cyan-200' : 'border-zinc-700 text-zinc-400'}`}
                    onClick={() => updateAhdsr(decayOn
                      ? { sustainLevel: 1 }
                      : { sustainLevel: 0, decayTime: Math.max(activeAhdsr.decayTime, DECAY_SWITCH_ON_SECONDS) })}
                  >
                    DECAY {decayOn ? 'ON' : 'OFF'}
                  </button>
                  {decayOn ? `${Math.round(activeAhdsr.decayTime * 1000)}ms` : 'full'}
                  {decayOn && <RangeNudge label="Envelope decayTime" value={activeAhdsr.decayTime} min={0.005} max={3} step={0.005} defaultValue={DECAY_SWITCH_ON_SECONDS} onChange={(value) => updateAhdsr({ decayTime: value })} />}
                </span>
                <input
                  aria-label="Envelope decay time"
                  type="range"
                  min="0.005"
                  max="3"
                  step="0.005"
                  disabled={!decayOn}
                  value={activeAhdsr.decayTime}
                  onChange={(event) => updateAhdsr({ decayTime: Number(event.target.value) })}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="flex items-center justify-between gap-1">RELEASE {Math.round(activeAhdsr.releaseTime * 1000)}ms <RangeNudge label="Envelope releaseTime" value={activeAhdsr.releaseTime} min={0.005} max={3} step={0.005} defaultValue={DEFAULT_AHDSR_PARAMS.releaseTime} onChange={(value) => updateAhdsr({ releaseTime: value })} /></span>
                <input
                  aria-label="Envelope release time"
                  type="range"
                  min="0.005"
                  max="3"
                  step="0.005"
                  value={activeAhdsr.releaseTime}
                  onChange={(event) => updateAhdsr({ releaseTime: Number(event.target.value) })}
                />
              </label>
              <div className="flex items-center justify-end">
                <button
                  type="button"
                  aria-label="Reset AHDSR envelope to default"
                  className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-200"
                  onClick={() => resetPadAdsr(selectedPadId, 'manual-reset')}
                >
                  RESET
                </button>
              </div>
            </div>
          </div>
        )}
        {!(effectiveSliActive || selectedPadSliEnabled) &&
          selectedPadSlot?.buffer && selectedPadSlot.sliceMarkers && selectedPadSlot.sliceMarkers.length >= 3 && (
          // Slice strip (Stage 4.5e): tap a slice to hear it. S5: hidden with SLI on (the pads take over).
          <SliceStrip
            padId={selectedPadId}
            buffer={selectedPadSlot.buffer}
            sliceMarkers={selectedPadSlot.sliceMarkers}
            onAudition={(slice) => handleTriggerPad(selectedPadId, undefined, 0, undefined, slice, false)}
          />
        )}
        {modOpen && selectedInstrument && (
          <ModSlotsDrawer
            padId={selectedPadId}
            instrument={selectedInstrument}
            instrumentName={instrumentLabel(selectedInstrumentId)}
          />
        )}
        <PadBankManager
          slots={padBank.slots}
          activeBank={padBank.activeBank}
          selectedPadId={selectedPadId}
          padPlayMode={padBank.padPlayMode}
          chromaticRootOffset={padBank.chromaticRootOffset}
          setPadPlayMode={handleSetPadPlayMode}
          setChromaticRootOffset={padBank.setChromaticRootOffset}
          triggerPad={handleTriggerPad}
          deletePads={handleDeletePads}
          copyPad={padBank.copyPad}
          storageReady={padBank.storageReady}
          updatePad={padBank.updatePad}
          onClearPad={handleClearPad}
          onCropPad={handleCropPad}
          sliActive={effectiveSliActive || selectedPadSliEnabled}
          sidechainSourcePad={sidechainSourcePad}
          setSliActive={handleSetSliActive}
          sliceNotes={selectedPadSliceNotes}
          setSliceNotes={(on) => {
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
          }}
          padLinks={padLinks}
          multiActive={multiActive}
          multiPadIds={multiPadIds}
          setMultiActive={(on) => { setMultiActive(on); setMultiPadIds(on ? [selectedPadId] : []); }}
          onToggleMulti={(padId) => setMultiPadIds((ids) => (ids.includes(padId) ? ids.filter((id) => id !== padId) : [...ids, padId]))}
          slicePage={slicePage}
          setSlicePage={(page) => setSlicePage(Math.max(0, Math.min(SLICE_PAGES - 1, page)))}
        />
      </div>
      {!compact && (
        <SamplerWorkbench
          pad={activePadSlot}
          onUpdatePad={padBank.updatePad}
          onPreviewRange={padBank.previewRange}
          onLoadSample={handleLoadSample}
          getPadSettings={padBank.getPadSettings}
          recordingStatus={recorder.status}
          onRecord={recorder.toggle}
          storageReady={padBank.storageReady}
          activeBank={padBank.activeBank}
          onChop={chopToBank}
          onGenerateSliceMarkers={padBank.generateSliceMarkers}
          renderWaveform={renderWaveform}
          onResetPadAdsr={resetPadAdsr}
        />
      )}
    </div>
  );
};

export default SamplerWorkspace;