import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toHex } from '../components/hex';
import { audioEngine } from '../audio/audioEngine';
import { percentFromFrame, rangeFromPercent, type SampleRange } from './sampleRange';
import { dragPastSlip, markerSide, tagTime, viewStartFor } from './waveformView';
import { intermediateMarkerFrameAtPointer, loopStartFrameFromNorm, markerRangeAtPointer } from './waveformGesture';
import type { PadBankApi, PadSlot, PadSlotPatch } from './usePadBank';
import type { AudioWaveformCanvasProps } from './AudioWaveformCanvas';
import { CUT_GRAB_MIN_PX, MAX_SLICES, addSliceMarker, narrowestSlicePx, removeSliceMarker, sliceLabelStride } from './sliceEdit';

type MarkerDrag = {
  pointerId: number;
  kind: 'start' | 'end' | 'slice';
  range: SampleRange;
  original: SampleRange;
  originalMarkers: number[];
  markers: number[];
  markerIndex: number;
  x: number;
  origin: number;
  pendingX: number;
  frame: number | null;
  /** The finger has moved past the slip distance; until then nothing changes. */
  moved: boolean;
};

type SliceMarkerPatch = PadSlotPatch & Pick<PadSlot, 'sliceMarkers'>;

const MAX_WAVEFORM_ZOOM = 64;

interface Props {
  pad: PadSlot;
  onUpdatePad: PadBankApi['updatePad'];
  onPreviewRange: PadBankApi['previewRange'];
  sliceCount: number;
  onSnapActionChange: (action: (() => void) | null) => void;
  /** FIT (4j): set while zoomed in; shows the whole sample again. */
  onFitActionChange?: (action: (() => void) | null) => void;
  renderWaveform: (props: Omit<AudioWaveformCanvasProps, 'audioBuffer'>) => React.ReactNode;
  /** A cut was added or removed by hand (Stage 4.5a): the EVEN count no longer applies. */
  onSliceEdit?: () => void;
}

export const WaveformEditor: React.FC<Props> = ({
  pad, onUpdatePad, onPreviewRange, sliceCount, onSnapActionChange, onFitActionChange, renderWaveform, onSliceEdit,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const drag = useRef<MarkerDrag | null>(null);
  const waveformPointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ ids: [number, number]; distance: number; zoom: number; centerFrame: number } | null>(null);
  const scrubPointer = useRef<number | null>(null);
  const [preview, setPreview] = useState<SampleRange | null>(null);
  const [sliceMarkerPreview, setSliceMarkerPreview] = useState<number[] | null>(null);
  const [scrubPosition, setScrubPosition] = useState<number | null>(null);
  const [precision, setPrecision] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [waveformPlaying, setWaveformPlaying] = useState(false);
  const [playheadNorm, setPlayheadNorm] = useState(0);
  const [zoom, setZoom] = useState(1);
  /** Selected cut for DEL, as an index into the boundary list (Stage 4.5a). */
  const [selectedCut, setSelectedCut] = useState<number | null>(null);
  const lastTouchFrame = useRef<number | null>(null);
  const [position, setPosition] = useState(0);
  const length = pad.buffer?.length ?? 0;
  const viewLength = Math.max(1, Math.ceil(length / zoom));
  const viewStart = Math.max(0, Math.min(length - viewLength, Math.round(position * length)));
  const viewEnd = Math.min(length, viewStart + viewLength);
  const range = preview ?? (length ? rangeFromPercent(pad.startPct, pad.endPct, length) : { start: 0, end: 0 });
  const sliceMarkerFrames = useMemo(() => {
    if (sliceMarkerPreview) return sliceMarkerPreview;
    if (sliceCount > 0) {
      const saved = pad.sliceMarkers;
      if (saved.length === sliceCount + 1 && saved[0] === range.start && saved[saved.length - 1] === range.end) {
        return saved.slice(1, -1);
      }
      return Array.from({ length: sliceCount - 1 }, (_, index) =>
        range.start + Math.floor((index + 1) * (range.end - range.start) / sliceCount));
    }
    return pad.sliceMarkers.slice(1, -1);
  }, [sliceCount, range.start, range.end, pad.sliceMarkers, sliceMarkerPreview]);
  const sliceMarkerBoundaries = useMemo(() => {
    if (sliceMarkerPreview) return [range.start, ...sliceMarkerPreview, range.end];
    if (sliceCount > 0 && pad.sliceMarkers.length === sliceCount + 1 &&
        pad.sliceMarkers[0] === range.start && pad.sliceMarkers[pad.sliceMarkers.length - 1] === range.end) {
      return [...pad.sliceMarkers];
    }
    if (sliceCount === 0 && pad.sliceMarkers.length >= 2) return [...pad.sliceMarkers];
    return [range.start, ...sliceMarkerFrames, range.end];
  }, [sliceCount, range.start, range.end, pad.sliceMarkers, sliceMarkerFrames, sliceMarkerPreview]);
  // On-screen width, so cut lines and slice numbers can adapt to how dense they look.
  const [viewWidthPx, setViewWidthPx] = useState(0);
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const measure = () => setViewWidthPx(element.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const narrowestPx = narrowestSlicePx(sliceMarkerBoundaries, viewStart, viewLength, viewWidthPx);
  // Dense cuts are plain lines, so pinch and scroll reach the waveform; zoom in to grab them.
  const cutsGrabbable = narrowestPx >= CUT_GRAB_MIN_PX;
  const labelStride = sliceLabelStride(narrowestPx);
  useEffect(() => {
    if (!cutsGrabbable) setSelectedCut(null);
  }, [cutsGrabbable]);
  const sliceMarkerNorms = useMemo(() => length ? sliceMarkerFrames.map((frame) => frame / length) : [],
    [sliceMarkerFrames, length]);
  const loopStartNorm = useMemo(() => {
    if (!length || pad.loopStartFrame === undefined) return undefined;
    const frame = Math.max(range.start, Math.min(range.end - 1, pad.loopStartFrame));
    return frame / length;
  }, [length, pad.loopStartFrame, range.end, range.start]);

  useEffect(() => {
    if (drag.current?.frame !== null && drag.current?.frame !== undefined) cancelAnimationFrame(drag.current.frame);
    drag.current = null;
    setPreview(null);
    setSliceMarkerPreview(null);
    setPrecision(false);
    setError(null);
    setZoom(1);
    setPosition(0);
    setSelectedCut(null);
    lastTouchFrame.current = null;
    return () => {
      const active = drag.current;
      if (active?.frame !== null && active?.frame !== undefined) cancelAnimationFrame(active.frame);
      if (active && active.kind !== 'slice' && length) {
        onPreviewRange(pad.id, percentFromFrame(active.original.start, length), percentFromFrame(active.original.end, length));
      }
      drag.current = null;
    };
  }, [pad.id, pad.sampleKey, length, onPreviewRange]);

  useEffect(() => {
    const buffer = pad.buffer;
    if (!buffer) {
      setWaveformPlaying(false);
      setPlayheadNorm(0);
      return;
    }
    let frame: number | null = null;
    const draw = () => {
      frame = null;
      const position = audioEngine.getPadPlaybackPosition(pad.id, buffer);
      const playing = audioEngine.hasPadVoices(pad.id, buffer);
      setWaveformPlaying(playing);
      if (position !== null) setPlayheadNorm(Math.max(0, Math.min(1, position / buffer.duration)));
      if (playing) frame = requestAnimationFrame(draw);
    };
    const update = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      draw();
    };
    const unsubscribe = audioEngine.subscribeVoiceChanges(update);
    update();
    return () => {
      unsubscribe();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [pad.id, pad.buffer]);

  const commitRange = (next: SampleRange) => {
    if (!length) return;
    onUpdatePad(pad.id, {
      startPct: percentFromFrame(next.start, length),
      endPct: percentFromFrame(next.end, length),
    });
  };

  const snapTrimToView = useCallback(() => {
    if (!length || viewEnd <= viewStart) return;
    const next = { start: viewStart, end: viewEnd };
    setPreview(null);
    onUpdatePad(pad.id, {
      startPct: percentFromFrame(next.start, length),
      endPct: percentFromFrame(next.end, length),
    });
    setZoom(1);
    setPosition(0);
  }, [length, onUpdatePad, pad.id, viewEnd, viewStart]);

  useEffect(() => {
    onSnapActionChange(zoom > 1.01 && length > 0 ? snapTrimToView : null);
  }, [length, onSnapActionChange, snapTrimToView, zoom]);

  useEffect(() => () => onSnapActionChange(null), [onSnapActionChange]);

  const zoomed = zoom > 1.01 && length > 0;
  useEffect(() => {
    onFitActionChange?.(zoomed ? () => { setZoom(1); setPosition(0); } : null);
  }, [onFitActionChange, zoomed]);
  useEffect(() => () => onFitActionChange?.(null), [onFitActionChange]);

  const applyMarkerPosition = (active: MarkerDrag, clientX: number) => {
    const bounds = containerRef.current?.getBoundingClientRect();
    if (!bounds || bounds.width <= 0 || !length) return;
    // A tap or a slip of a few pixels leaves the marker where it is (step 4j).
    if (!active.moved) {
      const from = dragPastSlip(active.x, clientX);
      if (from === null) return;
      active.x += clientX - from;
      active.moved = true;
    }
    if (active.kind === 'slice') {
      const index = active.markerIndex;
      const next = [...active.originalMarkers];
      next[index] = intermediateMarkerFrameAtPointer(
        {
          start: active.originalMarkers[index - 1],
          end: active.originalMarkers[index + 1],
        },
        active.origin,
        active.x,
        clientX,
        viewStart,
        viewEnd,
        viewLength,
        bounds.width,
        length,
      );
      active.markers = next;
      setSliceMarkerPreview(next.slice(1, -1));
      return;
    }
    const next = markerRangeAtPointer(active.original, active.kind, active.origin, active.x, clientX, viewLength, bounds.width, length);
    active.range = next;
    setPreview(next);
    onPreviewRange(pad.id, percentFromFrame(next.start, length), percentFromFrame(next.end, length));
  };

  const moveMarker = (event: React.PointerEvent<HTMLButtonElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    active.pendingX = event.clientX;
    if (active.frame !== null) return;
    active.frame = requestAnimationFrame(() => {
      if (drag.current !== active) return;
      active.frame = null;
      applyMarkerPosition(active, active.pendingX);
    });
  };

  const finishMarker = (event: React.PointerEvent<HTMLButtonElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    if (active.frame !== null) cancelAnimationFrame(active.frame);
    active.frame = null;
    applyMarkerPosition(active, event.clientX);
    drag.current = null;
    if (!active.moved) return;
    if (active.kind === 'slice') {
      setSliceMarkerPreview(null);
      const patch: SliceMarkerPatch = { sliceMarkers: active.markers };
      onUpdatePad(pad.id, patch);
    } else {
      setPreview(null);
      commitRange(active.range);
    }
  };

  const cancelMarker = (pointerId: number) => {
    const active = drag.current;
    if (!active || active.pointerId !== pointerId) return;
    if (active.frame !== null) cancelAnimationFrame(active.frame);
    drag.current = null;
    if (active.kind === 'slice') {
      setSliceMarkerPreview(null);
    } else {
      setPreview(null);
      onPreviewRange(pad.id, percentFromFrame(active.original.start, length), percentFromFrame(active.original.end, length));
    }
  };

  const scrubAt = (clientX: number) => {
    const bounds = containerRef.current?.getBoundingClientRect();
    if (!bounds || bounds.width <= 0 || !length) return;
    const ratio = Math.max(0, Math.min(1, (clientX - bounds.left) / bounds.width));
    const frame = Math.max(range.start, Math.min(range.end - 1, viewStart + Math.round(ratio * viewLength)));
    setScrubPosition(frame);
    lastTouchFrame.current = frame;
  };

  const endWaveformPointer = (pointerId: number) => {
    waveformPointers.current.delete(pointerId);
    if (waveformPointers.current.size === 0) setScrubPosition(null);
    if (scrubPointer.current === pointerId) scrubPointer.current = null;
    if (pinch.current?.ids.includes(pointerId)) pinch.current = null;
  };

  const startMarkerDrag = (event: React.PointerEvent<HTMLButtonElement>, kind: MarkerDrag['kind'], markerIndex = 0) => {
    if (drag.current || waveformPointers.current.size > 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    if (kind === 'slice') {
      setSelectedCut(markerIndex);
      const origin = sliceMarkerBoundaries[markerIndex];
      drag.current = {
        pointerId: event.pointerId, kind, range, original: range,
        originalMarkers: sliceMarkerBoundaries, markers: sliceMarkerBoundaries,
        markerIndex, x: event.clientX, origin, pendingX: event.clientX, frame: null, moved: false,
      };
      return;
    }
    const edge = kind;
    const visible = Math.max(viewStart, Math.min(viewEnd, range[edge]));
    const origin = edge === 'start' ? Math.min(visible, range.end - 1) : Math.max(visible, range.start + 1);
    drag.current = {
      pointerId: event.pointerId, kind, range, original: range,
      originalMarkers: [], markers: [], markerIndex: 0,
      x: event.clientX, origin, pendingX: event.clientX, frame: null, moved: false,
    };
  };

  const markerLeftPercent = (edge: 'start' | 'end'): number => {
    if (!length || viewLength <= 0) return 0;
    const rawPercent = ((range[edge] - viewStart) * 100) / viewLength;
    return Math.max(0, Math.min(100, rawPercent));
  };

  // S or E outside the view (step 4j): a tag on that side, with its time; tap it to go there.
  const edgeTag = (edge: 'start' | 'end') => {
    const side = markerSide(range[edge], viewStart, viewEnd);
    const letter = edge === 'start' ? 'S' : 'E';
    const time = tagTime(range[edge] / (pad.buffer?.sampleRate ?? 44100));
    return (
      <button type="button" className={`wave-edge-tag is-${edge} is-${side}`}
        aria-label={`${edge === 'start' ? 'Start' : 'End'} is at ${time}, outside the view: tap to go there`}
        onClick={() => setPosition(length ? viewStartFor(edge, range[edge], viewLength, length) / length : 0)}>
        {side === 'left' ? `◂ ${letter} ${time}` : `${letter} ${time} ▸`}
      </button>
    );
  };
  const marker = (edge: 'start' | 'end') => (markerSide(range[edge], viewStart, viewEnd) !== 'in' && drag.current?.kind !== edge ? edgeTag(edge) : (
    <button
      type="button"
      aria-label={`${edge === 'start' ? 'Start' : 'End'} marker`}
      disabled={!pad.buffer}
      className={`slice-handle slice-handle-${edge}`}
      style={{
        left: `${markerLeftPercent(edge)}%`,
        transform: 'translateX(-50%)',
        touchAction: 'none',
      }}
      onPointerDown={(event) => startMarkerDrag(event, edge)}
      onPointerMove={moveMarker}
      onPointerUp={finishMarker}
      onPointerCancel={(event) => cancelMarker(event.pointerId)}
      onLostPointerCapture={(event) => cancelMarker(event.pointerId)}
      onKeyDown={(event) => {
        if (!length || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
        event.preventDefault();
        const delta = event.key === 'ArrowLeft' ? -1 : 1;
        commitRange(edge === 'start'
          ? { ...range, start: Math.max(0, Math.min(range.end - 1, range.start + delta)) }
          : { ...range, end: Math.max(range.start + 1, Math.min(length, range.end + delta)) });
      }}
    >
      <span>{edge === 'start' ? 'S' : 'E'}</span>
    </button>
  ));

  // The strip under the waveform (step 4j): the whole sample, with the part on screen marked. Tap or drag to move there.
  const viewPercent = length ? { left: viewStart * 100 / length, width: viewLength * 100 / length } : { left: 0, width: 100 };
  const moveView = (event: React.PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!length || bounds.width <= 0 || zoom <= 1.01) return;
    const centre = (event.clientX - bounds.left) / bounds.width * length;
    setPosition(Math.max(0, Math.min(length - viewLength, Math.round(centre - viewLength / 2))) / length);
  };
  const strip = useMemo(() => renderWaveform({
    viewStartNorm: 0, viewEndNorm: 1, height: 24, style: { height: '100%' }, waveformColor: '#6272a4', className: 'pointer-events-none border-0 rounded-none',
  }), [renderWaveform]);

  // Cuts by hand (Stage 4.5a): CHOP drops one at the playhead while it plays (lazy chop);
  // ADD drops one at the playhead or where the waveform was last touched; DEL removes the selected one.
  const commitCuts = (next: number[]) => {
    const patch: SliceMarkerPatch = { sliceMarkers: next };
    onUpdatePad(pad.id, patch);
    onSliceEdit?.();
  };
  const playheadFrame = Math.round(playheadNorm * length);
  const cutAt = (frame: number) => {
    const next = addSliceMarker(sliceMarkerBoundaries, frame, range.start, range.end);
    if (!next) {
      setError(sliceMarkerBoundaries.length > MAX_SLICES ? `A pad holds up to ${MAX_SLICES} slices.` : 'No room for a cut there.');
      return;
    }
    setError(null);
    setSelectedCut(next.indexOf(Math.round(frame)));
    commitCuts(next);
  };
  const deleteCut = () => {
    if (selectedCut === null) return;
    const next = removeSliceMarker(sliceMarkerBoundaries, selectedCut);
    if (!next) return;
    setSelectedCut(null);
    commitCuts(next);
  };

  const sliceMarkerHandle = (frame: number, index: number) => (
    <button
      key={`slice-marker-${index}`}
      type="button"
      aria-label={`Slice marker ${index + 1}`}
      aria-pressed={selectedCut === index + 1}
      disabled={!pad.buffer}
      className={`slice-handle slice-handle-intermediate ${selectedCut === index + 1 ? 'is-selected outline outline-1 outline-amber-300' : ''}`}
      style={{ left: `${(frame - viewStart) * 100 / viewLength}%`, transform: 'translateX(-50%)', touchAction: 'none' }}
      onPointerDown={(event) => startMarkerDrag(event, 'slice', index + 1)}
      onPointerMove={moveMarker}
      onPointerUp={finishMarker}
      onPointerCancel={(event) => cancelMarker(event.pointerId)}
      onLostPointerCapture={(event) => cancelMarker(event.pointerId)}
    />
  );

  return (
    <>
    <div ref={containerRef} className="sampler-waveform relative h-24 bg-zinc-950 border border-zinc-700 overflow-hidden shrink-0">
      <div className="waveform-gesture-surface absolute inset-0 touch-none"
        onPointerDown={(event) => {
          if (drag.current) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          waveformPointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
          if (waveformPointers.current.size >= 2) {
            const [first, second] = [...waveformPointers.current.entries()].slice(-2);
            const bounds = containerRef.current?.getBoundingClientRect();
            if (!bounds || bounds.width <= 0) return;
            const distance = Math.hypot(first[1].x - second[1].x, first[1].y - second[1].y);
            const centerX = (first[1].x + second[1].x) / 2;
            const centerRatio = Math.max(0, Math.min(1, (centerX - bounds.left) / bounds.width));
            pinch.current = {
              ids: [first[0], second[0]], distance: Math.max(1, distance), zoom,
              centerFrame: viewStart + centerRatio * viewLength,
            };
            scrubPointer.current = null;
            setScrubPosition(null);
          } else {
            scrubPointer.current = event.pointerId;
            scrubAt(event.clientX);
          }
        }}
        onPointerMove={(event) => {
          if (!waveformPointers.current.has(event.pointerId)) return;
          waveformPointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
          const gesture = pinch.current;
          if (gesture && gesture.ids.includes(event.pointerId)) {
            const first = waveformPointers.current.get(gesture.ids[0]);
            const second = waveformPointers.current.get(gesture.ids[1]);
            const bounds = containerRef.current?.getBoundingClientRect();
            if (!first || !second || !bounds || bounds.width <= 0) return;
            const distance = Math.hypot(first.x - second.x, first.y - second.y);
            const nextZoom = Math.max(1, Math.min(MAX_WAVEFORM_ZOOM, gesture.zoom * distance / gesture.distance));
            const centerX = (first.x + second.x) / 2;
            const ratio = Math.max(0, Math.min(1, (centerX - bounds.left) / bounds.width));
            const nextLength = Math.max(1, Math.ceil(length / nextZoom));
            const nextStart = Math.max(0, Math.min(length - nextLength, Math.round(gesture.centerFrame - ratio * nextLength)));
            setZoom(nextZoom);
            setPosition(length ? nextStart / length : 0);
            return;
          }
          if (scrubPointer.current !== event.pointerId) return;
          scrubAt(event.clientX);
        }}
        onPointerUp={(event) => endWaveformPointer(event.pointerId)}
        onPointerCancel={(event) => endWaveformPointer(event.pointerId)}
        onLostPointerCapture={(event) => endWaveformPointer(event.pointerId)}>
        {renderWaveform({
          isPlaying: waveformPlaying,
          playheadNorm,
          slicePoints: undefined,
          loopStartNorm,
          loopStartBounds: length
            ? { startNorm: range.start / length, endNorm: range.end / length }
            : undefined,
          onLoopStartChange: (norm) => {
            if (!length) return;
            const frame = loopStartFrameFromNorm(norm, length, range);
            onUpdatePad(pad.id, { loopStartFrame: frame });
          },
          sliceMarkers: sliceMarkerNorms,
          viewStartNorm: length ? viewStart / length : 0,
          viewEndNorm: length ? viewEnd / length : 1,
          height: 96,
          style: { height: '100%' },
          className: 'pointer-events-none border-0 rounded-none',
        })}
      </div>
      <div aria-hidden="true"
        style={scrubPosition !== null && scrubPosition >= viewStart && scrubPosition <= viewEnd
          ? { left: `${(scrubPosition - viewStart) * 100 / viewLength}%` }
          : { display: 'none' }}
        className="absolute top-0 bottom-0 w-px bg-white pointer-events-none z-[1]" />
      {!pad.buffer && (
        <div className="absolute inset-0 flex flex-col items-center justify-center text-zinc-500 text-[11px] pointer-events-none">
          <span className="text-zinc-400 font-bold">{pad.loading ? 'LOADING SAMPLE' : pad.sampleKey ? pad.name : 'NO SAMPLE LOADED'}</span>
          <span className="text-[9px] text-zinc-600">{pad.sampleKey ? 'TAP PAD TO LOAD' : 'WAVEFORM / SLICING GRID'}</span>
        </div>
      )}
      {pad.buffer && <>
        <div className="absolute top-0 inset-x-1 flex items-center justify-between gap-2 text-[9px] pointer-events-none">
          <span className="min-w-0 truncate text-cyan-300">{pad.name}</span>
          <span className="shrink-0 text-zinc-400" aria-label="Decoded audio format">
            {pad.buffer.sampleRate} Hz · {pad.buffer.numberOfChannels === 1 ? 'MONO' : pad.buffer.numberOfChannels === 2 ? 'STEREO' : `${pad.buffer.numberOfChannels} CH`} · {pad.buffer.duration.toFixed(2)}s · {zoom.toFixed(1)}×
          </span>
        </div>
        {range.start > viewStart && <div aria-hidden="true" className="wave-outside" style={{ left: 0, width: `${Math.min(100, (range.start - viewStart) * 100 / viewLength)}%` }} />}
        {range.end < viewEnd && <div aria-hidden="true" className="wave-outside" style={{ right: 0, width: `${Math.min(100, (viewEnd - range.end) * 100 / viewLength)}%` }} />}
        {marker('start')}
        {sliceMarkerFrames.map((frame, index) => {
          const visible = frame >= viewStart && frame <= viewEnd;
          const active = drag.current?.kind === 'slice' && drag.current.markerIndex === index + 1;
          if (!visible && !active) return null;
          if (cutsGrabbable || active) return sliceMarkerHandle(frame, index);
          return <div key={`slice-line-${index}`} aria-hidden="true"
            className="absolute top-0 bottom-0 w-px bg-white/70 pointer-events-none z-[1]"
            style={{ left: `${(frame - viewStart) * 100 / viewLength}%` }} />;
        })}
        {sliceMarkerBoundaries.length > 2 && sliceMarkerBoundaries.slice(0, -1).map((frame, index) => {
          if (index % labelStride !== 0 || frame < viewStart || frame >= viewEnd) return null;
          return <span key={`slice-number-${index}`} aria-hidden="true"
            className="absolute top-3 px-0.5 text-[8px] leading-none font-bold text-zinc-300 bg-zinc-950/70 pointer-events-none z-[1]"
            style={{ left: `calc(${(frame - viewStart) * 100 / viewLength}% + 3px)` }}>{toHex(index)}</span>;
        })}
        {marker('end')}
        <div className="absolute bottom-0.5 left-1 flex gap-1 z-[2] text-[9px] font-bold">
          <button type="button" className="px-1 border border-cyan-700 bg-zinc-950/80 text-cyan-300 disabled:opacity-40"
            aria-label="Chop: cut at the playhead" disabled={!waveformPlaying} onClick={() => cutAt(playheadFrame)}>CHOP</button>
          <button type="button" className="px-1 border border-zinc-600 bg-zinc-950/80 text-zinc-200"
            aria-label="Add a cut at the playhead or the last touched point"
            onClick={() => cutAt(waveformPlaying ? playheadFrame : lastTouchFrame.current ?? Math.round((range.start + range.end) / 2))}>ADD</button>
          <button type="button" className="px-1 border border-rose-800 bg-zinc-950/80 text-rose-300 disabled:opacity-40"
            aria-label="Delete the selected cut" disabled={selectedCut === null} onClick={deleteCut}>DEL</button>
          <span className="text-zinc-500" aria-label="Slice count">{sliceMarkerBoundaries.length > 2 ? sliceMarkerBoundaries.length - 1 : 0} SLI</span>
          {!cutsGrabbable && sliceMarkerBoundaries.length > 2 && <span className="text-amber-400" aria-label="Cuts are locked until you zoom in">ZOOM TO EDIT CUTS</span>}
        </div>
        <button type="button" className="wave-precision" onClick={() => { setPrecision(!precision); setError(null); }}>
          {precision ? 'DONE' : 'FRAMES'}
        </button>
        {precision && (
          <div className="wave-frame-editor">
            <FrameField key={`${pad.id}-start`} label="START" value={range.start} min={0} max={range.end - 1}
              onError={setError} onChange={(start) => { setError(null); commitRange({ ...range, start }); }} />
            <FrameField key={`${pad.id}-end`} label="END" value={range.end} min={range.start + 1} max={length}
              onError={setError} onChange={(end) => { setError(null); commitRange({ ...range, end }); }} />
          </div>
        )}
      </>}
      {error && <span role="alert" className="wave-error">{error}</span>}
    </div>
    <div className="wave-overview" role="img" aria-label={`Whole sample, ${zoom.toFixed(1)} times zoom: the marked part is on screen`}
      onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); moveView(event); }}
      onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) moveView(event); }}>
      {strip}
      {length > 0 && <>
        <i className="wave-overview-view" style={{ left: `${viewPercent.left}%`, width: `${viewPercent.width}%` }} />
        <i className="wave-overview-edge" style={{ left: `${range.start * 100 / length}%` }} />
        <i className="wave-overview-edge is-end" style={{ left: `${range.end * 100 / length}%` }} />
      </>}
    </div>
    </>
  );
};

interface FrameFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  onError: (message: string | null) => void;
}

const FrameField: React.FC<FrameFieldProps> = ({ label, value, min, max, onChange, onError }) => {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const frame = Number(draft);
    if (!/^\d+$/.test(draft) || !Number.isSafeInteger(frame) || frame < min || frame > max) {
      onError(`${label} frame must be ${min}–${max}.`);
      setDraft(String(value));
      return;
    }
    onChange(frame);
  };
  return (
    <label className="wave-frame-label">
      {label}
      <input aria-label={`${label} sample frame`} type="text" inputMode="numeric" value={draft}
        onChange={(event) => setDraft(event.target.value)} onBlur={commit}
        onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
    </label>
  );
};