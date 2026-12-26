import { createRecordedStepEvent, type StepEvent } from '../project/stepModel';
import type { PlyMode, TriggerMode } from '../types';
import { sliceRange } from './gridSlices';
import { legacyPlaybackMode } from './padStorage';
import { rangeFromPercent } from './sampleRange';

/** What a pad needs to stamp a hit into a stack: the same snapshot a live recording takes. */
export interface StackPadSettings {
  buffer: AudioBuffer | null;
  startPct: number;
  endPct: number;
  sliceMarkers: readonly number[];
  triggerMode: TriggerMode;
  plyMode: PlyMode;
  loopStartFrame?: number;
}

/** The cells of a hit: a typed step or a typed stack entry. */
export interface StackCell {
  note: string;
  velocity?: number;
  subTickOffset?: number;
  sliceIndex?: number;
  pull?: number;
  fx?: string;
  fxValue?: number;
  fx2?: string;
  fx2Value?: number;
  fx3?: string;
  fx3Value?: number;
}

const playableNote = (note: string | undefined): note is string =>
  typeof note === 'string' && note !== '' && note !== '---' && note !== 'OFF';

/**
 * Builds a stack entry for `instrumentId` from a typed cell (stacking rules, 2026-12-08). The pad's trim,
 * slice and play mode are stamped as they are now, like a live recorded hit. Returns null when the pad
 * has no sample or the cell has no playable note.
 */
export function stackEventForPad(instrumentId: number, settings: StackPadSettings | undefined, cell: StackCell): StepEvent | null {
  const buffer = settings?.buffer;
  if (!settings || !buffer || !playableNote(cell.note)) return null;
  const range = cell.sliceIndex === undefined
    ? rangeFromPercent(settings.startPct, settings.endPct, buffer.length)
    : sliceRange(settings.sliceMarkers, cell.sliceIndex, buffer.length);
  if (!range) return null;
  const fx = (code: string | undefined, value: number | undefined) =>
    code && code !== 'OFF' ? { code, ...(value === undefined ? {} : { value }) } : null;
  const fx1 = fx(cell.fx, cell.fxValue);
  const fx2 = fx(cell.fx2, cell.fx2Value);
  const fx3 = fx(cell.fx3, cell.fx3Value);
  return createRecordedStepEvent({
    note: cell.note,
    instrumentId,
    padId: instrumentId,
    velocity: cell.velocity ?? 127,
    subTickOffset: cell.subTickOffset ?? 0,
    playMode: legacyPlaybackMode(settings.triggerMode),
    triggerMode: settings.triggerMode,
    plyMode: settings.plyMode,
    ...(cell.sliceIndex === undefined && settings.loopStartFrame !== undefined ? { loopStartFrame: settings.loopStartFrame } : {}),
    sliceStartFrame: range.start,
    sliceEndFrame: range.end,
    isReversed: settings.plyMode.startsWith('rev'),
    ...(cell.sliceIndex === undefined ? {} : { sliceIndex: cell.sliceIndex }),
    ...(cell.pull === undefined ? {} : { pull: cell.pull }),
    ...(fx1 ? { fx: fx1.code, ...(fx1.value === undefined ? {} : { fxValue: fx1.value }) } : {}),
    ...(fx2 ? { fx2: fx2.code, ...(fx2.value === undefined ? {} : { fx2Value: fx2.value }) } : {}),
    ...(fx3 ? { fx3: fx3.code, ...(fx3.value === undefined ? {} : { fx3Value: fx3.value }) } : {}),
  });
}
