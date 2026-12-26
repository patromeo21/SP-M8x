/**
 * SP-M8x Hybrid Music Production Suite
 * tracker/padEraseAndClear.ts — Reconciled live (Hold Erase + Hold Pad)
 * stacked StepEvent erasure and Pad / Track / Table clear helpers
 * with strict 0..7 subtick validation and conditional ADSR reset signaling.
 */

import type { FxBus } from '../fx/fxEngine';
import { instrumentIdToPadId, padIdToInstrumentId } from '../sampler/padIds';
import type { StepEvent } from '../project/stepModel';
import { MTT_PER_STEP } from './timingGrid';
import { DEFAULT_HARDWARE_ADSR, normalizeAdsrEnvelope, type AdsrEnvelope } from '../types';

export type ClearScope = 'pad' | 'track' | 'table';

export interface SequencerStepRecord {
  stepIndex: number;
  trackIndex?: number;
  padId?: string | null;
  instrumentId?: number | string | null;
  note?: string | null;
  subTickOffset?: number;
  velocity?: number;
  sliceIndex?: number;
  /** Shared step/track FX fields — preserved unless explicitly cleared at step/track scope */
  fx?: string | null;
  fxValue?: number;
  fx2?: string | null;
  fx2Value?: number;
  fx3?: string | null;
  fx3Value?: number;
  fx1?: string | null;
  subticks?: readonly unknown[];
  events?: readonly StepEvent[];
}

export interface TableRowRecord {
  tableStep: number;
  padId?: number | string | null;
  pitch?: number | null;
  volume?: number | null;
  reset?: boolean;
  fx?: string | null;
  fx2?: string | null;
  fx3?: string | null;
  subTickOffset?: number;
  events?: readonly StepEvent[];
}

export interface AdsrEnvelopeDefaults {
  attackSec: number;
  decaySec: number;
  sustain: number;
  releaseSec: number;
}

const CANONICAL_DEFAULT_ADSR: AdsrEnvelope = normalizeAdsrEnvelope(DEFAULT_HARDWARE_ADSR);

export const DEFAULT_ADSR_ENVELOPE: Readonly<AdsrEnvelopeDefaults> = Object.freeze({
  attackSec: CANONICAL_DEFAULT_ADSR.attackMs / 1000,
  decaySec: CANONICAL_DEFAULT_ADSR.decayMs / 1000,
  sustain: CANONICAL_DEFAULT_ADSR.sustain,
  releaseSec: CANONICAL_DEFAULT_ADSR.releaseMs / 1000,
});

export interface LivePadEraseState {
  isEraseHeld: boolean;
  isPadHeld: boolean;
  isRecording: boolean;
  activeBus: FxBus;
  targetPadId: string | null;
  targetInstrumentId: number | null;
  erasedEventCount: number;
  erasedStepCount: number;
  adsrResetRequired: boolean;
}

export interface ClearOperationResult<T> {
  items: T;
  clearedCount: number;
  adsrResetRequired: boolean;
  adsrDefaults: AdsrEnvelopeDefaults;
}

export function createInitialLivePadEraseState(
  activeBus: FxBus = 'A',
): LivePadEraseState {
  return {
    isEraseHeld: false,
    isPadHeld: false,
    isRecording: false,
    activeBus,
    targetPadId: null,
    targetInstrumentId: null,
    erasedEventCount: 0,
    erasedStepCount: 0,
    adsrResetRequired: false,
  };
}

export function normalizePadId(padId: string | null | undefined): string | null {
  if (typeof padId !== 'string') return null;
  const trimmed = padId.trim().toUpperCase();
  if (trimmed.length === 0) return null;
  return padIdToInstrumentId(trimmed) !== null ? trimmed : null;
}

function resolveInstrumentIndex(
  instrumentId: number | string | null | undefined,
  padId?: string | null,
): number | null {
  if (typeof instrumentId === 'number') {
    return Number.isInteger(instrumentId) && instrumentId >= 0 && instrumentId <= 63
      ? instrumentId
      : null;
  }
  if (typeof instrumentId === 'string') {
    const trimmed = instrumentId.trim();
    if (trimmed.length > 0) {
      const parsed = Number(trimmed);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 63) {
        return parsed;
      }
      const fromPadCode = padIdToInstrumentId(trimmed.toUpperCase());
      if (fromPadCode !== null) return fromPadCode;
    }
  }
  const normalizedPad = normalizePadId(padId);
  return normalizedPad ? padIdToInstrumentId(normalizedPad) : null;
}

export function isValidSubtickIndex(subtickIndex: unknown): subtickIndex is number {
  return (
    typeof subtickIndex === 'number' &&
    Number.isInteger(subtickIndex) &&
    subtickIndex >= 0 &&
    subtickIndex <= 7
  );
}

function resolveNumericPadIds(padIds: readonly string[]): Set<number> {
  const ids = new Set<number>();
  for (const rawId of padIds) {
    const normalized = normalizePadId(rawId);
    if (!normalized) continue;
    const numeric = padIdToInstrumentId(normalized);
    if (numeric !== null && numeric >= 0 && numeric <= 63) {
      ids.add(numeric);
    }
  }
  return ids;
}

function eventMatchesNumericPad(event: StepEvent, targetPadNums: ReadonlySet<number>): boolean {
  if (targetPadNums.has(event.padId)) return true;
  if (typeof event.instrumentId === 'number' && targetPadNums.has(event.instrumentId)) return true;
  return false;
}

function eventMatchesSubtick(event: StepEvent, subtickIndex: number): boolean {
  const rawOffset = typeof event.subTickOffset === 'number' ? event.subTickOffset : 0;
  // MTT 48ths (step 3c) to the held eighth of a step.
  const wrapped = ((Math.round(rawOffset) % MTT_PER_STEP) + MTT_PER_STEP) % MTT_PER_STEP;
  return Math.floor(wrapped / (MTT_PER_STEP / 8)) === subtickIndex;
}

function syncTopLevelFromEvents(
  step: SequencerStepRecord,
  remainingEvents: StepEvent[],
): SequencerStepRecord {
  if (remainingEvents.length > 0) {
    const head = remainingEvents[remainingEvents.length - 1];
    const resolvedInst = head.instrumentId ?? head.padId;
    return {
      ...step,
      note: head.note,
      instrumentId: resolvedInst,
      padId: instrumentIdToPadId(resolvedInst),
      subTickOffset: head.subTickOffset,
      velocity: head.velocity,
      events: remainingEvents,
    };
  }

  return {
    ...step,
    note: '---',
    instrumentId: null,
    padId: null,
    subTickOffset: 0,
    velocity: undefined,
    sliceIndex: undefined,
    events: undefined,
  };
}

/**
 * Determines whether live (Hold Erase + Hold Pad) may mutate sequencer events.
 * Strictly gated off during MST live-only recording or when either hold control is released.
 */
export function canLiveErasePad(state: LivePadEraseState): boolean {
  const normalized = normalizePadId(state.targetPadId);
  const instId = normalized ? padIdToInstrumentId(normalized) : null;
  if (!state.isEraseHeld || !state.isPadHeld || !normalized || instId === null) {
    return false;
  }
  if (state.isRecording && state.activeBus === 'MST') {
    return false;
  }
  return true;
}

export function setEraseHold(
  state: LivePadEraseState,
  isEraseHeld: boolean,
  targetPadId?: string | null,
): LivePadEraseState {
  const held = Boolean(isEraseHeld);
  if (!held) {
    return {
      ...state,
      isEraseHeld: false,
      isPadHeld: false,
      targetPadId: null,
      targetInstrumentId: null,
      adsrResetRequired: false,
    };
  }

  const nextPad =
    targetPadId !== undefined ? normalizePadId(targetPadId) : normalizePadId(state.targetPadId);
  const nextInst = nextPad ? padIdToInstrumentId(nextPad) : null;
  const padChanged = nextPad !== state.targetPadId;

  return {
    ...state,
    isEraseHeld: true,
    targetPadId: nextPad,
    targetInstrumentId: nextInst,
    isPadHeld: padChanged ? false : state.isPadHeld && nextPad !== null,
    adsrResetRequired: false,
  };
}

export function setPadHold(
  state: LivePadEraseState,
  isPadHeld: boolean,
  targetPadId?: string | null,
): LivePadEraseState {
  const held = Boolean(isPadHeld);
  if (!held) {
    return {
      ...state,
      isPadHeld: false,
      targetPadId: null,
      targetInstrumentId: null,
    };
  }

  const nextPad =
    targetPadId !== undefined ? normalizePadId(targetPadId) : normalizePadId(state.targetPadId);
  const nextInst = nextPad ? padIdToInstrumentId(nextPad) : null;

  return {
    ...state,
    isPadHeld: nextPad !== null && nextInst !== null,
    targetPadId: nextPad,
    targetInstrumentId: nextInst,
  };
}

export function setLiveEraseTargetPad(
  state: LivePadEraseState,
  targetPadId: string | null,
): LivePadEraseState {
  const normalized = normalizePadId(targetPadId);
  const instId = normalized ? padIdToInstrumentId(normalized) : null;
  const changed = normalized !== state.targetPadId;

  return {
    ...state,
    targetPadId: normalized,
    targetInstrumentId: instId,
    isPadHeld: changed ? false : state.isPadHeld && normalized !== null,
  };
}

export function syncLiveEraseTransport(
  state: LivePadEraseState,
  params: { isRecording?: boolean; activeBus?: FxBus },
): LivePadEraseState {
  const nextRecording =
    params.isRecording !== undefined ? Boolean(params.isRecording) : state.isRecording;
  const nextBus = params.activeBus ?? state.activeBus;
  const blockedByMst = nextRecording && nextBus === 'MST';

  return {
    ...state,
    isRecording: nextRecording,
    activeBus: nextBus,
    isPadHeld: blockedByMst ? false : state.isPadHeld,
  };
}

/**
 * Erases matching StepEvent entries for the held target pad on `targetStepIndex`
 * while preserving unrelated stacked events and shared step/track FX fields.
 * Rejects invalid subtick indices (must be integer 0..7 when provided).
 */
export function erasePadAtStepAndSubtick(
  state: LivePadEraseState,
  steps: readonly SequencerStepRecord[],
  targetStepIndex: number,
  targetSubtickIndex?: number,
): {
  state: LivePadEraseState;
  steps: SequencerStepRecord[];
  didErase: boolean;
  reason?: 'invalid-subtick' | 'not-armed';
} {
  if (targetSubtickIndex !== undefined && !isValidSubtickIndex(targetSubtickIndex)) {
    return { state, steps: steps.slice(), didErase: false, reason: 'invalid-subtick' };
  }

  if (!canLiveErasePad(state) || !state.targetPadId) {
    return { state, steps: steps.slice(), didErase: false, reason: 'not-armed' };
  }

  const targetNums = resolveNumericPadIds([state.targetPadId]);
  if (targetNums.size === 0) {
    return { state, steps: steps.slice(), didErase: false, reason: 'not-armed' };
  }

  let erasedEvents = 0;
  let erasedSteps = 0;

  const nextSteps = steps.map((step) => {
    if (step.stepIndex !== targetStepIndex) return step;

    const existingEvents = Array.isArray(step.events) ? [...step.events] : [];
    let removedInStep = 0;

    const remainingEvents = existingEvents.filter((ev) => {
      const padMatch = eventMatchesNumericPad(ev, targetNums);
      const subMatch =
        targetSubtickIndex === undefined || eventMatchesSubtick(ev, targetSubtickIndex);
      if (padMatch && subMatch) {
        removedInStep++;
        return false;
      }
      return true;
    });

    const topLevelPadId = resolveInstrumentIndex(step.instrumentId, step.padId);
    const topLevelMatches =
      topLevelPadId !== null &&
      targetNums.has(topLevelPadId) &&
      targetSubtickIndex === undefined;

    if (removedInStep === 0 && !topLevelMatches) {
      return step;
    }

    erasedEvents += removedInStep > 0 ? removedInStep : 1;
    if (remainingEvents.length === 0) {
      erasedSteps++;
    }

    // Shared step/track FX (fx, fx1, fx2, fx3, fxValue, fx2Value, fx3Value) are left to the project controller, which takes the hit's own along.
    return syncTopLevelFromEvents(step, remainingEvents);
  });

  const didErase = erasedEvents > 0 || erasedSteps > 0;
  return {
    didErase,
    steps: nextSteps,
    state: {
      ...state,
      erasedEventCount: state.erasedEventCount + erasedEvents,
      erasedStepCount: state.erasedStepCount + erasedSteps,
    },
  };
}

/**
 * Clears all stacked StepEvent entries and top-level triggers for one or more pads
 * while keeping unrelated pad events and shared step/track FX intact.
 * Signals ADSR reset only when at least one event/step was actually removed.
 */
export function clearPadScope(
  steps: readonly SequencerStepRecord[],
  padIdOrIds: string | readonly string[],
): ClearOperationResult<SequencerStepRecord[]> {
  const padList = Array.isArray(padIdOrIds) ? padIdOrIds : [padIdOrIds as string];
  const targetNums = resolveNumericPadIds(padList);

  if (targetNums.size === 0) {
    return {
      items: steps.slice(),
      clearedCount: 0,
      adsrResetRequired: false,
      adsrDefaults: { ...DEFAULT_ADSR_ENVELOPE },
    };
  }

  let clearedCount = 0;

  const nextSteps = steps.map((step) => {
    const existingEvents = Array.isArray(step.events) ? [...step.events] : [];
    const remainingEvents = existingEvents.filter((ev) => {
      const match = eventMatchesNumericPad(ev, targetNums);
      if (match) clearedCount++;
      return !match;
    });

    const topLevelPadId = resolveInstrumentIndex(step.instrumentId, step.padId);
    const topLevelMatch = topLevelPadId !== null && targetNums.has(topLevelPadId);

    if (existingEvents.length === 0 && topLevelMatch) {
      clearedCount++;
    }

    if (remainingEvents.length === existingEvents.length && !topLevelMatch) {
      return step;
    }

    return syncTopLevelFromEvents(step, remainingEvents);
  });

  return {
    items: nextSteps,
    clearedCount,
    adsrResetRequired: clearedCount > 0,
    adsrDefaults: { ...DEFAULT_ADSR_ENVELOPE },
  };
}

function stepHasAnyData(step: SequencerStepRecord): boolean {
  const hasEvents = Array.isArray(step.events) && step.events.length > 0;
  const hasPadOrInst =
    resolveInstrumentIndex(step.instrumentId, step.padId) !== null;
  const hasNote = Boolean(step.note && step.note !== '---');
  const hasFx = Boolean(
    (step.fx && step.fx !== 'OFF') ||
      (step.fx1 && step.fx1 !== 'OFF') ||
      (step.fx2 && step.fx2 !== 'OFF') ||
      (step.fx3 && step.fx3 !== 'OFF'),
  );
  return hasEvents || hasPadOrInst || hasNote || hasFx;
}

/**
 * Clears steps for `trackIndex` (optionally scoped to `padFilterIds`).
 * Counts actual removed events/steps and avoids mutating already-empty steps.
 */
export function clearTrackScope(
  steps: readonly SequencerStepRecord[],
  trackIndex: number,
  padFilterIds?: readonly string[],
): ClearOperationResult<SequencerStepRecord[]> {
  if (!Number.isInteger(trackIndex) || trackIndex < 0) {
    return {
      items: steps.slice(),
      clearedCount: 0,
      adsrResetRequired: false,
      adsrDefaults: { ...DEFAULT_ADSR_ENVELOPE },
    };
  }

  const padFilter =
    padFilterIds && padFilterIds.length > 0 ? resolveNumericPadIds(padFilterIds) : null;
  let clearedCount = 0;

  const nextSteps = steps.map((step) => {
    if (step.trackIndex !== trackIndex) return step;

    if (padFilter) {
      const existingEvents = Array.isArray(step.events) ? [...step.events] : [];
      let removedEvents = 0;
      const remainingEvents = existingEvents.filter((ev) => {
        const match = eventMatchesNumericPad(ev, padFilter);
        if (match) removedEvents++;
        return !match;
      });

      const topLevelPadId = resolveInstrumentIndex(step.instrumentId, step.padId);
      const topLevelMatch = topLevelPadId !== null && padFilter.has(topLevelPadId);

      if (removedEvents === 0 && !topLevelMatch) {
        return step;
      }

      clearedCount += removedEvents > 0 ? removedEvents : 1;
      return syncTopLevelFromEvents(step, remainingEvents);
    }

    if (!stepHasAnyData(step)) {
      return step;
    }

    const eventCount = Array.isArray(step.events) ? step.events.length : 0;
    clearedCount += eventCount > 0 ? eventCount : 1;

    return {
      ...step,
      padId: null,
      instrumentId: null,
      note: '---',
      subTickOffset: 0,
      velocity: undefined,
      sliceIndex: undefined,
      fx: undefined,
      fxValue: undefined,
      fx1: undefined,
      fx2: undefined,
      fx2Value: undefined,
      fx3: undefined,
      fx3Value: undefined,
      events: undefined,
    };
  });

  return {
    items: nextSteps,
    clearedCount,
    adsrResetRequired: false,
    adsrDefaults: { ...DEFAULT_ADSR_ENVELOPE },
  };
}

function rowHasModulation(row: TableRowRecord): boolean {
  return Boolean(
    (row.pitch !== null && row.pitch !== undefined) ||
      row.reset ||
      (row.fx && row.fx !== 'OFF') ||
      (row.fx2 && row.fx2 !== 'OFF') ||
      (row.fx3 && row.fx3 !== 'OFF') ||
      (row.subTickOffset !== undefined && row.subTickOffset !== 0) ||
      (Array.isArray(row.events) && row.events.length > 0),
  );
}

/**
 * Clears modulation/event entries across Table rows (or matching optional pad IDs)
 * while preserving row `tableStep` and `volume` values and counting actual cleared rows/events.
 */
export function clearTableScope(
  rows: readonly TableRowRecord[],
  padFilterIds?: readonly string[],
): ClearOperationResult<TableRowRecord[]> {
  const padFilter =
    padFilterIds && padFilterIds.length > 0 ? resolveNumericPadIds(padFilterIds) : null;
  let clearedCount = 0;

  const nextRows = rows.map((row): TableRowRecord => {
    if (padFilter) {
      const existingEvents = Array.isArray(row.events) ? [...row.events] : [];
      let removedEvents = 0;
      const remainingEvents = existingEvents.filter((ev) => {
        const match = eventMatchesNumericPad(ev, padFilter);
        if (match) removedEvents++;
        return !match;
      });

      const numericRowPad = resolveInstrumentIndex(
        typeof row.padId === 'number' || typeof row.padId === 'string' ? row.padId : null,
      );
      const rowPadMatch = numericRowPad !== null && padFilter.has(numericRowPad);

      if (removedEvents === 0 && !rowPadMatch) {
        return row;
      }

      clearedCount += removedEvents > 0 ? removedEvents : 1;
      return {
        ...row,
        ...(rowPadMatch ? { padId: null } : {}),
        events: remainingEvents.length > 0 ? remainingEvents : undefined,
      };
    }

    if (!rowHasModulation(row)) {
      return row;
    }

    const eventCount = Array.isArray(row.events) ? row.events.length : 0;
    clearedCount += eventCount > 0 ? eventCount : 1;

    return {
      tableStep: row.tableStep,
      padId: null,
      pitch: null,
      volume: row.volume ?? null,
      reset: false,
      fx: undefined,
      fx2: undefined,
      fx3: undefined,
      subTickOffset: undefined,
      events: undefined,
    };
  });

  return {
    items: nextRows,
    clearedCount,
    adsrResetRequired: false,
    adsrDefaults: { ...DEFAULT_ADSR_ENVELOPE },
  };
}

/**
 * Signals ADSR reset back to default whenever a pad is cleared or a new sample is loaded.
 */
export function resolveAdsrOnPadEvent(
  eventType: 'pad-cleared' | 'sample-loaded' | 'manual-reset',
): { shouldReset: boolean; defaults: AdsrEnvelopeDefaults } {
  const shouldReset =
    eventType === 'pad-cleared' || eventType === 'sample-loaded' || eventType === 'manual-reset';
  return {
    shouldReset,
    defaults: { ...DEFAULT_ADSR_ENVELOPE },
  };
}