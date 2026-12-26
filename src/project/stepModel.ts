import type { PlyMode, TriggerMode } from '../types';
import { MTT_EARLIEST, MTT_LATEST } from '../tracker/timingGrid';

// src/project/stepModel.ts
export type PlayMode = 'one-shot' | 'gate' | 'loop' | 'reverse';

export interface StepEvent {
  id: string;
  note: string;
  instrumentId: number | null;
  padId: number;
  velocity: number;
  subTickOffset: number; // MTT (step 3c): 48ths of a step, -48 (D0) to +47 (2F)
  fx?: string;
  fxValue?: number;
  /** Per-pad FX2 / FX3 in a stack (Stage 4.6c). */
  fx2?: string;
  fx2Value?: number;
  fx3?: string;
  fx3Value?: number;
  /** Per-hit slice when no SLI command can be recorded in an available FX cell. */
  sliceIndex?: number;
  /** How far EUCLID rounded this hit up to its step, 0 to 1 (POCKET's PULL). Missing = not EUCLID's. */
  pull?: number;
  /** FX lane filled automatically for this recorded hit, if any. */
  recordedSliceLane?: 1 | 2 | 3;
  // Snapshot inheritance: pad playback settings stamped at record time
  playMode: PlayMode;
  triggerMode?: TriggerMode;
  plyMode?: PlyMode;
  loopStartFrame?: number;
  sliceStartFrame: number;
  sliceEndFrame: number;
  isReversed: boolean;
}

export interface PolyphonicPhraseStep {
  stepIndex: number;
  events: StepEvent[];
}

const PLAY_MODES: readonly PlayMode[] = ['one-shot', 'gate', 'loop', 'reverse'];

export function validateStepEvent(event: StepEvent): void {
  if (!event || typeof event !== 'object') throw new Error('Invalid step event.');
  if (typeof event.id !== 'string' || event.id.length === 0) throw new Error('Invalid step event ID.');
  if (typeof event.note !== 'string' || event.note.length === 0) throw new Error('Invalid step event note.');
  if (event.instrumentId !== null &&
      (!Number.isInteger(event.instrumentId) || event.instrumentId < 0 || event.instrumentId > 63)) {
    throw new Error('Invalid step event instrument ID.');
  }
  if (!Number.isInteger(event.padId) || event.padId < 0 || event.padId > 63) throw new Error('Invalid step event pad ID.');
  if (!Number.isInteger(event.velocity) || event.velocity < 0 || event.velocity > 127) throw new Error('Step event velocity must be 0 to 127.');
  if (!Number.isInteger(event.subTickOffset) || event.subTickOffset < MTT_EARLIEST || event.subTickOffset > MTT_LATEST) {
    throw new Error('Step event MTT must be D0 to 2F (-48 to 47).');
  }
  if (event.pull !== undefined && !(event.pull >= 0 && event.pull < 1)) throw new Error('Invalid step event pull.');
  if (!PLAY_MODES.includes(event.playMode)) throw new Error(`Invalid play mode: ${event.playMode}`);
  if (event.triggerMode !== undefined && event.triggerMode !== 'one-shot' && event.triggerMode !== 'gate' && event.triggerMode !== 'legato') {
    throw new Error('Invalid event trigger mode.');
  }
  if (event.sliceIndex !== undefined &&
      (!Number.isInteger(event.sliceIndex) || event.sliceIndex < 1 || event.sliceIndex > 128)) {
    throw new Error('Invalid event slice index.');
  }
  if (event.recordedSliceLane !== undefined &&
      event.recordedSliceLane !== 1 && event.recordedSliceLane !== 2 && event.recordedSliceLane !== 3) {
    throw new Error('Invalid recorded slice lane.');
  }
  if (event.plyMode !== undefined &&
      event.plyMode !== 'fwd' && event.plyMode !== 'rev' &&
      event.plyMode !== 'fwd-loop' && event.plyMode !== 'rev-loop') {
    throw new Error('Invalid event PLY mode.');
  }
  if (event.loopStartFrame !== undefined &&
      (!Number.isSafeInteger(event.loopStartFrame) || event.loopStartFrame < 0)) {
    throw new Error('Invalid event LOP marker.');
  }
  if (!Number.isSafeInteger(event.sliceStartFrame) || event.sliceStartFrame < 0) throw new Error('Invalid slice start frame.');
  if (!Number.isSafeInteger(event.sliceEndFrame) || event.sliceEndFrame <= event.sliceStartFrame) {
    throw new Error('Slice end must be a frame after the slice start.');
  }
  if (typeof event.isReversed !== 'boolean') throw new Error('Invalid reverse flag.');
}

function eventId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `ev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Captures the active pad's playback settings into a new polyphonic step event. */
export function createRecordedStepEvent(params: Omit<StepEvent, 'id'>): StepEvent {
  const event: StepEvent = { id: eventId(), ...params };
  validateStepEvent(event);
  return event;
}
