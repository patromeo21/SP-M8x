/**
 * SP-M8x Hybrid Music Production Suite
 * table/tableWindowState.ts — 128-step Table windowing (16 rows/page),
 * trigger/pause/transport-following 8-tick cursor highlight window,
 * and independent vertical scroll-stop tick snap/latch helpers.
 * (Subtick magnifier retired per Section 4.)
 */

export const TABLE_TOTAL_STEPS = 128;
export const TABLE_PAGE_SIZE = 16;
export const TABLE_TOTAL_PAGES = Math.ceil(TABLE_TOTAL_STEPS / TABLE_PAGE_SIZE); // 8 pages (0..7)
export const FOCUSED_EIGHT_TICK_SPAN = 8;
export const MIN_MICRO_STEP_OFFSET = -8;
export const MAX_MICRO_STEP_OFFSET = 8;

export type EightTickHighlightSource = 'none' | 'phrase-focus' | 'paused-trigger' | 'playback-trigger' | 'transport-cursor';

export interface LatchedMicroOffsetIndicator {
  phraseStepIndex: number;
  microOffset: number; // Clamped to [-8, +8]
  latchedTableStep: number; // Clamped to [0, 127]
  latchedPageIndex: number; // Clamped to [0, 7]
}

export interface FocusedEightTickWindow {
  startTick: number; // 0..120
  endTick: number; // 7..127
  source: EightTickHighlightSource;
}

export interface TableWindowState {
  tableId: string | null;
  pageIndex: number; // 0..7
  followPlayhead: boolean;
  /** Independent vertical-scroll / row-selection snap state across the 128-tick table */
  anchorTableStep: number | null; // 0..127
  latchedStep: number | null; // 0..127
  /** Trigger/pause/playback/transport-driven 8-tick cursor highlight window */
  focusedEightWindow: FocusedEightTickWindow | null;
  latchedIndicator: LatchedMicroOffsetIndicator | null;
}

export function clampTableStep(step: number): number {
  if (!Number.isFinite(step)) return 0;
  return Math.max(0, Math.min(TABLE_TOTAL_STEPS - 1, Math.trunc(step)));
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
 * Computes where a Phrase step + micro-step offset (-8..+8) lands on the 128-step Table
 * without mutating underlying audio clock/scheduling math.
 */
export function computeLatchedTableStep(
  phraseStepIndex: number,
  microOffset: number,
  stepsPerPhraseStep: number = 8,
): number {
  const safePhraseStep = Math.max(0, Number.isFinite(phraseStepIndex) ? Math.trunc(phraseStepIndex) : 0);
  const safeOffset = clampMicroStepOffset(microOffset);
  const safeScale = Math.max(1, Number.isFinite(stepsPerPhraseStep) ? Math.trunc(stepsPerPhraseStep) : 8);
  const baseTableStep = safePhraseStep * safeScale;
  return clampTableStep(baseTableStep + safeOffset);
}

/**
 * Computes an 8-tick highlight window anchored at `anchorTick` plus any
 * -8..+8 micro-step offset shift.
 */
export function computeFocusedEightTickWindow(
  anchorTick: number | null,
  microOffset: number = 0,
  source: EightTickHighlightSource = 'phrase-focus',
): FocusedEightTickWindow | null {
  if (anchorTick === null || !Number.isFinite(anchorTick)) {
    return null;
  }
  const safeAnchor = clampTableStep(anchorTick);
  const safeOffset = clampMicroStepOffset(microOffset);
  const shiftedTick = clampTableStep(safeAnchor + safeOffset);
  const startTick = Math.max(
    0,
    Math.min(TABLE_TOTAL_STEPS - FOCUSED_EIGHT_TICK_SPAN, shiftedTick),
  );
  const endTick = Math.min(TABLE_TOTAL_STEPS - 1, startTick + FOCUSED_EIGHT_TICK_SPAN - 1);
  return { startTick, endTick, source };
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
 * Updates the 8-tick cursor highlight window for pause, playback trigger snap,
 * or transport cursor fallback without disturbing independent scroll-snap state.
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
  let nextSource: EightTickHighlightSource = 'transport-cursor';

  if (hasTriggeredStep) {
    const subTick =
      typeof params.triggeredSubTick === 'number' && Number.isFinite(params.triggeredSubTick)
        ? Math.max(0, Math.min(7, Math.trunc(params.triggeredSubTick)))
        : 0;
    const baseTick = clampTableStep(Math.trunc(params.triggeredStepIndex!) * FOCUSED_EIGHT_TICK_SPAN + subTick);
    nextSource = params.isPaused ? 'paused-trigger' : 'playback-trigger';
    nextWindow = computeFocusedEightTickWindow(baseTick, params.triggeredMicroOffset ?? 0, nextSource);
  } else if (typeof params.transportTick === 'number' && Number.isFinite(params.transportTick) && params.transportTick >= 0) {
    const cursorTick = clampTableStep(params.transportTick);
    nextSource = 'transport-cursor';
    nextWindow = computeFocusedEightTickWindow(cursorTick, 0, nextSource);
  }

  if (!nextWindow) return state;

  const targetPage = params.syncPage && state.followPlayhead
    ? clampTablePageIndex(Math.floor(nextWindow.startTick / TABLE_PAGE_SIZE))
    : state.pageIndex;

  const unchanged =
    state.focusedEightWindow?.startTick === nextWindow.startTick &&
    state.focusedEightWindow?.endTick === nextWindow.endTick &&
    state.focusedEightWindow?.source === nextWindow.source &&
    state.pageIndex === targetPage;

  if (unchanged) return state;

  return {
    ...state,
    pageIndex: targetPage,
    focusedEightWindow: nextWindow,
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
 * Latches a Table row/window to a Phrase step + micro-step offset (-8..+8),
 * updates the 8-tick highlight window to follow the offset, and brings the
 * target 16-row page into view unless `options.preservePage` is set.
 */
export function latchTableRowToMicroOffset(
  state: TableWindowState,
  phraseStepIndex: number,
  microOffset: number,
  stepsPerPhraseStep: number = 8,
  options: { preservePage?: boolean } = {},
): TableWindowState {
  const safePhraseStep = Math.max(0, Number.isFinite(phraseStepIndex) ? Math.trunc(phraseStepIndex) : 0);
  const safeOffset = clampMicroStepOffset(microOffset);
  const safeScale = Math.max(1, Number.isFinite(stepsPerPhraseStep) ? Math.trunc(stepsPerPhraseStep) : 8);
  const anchorTableStep = clampTableStep(safePhraseStep * safeScale);
  const focusedEightWindow = computeFocusedEightTickWindow(anchorTableStep, safeOffset, 'phrase-focus');
  const latchedTableStep = focusedEightWindow
    ? focusedEightWindow.startTick
    : computeLatchedTableStep(safePhraseStep, safeOffset, safeScale);
  const latchedPageIndex = Math.floor(latchedTableStep / TABLE_PAGE_SIZE);

  return {
    ...state,
    pageIndex: options.preservePage ? state.pageIndex : latchedPageIndex,
    followPlayhead: false,
    anchorTableStep,
    latchedStep: latchedTableStep,
    focusedEightWindow,
    latchedIndicator: {
      phraseStepIndex: safePhraseStep,
      microOffset: safeOffset,
      latchedTableStep,
      latchedPageIndex,
    },
  };
}

/**
 * Snaps/latches to the nearest tick row when vertical scrolling or cascade
 * movement settles across the 128-tick table, independently of the 8-tick
 * trigger/transport cursor highlight window.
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
          latchedTableStep: safeTick,
          latchedPageIndex: clampTablePageIndex(nextPage),
        }
      : null,
  };
}