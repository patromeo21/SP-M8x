import { EVEN_SLICE_COUNTS } from './sliceEdit';
import React, { useCallback, useEffect, useState } from 'react';
import { AudioSampleDropzone } from '../components/AudioSampleDropzone';
import type { RecordingStatus } from '../audio/inputRecorder';
import { projectController, type BankId } from '../project/projectController';
import { feelBpm } from '../tracker/halfTime';
import { audioEngine } from '../audio/audioEngine';
import { trackerEngine } from '../tracker/trackerEngine';
import type { PadBankApi, PadSlot } from './usePadBank';
import type { AudioWaveformCanvasProps } from './AudioWaveformCanvas';
import { WaveformEditor } from './WaveformEditor';
import { assignBounceToPad, encodeBounceWav } from './bounceAudio';
import { SKIP_BACK_BARS, skipBackRecorder } from './skipBack';
import { ResamplePanel } from './ResamplePanel';
import { nextPlyMode, toggleLoopStart } from './padPlay';

/**
 * Stage 6 step 10 (owner 2026-12-20): RESAMPLE replaces BOUNCE and SKIP. SKIP (skip-back GRAB) is
 * hidden, not removed: set this to true to bring the button back (its recorder only runs when shown).
 */
const SKIP_BACK_VISIBLE = false;

export interface SamplerWorkbenchProps {
  pad: PadSlot;
  onUpdatePad: PadBankApi['updatePad'];
  onPreviewRange: PadBankApi['previewRange'];
  onLoadSample: PadBankApi['loadSample'];
  getPadSettings: PadBankApi['getPadSettings'];
  recordingStatus: RecordingStatus;
  onRecord: (padId: string) => void;
  storageReady: boolean;
  activeBank: BankId;
  onChop: PadBankApi['chopToBank'];
  onGenerateSliceMarkers: PadBankApi['generateSliceMarkers'];
  /** RESAMPLE SEND SLICES TO BANK: the pad bank's own chop, empty pads only. */
  onChopToEmptyPads: PadBankApi['chopToBank'];
  renderWaveform: (props: Omit<AudioWaveformCanvasProps, 'audioBuffer'>) => React.ReactNode;
  onResetPadAdsr?: (padId: string) => void;
  /** The SOUND bay sits under the waveform (4j): its SMP tab has trigger, PLY and LOP, so the toolbar leaves them out. */
  soundBelow?: boolean;
}

export const SamplerWorkbench: React.FC<SamplerWorkbenchProps> = ({
  pad,
  onUpdatePad,
  onPreviewRange,
  onLoadSample,
  getPadSettings,
  recordingStatus,
  onRecord,
  storageReady,
  activeBank,
  onChop,
  onGenerateSliceMarkers,
  onChopToEmptyPads,
  renderWaveform,
  onResetPadAdsr,
  soundBelow = false,
}) => {
  const [count, setCount] = useState<number | null>(null);
  const [chopping, setChopping] = useState(false);
  const [chopMessage, setChopMessage] = useState('');
  const [chopError, setChopError] = useState(false);
  const [resampleOpen, setResampleOpen] = useState(false);
  const [snapViewAction, setSnapViewAction] = useState<(() => void) | null>(null);
  const [fitViewAction, setFitViewAction] = useState<(() => void) | null>(null);

  const handleLoadSample = useCallback<PadBankApi['loadSample']>(
    (padId, buffer, name, audio, options) => {
      const result = onLoadSample(padId, buffer, name, audio, options);
      onResetPadAdsr?.(padId);
      return result;
    },
    [onLoadSample, onResetPadAdsr],
  );

  // Skip-back (Stage 4.5d): keep the recorder running once audio is on, fresh on tempo changes.
  const [skipMessage, setSkipMessage] = useState('');
  const [skipBusy, setSkipBusy] = useState(false);
  useEffect(() => {
    if (!SKIP_BACK_VISIBLE) return undefined;
    const tick = () => {
      const context = audioEngine.getContext();
      if (context && context.state === 'running') {
        void skipBackRecorder.ensure(context, feelBpm(projectController.getState().settings)).catch(() => {});
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, []);
  const skipBack = async () => {
    const context = audioEngine.getContext();
    if (!context || context.state !== 'running') {
      setSkipMessage('Start audio first.');
      return;
    }
    setSkipBusy(true);
    try {
      const bpm = feelBpm(projectController.getState().settings);
      const nextBar = trackerEngine.isPlaying() ? trackerEngine.nextBar(context.currentTime).time : null;
      const buffer = await skipBackRecorder.grab(context, bpm, nextBar);
      assignBounceToPad(pad.id, buffer, encodeBounceWav(buffer), handleLoadSample, getPadSettings, `SKIP ${pad.id}`);
      setSkipMessage(`Last ${SKIP_BACK_BARS} bars sent to ${pad.id}.`);
    } catch (error) {
      setSkipMessage(error instanceof Error ? error.message : 'Skip-back failed.');
    } finally {
      setSkipBusy(false);
    }
  };

  const registerSnapViewAction = useCallback((action: (() => void) | null) => {
    setSnapViewAction(() => action);
  }, []);
  const registerFitViewAction = useCallback((action: (() => void) | null) => {
    setFitViewAction(() => action);
  }, []);

  return (
    <div className="sampler-workbench bg-[var(--bg-canvas)] flex flex-col shrink-0 font-mono select-none">
      <WaveformEditor
        pad={pad}
        onUpdatePad={onUpdatePad}
        onPreviewRange={onPreviewRange}
        sliceCount={count ?? 0}
        onSnapActionChange={registerSnapViewAction}
        onFitActionChange={registerFitViewAction}
        renderWaveform={renderWaveform}
        onSliceEdit={() => setCount(null)}
      />
      <div className="sampler-toolbar">
        {!soundBelow && <>
        <button
          type="button"
          disabled={!pad.buffer}
          // ONE-SHOT -> GATE -> LEGATO (Stage 4.7b) -> ONE-SHOT.
          onClick={() => onUpdatePad(pad.id, {
            triggerMode: pad.triggerMode === 'one-shot' ? 'gate' : pad.triggerMode === 'gate' ? 'legato' : 'one-shot',
          })}
          aria-label={`Trigger mode ${pad.triggerMode}`}
          className={`sampler-mode chop-action text-[9px] font-bold disabled:opacity-40 ${
            pad.triggerMode === 'gate' ? 'text-purple-300' : pad.triggerMode === 'legato' ? 'text-sky-300' : 'text-zinc-400'
          }`}
        >
          {pad.triggerMode.toUpperCase()}
        </button>
        <button
          type="button"
          disabled={!pad.buffer}
          onClick={() => onUpdatePad(pad.id, { plyMode: nextPlyMode(pad.plyMode) })}
          aria-label={`Sample playback mode ${pad.plyMode}`}
          className={`sampler-mode chop-action text-[9px] font-bold disabled:opacity-40 ${
            pad.plyMode.endsWith('-loop') ? 'text-cyan-300' : 'text-zinc-400'
          }`}
        >
          PLY {pad.plyMode.toUpperCase()}
        </button>
        <button
          type="button"
          disabled={!pad.buffer}
          onClick={() => onUpdatePad(pad.id, toggleLoopStart(pad))}
          aria-label={pad.loopStartFrame === undefined ? 'Set loop start marker' : 'Clear loop start marker'}
          className="sampler-mode chop-action text-[9px] font-bold text-violet-300 disabled:opacity-40"
        >
          {pad.loopStartFrame === undefined ? 'LOP +' : 'LOP CLR'}
        </button>
        </>}
        <AudioSampleDropzone
          padId={pad.id}
          onSampleLoaded={(padId, buffer, name, audio) => handleLoadSample(padId, buffer, name, audio, { normalize: true })}
          disabled={!storageReady}
        />
        <button
          type="button"
          disabled={!storageReady || recordingStatus.phase === 'processing'}
          onClick={() => onRecord(pad.id)}
          className="sampler-record chop-action px-1 text-[9px] font-bold text-rose-300 disabled:opacity-40"
        >
          {recordingStatus.phase === 'recording'
            ? 'STOP'
            : recordingStatus.phase === 'requesting'
              ? 'CANCEL'
              : recordingStatus.phase === 'processing'
                ? 'WAIT'
                : 'REC'}
        </button>
        <button
          type="button"
          disabled={!storageReady}
          onClick={() => setResampleOpen(true)}
          className="chop-action px-1 text-[9px] font-bold text-rose-300 disabled:opacity-40"
        >
          RESAMPLE
        </button>
        <button
          type="button"
          hidden={!SKIP_BACK_VISIBLE}
          disabled={!storageReady || skipBusy}
          aria-label={`Skip back: send the last ${SKIP_BACK_BARS} bars to ${pad.id}`}
          onClick={() => void skipBack()}
          className="chop-action px-1 text-[9px] font-bold text-amber-300 disabled:opacity-40"
        >
          {skipBusy ? 'SKIP…' : `SKIP ${SKIP_BACK_BARS} BARS`}
        </button>
        {SKIP_BACK_VISIBLE && skipMessage && <span role="status" className="text-[9px] text-zinc-400">{skipMessage}</span>}
        {resampleOpen && (
          <ResamplePanel selectedPadId={pad.id} getPadSettings={getPadSettings} onLoadSample={handleLoadSample} onChopToEmptyPads={onChopToEmptyPads}
            storageReady={storageReady} onClose={() => setResampleOpen(false)} />
        )}
        <div className="sampler-slicer-controls">
          <select
            id={`slice-count-${pad.id}`}
            aria-label="Number of slices"
            value={count ?? ''}
            disabled={!storageReady || !pad.sampleKey || chopping}
            onChange={(event) => {
              const nextCount = event.target.value ? Number(event.target.value) : null;
              setCount(nextCount);
              setChopMessage('');
              if (nextCount === null) return;
              setChopping(true);
              void onGenerateSliceMarkers(pad.id, nextCount)
                .then(() => {
                  setChopError(false);
                  setChopMessage(`SAVED ${nextCount} SLI MARKERS`);
                })
                .catch((error: unknown) => {
                  setChopError(true);
                  setChopMessage(error instanceof Error ? error.message : 'Could not save markers.');
                })
                .finally(() => setChopping(false));
            }}
            className="sampler-count bg-zinc-900 border border-zinc-700 rounded text-[9px] text-zinc-200"
          >
            <option value="">EVEN</option>
            {EVEN_SLICE_COUNTS.map((number) => (
              <option key={number} value={number}>
                {number}
              </option>
            ))}
          </select>
          {fitViewAction && (
            <button type="button" className="sampler-snap-view" aria-label="Fit: show the whole sample" onClick={fitViewAction}>FIT</button>
          )}
          {snapViewAction && (
            <button
              type="button"
              className="sampler-snap-view"
              aria-label="Snap trim to view"
              title="Snap trim to view"
              onClick={snapViewAction}
            >
              SNAP
            </button>
          )}
          {count !== null && (
            <button
              type="button"
              disabled={!storageReady || !pad.sampleKey || chopping}
              onClick={() => {
                setChopping(true);
                setChopMessage('');
                void onChop(pad.id, activeBank, count)
                  .then(() => {
                    setChopError(false);
                    setCount(null);
                    setChopMessage('');
                  })
                  .catch((error: unknown) => {
                    setChopError(true);
                    setChopMessage(error instanceof Error ? error.message : 'Could not assign slices.');
                  })
                  .finally(() => setChopping(false));
              }}
              className="sampler-chop rounded border border-cyan-800 bg-cyan-950/30 font-bold text-[9px] text-cyan-300 disabled:opacity-40"
            >
              {chopping ? 'SAVING…' : `TO EMPTY ${activeBank}`}
            </button>
          )}
        </div>
      </div>
      {chopMessage && (
        <div
          role={chopError ? 'alert' : 'status'}
          className={`sampler-chop-status mb-2 text-[9px] break-words ${
            chopError ? 'text-rose-300' : 'text-cyan-300'
          }`}
        >
          {chopMessage}
        </div>
      )}
      {recordingStatus.phase !== 'idle' || recordingStatus.message ? (
        <div
          role={recordingStatus.phase === 'error' ? 'alert' : 'status'}
          className="sampler-record-status text-[9px] text-rose-300"
        >
          {recordingStatus.phase === 'recording'
            ? `REC ${recordingStatus.padId} · MAX 60S`
            : recordingStatus.phase === 'requesting'
              ? `REQUESTING INPUT FOR ${recordingStatus.padId}`
              : recordingStatus.phase === 'processing'
                ? `PROCESSING ${recordingStatus.padId}`
                : recordingStatus.message}
        </div>
      ) : null}
    </div>
  );
};

export default SamplerWorkbench;