import { useContext, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { OpenPopups } from '../panel/popups';
import { clearRowScroll } from './rowClear';

/**
 * Scrolls the full phrase so `row` stays above the SOUND and pads popups (step 4j). Returns the extra room
 * (px) to add under the last row, so step F can come up too. A cell being touched is never moved.
 */
export function useRowClear(grid: RefObject<HTMLDivElement | null>, enabled: boolean, row: number | null, page: number): number {
  const popups = useContext(OpenPopups);
  const [spare, setSpare] = useState(0);
  const handled = useRef('');
  useLayoutEffect(() => {
    const host = grid.current;
    const covers = enabled && popups && host ? [...(host.closest('.menu')?.querySelectorAll('.soundpop, .padpop') ?? [])] : [];
    if (!host || covers.length === 0) {
      handled.current = '';
      if (spare !== 0) setSpare(0);
      return;
    }
    const frame = host.getBoundingClientRect();
    const scale = host.offsetWidth > 0 ? frame.width / host.offsetWidth : 1;
    const header = host.querySelector('.phrase-grid-header');
    const headerHeight = header instanceof HTMLElement ? header.offsetHeight : 0;
    const top = Math.min(frame.bottom, ...covers.map((cover) => cover.getBoundingClientRect().top));
    const free = (top - frame.top) / scale - headerHeight;
    const covered = Math.max(0, Math.round((frame.bottom - top) / scale));
    if (covered !== spare) { setSpare(covered); return; }
    const element = row === null ? null : host.querySelector(`[data-row="${row}"]`);
    const key = `${popups}|${row}|${page}|${Math.round(free)}`;
    if (!(element instanceof HTMLElement) || handled.current === key || host.querySelector(':active')) return;
    // Whole rows only, so none shows half cut under the header.
    const rows = Math.max(1, Math.floor(free / Math.max(1, element.offsetHeight))) * element.offsetHeight;
    handled.current = key;
    host.scrollTop = clearRowScroll({ rowTop: element.offsetTop, rowHeight: element.offsetHeight, scrollTop: host.scrollTop, header: headerHeight, free: rows });
  });
  return spare;
}
