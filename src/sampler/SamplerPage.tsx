/**
 * SAMPLER in the MENU frame (step 4j, owner 2026-12-25): the waveform and its toolbar, the SOUND bay under
 * it, and the pads beside it. The bay and the pads are the panel's own, so nothing on the page exists twice.
 * Its full Dracula look comes with CSS step 5.
 */
import { useCallback, type ReactNode } from 'react';
import { projectController } from '../project/projectController';
import { AudioWaveformCanvas, type AudioWaveformCanvasProps } from './AudioWaveformCanvas';
import { chopToBankReplacingSingleSource } from './chopToBank';
import SamplerWorkbench from './SamplerWorkbench';
import { SliceStrip } from './SliceStrip';
import { BANKS, type PadBankApi } from './usePadBank';
import type { useInputRecorder } from './useInputRecorder';

/** What the panel lends to the page. */
export interface SamplerParts {
  sound: ReactNode;
  pads: ReactNode;
  /** SLI on: the pads play the slices, so the slice strip steps aside. */
  sliOn: boolean;
  onSlice: (slice: number) => (() => void) | undefined;
}

export function SamplerPage({ padBank, recorder, parts }: {
  padBank: PadBankApi;
  recorder: ReturnType<typeof useInputRecorder>;
  parts: SamplerParts;
}) {
  const pad = padBank.selectedPad;
  const renderWaveform = useCallback(
    (props: Omit<AudioWaveformCanvasProps, 'audioBuffer'>) => <AudioWaveformCanvas audioBuffer={pad.buffer} padId={pad.id} {...props} />,
    [pad.buffer, pad.id],
  );
  const chop = useCallback(
    (padId: string, bank: (typeof BANKS)[number], count: number) => chopToBankReplacingSingleSource(padBank, padId, bank, count),
    [padBank],
  );
  const freshEnvelope = useCallback((padId: string) => projectController.resetPadAdsr(padId, 'sample-loaded'), []);
  return (
    <div className="sampler-page">
      <div className="sampler-page-wave">
        <SamplerWorkbench soundBelow pad={pad} onUpdatePad={padBank.updatePad} onPreviewRange={padBank.previewRange}
          onLoadSample={padBank.loadSample} getPadSettings={padBank.getPadSettings} recordingStatus={recorder.status} onRecord={recorder.toggle}
          storageReady={padBank.storageReady} activeBank={padBank.activeBank} onChop={chop} onGenerateSliceMarkers={padBank.generateSliceMarkers}
          onChopToEmptyPads={padBank.chopToBank} renderWaveform={renderWaveform} onResetPadAdsr={freshEnvelope} />
        {!parts.sliOn && pad.buffer && pad.sliceMarkers.length >= 3 && (
          <SliceStrip padId={pad.id} buffer={pad.buffer} sliceMarkers={pad.sliceMarkers} onAudition={parts.onSlice} />
        )}
      </div>
      <div className="sampler-page-sound">{parts.sound}</div>
      <div className="sampler-page-pads">{parts.pads}</div>
    </div>
  );
}
