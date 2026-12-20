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
import { Knob } from '../components/Knob';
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

/** Sound pages on the display strip (hardware UI 2026-12-16). */
type SoundPage = 'VOL' | 'ENV' | 'FLT' | 'MOD';
const SOUND_PAGES: readonly SoundPage[] = ['VOL', 'ENV', 'FLT', 'MOD'];
const SOUND_PAGE_NAMES: Readonly<Record<SoundPage, string>> = { VOL: 'VOLUME', ENV: 'ENVELOPE', FLT: 'FILTER', MOD: 'MODULATION' };

const msText = (seconds: number): string => `${Math.round(seconds * 1000)}ms`;
const hzText = (hz: number): string => (hz >= 1000 ? `${(hz / 1000).toFixed(1)}kHz` : `${Math.round(hz)}Hz`);
const numberText = (text: string): number | null => {
  const value = Number.parseFloat(text.replace(',', '.'));
  return Number.isFinite(value) ? value : null;
};
const percentText = (text: string): number | null => {
  const value = numberText(text);
  return value === null ? null : value / 100;
};
const msFromText = (text: string): number | null => {
  const value = numberText(text);
  return value === null ? null : value / 1000;
};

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
  // One sound page open at a time on the display strip; the full sampler opens on FILTER (as before).
  const [soundPage, setSoundPage] = useState<SoundPage | null>(compact ? null : 'FLT');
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
          {/* Sound pages (hardware UI 2026-12-16): one page at a time on the display strip, EP-133 style. */}
          <div className="sound-page-keys flex gap-1" role="group" aria-label="Sound pages">
            {SOUND_PAGES.map((key) => (
              <button key={key} type="button" aria-pressed={soundPage === key}
                aria-label={`${SOUND_PAGE_NAMES[key]} page`}
                onClick={() => setSoundPage((current) => (current === key ? null : key))}
                className={`sound-page-key compact-block-button ${soundPage === key ? 'is-lit' : ''}`}>
                {key}
              </button>
            ))}
          </div>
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
        {soundPage !== null && (
          // The display strip (hardware UI 2026-12-16): the open page's knobs, MPC Q-Link / EP-133 style.
          <section className="sound-display" aria-label={`${SOUND_PAGE_NAMES[soundPage]} page`}>
            <div className="sound-display-head">
              <span>{SOUND_PAGE_NAMES[soundPage]}</span>
              <span>
                {multiActive && multiPadIds.length > 1 ? `MULTI ${multiPadIds.length} pads` : `${selectedPadId} · ${instrumentLabel(selectedInstrumentId)}`}
                {!multiActive && padLinks[selectedPadId] ? ` (shared with ${padLinks[selectedPadId]})` : ''}
              </span>
            </div>
            {soundPage === 'VOL' && (
              <div className="sound-knobs">
                <Knob label="PAD" ariaLabel="Selected pad volume" value={selectedInstrument?.volume ?? 1} min={0} max={1} step={0.01} neutral={1}
                  format={(v) => `${Math.round(v * 100)}%`} toText={(v) => String(Math.round(v * 100))} fromText={percentText}
                  onChange={(value) => { soundTargets.forEach((padId) => audioEngine.setPadVolume(padId, value)); }}
                  onEnd={(value) => { soundTargets.forEach((padId) => { projectController.setPadVolume(padId, value); audioEngine.setPadVolume(padId, value); }); }} />
                <Knob label={`TRK ${(selectedPad?.targetTrack ?? 0) + 1}`} ariaLabel="Selected track volume" value={trackVolume} min={0} max={1} step={0.01} neutral={1}
                  format={(v) => `${Math.round(v * 100)}%`} toText={(v) => String(Math.round(v * 100))} fromText={percentText}
                  onChange={(value) => audioEngine.setTrackVolume(selectedPad?.targetTrack ?? 0, value)}
                  onEnd={(value) => { projectController.setTrackVolume(selectedPad?.targetTrack ?? 0, value); audioEngine.setTrackVolume(selectedPad?.targetTrack ?? 0, value); }} />
                <Knob label="FINE" ariaLabel="Selected instrument fine tune in cents" value={selectedInstrument?.fineTune ?? 0}
                  min={-FINE_TUNE_LIMIT_CENTS} max={FINE_TUNE_LIMIT_CENTS} step={1} neutral={0}
                  format={(v) => `${v > 0 ? '+' : ''}${v}c`} toText={(v) => String(v)} fromText={numberText}
                  onChange={(value) => soundTargets.forEach((padId) => projectController.setPadFineTune(padId, value))} />
                <Knob label="PAN" ariaLabel="Selected instrument pan" value={selectedInstrument?.pan ?? 0} min={-1} max={1} step={0.02} neutral={0}
                  format={formatPan}
                  onChange={(value) => soundTargets.forEach((padId) => audioEngine.setPadPan(padId, value))}
                  onEnd={(value) => soundTargets.forEach((padId) => { projectController.setPadPan(padId, value); audioEngine.setPadPan(padId, value); })} />
                {/* T3: DEL send plays live while turning; the project saves once when the turn ends. */}
                <Knob label="DEL SEND" ariaLabel="Selected pad delay send" value={selectedInstrument?.delaySend ?? 0} min={0} max={255} step={1} neutral={0}
                  format={(v) => percentUnit(v, 255)}
                  onChange={(value) => soundTargets.forEach((padId) => audioEngine.setPadDelaySend(padId, value))}
                  onEnd={(value) => soundTargets.forEach((padId) => { audioEngine.setPadDelaySend(padId, value); projectController.setPadDelaySend(padId, value); })} />
              </div>
            )}
            {soundPage === 'ENV' && (
              // Simple sample envelope (Stage 6 step 4, owner 2026-12-14): ATTACK, DECAY and RELEASE only,
              // SP-404 style. DECAY off: the sample plays at full level until OFF, let-go or its end.
              // DECAY on: it fades to silence over the DECAY time (sustain 0). HOLD stays 0 and is hidden.
              <div className="sound-knobs" aria-label="Pad AHDSR envelope controls">
                <Knob label="ATTACK" ariaLabel="Envelope attack time" value={activeAhdsr.attackTime} min={0} max={2} step={0.005}
                  neutral={DEFAULT_AHDSR_PARAMS.attackTime} format={msText} toText={(v) => String(Math.round(v * 1000))} fromText={msFromText}
                  onChange={(value) => updateAhdsr({ attackTime: value })} />
                <div className="flex flex-col items-center gap-1">
                  <button type="button" aria-pressed={decayOn} aria-label="Envelope decay on or off"
                    className={`sound-page-key compact-block-button ${decayOn ? 'is-lit' : ''}`}
                    onClick={() => updateAhdsr(decayOn
                      ? { sustainLevel: 1 }
                      : { sustainLevel: 0, decayTime: Math.max(activeAhdsr.decayTime, DECAY_SWITCH_ON_SECONDS) })}>
                    DECAY {decayOn ? 'ON' : 'OFF'}
                  </button>
                  <Knob label={decayOn ? 'DECAY' : 'FULL'} ariaLabel="Envelope decay time" value={activeAhdsr.decayTime} min={0.005} max={3} step={0.005}
                    neutral={DECAY_SWITCH_ON_SECONDS} disabled={!decayOn} format={msText} toText={(v) => String(Math.round(v * 1000))} fromText={msFromText}
                    onChange={(value) => updateAhdsr({ decayTime: value })} />
                </div>
                <Knob label="RELEASE" ariaLabel="Envelope release time" value={activeAhdsr.releaseTime} min={0.005} max={3} step={0.005}
                  neutral={DEFAULT_AHDSR_PARAMS.releaseTime} format={msText} toText={(v) => String(Math.round(v * 1000))} fromText={msFromText}
                  onChange={(value) => updateAhdsr({ releaseTime: value })} />
                <div className="flex flex-col items-center justify-center gap-1">
                  {activeAhdsr.holdTime > 0 && (
                    <span className="text-amber-300 text-[9px]" aria-label="Saved hold">saved HOLD {Math.round(activeAhdsr.holdTime * 1000)}ms</span>
                  )}
                  <button type="button" aria-label="Reset AHDSR envelope to default" className="sound-page-key compact-block-button"
                    onClick={() => resetPadAdsr(selectedPadId, 'manual-reset')}>RESET</button>
                </div>
              </div>
            )}
            {soundPage === 'FLT' && (
              <div className="sound-knobs" aria-label={`Filter ${instrumentLabel(selectedInstrumentId)}`}>
                <Knob label="LPF" ariaLabel="Sample low-pass filter cutoff" value={lpfCutoff} min={LOWPASS_RANGE_HZ.min} max={LOWPASS_RANGE_HZ.max} step={10}
                  scale="log" neutral={LOWPASS_RANGE_HZ.max} format={hzText} toText={(v) => String(Math.round(v))} fromText={numberText}
                  onChange={setLpfCutoff} />
                <Knob label="HPF" ariaLabel="Sample high-pass filter cutoff" value={hpfCutoff} min={HIGHPASS_RANGE_HZ.min} max={HIGHPASS_RANGE_HZ.max} step={5}
                  scale="log" neutral={HIGHPASS_RANGE_HZ.min} format={hzText} toText={(v) => String(Math.round(v))} fromText={numberText}
                  onChange={setHpfCutoff} />
                <Knob label="RES" ariaLabel="Instrument filter resonance" value={selectedInstrument?.resonance ?? 0} min={0} max={1} step={0.01} neutral={0}
                  format={(v) => `${Math.round(v * 100)}%`} toText={(v) => String(Math.round(v * 100))} fromText={percentText}
                  onChange={(value) => soundTargets.forEach((padId) => audioEngine.setPadResonance(padId, value))}
                  onEnd={(value) => soundTargets.forEach((padId) => { projectController.setPadResonance(padId, value); audioEngine.setPadResonance(padId, value); })} />
              </div>
            )}
            {soundPage === 'MOD' && selectedInstrument && (
              <ModSlotsDrawer
                padId={selectedPadId}
                instrument={selectedInstrument}
                instrumentName={instrumentLabel(selectedInstrumentId)}
              />
            )}
          </section>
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
          onChopToEmptyPads={padBank.chopToBank}
          renderWaveform={renderWaveform}
          onResetPadAdsr={resetPadAdsr}
        />
      )}
    </div>
  );
};

export default SamplerWorkspace;