/**
 * The phrase cursor (step 4f, owner 2026-12-23): M8-style > and < around the cell being edited, in place
 * of the outlined row. A cell is found by its place: row, column, and part (an FX cell has its
 * command and its value).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { projectController } from '../project/projectController';

interface CursorPlace { row: string; column: number; part: number }
interface CursorBox { left: number; right: number; top: number; height: number }

const INST_COLUMN = 5;
/** Where the cursor goes for a step picked in the nudge lane. */
export const MTT_COLUMN = 1;
const PARTS = '.drag-pick, .nudge-value, button:not([hidden])';

const partsOf = (cell: Element): Element[] => {
  const parts = [...cell.querySelectorAll(PARTS)].filter((part) => !part.parentElement?.closest(PARTS));
  return parts.length > 0 ? parts : [cell];
};

/** The drawn text inside a cell part (its hidden native select left out). */
function textRect(part: Element): { left: number; right: number } | null {
  const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
  let left = Infinity;
  let right = -Infinity;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.parentElement?.closest('select')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (rect.width > 0) { left = Math.min(left, rect.left); right = Math.max(right, rect.right); }
  }
  return right > left ? { left, right } : null;
}

/**
 * `focusedRow`: the step picked by other means (a take, a pad, the nudge lane) and `focusedColumn` its cell; `view`:
 * which rows are on screen (page, open stack).
 */
export function usePhraseCursor(enabled: boolean, focusedRow: number | null, view: string, focusedColumn = INST_COLUMN) {
  const grid = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CursorPlace | null>(null);
  const [box, setBox] = useState<CursorBox | null>(null);
  const [size, setSize] = useState('');
  const [edits, setEdits] = useState(0);
  useEffect(() => projectController.subscribe(() => setEdits((count) => count + 1)), []);

  const onPointerDownCapture = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!enabled || !(event.target instanceof Element)) return;
    const row = event.target.closest('[data-row]');
    if (!(row instanceof HTMLElement) || !row.dataset.row) return;
    const column = [...row.children].findIndex((cell) => cell.contains(event.target instanceof Node ? event.target : null));
    if (column < 0) return;
    const target = event.target;
    const part = Math.max(0, partsOf(row.children[column]).findIndex((item) => item.contains(target)));
    setPlace({ row: row.dataset.row, column, part });
  }, [enabled]);

  const goTo = useCallback((row: number, column: number) => setPlace({ row: String(row), column, part: 0 }), []);

  useEffect(() => {
    if (focusedRow === null) return;
    setPlace((now) => (now && now.row.split('.')[0] === String(focusedRow) ? now : { row: String(focusedRow), column: focusedColumn, part: 0 }));
  }, [focusedRow, focusedColumn]);

  useEffect(() => {
    const element = grid.current;
    if (!enabled || !element) return undefined;
    const observer = new ResizeObserver(() => setSize(`${element.clientWidth}x${element.clientHeight}`));
    observer.observe(element);
    let alive = true;
    document.fonts.ready.then(() => { if (alive) setSize((now) => `${now} `); }).catch(() => undefined);
    return () => { alive = false; observer.disconnect(); };
  }, [enabled]);

  useLayoutEffect(() => {
    const host = grid.current;
    if (!enabled || !host || !place) { setBox(null); return; }
    const row = host.querySelector(`[data-row="${place.row}"]`);
    const cell = row?.children[place.column];
    if (!(row instanceof HTMLElement) || !cell) { setBox(null); return; }
    const parts = partsOf(cell);
    const part = parts[Math.min(place.part, parts.length - 1)];
    const rect = textRect(part) ?? part.getBoundingClientRect();
    const frame = host.getBoundingClientRect();
    // The panel is drawn scaled: measured pixels go back to the grid's own.
    const scale = host.offsetWidth > 0 ? frame.width / host.offsetWidth : 1;
    const partRect = part.getBoundingClientRect();
    const next = {
      left: (rect.left - frame.left) / scale, right: (rect.right - frame.left) / scale,
      top: (partRect.top - frame.top) / scale + host.scrollTop, height: partRect.height / scale,
    };
    setBox((now) => (now && Math.abs(now.left - next.left) + Math.abs(now.right - next.right) + Math.abs(now.top - next.top) + Math.abs(now.height - next.height) < 0.5 ? now : next));
  }, [enabled, place, size, edits, view]);

  return { grid, onPointerDownCapture, box, goTo, column: place?.column ?? null, row: place ? Number(place.row.split('.')[0]) : null };
}
