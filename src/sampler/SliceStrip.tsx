/**
 * SP-M8x Hybrid Music Production Suite
 * SliceStrip.tsx — Numbered strip of a pad's slices (Stage 4.5e).
 *
 * Tap a slice to hear it (held while pressed); the slice that's sounding lights up.
 * Display and audition only.
 */

import React, { useEffect, useRef, useState } from 'react';
import { hexFrom1 } from '../components/hex';
import { audioEngine } from '../audio/audioEngine';
import { sliceAtFrame } from './sliceMapping';

export interface SliceStripProps {
  padId: string;
  buffer: AudioBuffer | null;
  sliceMarkers: readonly number[];
  /** Plays a slice; returns a release function like the pads. */
  onAudition: (slice: number) => (() => void) | undefined;
}

export const SliceStrip: React.FC<SliceStripProps> = ({ padId, buffer, sliceMarkers, onAudition }) => {
  const [lit, setLit] = useState<number | null>(null);
  const release = useRef<(() => void) | undefined>(undefined);
  const count = sliceMarkers.length >= 2 ? sliceMarkers.length - 1 : 0;

  useEffect(() => {
    if (!buffer || count < 1) {
      setLit(null);
      return undefined;
    }
    let frame = 0;
    const tick = () => {
      const position = audioEngine.getPadPlaybackPosition(padId, buffer);
      const next = position === null ? null : sliceAtFrame(sliceMarkers, Math.floor(position * buffer.sampleRate));
      setLit((current) => (current === next ? current : next));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [padId, buffer, sliceMarkers, count]);

  useEffect(() => () => release.current?.(), []);

  if (count < 1) return null;
  return (
    <div className="slice-strip flex gap-0.5 overflow-x-auto py-0.5" role="group" aria-label={`Slices of ${padId}`}>
      {Array.from({ length: count }, (_, index) => {
        const slice = index + 1;
        return (
          <button
            key={slice}
            type="button"
            aria-label={`Play slice ${slice} of ${padId}`}
            aria-pressed={lit === slice}
            onPointerDown={(event) => {
              event.preventDefault();
              release.current?.();
              release.current = onAudition(slice);
            }}
            onPointerUp={() => { release.current?.(); release.current = undefined; }}
            onPointerLeave={() => { release.current?.(); release.current = undefined; }}
            className={`shrink-0 min-w-[24px] px-0.5 text-[9px] font-bold tabular-nums border ${lit === slice ? 'border-amber-300 bg-amber-500/30 text-amber-100' : 'border-zinc-700 bg-zinc-900 text-zinc-400'}`}
          >
            {hexFrom1(slice)}
          </button>
        );
      })}
    </div>
  );
};
