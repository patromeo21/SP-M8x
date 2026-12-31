/**
 * SONG and CHAIN (step 2, owner 2026-12-30, from the mock-up he approved): the song's grid of chain numbers, and one
 * chain's phrases with their transpose, in the phrase screen's LCD look. A number's gestures are the phrase cells':
 * a tap opens it, a slide sideways moves it by 1 and up or down by 10, a hold and release types it. On a -- a tap puts in
 * the last number used, a double tap a new empty one (M8). Below 01 is --.
 */
import { memo, useEffect, useReducer, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { toHex } from '../components/hex';
import { projectController } from '../project/projectController';
import { chainSteps } from './chainLength';
import { CHAIN_ROWS, chainPhrases, freeChain, freePhrase, LAST_NUMBER, lastUsed, MAX_TRANSPOSE, SONG_ROWS, songCell } from './songGrid';
import { useHeardPlaces } from './useHeardPlaces';

const TRACKS = Array.from({ length: 8 }, (_, track) => track);
const SLIDE_PX = 10;
const HELD_SLIDE_PX = 24;
const BIG_SLIDE_PX = 24;
const HOLD_MS = 500;
const DOUBLE_TAP_MS = 350;

const useProject = () => {
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  useEffect(() => projectController.subscribe(refresh), []);
  return projectController.getState();
};

/** A message on the bottom line for a moment, in place of the screen's hint. */
const NOTE_MS = 2600;
function useNote(): [string, (message: string) => void] {
  const [note, setNote] = useState({ message: '' });
  useEffect(() => {
    if (!note.message) return undefined;
    const timer = window.setTimeout(() => setNote({ message: '' }), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note]);
  const [say] = useState(() => (message: string) => setNote({ message }));
  return [note.message, say];
}

function NumberCell({ label, value, shown, filled, big, min, max, cursor = false, playing = false, tone = '', typed, parse, onTouch, onTap, onDouble, onChange }: {
  label: string; value: number; shown: string; filled: boolean;
  /** What a slide up moves by. */
  big: number; min: number; max: number;
  cursor?: boolean; playing?: boolean; tone?: string;
  /** What the box holds when it opens for typing; null = it doesn't. */
  typed: string | null;
  parse: (text: string) => number | null;
  onTouch: () => void;
  /** True = this tap does not count as the first of two. */
  onTap?: () => boolean | void;
  onDouble?: () => void;
  /** `done` false while a slide moves. */
  onChange: (value: number, done: boolean) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const gesture = useRef<{ id: number; x: number; y: number; from: number; now: number; way: 'side' | 'up' | null; held: boolean; timer: number } | null>(null);
  const tapped = useRef(0);
  useEffect(() => () => { if (gesture.current) window.clearTimeout(gesture.current.timer); }, []);
  const clamp = (next: number) => Math.max(min, Math.min(max, next));
  const type = () => { if (typed !== null) setDraft(typed); };
  const commit = () => {
    const next = draft === null ? null : parse(draft.trim());
    setDraft(null);
    if (next !== null && clamp(next) !== value) onChange(clamp(next), true);
  };
  const finish = (cancelled: boolean) => {
    const done = gesture.current;
    if (!done) return;
    window.clearTimeout(done.timer);
    gesture.current = null;
    if (done.way) { onChange(done.now, true); return; }
    if (cancelled) return;
    if (done.held) { type(); return; }
    const now = performance.now();
    const twice = now - tapped.current < DOUBLE_TAP_MS;
    tapped.current = twice ? 0 : now;
    if (twice && onDouble) onDouble();
    else if (onTap?.()) tapped.current = 0;
  };
  const move = (event: ReactPointerEvent) => {
    const at = gesture.current;
    if (!at || at.id !== event.pointerId) return;
    const dx = event.clientX - at.x;
    const dy = event.clientY - at.y;
    if (!at.way) {
      if (typed === null || Math.hypot(dx, dy) < (at.held ? HELD_SLIDE_PX : SLIDE_PX)) return;
      window.clearTimeout(at.timer);
      Object.assign(at, { way: Math.abs(dy) > Math.abs(dx) ? 'up' : 'side', x: event.clientX, y: event.clientY });
      return;
    }
    const next = clamp(at.from + (at.way === 'up' ? -Math.round(dy / BIG_SLIDE_PX) * big : Math.round(dx / SLIDE_PX)));
    if (next === at.now) return;
    at.now = next;
    onChange(next, false);
  };
  if (draft !== null) {
    return (
      <span className="song-cell is-typing">
        <input autoFocus type="text" autoCapitalize="characters" autoCorrect="off" spellCheck={false} aria-label={`${label}, type it`} value={draft}
          onFocus={(event) => event.currentTarget.select()} onChange={(event) => setDraft(event.target.value)} onBlur={commit}
          onKeyDown={(event) => { if (event.key === 'Enter') commit(); if (event.key === 'Escape') setDraft(null); }} />
      </span>
    );
  }
  return (
    <button type="button" aria-label={`${label}: ${filled ? shown : 'empty'}`}
      className={`song-cell ${tone} ${filled ? '' : 'is-off'} ${cursor ? 'is-cursor' : ''} ${playing ? 'is-now' : ''}`}
      onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); onTouch(); onTap?.(); } }}
      onPointerDown={(event) => {
        if (gesture.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const at = { id: event.pointerId, x: event.clientX, y: event.clientY, from: value, now: value, way: null, held: false, timer: 0 };
        at.timer = window.setTimeout(() => { at.held = true; }, HOLD_MS);
        gesture.current = at;
        onTouch();
      }}
      onPointerMove={move}
      onPointerUp={(event) => { if (gesture.current?.id === event.pointerId) finish(false); }}
      onPointerCancel={() => finish(true)}>{shown}</button>
  );
}

type Clone = 'clone' | 'deep';
/** CLONE (step 3, owner 2026-12-31): press it, then tap the number to copy, like the pads' COPY key. Pressed again it is off. */
function CloneKey({ kind, on, children, onPress }: { kind: Clone; on: Clone | null; children: string; onPress: (kind: Clone | null) => void }) {
  return <button type="button" className={on === kind ? 'on' : ''} aria-pressed={on === kind} onClick={() => onPress(on === kind ? null : kind)}>{children}</button>;
}

const parseNumber = (text: string): number | null => {
  if (/^-*$/.test(text)) return 0;
  return /^[0-9a-f]{1,2}$/i.test(text) ? parseInt(text, 16) : null;
};
const parseTranspose = (text: string): number | null => (/^[+-]?\d{1,2}$/.test(text) ? Number(text) : null);
/** Whole steps as they are, others to a tenth: a 5 over 2 beats still reads 16. */
const stepsText = (steps: number) => String(Math.round(steps * 10) / 10);
const transposeText = (tsp: number) => (tsp === 0 ? '00' : `${tsp > 0 ? '+' : '-'}${String(Math.abs(tsp)).padStart(2, '0')}`);

function Screen({ label, title, children, tools, hint }: { label: string; title: ReactNode; children: ReactNode; tools?: ReactNode; hint: string }) {
  return (
    <div className="phr-screen phr-full-screen">
      <section className="phrase-panel phr-lcd phr-full relative flex-1 min-h-0 flex flex-col font-mono text-xs" aria-label={label}>
        <div className="phr-head"><div className="phr-title">{title}</div></div>
        {children}
        <div className="phr-foot">{tools}<span className="phr-foot-msg"><span role="status">{hint}</span></span></div>
      </section>
    </div>
  );
}

const SongRow = memo(function SongRow({ row, cells, lengths, cursor, playing, cloning, onClone, onOpen, say }: {
  row: number; cells: string; cloning: boolean;
  /** Copies the chain at the view's cell. */
  onClone: () => void; lengths: string | null;
  /** The track the > is on in this row, or -1; and the tracks playing here, as bits. */
  cursor: number; playing: number;
  onOpen: () => void;
  say: (message: string) => void;
}) {
  const chains = cells.split(',').map(Number);
  const steps = lengths?.split(',');
  const put = (track: number, chain: number, done = true) => {
    projectController.setSongCell(row, track, chain, done);
    if (chain > 0) lastUsed.chain = chain;
  };
  return (
    <div className="phrase-row">
      {/* Moves the > here and puts nothing in, to play or record from an empty row (owner 2026-12-31). */}
      <button type="button" aria-label={`Go to song row ${toHex(row)}`} className={`song-row-number ${row % 4 === 0 ? 'is-beat' : ''}`}
        onClick={() => projectController.setView({ row, chainRow: 0 })}>{toHex(row)}</button>
      {chains.map((chain, track) => (
        <NumberCell key={track} label={`Song row ${toHex(row)} T${track + 1}`} value={chain} filled={chain > 0}
          shown={chain === 0 ? '--' : steps?.[track] ?? toHex(chain)} tone={steps && chain > 0 ? 'is-length' : 'is-chain'}
          big={16} min={0} max={LAST_NUMBER} cursor={cursor === track} playing={(playing & (1 << track)) !== 0}
          typed={chain === 0 ? '' : toHex(chain)} parse={parseNumber}
          onTouch={() => projectController.setView({ row, track, chainRow: 0 })}
          onTap={() => {
            if (cloning) {
              if (chain > 0) onClone();
              else say('TAP A NUMBER TO COPY IT');
              return true;
            }
            if (chain > 0) { lastUsed.chain = chain; onOpen(); }
            else { put(track, lastUsed.chain); say(`CHAIN ${toHex(lastUsed.chain)}, THE LAST ONE YOU USED. TAP AGAIN TO OPEN IT`); }
            return false;
          }}
          onDouble={() => {
            const free = freeChain(projectController.getState().tracker);
            if (free === null) { say('EVERY CHAIN NUMBER IS TAKEN'); return; }
            put(track, free);
            say(`NEW EMPTY CHAIN ${toHex(free)}`);
          }}
          onChange={(next, done) => put(track, next, done)} />
      ))}
    </div>
  );
});

export function SongScreen({ onOpenChain }: { onOpenChain: () => void }) {
  const state = useProject();
  const heard = useHeardPlaces();
  const view = projectController.getView();
  const [showSteps, setShowSteps] = useState(false);
  const [note, say] = useNote();
  const [cloning, setCloning] = useState<Clone | null>(null);
  const clone = useRef<() => void>(() => undefined);
  clone.current = () => {
    const at = projectController.getView();
    const from = songCell(projectController.getState().tracker, at.row, at.track);
    const copy = projectController.cloneChain(at.row, at.track, cloning === 'deep');
    if (copy === null) { say('NOT ENOUGH FREE NUMBERS LEFT FOR A COPY'); return; }
    lastUsed.chain = copy;
    setCloning(null);
    say(`CHAIN ${toHex(from)} COPIED TO ${toHex(copy)}, ${cloning === 'deep' ? 'WITH ITS OWN PHRASES' : 'SAME PHRASES'}`);
  };
  const [onClone] = useState(() => () => clone.current());
  const song = state.tracker.song ?? [];
  // Always a page past the last row in use, 16 rows to a page.
  const used = song.reduce((most, cells, row) => (cells.some((chain) => chain > 0) ? row + 1 : most), 0);
  const rows = Math.min(SONG_ROWS, Math.max(16, Math.ceil((Math.max(used, view.row) + 1) / 16) * 16));
  const open = useRef(onOpenChain);
  open.current = onOpenChain;
  const [onOpen] = useState(() => () => open.current());
  const hold = { onPointerDown: () => setShowSteps(true), onPointerUp: () => setShowSteps(false), onPointerCancel: () => setShowSteps(false), onPointerLeave: () => setShowSteps(false), onBlur: () => setShowSteps(false) };
  return (
    <Screen label="Song" title={<span className="phr-field">SONG</span>} hint={note || (showSteps ? 'How many steps each chain lasts.' : cloning ? 'Tap the chain to copy.' : 'Tap a number to open its chain.')}
      tools={<span className="phr-tools"><button type="button" data-performance-touch className={showSteps ? 'on' : ''} aria-pressed={showSteps} {...hold}>HOLD: STEPS</button><CloneKey kind="clone" on={cloning} onPress={setCloning}>CLONE</CloneKey><CloneKey kind="deep" on={cloning} onPress={setCloning}>DEEP CLONE</CloneKey></span>}>
      <div className="phrase-grid-scroll is-song" aria-label="Song rows">
        <div className="phrase-grid-header"><span>ROW</span>{TRACKS.map((track) => <span key={track}>T{track + 1}</span>)}</div>
        {Array.from({ length: rows }, (_, row) => {
          const cells = TRACKS.map((track) => song[row]?.[track] ?? 0);
          return (
            <SongRow key={row} row={row} cells={cells.join()} cursor={view.row === row ? view.track : -1} onOpen={onOpen} say={say} cloning={cloning !== null} onClone={onClone}
              lengths={showSteps ? cells.map((chain) => (chain > 0 ? stepsText(chainSteps(state, chain)) : '')).join() : null}
              playing={heard.reduce((bits, place, track) => (place?.row === row ? bits | (1 << track) : bits), 0)} />
          );
        })}
      </div>
    </Screen>
  );
}

export function ChainScreen({ onOpenPhrase }: { onOpenPhrase: () => void }) {
  const state = useProject();
  const { row: songRow, chainRow, track } = projectController.getView();
  const heard = useHeardPlaces()[track];
  const chain = songCell(state.tracker, songRow, track);
  const rows = state.tracker.chains?.[chain] ?? [];
  const length = chainPhrases(state.tracker, chain).length;
  const put = (row: number, phrase: number, done = true) => {
    projectController.setChainRow(chain, row, phrase > 0 ? { phrase, tsp: rows[row]?.tsp ?? 0 } : null, done);
    if (phrase > 0) lastUsed.phrase = phrase;
  };
  const [note, say] = useNote();
  const [cloning, setCloning] = useState<Clone | null>(null);
  const clone = (row: number, phrase: number) => {
    const copy = projectController.clonePhrase(chain, row);
    if (copy === null) { say('EVERY PHRASE NUMBER IS TAKEN'); return; }
    lastUsed.phrase = copy;
    setCloning(null);
    say(`PHRASE ${toHex(phrase)} COPIED TO ${toHex(copy)}`);
  };
  const touch = (row: number) => projectController.setView({ chainRow: row });
  // ◂ CHN / CHN ▸ (owner 2026-12-31, the M8's OPTION + up / down): this track's chain before or after this one in the song.
  const rowsWithChain = (state.tracker.song ?? []).flatMap((cells, row) => (cells[track] > 0 ? [row] : []));
  const above = rowsWithChain.filter((row) => row < songRow).pop();
  const below = rowsWithChain.find((row) => row > songRow);
  const go = (row: number | undefined) => { if (row !== undefined) projectController.setView({ row, chainRow: 0 }); };
  const steps = (
    <>
      <button type="button" aria-label="Previous chain in the song" disabled={above === undefined} onClick={() => go(above)}><i>◂</i>CHN</button>
      <button type="button" aria-label="Next chain in the song" disabled={below === undefined} onClick={() => go(below)}>CHN<i>▸</i></button>
    </>
  );
  const title = (
    <>
      <span className="phr-field">CHAIN <b className="song-number">{toHex(chain)}</b></span>
      <span className="phr-field">SONG ROW <b className="song-number">{toHex(songRow)}</b></span>
      <span className="phr-field phr-tracks">
        {TRACKS.map((index) => <button key={index} type="button" aria-pressed={index === track} className={index === track ? 'on' : ''} onClick={() => {
          if (songCell(state.tracker, songRow, index) === 0) say(`T${index + 1} HAS NO CHAIN ON SONG ROW ${toHex(songRow)}`);
          else projectController.setView({ track: index });
        }}>T{index + 1}</button>)}
      </span>
    </>
  );
  if (chain === 0) return <Screen label="Chain" title={title} hint="" tools={<span className="phr-tools">{steps}</span>}><p className="song-empty" role="status">T{track + 1} HAS NO CHAIN ON SONG ROW {toHex(songRow)}</p></Screen>;
  return (
    <Screen label={`Chain ${toHex(chain)}`} title={title} hint={note || (cloning ? 'Tap the phrase to copy.' : 'Tap a phrase to open it. The first -- ends the chain.')}
      tools={<span className="phr-tools">{steps}<CloneKey kind="clone" on={cloning} onPress={setCloning}>CLONE</CloneKey></span>}>
      <div className="phrase-grid-scroll is-chain" aria-label="Chain rows">
        <div className="phrase-grid-header"><span>ROW</span><span>PHRASE</span><span>TSP</span></div>
        {Array.from({ length: CHAIN_ROWS }, (_, row) => {
          const item = rows[row];
          const phrase = item?.phrase ?? 0;
          const here = heard?.row === songRow && heard.chainRow === row;
          return (
            <div key={row} className={`phrase-row ${here ? 'is-playing' : ''} ${row > length ? 'is-past-loop' : ''}`}>
              <span className={`song-row-number ${row % 4 === 0 ? 'is-beat' : ''}`}>{toHex(row)}</span>
              <NumberCell label={`Chain row ${toHex(row)} phrase`} value={phrase} filled={phrase > 0} shown={phrase > 0 ? toHex(phrase) : '--'} big={16} min={0} max={LAST_NUMBER}
                cursor={chainRow === row} typed={phrase > 0 ? toHex(phrase) : ''} parse={parseNumber} onTouch={() => touch(row)}
                onTap={() => {
                  if (cloning) {
                    if (phrase > 0) clone(row, phrase);
                    else say('TAP A NUMBER TO COPY IT');
                    return true;
                  }
                  if (phrase > 0 && row < length) onOpenPhrase();
                  else if (phrase > 0) say('A -- ABOVE ENDS THE CHAIN BEFORE THIS ROW');
                  else { put(row, lastUsed.phrase); say(`PHRASE ${toHex(lastUsed.phrase)}, THE LAST ONE YOU USED. TAP AGAIN TO OPEN IT`); }
                  return false;
                }}
                onDouble={() => {
                  const free = freePhrase(state.tracker);
                  if (free === null) { say('EVERY PHRASE NUMBER IS TAKEN'); return; }
                  put(row, free);
                  say(`NEW EMPTY PHRASE ${toHex(free)}`);
                }}
                onChange={(next, done) => put(row, next, done)} />
              <NumberCell label={`Chain row ${toHex(row)} transpose`} value={item?.tsp ?? 0} filled={Boolean(item?.tsp)} shown={item ? transposeText(item.tsp) : '--'} tone="is-transpose"
                big={12} min={-MAX_TRANSPOSE} max={MAX_TRANSPOSE} typed={item ? String(item.tsp) : null} parse={parseTranspose} onTouch={() => touch(row)}
                onTap={() => say(item ? 'SEMITONES. SLIDE SIDEWAYS FOR 1, UP OR DOWN FOR AN OCTAVE' : 'PUT A PHRASE IN THIS ROW FIRST')}
                onChange={(tsp, done) => { if (item) projectController.setChainRow(chain, row, { phrase: item.phrase, tsp }, done); }} />
            </div>
          );
        })}
      </div>
    </Screen>
  );
}
