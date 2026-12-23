/**
 * A key that shows something while it is held (HOLD · PADS, owner 2026-12-20; HOLD · FX, 2026-12-23):
 * hold = shown while held; press and slide along the engraved track to its end = latched open (the
 * key stays lit at the stop); tap the latched key = closed.
 */
import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

/** Slide this far (px) along the track to latch. */
const LOCK_SLIDE = 56;

export function HoldLatchKey({ label, name, shown, onShow }: {
  label: string;
  /** What it brings up, for screen readers: "Pads", "Effects". */
  name: string;
  shown: boolean;
  onShow: (shown: boolean) => void;
}) {
  const [latched, setLatched] = useState(false);
  const [slide, setSlide] = useState(0);
  const press = useRef<{ id: number; x: number; slide: number; wasLatched: boolean } | null>(null);
  const down = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (press.current) return;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* synthetic pointer */ }
    press.current = { id: event.pointerId, x: event.clientX, slide: 0, wasLatched: latched };
    if (!latched) onShow(true);
  };
  const move = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const held = press.current;
    if (!held || held.id !== event.pointerId || held.wasLatched) return;
    held.slide = Math.max(0, Math.min(LOCK_SLIDE, event.clientX - held.x));
    setSlide(held.slide);
  };
  const up = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const held = press.current;
    if (!held || held.id !== event.pointerId) return;
    press.current = null;
    const latch = !held.wasLatched && event.type !== 'pointercancel' && held.slide >= LOCK_SLIDE - 6;
    setLatched(latch);
    setSlide(latch ? LOCK_SLIDE : 0);
    if (!latch) onShow(false);
  };
  return (
    <span className="pads-lock">
      <span className="slider lock-track" aria-hidden="true" />
      <button type="button" className={`btn icy ${shown ? 'active' : ''}`} aria-pressed={shown}
        aria-label={latched ? `${name} latched open: tap to close` : `Hold for ${name.toLowerCase()}; slide right to keep them open`}
        style={{ transform: `translateX(${slide}px)` }} data-performance-touch
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>{label}</button>
    </span>
  );
}
