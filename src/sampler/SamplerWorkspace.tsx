/**
 * SP-M8x Hybrid Music Production Suite
 * SamplerWorkspace.tsx — Sampler view with workbench above the pad bank
 */

import React, { useCallback, useEffect, useState } from 'react';
import { BANKS, type PadBankApi, type PadSlot } from './usePadBank';
import { chopToBankReplacingSingleSource } from './chopToBank';
import { encodePcm16Wav } from './encodeWav';
import { PadBankManager } from './PadBankManager';
import { useSliPads } from './useSliPads';
import { SOUND_PAGES, SOUND_PAGE_NAMES, SoundPages, type SoundPage } from './SoundPages';
import { SliceStrip } from './SliceStrip';
import SamplerWorkbench from './SamplerWorkbench';
import { useInputRecorder } from './useInputRecorder';
import { projectController } from '../project/projectController';
import { instrumentLabel } from '../project/instruments';
import { FxStrip } from '../fx/FxStrip';
import { AudioWaveformCanvas, type AudioWaveformCanvasProps } from './AudioWaveformCanvas';

export interface SamplerWorkspaceProps {
  padBank: PadBankApi;
  recorder: ReturnType<typeof useInputRecorder>;
  triggerPad?: PadBankApi['triggerPad'];
  compact?: boolean;
  pad?: PadSlot;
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
  const selectedPadSlot = padBank.slots[selectedPadId];

  // MULTI (Stage 4.6b): sound edits go to every selected pad at once, as the same value.
  const [multiActive, setMultiActive] = useState(false);
  const [multiPadIds, setMultiPadIds] = useState<string[]>([]);
  const soundTargets = multiActive && multiPadIds.length > 0 ? multiPadIds : [selectedPadId];
  // LINK (Stage 4.6a): which pad's sound each linked pad plays.
  const padLinks: Record<string, string | null> = {};
  for (const padId of Object.keys(project.sampler.padInstruments)) padLinks[padId] = projectController.getPadLinkOwner(padId);
  const activePadSlot = pad ?? padBank.selectedPad;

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

  // T5: which pad is the sidechain source (for its SC tag).
  const sidechain = projectController.getSidechain();
  const sidechainSourcePad = sidechain.sourceKind === 'pad' ? sidechain.sourcePad : null;
  const {
    slicePage, setSlicePage, effectiveSliActive, selectedPadSliEnabled, selectedPadSliceNotes,
    handleSetSliActive, handleSetPadPlayMode, handleTriggerPad, setSliceNotes,
  } = useSliPads(padBank, triggerPad);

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
              value={projectController.assignedPadTrack(selectedPadId) ?? 'auto'}
              onChange={(event) => (event.target.value === 'auto'
                ? projectController.setPadTrackAuto(selectedPadId)
                : projectController.setPadTargetTrack(selectedPadId, Number(event.target.value)))}
            >
              <option value="auto">AUTO</option>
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
            <SoundPages page={soundPage} padId={selectedPadId} targets={soundTargets} />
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
          setSliceNotes={setSliceNotes}
          padLinks={padLinks}
          multiActive={multiActive}
          multiPadIds={multiPadIds}
          setMultiActive={(on) => { setMultiActive(on); setMultiPadIds(on ? [selectedPadId] : []); }}
          onToggleMulti={(padId) => setMultiPadIds((ids) => (ids.includes(padId) ? ids.filter((id) => id !== padId) : [...ids, padId]))}
          slicePage={slicePage}
          setSlicePage={setSlicePage}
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