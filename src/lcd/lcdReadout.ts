import type { PadSlot } from '../sampler/usePadBank';
import { sliceAtFrame } from '../sampler/sliceMapping';

const hex = (value: number, length: number) => Math.max(0, Math.round(value)).toString(16).toUpperCase().padStart(length, '0');

export interface PadReadout {
  name: string;
  /** Second line: the slice playing (or last played), or how the pad plays. */
  detail: string;
  start: string;
  end: string;
  slice: string;
  mode: string;
  /** The part of the sample in use, 0-1 of the whole sample. */
  region: readonly [number, number];
  /** Every slice edge, 0-1. */
  marks: readonly number[];
  /** The slice shown (0 = the first), or -1 when the pad has none. */
  sliceIndex: number;
}

const MODES: Record<PadSlot['triggerMode'], string> = { 'one-shot': '1SH', gate: 'GATE', legato: 'LEG' };
const PLAYS: Record<PadSlot['plyMode'], string> = { fwd: 'FORWARD', rev: 'REVERSE', 'fwd-loop': 'LOOP', 'rev-loop': 'REV LOOP' };

/** What the LCD says about a pad. `frame` is where it is playing; `lastSlice` stays up between hits. */
export function padReadout(pad: PadSlot | undefined, frame: number | null, lastSlice: number): PadReadout {
  const length = pad?.buffer?.length ?? 0;
  if (!pad || !length) {
    return { name: pad?.loading ? 'LOADING' : 'EMPTY', detail: '', start: '--', end: '--', slice: '--', mode: '--', region: [0, 1], marks: [], sliceIndex: -1 };
  }
  const markers = pad.sliceMarkers;
  const count = markers.length - 1;
  let from = (pad.startPct / 100) * length;
  let to = (pad.endPct / 100) * length;
  let sliceIndex = -1;
  if (count >= 1) {
    const heard = frame === null ? null : sliceAtFrame(markers, frame);
    sliceIndex = heard === null ? Math.max(0, Math.min(count - 1, lastSlice)) : heard - 1;
    from = markers[sliceIndex];
    to = markers[sliceIndex + 1];
  }
  return {
    name: pad.name.toUpperCase().slice(0, 13),
    detail: sliceIndex >= 0 ? `SLICE S${hex(sliceIndex, 2)}` : PLAYS[pad.plyMode],
    start: hex(from, 4),
    end: hex(to, 4),
    slice: sliceIndex >= 0 ? `${hex(sliceIndex, 2)}/${hex(count - 1, 2)}` : '--',
    mode: MODES[pad.triggerMode],
    region: [from / length, to / length],
    marks: count >= 1 ? markers.map((marker) => marker / length) : [from / length, to / length],
    sliceIndex,
  };
}

/** Messages that ask for something stay up; the rest leave after NOTICE_MS so the step line comes back. */
export const NOTICE_MS = 3500;
export const noticeStays = (text: string): boolean => /^(⚠|CALIBRATE:)/u.test(text);
