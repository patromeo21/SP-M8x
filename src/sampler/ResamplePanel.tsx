/**
 * RESAMPLE screen (Stage 6 step 10, owner 2026-12-07 / 2026-12-20): RECORD the next 1, 2, 4 or 8
 * bars of MST, bus A or bus B (the transport stops when it ends), then preview the capture on a loop
 * and SAVE it to a pad or DISCARD it. Nothing is written until SAVE. Live MUTE / SOLO set before RECORD (tracks on the MIXER, pads
 * on the pad bar) decide what is in it. SLICES cuts the take on the beat grid as it saves (SLI plays
 * the slices); SEND TO BANK also puts each slice on its own empty pad (the CHOP to bank, empty pads only; past 16
 * slices it carries on into the next banks, up to 64). Plain controls for now; the kept mock-up ("SP-M8x step 10
 * RESAMPLE") is the look for the CSS stage. GRAB (skip-back) is hidden, owner 2026-12-20.
 */
import { useEffect, useRef, useState } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { usePerformanceMutes } from '../components/MuteSolo';
import { heardTime } from '../tracker/timingGrid';
import { trackerEngine } from '../tracker/trackerEngine';
import type { BankId } from '../project/projectController';
import { assignBounceToPad, encodeBounceWav, type BounceBars } from './bounceAudio';
import { emptyPadsFor, RESAMPLE_SOURCES, replacedName, sliceBanks, resolveTarget, tracksInCapture, type ResampleSource, type ResampleTarget } from './resampleTargets';
import { useBounceToPad, type ResampleCapture } from './useBounceToPad';
import { BANKS } from './usePadBank';
import type { PadBankApi } from './usePadBank';

const RECORD_BARS: readonly BounceBars[] = [1, 2, 4, 8];
/** SLICES cuts a take into equal parts, so a choice is offered only where every cut lands on the grid. */
const SLICE_GRID = [['OFF', 'off'], ['PER BAR', 'bar'], ['PER BEAT', 'beat'], ['PER 8TH', '8th'], ['PER 16TH', '16th']] as const;
type SliceGrid = (typeof SLICE_GRID)[number][1];
/** SEND SLICES TO BANK: past 16 slices the chop carries on into the next banks, up to every pad (64). */
const MAX_BANK_SLICES = 64;
/** How many equal cuts fall on `marks` in `steps` steps; 0 when they are not evenly spaced. */
function evenCuts(marks: readonly number[], steps: number): number {
  return marks.every((mark, index) => Math.abs(mark * marks.length - index * steps) < 1e-6) ? marks.length : 0;
}

function slicesOf(capture: ResampleCapture, grid: SliceGrid): number {
  if (grid === 'off') return 0;
  if (grid === 'bar') return evenCuts(capture.barsAt, capture.steps);
  if (grid === 'beat') return evenCuts(capture.beatsAt, capture.steps);
  const cuts = grid === '8th' ? capture.steps / 2 : capture.steps;
  return Number.isInteger(cuts) ? cuts : 0;
}
const sourceLabel = (source: ResampleSource) => (source === 'MST' ? 'MST' : `BUS ${source}`);
const sameTarget = (a: ResampleTarget, b: ResampleTarget) =>
  a.kind === b.kind && (a.kind !== 'bank' || (b.kind === 'bank' && a.bank === b.bank));

function CaptureWave({ capture, slices, playStart }: { capture: ResampleCapture; slices: number; playStart: number | null }) {
  const { buffer, steps, barsAt, beatsAt } = capture;
  const canvas = useRef<HTMLCanvasElement>(null);
  const head = useRef<HTMLDivElement>(null);
  // Playhead: where the preview is as heard (output delay taken off), drawn every frame while it loops.
  useEffect(() => {
    const line = head.current;
    if (!line) return undefined;
    if (playStart === null) { line.style.display = 'none'; return undefined; }
    let frame = 0;
    const move = () => {
      const context = audioEngine.getContext();
      const at = context ? heardTime(context) - playStart : -1;
      if (at >= 0 && buffer.duration > 0) {
        line.style.display = 'block';
        line.style.left = `${((at % buffer.duration) / buffer.duration) * 100}%`;
      } else line.style.display = 'none';
      frame = requestAnimationFrame(move);
    };
    frame = requestAnimationFrame(move);
    return () => cancelAnimationFrame(frame);
  }, [buffer, playStart]);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const draw = () => {
      const ratio = window.devicePixelRatio || 1;
      const width = Math.max(1, Math.round(element.clientWidth * ratio));
      const height = Math.max(1, Math.round(element.clientHeight * ratio));
      element.width = width;
      element.height = height;
      const g = element.getContext('2d');
      if (!g) return;
      g.clearRect(0, 0, width, height);
      g.fillStyle = 'rgba(110,255,232,0.18)';
      for (const beat of beatsAt) if (beat > 0) g.fillRect(Math.round((beat / steps) * width), 0, barsAt.includes(beat) ? 2 : 1, height);
      g.fillStyle = 'rgba(255,95,162,0.7)';
      for (let cut = 1; cut < slices; cut++) g.fillRect(Math.round((cut / slices) * width), 0, 1, height * 0.18);
      const left = buffer.getChannelData(0);
      const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
      const per = buffer.length / width;
      g.fillStyle = 'rgb(110,255,232)';
      for (let x = 0; x < width; x++) {
        let peak = 0;
        const end = Math.min(buffer.length, Math.floor((x + 1) * per));
        for (let i = Math.floor(x * per); i < end; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
        const h = Math.min(1, peak) * height * 0.46;
        g.fillRect(x, height / 2 - h, 1, Math.max(1, h * 2));
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(element);
    return () => observer.disconnect();
  }, [buffer, steps, barsAt, beatsAt, slices]);
  return (
    <div className="relative">
      <canvas ref={canvas} className="w-full h-40 rounded border border-zinc-700 bg-black block" aria-label="Captured audio" />
      <div ref={head} className="absolute top-0 bottom-0 w-0.5 bg-amber-400 pointer-events-none" style={{ display: 'none' }} aria-hidden="true" />
    </div>
  );
}

export function ResamplePanel({ selectedPadId, getPadSettings, onLoadSample, onChopToEmptyPads, storageReady, onClose }: {
  selectedPadId: string;
  getPadSettings: PadBankApi['getPadSettings'];
  onLoadSample: PadBankApi['loadSample'];
  onChopToEmptyPads: PadBankApi['chopToBank'];
  storageReady: boolean;
  onClose: () => void;
}) {
  const [source, setSource] = useState<ResampleSource>('MST');
  const [capture, setCapture] = useState<ResampleCapture | null>(null);
  const [target, setTarget] = useState<ResampleTarget>({ kind: 'free' });
  const [previewStart, setPreviewStart] = useState<number | null>(null);
  const previewing = previewStart !== null;
  const [sliceGrid, setSliceGrid] = useState<SliceGrid>('off');
  const [sendBank, setSendBank] = useState<BankId | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const stopPreview = useRef<(() => void) | null>(null);
  const mutes = usePerformanceMutes();
  // Owner 2026-12-20: the transport stops when the recording ends, so the take is heard alone in
  // review (no beat playing over the preview). PLAY again to record another take.
  const record = useBounceToPad((captured) => {
    if (trackerEngine.isPlaying()) trackerEngine.stop();
    setCapture(captured);
    setMessage('');
  });

  const endPreview = () => {
    stopPreview.current?.();
    stopPreview.current = null;
    setPreviewStart(null);
  };
  useEffect(() => () => { stopPreview.current?.(); stopPreview.current = null; }, []);
  // A recording that is still running when the screen closes is cancelled.
  const close = () => {
    endPreview();
    if (record.status.busy) record.cancel();
    onClose();
  };

  const padId = resolveTarget(target, selectedPadId, getPadSettings);
  const replaces = replacedName(padId, getPadSettings);
  const inCapture = tracksInCapture(source, mutes);
  const padsOut = mutes.padMute.length + (mutes.padSolo.length > 0 ? 1 : 0);

  const sliceCount = capture ? slicesOf(capture, sliceGrid) : 0;
  // Past 16 slices the chop fills empty pads from the chosen bank on (D wraps to A), as the pad bank's chop does.
  const emptyIn = (bank: BankId) => emptyPadsFor(getPadSettings, bank, sliceCount, padId);
  const landsOn = (bank: BankId) => (sliceCount > 16 ? `${sliceBanks(bank, sliceCount).join('→')}` : bank);
  const bankSlicesAllowed = sliceCount > 1 && sliceCount <= MAX_BANK_SLICES;
  const sendOk = sendBank !== null && bankSlicesAllowed && emptyIn(sendBank) >= sliceCount;

  const startRecord = (bars: BounceBars) => {
    endPreview();
    setCapture(null);
    void record.start(bars, source);
  };
  const save = async () => {
    if (!capture || !padId || saving) return;
    if (sendBank !== null && !sendOk) { setMessage(`Bank ${sendBank} needs ${sliceCount} empty pads.`); return; }
    setSaving(true);
    try {
      endPreview();
      assignBounceToPad(padId, capture.buffer, encodeBounceWav(capture.buffer), onLoadSample, getPadSettings,
        `RESAMPLE ${capture.bars}BAR ${sourceLabel(capture.source)}`, sliceCount > 1 ? sliceCount : undefined);
    } catch (error) {
      setSaving(false);
      setMessage(error instanceof Error ? error.message : 'Could not save to the pad.');
      return;
    }
    if (sendBank !== null && sliceCount > 1) {
      try {
        await onChopToEmptyPads(padId, sendBank, sliceCount);
      } catch (error) {
        setSaving(false);
        setCapture(null);
        setMessage(`Saved to ${padId}, but the slices could not go to bank ${sendBank}: ${error instanceof Error ? error.message : 'unknown error'}`);
        return;
      }
    }
    setSaving(false);
    setCapture(null);
    onClose();
  };
  const discard = () => {
    endPreview();
    setCapture(null);
    setMessage('Discarded. Every pad is as it was.');
  };
  const togglePreview = () => {
    if (!capture) return;
    if (previewing) { endPreview(); return; }
    try {
      const preview = audioEngine.playCapturePreview(capture.buffer);
      stopPreview.current = preview.stop;
      setPreviewStart(preview.startTime);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not preview.');
    }
  };

  const option = (choice: ResampleTarget, label: string, note: string, warn = false) => {
    const id = resolveTarget(choice, selectedPadId, getPadSettings);
    const on = sameTarget(choice, target);
    return (
      <button key={label} type="button" disabled={!id} aria-pressed={on} onClick={() => setTarget(choice)}
        className={`compact-block-button px-2 py-1 text-left flex flex-col disabled:opacity-40 ${on ? 'border-cyan-400 text-cyan-200' : ''} ${warn && id ? 'text-amber-300' : ''}`}>
        <span>{label}</span><span className="text-[10px] opacity-80">{note}</span>
      </button>
    );
  };
  const selectedName = replacedName(selectedPadId, getPadSettings);

  return (
    <div role="dialog" aria-modal="true" aria-label="Resample"
      className="resample-panel fixed inset-0 z-50 flex items-center justify-center bg-black/70">
      <div className="w-full max-w-4xl max-h-full overflow-auto rounded-lg border border-cyan-800 bg-zinc-950 p-4 font-mono text-xs text-zinc-200 flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <span className="text-cyan-300 font-bold">RESAMPLE{capture ? ` › ${capture.bars} BAR${capture.bars > 1 ? 'S' : ''} · ${sourceLabel(capture.source)}` : ''}</span>
          <button type="button" className="compact-block-button px-3 py-1" onClick={close}>EXIT</button>
        </div>
        <div className="grid gap-4 sm:grid-cols-[200px_minmax(0,1fr)_200px]">
          <div className="flex flex-col gap-2">
            <span className="text-zinc-400">RECORD · NEXT BARS</span>
            <div className="grid grid-cols-4 gap-1" role="group" aria-label="Record length">
              {RECORD_BARS.map((bars) => (
                <button key={bars} type="button" disabled={!storageReady || record.status.busy}
                  className="compact-block-button py-2 text-rose-300 disabled:opacity-40" onClick={() => startRecord(bars)}>{bars}</button>
              ))}
            </div>
            {record.status.busy && <button type="button" className="compact-block-button py-1" onClick={() => record.cancel()}>CANCEL</button>}
            <span role="status" className={record.status.error ? 'text-rose-400' : 'text-zinc-400'}>
              {record.status.message || 'starts on the next bar · keep playing'}
            </span>
            <span className="text-zinc-400">SOURCE</span>
            <div className="grid grid-cols-3 gap-1" role="group" aria-label="Capture source">
              {RESAMPLE_SOURCES.map((value) => (
                <button key={value} type="button" disabled={record.status.busy} aria-pressed={source === value}
                  className={`compact-block-button py-2 disabled:opacity-40 ${source === value ? 'border-cyan-400 text-cyan-200' : ''}`}
                  onClick={() => setSource(value)}>{sourceLabel(value)}</button>
              ))}
            </div>
            <span className="text-zinc-400">IN THE CAPTURE</span>
            <div className="grid grid-cols-4 gap-1" aria-label="Tracks in the capture">
              {inCapture.map((on, track) => (
                <span key={track} className={`text-center py-1 rounded border ${on ? 'border-cyan-700 text-cyan-200' : 'border-zinc-800 text-zinc-600 line-through'}`}>T{track + 1}</span>
              ))}
            </div>
            <span className="text-zinc-500">
              Mute or solo tracks (MIXER) or pads (pad bar) before RECORD: muted ones are left out.{padsOut > 0 ? ' Pad mutes / solos are on.' : ''}
            </span>
          </div>
          <div className="flex flex-col gap-2 min-w-0">
            <div className="flex gap-2">
              <button type="button" disabled={!capture} aria-pressed={previewing} onClick={togglePreview}
                className={`compact-block-button flex-1 py-2 disabled:opacity-40 ${previewing ? 'border-emerald-400 text-emerald-300' : ''}`}>
                {previewing ? '■ STOP PREVIEW' : '▶ PREVIEW LOOP'}
              </button>
            </div>
            {capture
              ? <CaptureWave capture={capture} slices={sliceCount} playStart={previewStart} />
              : <div className="h-40 rounded border border-zinc-800 flex items-center justify-center text-zinc-600">PLAY, then pick a RECORD length</div>}
            {capture && (
              <span className="text-zinc-400">
                {capture.bars} bar{capture.bars > 1 ? 's' : ''} · {capture.buffer.duration.toFixed(2)}s · {capture.bpm} BPM · {sourceLabel(capture.source)} · {Math.round(capture.buffer.sampleRate / 1000)}k stereo
              </span>
            )}
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-zinc-400">SAVE TO · <span className="text-cyan-200">{padId ?? '--'}</span></span>
            <span className={replaces ? 'text-amber-300' : 'text-zinc-500'}>{padId ? (replaces ? `REPLACES ${replaces}` : 'empty pad · nothing replaced') : 'no free pad here'}</span>
            {option({ kind: 'selected' }, `SELECTED PAD ${selectedPadId}`, selectedName ? `REPLACES ${selectedName}` : 'empty pad', Boolean(selectedName))}
            {option({ kind: 'free' }, `NEXT FREE PAD ${resolveTarget({ kind: 'free' }, selectedPadId, getPadSettings) ?? ''}`, 'empty pad')}
            {BANKS.map((bank) => {
              const id = resolveTarget({ kind: 'bank', bank }, selectedPadId, getPadSettings);
              return option({ kind: 'bank', bank }, `BANK ${bank}`, id ? `first free · ${id}` : 'full');
            })}
            <span className="text-zinc-400 mt-2">SLICES{sliceCount > 1 ? ` · ${sliceCount} (SLI 00-${(sliceCount - 1).toString(16).toUpperCase().padStart(2, '0')})` : ''}</span>
            <div className="grid grid-cols-3 gap-1" role="group" aria-label="Slices">
              {SLICE_GRID.map(([label, grid]) => (
                <button key={label} type="button" aria-pressed={sliceGrid === grid} disabled={!capture || (grid !== 'off' && slicesOf(capture, grid) === 0)}
                  className={`compact-block-button py-1 text-[10px] disabled:opacity-40 ${sliceGrid === grid ? 'border-pink-400 text-pink-200' : ''}`}
                  onClick={() => { setSliceGrid(grid); if (grid === 'off') setSendBank(null); }}>{label}</button>
              ))}
            </div>
            {capture && slicesOf(capture, 'beat') === 0 && (
              <span className="text-zinc-500 text-[10px]">the beats of this groove are uneven{slicesOf(capture, '16th') > 0 ? ' · cut it by 8TH or 16TH' : ''}</span>
            )}
            <span className="text-zinc-400">SEND SLICES TO BANK</span>
            <div className="grid grid-cols-5 gap-1" role="group" aria-label="Send slices to a bank">
              <button type="button" aria-pressed={sendBank === null} onClick={() => setSendBank(null)}
                className={`compact-block-button py-1 text-[10px] ${sendBank === null ? 'border-cyan-400 text-cyan-200' : ''}`}>OFF</button>
              {BANKS.map((bank) => {
                const fits = bankSlicesAllowed && emptyIn(bank) >= sliceCount;
                return (
                  <button key={bank} type="button" aria-pressed={sendBank === bank} disabled={!capture || !fits}
                    className={`compact-block-button py-1 text-[10px] disabled:opacity-40 ${sendBank === bank ? 'border-cyan-400 text-cyan-200' : ''}`}
                    onClick={() => setSendBank(bank)}>{bank}</button>
                );
              })}
            </div>
            <span className="text-zinc-500 text-[10px]">
              {!capture || sliceCount < 2 ? 'pick SLICES first · each slice gets its own empty pad'
                : sliceCount > MAX_BANK_SLICES ? `${sliceCount} slices: there are 64 pads · play them with SLI (PG 2 has 65-128)`
                  : sendBank ? `needs ${sliceCount} empty pads on ${landsOn(sendBank)} · ${emptyIn(sendBank)} empty`
                    : `needs ${sliceCount} empty pads · from ` + BANKS.map((bank) => `${bank} ${emptyIn(bank)}`).join(' · ')}
            </span>
            <div className="grid grid-cols-2 gap-1 mt-2">
              <button type="button" disabled={!capture || !padId || !storageReady || saving || (sendBank !== null && !sendOk)} onClick={() => void save()}
                className="compact-block-button py-3 text-emerald-300 disabled:opacity-40">SAVE</button>
              <button type="button" disabled={!capture} onClick={discard}
                className="compact-block-button py-3 text-rose-300 disabled:opacity-40">DISCARD</button>
            </div>
            {message && <span role="alert" className="text-zinc-300">{message}</span>}
          </div>
        </div>
        <span className="text-zinc-500">Nothing is written until SAVE · DISCARD keeps every pad as it was.</span>
      </div>
    </div>
  );
}
