/**
 * Live sub-tick position for the screen (cursor jitter fix J1, 2026-12-08).
 *
 * The sub-tick changes 8 times per step. Keeping it in the dashboard's React state redrew the
 * whole screen (phrase rows, pad panel) 8 times per step just to update the SUB readout, which
 * made the cursor stutter when many hits landed at once. It now lives in this tiny store, and
 * only the pieces that show or need it subscribe.
 */
import { useSyncExternalStore } from 'react';

let current = 0;
const listeners = new Set<() => void>();

export function setDisplaySubtick(subtick: number): void {
  if (subtick === current) return;
  current = subtick;
  listeners.forEach((listener) => listener());
}

export function getDisplaySubtick(): number {
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** React hook: re-renders only the component that calls it when the sub-tick changes. */
export function useDisplaySubtick(): number {
  return useSyncExternalStore(subscribe, getDisplaySubtick, getDisplaySubtick);
}
