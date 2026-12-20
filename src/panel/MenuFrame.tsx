/**
 * MENU frame (CSS step 3a, owner 2026-12-20), from the kept MENU 01-04 mock-ups: header (path, track
 * lights, mini LED, EXIT), numbered pages in chapters, the page, and a footer with transport, REC
 * QUANT, VEL, SNAP and HOLD · PADS (the pads pop up while held). Only pages that exist today are
 * listed; the step 5 pages and the value column join in step 5, CHAIN / LIVE in Stage 7.
 */
import type { ReactNode, PointerEvent as ReactPointerEvent } from 'react';
import { useState } from 'react';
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
  /** The pads, shown while HOLD · PADS is held. */
  pads: ReactNode;
}

export function MenuFrame(props: MenuFrameProps) {
  const mutes = usePerformanceMutes();
  const [padsShown, setPadsShown] = useState(false);
  let n = 0;
  const hold = (shown: boolean) => (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (shown) { try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* synthetic pointer */ } }
    setPadsShown(shown);
  };
  return (
    <div className="menu open" role="dialog" aria-label={`Menu: ${NAMES[props.page]}`}>
      <header className="mbar">
        <span className="crumb">MENU › <span>{NAMES[props.page]}</span></span>
        <span className="mstat" aria-label="Tracks playing">
          {Array.from({ length: 8 }, (_, track) => {
            const on = !trackIsOn(mutes, 'mute', track) && !isTrackSoloedOut(mutes, track);
            return <span key={track} className="mstat-t"><i className={on ? 'on' : ''} />T{track + 1}</span>;
          })}
        </span>
        <div className="mled" aria-label={`${props.ledLabel} ${props.ledValue}`}><b>{props.ledValue}</b><span>{props.ledLabel}</span></div>
        <button type="button" className="btn red" onClick={props.onExit}>EXIT</button>
      </header>

      <div className="mbody">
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
        <section className="bay mpage" aria-label={NAMES[props.page]}>{props.body}</section>
      </div>

      <footer className="mfoot">
        <button type="button" className="btn" aria-label="Stop" disabled={!props.playing} onClick={props.onPlayStop}>■</button>
        <button type="button" className={`btn green ${props.playing ? 'active' : ''}`} aria-label="Play" disabled={props.playing} onClick={props.onPlayStop}>▶</button>
        <button type="button" className={`btn red ${props.armed ? 'active' : ''}`} aria-label="Record arm" aria-pressed={props.armed} onClick={props.onToggleArm}>●</button>
        <button type="button" className="btn icy" onClick={props.onRecQuant}>REC QUANT {props.recQuantLabel}</button>
        <button type="button" className="btn" onClick={props.onVel}>VEL {props.velLabel}</button>
        <span className="sp" />
        <button type="button" className={`btn pink ${props.snapLit ? 'active' : ''}`} aria-label="Snapshot: tap to keep, hold to revert, double-tap to clear"
          onPointerDown={props.onSnapDown} onPointerUp={props.onSnapUp}>SNAP</button>
        <button type="button" className={`btn icy ${padsShown ? 'active' : ''}`} aria-pressed={padsShown}
          onPointerDown={hold(true)} onPointerUp={hold(false)} onPointerCancel={hold(false)} onLostPointerCapture={() => setPadsShown(false)}>HOLD · PADS</button>
      </footer>
      {padsShown && <div className="padpop show">{props.pads}</div>}
    </div>
  );
}
