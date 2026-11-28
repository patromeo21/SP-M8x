/**
 * SP-M8x Hybrid Music Production Suite
 * table/tableWindowState.ts — 128-step Table windowing (16 rows/page),
 * exact trigger/pause/transport-latched tick resolution with an 8-tick
 * framing highlight window and distinct exact-latched-tick marker,
 * plus independent scroll-settle tick snap helpers.
 * (Subtick magnifier retired per Section 4.)
 */

export const TABLE_TOTAL_STEPS = 128;
export const TABLE_PAGE_SIZE = 16;
export const TABLE_TOTAL_PAGES = Math.ceil(TABLE_TOTAL_STEPS / TABLE_PAGE_SIZE); // 8 pages (0..7)
export const FOCUSED_EIGHT_TICK_SPAN = 8;
export const MIN_MICRO_STEP_OFFSET = -8;
export const MAX_MICRO_STEP_OFFSET = 8;

export type EightTickHighlightSource =
  | 'none'
  | 'phrase-focus'
  | 'paused-trigger'
  | 'playback-trigger'
  | 'transport-cursor';

export interface LatchedMicroOffsetIndicator {
  phraseStepIndex: number;
  subTick: number; // 0..7
  microOffset: number; // Clamped to [-8, +8]
  exactLatchedTick: number; // Clamped to [0, 127] — exact target tick
  latchedTableStep: number; // Clamped to [0, 127] — exact target tick alias for compatibility
  latchedPageIndex: number; // Clamped to [0, 7]
}

export interface FocusedEightTickWindow {
  /** Exact latched tick (0..127) corresponding to stepIndex * 8 + subTick + microOffset */
  exactLatchedTick: number;
  /** Framing 8-tick window bounds (0..127) around the exact latched tick */
  startTick: number;
  endTick: number;
  source: EightTickHighlightSource;
}

export interface TableWindowState {
  tableId: string | null;
  pageIndex: number; // 0..7
  followPlayhead: boolean;
  /** Independent vertical-scroll / row-selection snap state across the 128-tick table */
  anchorTableStep: number | null; // 0..127
  latchedStep: number | null; // 0..127
  /** Trigger/pause/playback/transport-driven 8-tick framing window + exact latched tick */
  focusedEightWindow: FocusedEightTickWindow | null;
  latchedIndicator: LatchedMicroOffsetIndicator | null;
}

export function clampTableStep(step: number): number {
  if (!Number.isFinite(step)) return 0;
  return Math.max(0, Math.min(TABLE_TOTAL_STEPS - 1, Math.trunc(step)));
}

export function clampSubTick(subTick: number): number {
  if (!Number.isFinite(subTick)) return 0;
  return Math.max(0, Math.min(7, Math.trunc(subTick)));
}

export function clampTablePageIndex(pageIndex: number): number {
  if (!Number.isFinite(pageIndex)) return 0;
  return Math.max(0, Math.min(TABLE_TOTAL_PAGES - 1, Math.trunc(pageIndex)));
}

export function clampMicroStepOffset(offset: number): number {
  if (!Number.isFinite(offset)) return 0;
  return Math.max(MIN_MICRO_STEP_OFFSET, Math.min(MAX_MICRO_STEP_OFFSET, Math.trunc(offset)));
}

export function getPageStepRange(pageIndex: number): {
  pageIndex: number;
  startStep: number;
  endStep: number;
} {
  const safePage = clampTablePageIndex(pageIndex);
  const startStep = safePage * TABLE_PAGE_SIZE;
  const endStep = Math.min(TABLE_TOTAL_STEPS - 1, startStep + TABLE_PAGE_SIZE - 1);
  return { pageIndex: safePage, startStep, endStep };
}

export function getPageSlice<T>(items: readonly T[], pageIndex: number): T[] {
  const { startStep, endStep } = getPageStepRange(pageIndex);
  return items.slice(startStep, endStep + 1);
}

/**
 * Exact target math:
 *   clamp(stepIndex * stepsPerPhraseStep + subTick + microOffset, 0, 127)
 * Example: stepIndex = 8 (9th step), subTick = 0, microOffset = -3, scale = 8
 *   -> clamp(64 + 0 - 3, 0, 127) = 61 (0-based tick 61 -> row "062").
 */
export function computeLatchedTableStep(
  phraseStepIndex: number,
  microOffset: number,
  stepsPerPhraseStep: number = 8,
  subTick: number = 0,
): number {
  const safePhraseStep = Math.max(0, Number.isFinite(phraseStepIndex) ? Math.trunc(phraseStepIndex) : 0);
  const safeSubTick = clampSubTick(subTick);
  const safeOffset = clampMicroStepOffset(microOffset);
  const safeScale = Math.max(1, Number.isFinite(stepsPerPhraseStep) ? Math.trunc(stepsPerPhraseStep) : 8);
  const exactTick = safePhraseStep * safeScale + safeSubTick + safeOffset;
  return clampTableStep(exactTick);
}

/**
 * Computes an 8-tick highlight window framing `exactTick` (0..127) while
 * preserving `exactLatchedTick` so the exact triggered/offset tick can be
 * marked distinctly inside the 8-tick window.
 */
export function computeFocusedEightTickWindow(
  exactTick: number | null,
  microOffset: number = 0,
  source: EightTickHighlightSource = 'phrase-focus',
  rawBaseTick?: number,
): FocusedEightTickWindow | null {
  if (exactTick === null || !Number.isFinite(exactTick)) {
    return null;
  }
  const safeOffset = clampMicroStepOffset(microOffset);
  const resolvedExactTick =
    typeof rawBaseTick === 'number' && Number.isFinite(rawBaseTick)
      ? clampTableStep(Math.trunc(rawBaseTick) + safeOffset)
      : clampTableStep(exactTick);

  // Frame the 8-tick window around the exact latched tick while staying inside [0, 127]
  const startTick = Math.max(
    0,
    Math.min(
      TABLE_TOTAL_STEPS - FOCUSED_EIGHT_TICK_SPAN,
      resolvedExactTick - Math.floor(FOCUSED_EIGHT_TICK_SPAN / 2),
    ),
  );
  const endTick = Math.min(TABLE_TOTAL_STEPS - 1, startTick + FOCUSED_EIGHT_TICK_SPAN - 1);

  return {
    exactLatchedTick: resolvedExactTick,
    startTick,
    endTick,
    source,
  };
}

export function createInitialTableWindowState(tableId: string | null = null): TableWindowState {
  return {
    tableId,
    pageIndex: 0,
    followPlayhead: true,
    anchorTableStep: null,
    latchedStep: null,
    focusedEightWindow: null,
    latchedIndicator: null,
  };
}

export function setTablePage(state: TableWindowState, nextPageIndex: number): TableWindowState {
  const clampedPage = clampTablePageIndex(nextPageIndex);
  return {
    ...state,
    pageIndex: clampedPage,
    followPlayhead: false,
  };
}

/**
 * Updates the 8-tick framing window + exact latched tick for pause, playback
 * trigger snap, or transport cursor fallback without disturbing independent
 * scroll-snap state.
 */
export function syncEightTickCursorHighlight(
  state: TableWindowState,
  params: {
    isPlaying: boolean;
    isPaused: boolean;
    transportTick: number | null;
    triggeredStepIndex?: number | null;
    triggeredSubTick?: number | null;
    triggeredMicroOffset?: number;
    syncPage?: boolean;
  },
): TableWindowState {
  if (!params.isPlaying && !params.isPaused) {
    return state;
  }

  const hasTriggeredStep =
    typeof params.triggeredStepIndex === 'number' &&
    Number.isFinite(params.triggeredStepIndex) &&
    params.triggeredStepIndex >= 0;

  let nextWindow: FocusedEightTickWindow | null = null;
  let nextIndicator: LatchedMicroOffsetIndicator | null = null;

  if (hasTriggeredStep) {
    const safeStep = Math.max(0, Math.trunc(params.triggeredStepIndex!));
    const safeSubTick = clampSubTick(params.triggeredSubTick ?? 0);
    const safeOffset = clampMicroStepOffset(params.triggeredMicroOffset ?? 0);
    const exactTick = computeLatchedTableStep(safeStep, safeOffset, FOCUSED_EIGHT_TICK_SPAN, safeSubTick);
    const nextSource: EightTickHighlightSource = params.isPaused ? 'paused-trigger' : 'playback-trigger';
    nextWindow = computeFocusedEightTickWindow(exactTick, 0, nextSource);
    const latchedPageIndex = Math.floor(exactTick / TABLE_PAGE_SIZE);
    nextIndicator = {
      phraseStepIndex: safeStep,
      subTick: safeSubTick,
      microOffset: safeOffset,
      exactLatchedTick: exactTick,
      latchedTableStep: exactTick,
      latchedPageIndex,
    };
  } else if (
    typeof params.transportTick === 'number' &&
    Number.isFinite(params.transportTick) &&
    params.transportTick >= 0
  ) {
    const cursorTick = clampTableStep(params.transportTick);
    nextWindow = computeFocusedEightTickWindow(cursorTick, 0, 'transport-cursor');
    nextIndicator = null;
  }

  if (!nextWindow) return state;

  const targetPage =
    params.syncPage && state.followPlayhead
      ? clampTablePageIndex(Math.floor(nextWindow.exactLatchedTick / TABLE_PAGE_SIZE))
      : state.pageIndex;

  const prevWin = state.focusedEightWindow;
  const prevInd = state.latchedIndicator;
  const unchanged =
    prevWin?.exactLatchedTick === nextWindow.exactLatchedTick &&
    prevWin?.startTick === nextWindow.startTick &&
    prevWin?.endTick === nextWindow.endTick &&
    prevWin?.source === nextWindow.source &&
    prevInd?.phraseStepIndex === nextIndicator?.phraseStepIndex &&
    prevInd?.subTick === nextIndicator?.subTick &&
    prevInd?.microOffset === nextIndicator?.microOffset &&
    prevInd?.exactLatchedTick === nextIndicator?.exactLatchedTick &&
    state.pageIndex === targetPage;

  if (unchanged) return state;

  return {
    ...state,
    pageIndex: targetPage,
    focusedEightWindow: nextWindow,
    latchedIndicator: nextIndicator,
  };
}

export function syncPlayheadToTableWindow(
  state: TableWindowState,
  activeTick: number,
  isPlaying: boolean,
): TableWindowState {
  if (!isPlaying || !state.followPlayhead) return state;
  const safeTick = clampTableStep(activeTick);
  const cursorWindow = computeFocusedEightTickWindow(safeTick, 0, 'transport-cursor');
  const targetPage = Math.floor(safeTick / TABLE_PAGE_SIZE);

  if (
    targetPage === state.pageIndex &&
    state.focusedEightWindow?.exactLatchedTick === cursorWindow?.exactLatchedTick &&
    state.focusedEightWindow?.startTick === cursorWindow?.startTick &&
    state.focusedEightWindow?.endTick === cursorWindow?.endTick &&
    state.focusedEightWindow?.source === 'transport-cursor'
  ) {
    return state;
  }

  return {
    ...state,
    pageIndex: targetPage,
    focusedEightWindow: cursorWindow,
  };
}

/**
 * Latches a Table row/window to a Phrase step + subtick (0..7) + micro-step
 * offset (-8..+8) using `clamp(stepIndex * 8 + subTick + microOffset, 0, 127)`,
 * frames it with an 8-tick window, and brings the target 16-row page into view
 * unless `options.preservePage` is set.
 */
export function latchTableRowToMicroOffset(
  state: TableWindowState,
  phraseStepIndex: number,
  microOffset: number,
  stepsPerPhraseStep: number = 8,
  options: { preservePage?: boolean; subTick?: number } = {},
): TableWindowState {
  const safePhraseStep = Math.max(0, Number.isFinite(phraseStepIndex) ? Math.trunc(phraseStepIndex) : 0);
  const safeSubTick = clampSubTick(options.subTick ?? 0);
  const safeOffset = clampMicroStepOffset(microOffset);
  const exactLatchedTick = computeLatchedTableStep(
    safePhraseStep,
    safeOffset,
    stepsPerPhraseStep,
    safeSubTick,
  );
  const focusedEightWindow = computeFocusedEightTickWindow(
    exactLatchedTick,
    0,
    'phrase-focus',
  );
  const latchedPageIndex = Math.floor(exactLatchedTick / TABLE_PAGE_SIZE);

  return {
    ...state,
    pageIndex: options.preservePage ? state.pageIndex : latchedPageIndex,
    followPlayhead: false,
    anchorTableStep: exactLatchedTick,
    latchedStep: exactLatchedTick,
    focusedEightWindow,
    latchedIndicator: {
      phraseStepIndex: safePhraseStep,
      subTick: safeSubTick,
      microOffset: safeOffset,
      exactLatchedTick,
      latchedTableStep: exactLatchedTick,
      latchedPageIndex,
    },
  };
}

/**
 * Snaps/latches to the nearest tick row when vertical scrolling or cascade
 * movement settles across the 128-tick table, independently of the 8-tick
 * trigger/transport framing window.
 */
export function snapTableWindowToTick(
  state: TableWindowState,
  tick: number,
  options: { syncPage?: boolean } = {},
): TableWindowState {
  const safeTick = clampTableStep(tick);
  const nextPage = options.syncPage ? Math.floor(safeTick / TABLE_PAGE_SIZE) : state.pageIndex;

  return {
    ...state,
    pageIndex: clampTablePageIndex(nextPage),
    followPlayhead: false,
    anchorTableStep: safeTick,
    latchedStep: safeTick,
    latchedIndicator: state.latchedIndicator
      ? {
          ...state.latchedIndicator,
          exactLatchedTick: safeTick,
          latchedTableStep: safeTick,
          latchedPageIndex: clampTablePageIndex(nextPage),
        }
      : null,
  };
}