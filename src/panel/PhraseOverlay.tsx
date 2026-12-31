/**
 * PHRASE overlay (CSS step 3b, owner 2026-12-20, option A). Landscape: over the LED, jog, bays and
 * T1-T8 strip, with the LCD, effects and pads left live. Portrait (step 4e, owner 2026-12-23): in the
 * EFFECTS bay's place, so no key is covered; HOLD · FX brings the effects back over it. The screen is the
 * real phrase editor in the locked LCD look (every step in one scroll); the column holds CLOSE,
 * FOLLOW, ⤢ (the full view) and the scroll slider.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import { projectController } from '../project/projectController';
import type { PhraseTool } from '../tracker/PhraseTableEditor';

const hex = (n: number) => Math.max(0, n).toString(16).toUpperCase().padStart(2, '0');

interface Box { left: number; top: number; right: number; height: number }
interface Side { left: number; top: number; width: number; height: number }

export function PhraseOverlay({ body, follow, onFollow: setFollow, portrait, tool, onTool, onGroove, onClose, onExpand }: {
  body: ReactNode;
  /** FOLLOW: the view goes along with the playing step, and in a chain with the playing phrase. */
  follow: boolean;
  onFollow: (follow: boolean) => void;
  portrait: boolean;
  /** EUCLID's or POCKET's values are up, and their keys. */
  tool: PhraseTool | null;
  onTool: (tool: PhraseTool) => void;
  /** The GROOVE window, over this view, so CLOSE comes back here (owner 2026-12-30). */
  onGroove: () => void;
  onClose: () => void;
  onExpand: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const slider = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Box | null>(null);
  // Landscape: the strip's left part sits outside the screen, so the kept mock-up's track row covers it.
  const [side, setSide] = useState<Side | null>(null);
  const [track, setTrack] = useState(() => projectController.getSelectedTrackIndex());
  useEffect(() => projectController.subscribe(() => setTrack(projectController.getSelectedTrackIndex())), []);
  const [thumb, setThumb] = useState({ top: 0, height: 40, label: '00–07' });

  // Cover the LED / jog, the bays and the strip (landscape), or the EFFECTS bay's spot (portrait).
  useLayoutEffect(() => {
    const chassis = root.current?.closest('.chassis');
    if (!(chassis instanceof HTMLElement)) return;
    const get = (selector: string) => chassis.querySelector(selector);
    const section = get('.top-section'), center = get('.top-center'), right = get('.top-right'), strip = get('.strip'), fxSpot = get('.fx-spot');
    if (!(section instanceof HTMLElement && center instanceof HTMLElement && right instanceof HTMLElement && strip instanceof HTMLElement && fxSpot instanceof HTMLElement)) return;
    if (portrait) {
      setBox({ left: fxSpot.offsetLeft, top: fxSpot.offsetTop, right: chassis.offsetWidth - (fxSpot.offsetLeft + fxSpot.offsetWidth), height: fxSpot.offsetHeight });
      setSide(null);
      return;
    }
    const left = center.offsetLeft;
    const top = section.offsetTop;
    setBox({ left, top, right: chassis.offsetWidth - (right.offsetLeft + right.offsetWidth), height: strip.offsetTop + strip.offsetHeight - top });
    setSide({ left: strip.offsetLeft, top: strip.offsetTop, width: left - strip.offsetLeft - 8, height: strip.offsetHeight });
  }, [portrait]);

  const scroller = () => screen.current?.querySelector('.phrase-grid-scroll');
  const rowHeight = (el: Element) => { const row = el.querySelector('.phrase-row'); return row instanceof HTMLElement && row.offsetHeight > 0 ? row.offsetHeight : 41; };

  const syncThumb = () => {
    const el = scroller(), track = slider.current;
    if (!(el instanceof HTMLElement) || !track) return;
    const max = el.scrollHeight - el.clientHeight;
    const share = el.scrollHeight > 0 ? el.clientHeight / el.scrollHeight : 1;
    const height = Math.max(24, track.clientHeight * share);
    const top = max > 0 ? (el.scrollTop / max) * (track.clientHeight - height) : 0;
    const first = Math.round(el.scrollTop / rowHeight(el));
    const visible = Math.max(1, Math.floor(el.clientHeight / rowHeight(el)));
    setThumb({ top, height, label: `${hex(first)}–${hex(first + visible - 1)}` });
  };

  useEffect(() => {
    const el = scroller();
    if (!(el instanceof HTMLElement)) return undefined;
    el.addEventListener('scroll', syncThumb, { passive: true });
    const frame = requestAnimationFrame(syncThumb);
    return () => { el.removeEventListener('scroll', syncThumb); cancelAnimationFrame(frame); };
  });

  // FOLLOW: while on, the screen pages along with the playing step (M8 style, a page of rows at a time).
  useEffect(() => {
    if (!follow) return undefined;
    const timer = window.setInterval(() => {
      const el = scroller();
      const playing = el?.querySelector('.phrase-row.is-playing');
      if (!(el instanceof HTMLElement) || !(playing instanceof HTMLElement)) return;
      const header = el.querySelector('.phrase-grid-header');
      const top = playing.offsetTop - (header instanceof HTMLElement ? header.offsetHeight : 0);
      if (top < el.scrollTop || playing.offsetTop + playing.offsetHeight > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, top);
    }, 90);
    return () => window.clearInterval(timer);
  }, [follow]);

  const drag = useRef(false);
  const moveTo = (event: ReactPointerEvent<HTMLDivElement>) => {
    const el = scroller(), track = slider.current;
    if (!(el instanceof HTMLElement) || !track) return;
    const rect = track.getBoundingClientRect();
    const share = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    el.scrollTop = share * (el.scrollHeight - el.clientHeight);
  };

  return (
    <>
    {side && (
      <div className="phr phr-side open" aria-label="Phrase track" style={{ left: side.left, top: side.top, width: side.width, height: side.height }}>
        <div className="g8">
          {Array.from({ length: 8 }, (_, index) => (
            <button key={index} type="button" className={`btn icy ${track === index ? 'active' : ''}`} aria-pressed={track === index}
              onClick={() => projectController.setSelectedTrackIndex(index)}>T{index + 1}</button>
          ))}
        </div>
      </div>
    )}
    <div ref={root} className="phr phr-grid open phr-panel" aria-label="Phrase"
      style={box ? { left: box.left, top: box.top, right: box.right, height: box.height } : undefined}>
      <div className="phr-body">
        <div ref={screen} className="phr-screen">{body}</div>
        <div className="phr-col">
          <button type="button" className="btn red" onClick={onClose}>CLOSE ▴</button>
          <button type="button" className={`btn icy ${follow ? 'active' : ''}`} aria-pressed={follow} onClick={() => setFollow(!follow)}>FOLLOW</button>
          <button type="button" className="btn icy" aria-label="Full phrase view" onClick={onExpand}>⤢</button>
          {(['euclid', 'pocket'] as const).map((item) => (
            <button key={item} type="button" className={`btn icy ${tool === item ? 'active' : ''}`} aria-pressed={tool === item} onClick={() => onTool(item)}>{item.toUpperCase()}</button>
          ))}
          {/* Upright the panel's own GROOVE key stays in view. */}
          {!portrait && <button type="button" className="btn icy" onClick={onGroove}>GROOVE</button>}
          <div ref={slider} className="slider" role="scrollbar" aria-label="Phrase rows" aria-orientation="vertical" aria-valuetext={thumb.label}
            onPointerDown={(event) => { drag.current = true; setFollow(false); try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* synthetic */ } moveTo(event); }}
            onPointerMove={(event) => { if (drag.current) moveTo(event); }}
            onPointerUp={() => { drag.current = false; }} onPointerCancel={() => { drag.current = false; }}>
            <div className="thumb" style={{ top: thumb.top, height: thumb.height }}>{thumb.label}</div>
          </div>
        </div>
      </div>
    </div>
    </>
  );
}
