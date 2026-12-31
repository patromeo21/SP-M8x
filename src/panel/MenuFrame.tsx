/**
 * MENU frame (CSS step 3a, owner 2026-12-20), from the kept MENU 01-04 mock-ups: header (path, track
 * lights, mini LED, EXIT), numbered pages in chapters, the page, and a footer with transport, REC
 * QUANT, VEL, SNAP and HOLD · PADS (the pads pop up while held). Only pages that exist today are
 * listed; the step 5 pages and the value column join in step 5, CHAIN / LIVE in Stage 7.
 */
import { Fragment, useState, type ReactNode } from 'react';
import type { BankId } from '../project/projectController';
import { BANKS } from '../sampler/usePadBank';
import { MixStrip } from './MixStrip';
import { OpenPopups } from './popups';
import { usePortrait } from './usePortrait';
import { HoldLatchKey } from '../components/HoldLatchKey';
import { PlayMark } from '../components/PlayMark';
import { usePadPerfMode, usePerformanceMutes } from '../components/MuteSolo';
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
  /** COPY (4i), beside the bank keys. */
  copyKey: ReactNode;
  /** SOUND (step 4e): the current pad's sound knobs, opened over the page. */
  sound: ReactNode;
  soundOpen: boolean;
  onSound: () => void;
  /** SOUND's pad keys need the pads (4j): they open by themselves until the job is done. */
  needPads: boolean;
  activeBank: BankId;
  onBank: (bank: BankId) => void;
  /** The full ⤢ phrase view (3c) uses the same frame: its own path name and no page list. */
  title?: string;
  list?: boolean;
  /** UNDO beside SNAP (3e), and a MENU key on the title line of the full phrase view. */
  canUndo: boolean;
  onUndo: () => void;
  onMenu?: () => void;
  /** Tapping an earlier part of the title's path goes back there (owner 2026-12-31). */
  onPath?: (part: number) => void;
  /** GROOVE beside SOUND (owner 2026-12-30): the window opens over this view, so CLOSE comes back here. */
  onGroove?: () => void;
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
  // Upright the mix bar is part of the phrase, so the key and the bar over the title are landscape's.
  const mixKey = !usePortrait() && Boolean(props.onMenu);
  const [mixOn, setMixShown] = useState(false);
  const mixShown = mixKey && mixOn;
  const perfMode = usePadPerfMode();
  // SAMPLER has the SOUND bay and the pads on its own page, so neither pops up over it (4j).
  const ownParts = props.list !== false && props.page === 'sampler';
  const padsUp = !ownParts && (padsShown || props.needPads);
  const soundUp = !ownParts && props.soundOpen;
  const path = (props.title ?? '').split(' › ');
  let n = 0;
  return (
    <div className="menu open" role="dialog" aria-label={props.title ?? `Menu: ${NAMES[props.page]}`}>
      <header className="mbar">
        {props.title
          ? <span className="crumb">{path.slice(0, -1).map((part, index) => (props.onPath
            ? <Fragment key={part}><button type="button" aria-label={`Back to ${part}`} onClick={() => props.onPath?.(index)}>{part}</button> › </Fragment>
            : `${part} › `))}{path.length > 1 ? <span>{path.at(-1)}</span> : props.title}</span>
          : <span className="crumb">MENU › <span>{NAMES[props.page]}</span></span>}
        {props.onMenu && <button type="button" className="btn" onClick={props.onMenu}>MENU</button>}
        {mixKey && <button type="button" className={`btn icy ${mixShown ? 'active' : ''}`} aria-pressed={mixShown} aria-label="Quick mix: track levels and mutes" onClick={() => setMixShown((shown) => !shown)}>MIX</button>}
        <span className="mstat" aria-label="Tracks playing">
          {Array.from({ length: 8 }, (_, track) => {
            const on = !trackIsOn(mutes, 'mute', track) && !isTrackSoloedOut(mutes, track);
            return <span key={track} className="mstat-t"><i className={on ? 'on' : ''} />T{track + 1}</span>;
          })}
        </span>
        <div className="mled" aria-label={`${props.ledLabel} ${props.ledValue}`}><b>{props.ledValue}</b><span>{props.ledLabel}</span></div>
        <button type="button" className={`btn more-key ${props.moreOpen ? 'active' : ''}`} aria-expanded={props.moreOpen} onClick={props.onMore}>⋯ MORE</button>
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
        <OpenPopups.Provider value={`${soundUp ? 'sound ' : ''}${padsUp ? 'pads ' : ''}${mixShown ? 'mix' : ''}`}>
          {props.list === false ? props.body : <section className="bay mpage" aria-label={NAMES[props.page]}>{props.body}</section>}
        </OpenPopups.Provider>
      </div>

      <footer className="mfoot">
        <button type="button" className="btn" aria-label="Stop" disabled={!props.playing} onClick={props.onPlayStop}>■</button>
        <button type="button" className={`btn green ${props.playing ? 'active' : ''}`} aria-label="Play" disabled={props.playing} onClick={props.onPlayStop}><PlayMark /></button>
        <button type="button" className={`btn red ${props.armed ? 'active' : ''}`} aria-label="Record arm" aria-pressed={props.armed} onClick={props.onToggleArm}>●</button>
        <button type="button" className={`btn pause ${props.paused ? 'active' : ''}`} aria-pressed={props.paused} disabled={!props.playing} onClick={props.onPause}>{props.paused ? 'PAUSED' : 'PAUSE'}</button>
        <button type="button" data-performance-touch className={`btn pink ${props.fillActive ? 'active' : ''}`} aria-pressed={props.fillActive}
          onPointerDown={() => props.onFill(true)} onPointerUp={() => props.onFill(false)} onPointerCancel={() => props.onFill(false)} onBlur={() => props.onFill(false)}>FILL</button>
        {props.takeKeys}
        <button type="button" className="btn icy" onClick={props.onRecQuant}>REC QUANT {props.recQuantLabel}</button>
        <button type="button" className="btn" onClick={props.onVel}>VEL {props.velLabel}</button>
        {!ownParts && <button type="button" className={`btn icy ${props.soundOpen ? 'active' : ''}`} aria-pressed={props.soundOpen} aria-label="Pad sound: volume, envelope, filter, modulation, sample and pad" onClick={props.onSound}>SOUND{perfMode ? (perfMode === 'mute' ? ' · MUTE ON' : ' · SOLO ON') : ''}</button>}
        {props.onGroove && <button type="button" className="btn icy" onClick={props.onGroove}>GROOVE</button>}
        <span className="sp" />
        <button type="button" className="btn" disabled={!props.canUndo} onClick={props.onUndo}>UNDO</button>
        <button type="button" data-performance-touch className={`btn pink ${props.snapLit ? 'active' : ''}`} aria-label="Snapshot: tap to keep, hold to revert, double-tap to clear"
          onPointerDown={props.onSnapDown} onPointerUp={props.onSnapUp}>SNAP</button>
        {!ownParts && <HoldLatchKey label="HOLD · PADS" name="Pads" shown={padsShown} onShow={setPadsShown} />}
      </footer>
      {mixShown && <MixStrip />}
      {soundUp && <div className={`soundpop ${padsUp ? 'with-pads' : ''}`}>{props.sound}</div>}
      {padsUp && (
        <div className="padpop show">
          <div className="bank-strip pop-banks">
            {BANKS.map((bank) => (
              <button key={bank} type="button" className={`btn icy ${props.activeBank === bank ? 'active' : ''}`}
                aria-pressed={props.activeBank === bank} aria-label={`Bank ${bank}`} onClick={() => props.onBank(bank)}>{bank}</button>
            ))}
            {props.copyKey}
          </div>
          {props.pads}
        </div>
      )}
    </div>
  );
}
