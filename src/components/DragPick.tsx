import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DRAG_START_PX } from './hex';
import { dragChoice } from './dragChoice';

/**
 * A list cell drawn as short LCD text (owner 2026-12-22). The native picker lies invisible on top:
 * - tap opens it, exactly as before;
 * - hold and drag up / down moves through `choices` and saves once on release (one undo step).
 * `hold` is for scrolling lists: a quick swipe still scrolls, a short hold first makes it a drag.
 */
const HOLD_MS = 180;

export interface DragPickProps {
  /** The short text for a value, e.g. "ECH". */
  format: (value: string) => string;
  value: string;
  filled: boolean;
  /** What a drag moves through; empty turns dragging off (tap still works). */
  choices: readonly string[];
  /** Where a drag starts from when the value is not in `choices`. */
  startAt?: string;
  onPick: (value: string) => void;
  /** Called for each entry passed while dragging (e.g. to show its help line). */
  onPreview?: (value: string) => void;
  hold?: boolean;
  /** The native select. */
  children: ReactNode;
}

interface Gesture { id: number; y: number; armed: boolean; dragging: boolean; timer: number | null }

export function DragPick({ format, value, filled, choices, startAt, onPick, onPreview, hold = false, children }: DragPickProps) {
  const root = useRef<HTMLSpanElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const picked = useRef<string | null>(null);
  const mouse = useRef(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [live, setLive] = useState(false);

  const stop = () => {
    const g = gesture.current;
    if (g?.timer != null) window.clearTimeout(g.timer);
    gesture.current = null;
    picked.current = null;
    setPreview(null);
    setLive(false);
  };
  useEffect(() => () => { if (gesture.current?.timer != null) window.clearTimeout(gesture.current.timer); }, []);

  // Once a hold has armed the cell, the list under it must not scroll. React's touch listeners are
  // passive, so this one is added by hand.
  useEffect(() => {
    const el = root.current;
    if (!el || !hold) return undefined;
    const block = (event: TouchEvent) => { if (gesture.current?.armed && event.cancelable) event.preventDefault(); };
    el.addEventListener('touchmove', block, { passive: false });
    return () => el.removeEventListener('touchmove', block);
  }, [hold]);

  const shown = preview ?? value;
  return (
    <span ref={root} className="drag-pick" data-filled={(preview !== null ? true : filled) ? 'true' : undefined} data-live={live ? 'true' : undefined}
      style={{ touchAction: hold || choices.length === 0 ? 'pan-y' : 'none' }}
      onPointerDown={(event) => {
        mouse.current = event.pointerType === 'mouse';
        if (choices.length === 0 || !event.isPrimary) return;
        const armed = !hold || mouse.current;
        const g: Gesture = { id: event.pointerId, y: event.clientY, armed, dragging: false, timer: null };
        if (!armed) g.timer = window.setTimeout(() => { g.timer = null; g.armed = true; setLive(true); }, HOLD_MS);
        gesture.current = g;
      }}
      // A mouse opens a native picker on press, before a drag could start: open it on release instead.
      onMouseDown={(event) => { if (mouse.current && choices.length > 0) event.preventDefault(); }}
      onPointerMove={(event) => {
        const g = gesture.current;
        if (!g || g.id !== event.pointerId) return;
        const dy = event.clientY - g.y;
        if (!g.armed) {
          if (Math.abs(dy) >= DRAG_START_PX) stop(); // a swipe: leave it to the scroll
          return;
        }
        if (!g.dragging) {
          if (Math.abs(dy) < DRAG_START_PX) return;
          g.dragging = true;
          setLive(true);
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        const next = dragChoice(choices, value, startAt, dy);
        if (next !== (picked.current ?? value)) {
          picked.current = next;
          setPreview(next);
          onPreview?.(next);
        }
      }}
      onPointerUp={(event) => {
        const g = gesture.current;
        if (!g || g.id !== event.pointerId) return;
        const next = picked.current;
        const dragged = g.dragging;
        stop();
        if (dragged) {
          if (next !== null && next !== value) onPick(next);
          return;
        }
        if (!mouse.current) return;
        const select = root.current?.querySelector('select');
        if (!select || select.disabled) return;
        select.focus();
        if ('showPicker' in select) { try { select.showPicker(); } catch { /* the browser refused: the focused select still takes the keyboard */ } }
      }}
      onPointerCancel={stop}>
      <span className="drag-pick-text" aria-hidden="true">{format(shown)}</span>
      {children}
    </span>
  );
}
