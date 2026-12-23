/**
 * MENU frame (CSS step 3a, owner 2026-12-20), from the kept MENU 01-04 mock-ups: header (path, track
 * lights, mini LED, EXIT), numbered pages in chapters, the page, and a footer with transport, REC
 * QUANT, VEL, SNAP and HOLD · PADS (the pads pop up while held). Only pages that exist today are
 * listed; the step 5 pages and the value column join in step 5, CHAIN / LIVE in Stage 7.
 */
import type { ReactNode, PointerEvent as ReactPointerEvent } from 'react';
import { useRef, useState } from 'react';
import type { BankId } from '../project/projectController';
import { BANKS } from '../sampler/usePadBank';

/** HOLD · PADS: slide this far (px) along the engraved track to latch the pads open. */
const LOCK_SLIDE = 56;
import { usePerformanceMutes } from '../components/MuteSolo';
import { isTrackSoloedOut, trackIsOn } from '../audio/performanceMutes';

export type MenuPage = 'table' | 'groove' | 'sampler' | 'song' | 'mixer';

const CHAPTERS: readonly [string, readonly [MenuPage, string][]][] = [
  ['A · TRACK', [['table', 'TABLE'], ['groove', 'GROOVE']]],
  ['B · PAD / SOUND', [['sampler', 'SAMPLER']]],
  ['C · SONG / LIVE', [['song', 'SONG']]],
  ['D · MIX / FX', [['mixer', 'MIXER']]],
];
const NAMES: Record<MenuPage, string> = { table: 'TABLE', groove: 'GROOVE', sampler: 'SAMPLER', song: 'SONG', mixer: 'MIXER' };

export interface MenuFrameProps {
  page: MenuPage;
  onPage: (page: MenuPage) => void;
  onExit: () => void;
  body: ReactNode;
  ledValue: string;
  ledLabel: string;
  playing: boolean;
  onPlayStop: () => void;
  armed: boolean;
  onToggleArm: () => void;
  recQuantLabel: string;
  onRecQuant: () => void;
  velLabel: string;
  onVel: () => void;
  snapLit: boolean;
  onSnapDown: () => void;
  onSnapUp: () => void;
  /** The pads, shown while HOLD · PADS is held (or latched). */
  pads: ReactNode;
  activeBank: BankId;
  onBank: (bank: BankId) => void;
  /** The full ⤢ phrase view (3c) uses the same frame: its own path name and no page list. */
  title?: string;
  list?: boolean;
  /** UNDO beside SNAP (3e), and a MENU key on the title line of the full phrase view. */
  canUndo: boolean;
  onUndo: () => void;
  onMenu?: () => void;
  /** Step 4a: the header strip is gone, so these sit in the frame. */
  paused: boolean;
  onPause: () => void;
  fillActive: boolean;
  onFill: (held: boolean) => void;
  moreOpen: boolean;
  onMore: () => void;
  takeKeys: ReactNode;
  notice: string;
}

export function MenuFrame(props: MenuFrameProps) {
  const mutes = usePerformanceMutes();
  const [padsShown, setPadsShown] = useState(false);
  // HOLD · PADS (folded into 3b, owner 2026-12-20): hold = pads while held; press + slide along the
  // engraved track to its end = latched open (key lit at the stop); tap the latched key = closed.
  const [latched, setLatched] = useState(false);
  const [slide, setSlide] = useState(0);
  const press = useRef<{ x: number; wasLatched: boolean } | null>(null);
  let n = 0;
  const down = (event: ReactPointerEvent<HTMLButtonElement>) => {
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* synthetic pointer */ }
    press.current = { x: event.clientX, wasLatched: latched };
    if (!latched) setPadsShown(true);
  };
  const move = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const held = press.current;
    if (!held || held.wasLatched) return;
    setSlide(Math.max(0, Math.min(LOCK_SLIDE, event.clientX - held.x)));
  };
  const up = () => {
    const held = press.current;
    press.current = null;
    if (!held) return;
    if (held.wasLatched) { setLatched(false); setSlide(0); setPadsShown(false); return; }
    if (slide >= LOCK_SLIDE - 6) { setLatched(true); setSlide(LOCK_SLIDE); return; }
    setSlide(0);
    setPadsShown(false);
  };
  return (
    <div className="menu open" role="dialog" aria-label={props.title ?? `Menu: ${NAMES[props.page]}`}>
      <header className="mbar">
        {props.title
          ? <span className="crumb">{props.title.split(' › ')[0]} › <span>{props.title.split(' › ')[1] ?? ''}</span></span>
          : <span className="crumb">MENU › <span>{NAMES[props.page]}</span></span>}
        {props.onMenu && <button type="button" className="btn" onClick={props.onMenu}>MENU</button>}
        <span className="mstat" aria-label="Tracks playing">
          {Array.from({ length: 8 }, (_, track) => {
            const on = !trackIsOn(mutes, 'mute', track) && !isTrackSoloedOut(mutes, track);
            return <span key={track} className="mstat-t"><i className={on ? 'on' : ''} />T{track + 1}</span>;
          })}
        </span>
        <div className="mled" aria-label={`${props.ledLabel} ${props.ledValue}`}><b>{props.ledValue}</b><span>{props.ledLabel}</span></div>
        <button type="button" className={`btn ${props.moreOpen ? 'active' : ''}`} aria-expanded={props.moreOpen} onClick={props.onMore}>⋯ MORE</button>
        <button type="button" className="btn red" onClick={props.onExit}>EXIT</button>
      </header>
      {props.notice && <div className="menu-notice" role="alert">{props.notice}</div>}

      <div className={`mbody ${props.list === false ? 'solo' : ''}`}>
        {props.list !== false && (
        <nav className="bay mlist" aria-label="Menu pages">
          {CHAPTERS.map(([chapter, pages]) => (
            <div key={chapter}>
              <div className="mch">{chapter}</div>
              {pages.map(([id, label]) => {
                n += 1;
                return (
                  <button key={id} type="button" className={`mit ${props.page === id ? 'on' : ''}`} aria-current={props.page === id ? 'page' : undefined}
                    onClick={() => props.onPage(id)}><b>{String(n).padStart(2, '0')}</b>{label}</button>
                );
              })}
            </div>
          ))}
        </nav>
        )}
        {props.list === false ? props.body : <section className="bay mpage" aria-label={NAMES[props.page]}>{props.body}</section>}
      </div>

      <footer className="mfoot">
        <button type="button" className="btn" aria-label="Stop" disabled={!props.playing} onClick={props.onPlayStop}>■</button>
        <button type="button" className={`btn green ${props.playing ? 'active' : ''}`} aria-label="Play" disabled={props.playing} onClick={props.onPlayStop}>▶</button>
        <button type="button" className={`btn red ${props.armed ? 'active' : ''}`} aria-label="Record arm" aria-pressed={props.armed} onClick={props.onToggleArm}>●</button>
        <button type="button" className={`btn pause ${props.paused ? 'active' : ''}`} aria-pressed={props.paused} disabled={!props.playing} onClick={props.onPause}>{props.paused ? 'PAUSED' : 'PAUSE'}</button>
        <button type="button" className={`btn pink ${props.fillActive ? 'active' : ''}`} aria-pressed={props.fillActive}
          onPointerDown={() => props.onFill(true)} onPointerUp={() => props.onFill(false)} onPointerCancel={() => props.onFill(false)} onBlur={() => props.onFill(false)}>FILL</button>
        {props.takeKeys}
        <button type="button" className="btn icy" onClick={props.onRecQuant}>REC QUANT {props.recQuantLabel}</button>
        <button type="button" className="btn" onClick={props.onVel}>VEL {props.velLabel}</button>
        <span className="sp" />
        <button type="button" className="btn" disabled={!props.canUndo} onClick={props.onUndo}>UNDO</button>
        <button type="button" className={`btn pink ${props.snapLit ? 'active' : ''}`} aria-label="Snapshot: tap to keep, hold to revert, double-tap to clear"
          onPointerDown={props.onSnapDown} onPointerUp={props.onSnapUp}>SNAP</button>
        <span className="pads-lock">
          <span className="slider lock-track" aria-hidden="true" />
          <button type="button" className={`btn icy ${padsShown ? 'active' : ''}`} aria-pressed={padsShown}
            aria-label={latched ? 'Pads latched open: tap to close' : 'Hold for pads; slide right to keep them open'}
            style={{ transform: `translateX(${slide}px)` }}
            onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>HOLD · PADS</button>
        </span>
      </footer>
      {padsShown && (
        <div className="padpop show">
          <div className="bank-strip pop-banks">
            {BANKS.map((bank) => (
              <button key={bank} type="button" className={`btn icy ${props.activeBank === bank ? 'active' : ''}`}
                aria-pressed={props.activeBank === bank} aria-label={`Bank ${bank}`} onClick={() => props.onBank(bank)}>{bank}</button>
            ))}
          </div>
          {props.pads}
        </div>
      )}
    </div>
  );
}
