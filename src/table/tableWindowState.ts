/**
 * SP-M8x Hybrid Music Production Suite
 * table/tableWindowState.ts — 512-tick (4 x 128) Table windowing (16 rows/page, 32 pages),
 * single-instance subtick magnifier (2 before + 0..7 + 2 after),
 * and Phrase micro-step (-8..+8) latched Table row indicator helpers
 */

export const TABLE_BLOCK_SIZE = 128;
export const TABLE_BLOCK_COUNT = 4;
export const TABLE_TOTAL_STEPS = TABLE_BLOCK_SIZE * TABLE_BLOCK_COUNT; // 512 ticks (4 x 128)
export const TABLE_PAGE_SIZE = 16;
export const TABLE_TOTAL_PAGES = Math.ceil(TABLE_TOTAL_STEPS / TABLE_PAGE_SIZE); // 32 pages (0..31)
export const MIN_MICRO_STEP_OFFSET = -8;
export const MAX_MICRO_STEP_OFFSET = 8;

/**
 * Fixed local subtick inspection window: 2 before + 0..7 + 2 after (12 offsets).
 */
export const SUBTICK_MAGNIFIER_OFFSETS = [-2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
export type SubtickMagnifierOffset = (typeof SUBTICK_MAGNIFIER_OFFSETS)[number];

export interface ViewportRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width?: number;
  height?: number;
}

export interface TableMagnifierState {
  isOpen: boolean;
  anchorStep: number;
  anchorRect: ViewportRect | null;
  position: { left: number; top: number } | null;
}

export interface TableWindowState {
  pageIndex: number;
  cursorStep: number;
  anchorTableStep: number | null;
  latchedTableStep: number | null;
  latchedOffset: number | null;
  magnifier: TableMagnifierState;
}

export function clampMicroStepOffset(offset: number): number {
  if (!Number.isFinite(offset)) return 0;
  return Math.max(MIN_MICRO_STEP_OFFSET, Math.min(MAX_MICRO_STEP_OFFSET, Math.round(offset)));
}

export function getEffectiveTableStepCount(totalSteps?: number): number {
  if (typeof totalSteps === 'number' && Number.isFinite(totalSteps) && totalSteps > 0) {
    return Math.max(TABLE_PAGE_SIZE, Math.floor(totalSteps));
  }
  return TABLE_TOTAL_STEPS;
}

export function getEffectiveTablePageCount(totalSteps?: number): number {
  return Math.max(1, Math.ceil(getEffectiveTableStepCount(totalSteps) / TABLE_PAGE_SIZE));
}

export function clampTableStep(step: number, totalSteps?: number): number {
  const maxStep = Math.max(0, getEffectiveTableStepCount(totalSteps) - 1);
  if (!Number.isFinite(step)) return 0;
  return Math.max(0, Math.min(maxStep, Math.floor(step)));
}

export function clampTablePageIndex(pageIndex: number, totalSteps?: number): number {
  const maxPage = Math.max(0, getEffectiveTablePageCount(totalSteps) - 1);
  if (!Number.isFinite(pageIndex)) return 0;
  return Math.max(0, Math.min(maxPage, Math.floor(pageIndex)));
}

export function getTableBlockIndex(step: number): number {
  const clamped = clampTableStep(step);
  return Math.max(0, Math.min(TABLE_BLOCK_COUNT - 1, Math.floor(clamped / TABLE_BLOCK_SIZE)));
}

export function createInitialTableWindowState(initialStep = 0): TableWindowState {
  const clampedStep = clampTableStep(initialStep);
  return {
    pageIndex: clampTablePageIndex(Math.floor(clampedStep / TABLE_PAGE_SIZE)),
    cursorStep: clampedStep,
    anchorTableStep: null,
    latchedTableStep: null,
    latchedOffset: null,
    magnifier: {
      isOpen: false,
      anchorStep: clampedStep,
      anchorRect: null,
      position: null,
    },
  };
}

export function setTablePage(
  state: TableWindowState,
  nextPageIndex: number,
  totalSteps?: number,
): TableWindowState {
  const pageIndex = clampTablePageIndex(nextPageIndex, totalSteps);
  const pageStart = pageIndex * TABLE_PAGE_SIZE;
  const pageEnd = Math.min(getEffectiveTableStepCount(totalSteps) - 1, pageStart + TABLE_PAGE_SIZE - 1);
  const cursorStep =
    state.cursorStep < pageStart || state.cursorStep > pageEnd ? pageStart : state.cursorStep;
  return {
    ...state,
    pageIndex,
    cursorStep,
  };
}

export function snapTableWindowToTick(
  state: TableWindowState,
  tick: number,
  totalSteps?: number,
): TableWindowState {
  const clampedTick = clampTableStep(tick, totalSteps);
  const pageIndex = clampTablePageIndex(Math.floor(clampedTick / TABLE_PAGE_SIZE), totalSteps);
  return {
    ...state,
    pageIndex,
    cursorStep: clampedTick,
    anchorTableStep: clampedTick,
  };
}

export function syncPlayheadToTableWindow(
  state: TableWindowState,
  playheadTick: number,
  followPlayhead = true,
  totalSteps?: number,
): TableWindowState {
  if (playheadTick < 0 || !Number.isFinite(playheadTick)) return state;
  const clampedTick = clampTableStep(playheadTick, totalSteps);
  if (!followPlayhead) {
    return {
      ...state,
      cursorStep: clampedTick,
    };
  }
  const pageIndex = clampTablePageIndex(Math.floor(clampedTick / TABLE_PAGE_SIZE), totalSteps);
  return {
    ...state,
    pageIndex,
    cursorStep: clampedTick,
  };
}

export function computeLatchedTableStep(
  phraseStepIndex: number,
  microStepOffset: number,
  subticksPerStep = 8,
  totalSteps?: number,
): { stepIndex: number; offset: number; pageIndex: number } {
  const safeSubticksPerStep = Math.max(1, Math.floor(subticksPerStep));
  const safePhraseStep = Math.max(0, Math.floor(Number.isFinite(phraseStepIndex) ? phraseStepIndex : 0));
  const offset = clampMicroStepOffset(microStepOffset);
  const rawTick = safePhraseStep * safeSubticksPerStep + offset;
  const stepIndex = clampTableStep(rawTick, totalSteps);
  const pageIndex = clampTablePageIndex(Math.floor(stepIndex / TABLE_PAGE_SIZE), totalSteps);
  return { stepIndex, offset, pageIndex };
}

export function latchTableRowToMicroOffset(
  state: TableWindowState,
  phraseStepIndex: number,
  microStepOffset: number,
  subticksPerStep = 8,
  totalSteps?: number,
): TableWindowState {
  const latched = computeLatchedTableStep(phraseStepIndex, microStepOffset, subticksPerStep, totalSteps);
  return {
    ...state,
    pageIndex: latched.pageIndex,
    cursorStep: latched.stepIndex,
    anchorTableStep: latched.stepIndex,
    latchedTableStep: latched.stepIndex,
    latchedOffset: latched.offset,
  };
}

export function computeFocusedEightTickWindow(
  centerStep: number,
  totalSteps?: number,
): { start: number; end: number; ticks: number[] } {
  const maxSteps = getEffectiveTableStepCount(totalSteps);
  const clampedCenter = clampTableStep(centerStep, maxSteps);
  const windowSize = Math.min(8, maxSteps);
  const start = Math.max(0, Math.min(maxSteps - windowSize, clampedCenter - Math.floor(windowSize / 2)));
  const end = Math.min(maxSteps - 1, start + windowSize - 1);
  const ticks: number[] = [];
  for (let t = start; t <= end; t++) ticks.push(t);
  return { start, end, ticks };
}

export function syncEightTickCursorHighlight(
  cursorStep: number,
  totalSteps?: number,
): { start: number; end: number; activeStep: number; ticks: number[] } {
  const activeStep = clampTableStep(cursorStep, totalSteps);
  const win = computeFocusedEightTickWindow(activeStep, totalSteps);
  return {
    ...win,
    activeStep,
  };
}

export function buildMagnifierSubticks(
  anchorStep: number,
  totalSteps?: number,
): Array<{ tick: number; relOffset: number; inBounds: boolean }> {
  const maxSteps = getEffectiveTableStepCount(totalSteps);
  const base = Math.floor(Number.isFinite(anchorStep) ? anchorStep : 0);
  return SUBTICK_MAGNIFIER_OFFSETS.map((relOffset) => {
    const tick = base + relOffset;
    return {
      tick,
      relOffset,
      inBounds: tick >= 0 && tick < maxSteps,
    };
  });
}

export function clampPopoverPosition(
  anchorRect: ViewportRect | null,
  viewport: { width: number; height: number },
  popoverSize = { width: 220, height: 180 },
  margin = 8,
): { left: number; top: number } {
  const vw = Math.max(240, viewport.width);
  const vh = Math.max(240, viewport.height);
  if (!anchorRect) {
    return {
      left: Math.max(margin, vw - popoverSize.width - margin),
      top: Math.max(margin, Math.round((vh - popoverSize.height) / 2)),
    };
  }
  const preferredRight = anchorRect.right + margin;
  const fallbackLeft = anchorRect.left - popoverSize.width - margin;
  const left =
    preferredRight + popoverSize.width <= vw - margin
      ? preferredRight
      : Math.max(margin, Math.min(vw - popoverSize.width - margin, fallbackLeft));
  const top = Math.max(
    margin,
    Math.min(vh - popoverSize.height - margin, anchorRect.top),
  );
  return { left, top };
}

export function openSubtickMagnifier(
  state: TableWindowState,
  anchorStep: number,
  anchorRect: ViewportRect | null = null,
  viewport = { width: 1024, height: 768 },
  totalSteps?: number,
): TableWindowState {
  const clampedStep = clampTableStep(anchorStep, totalSteps);
  return {
    ...state,
    pageIndex: clampTablePageIndex(Math.floor(clampedStep / TABLE_PAGE_SIZE), totalSteps),
    cursorStep: clampedStep,
    magnifier: {
      isOpen: true,
      anchorStep: clampedStep,
      anchorRect,
      position: clampPopoverPosition(anchorRect, viewport),
    },
  };
}

export function closeMagnifier(state: TableWindowState): TableWindowState {
  if (!state.magnifier.isOpen) return state;
  return {
    ...state,
    magnifier: {
      ...state.magnifier,
      isOpen: false,
    },
  };
}