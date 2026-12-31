/**
 * Main panel (CSS stage step 2, owner 2026-12-20): the kept FUSION-8X v5 main view, built a part at a
 * time. Step 2a: the panel face and bays, the red DSEG7 LED (BPM), TAP TEMPO and the jog. The other
 * bays keep their v5 places as empty slots until their part lands (2b-2e); a key is only drawn when
 * it has a function behind it ("no data, no control"), and empty places stay free for keys added later.
 * Step 4a: the header strip is gone and its controls live on the panel (TRANSPORT bay, FILL under the
 * pads, ⋯ MORE on the brand row, status on the LCD, audio start on the LED).
 * Step 4d: the LCD is the live track display (lcd/MainLcd); MASTER sits under it, SAVED on its title line.
 * The panel is drawn at 1080 x 740 and scaled to fit, so every v5 size stays exact.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { projectController } from '../project/projectController';
import { audioEngine } from '../audio/audioEngine';
import { MainLcd } from '../lcd/MainLcd';
import { PixelReadout } from './PixelReadout';
import { PanelFxBay } from './PanelFxBay';
import { SoundBay, type SoundTab } from './SoundBay';
import { HoldLatchKey } from '../components/HoldLatchKey';
import { PlayMark } from '../components/PlayMark';
import { MenuFrame, type MenuPage } from './MenuFrame';
import { ImportKey } from './ImportKey';
import { PhraseOverlay } from './PhraseOverlay';
import type { PhraseTool } from '../tracker/PhraseTableEditor';
import { showSoundTable } from '../tracker/TableScreen';
import { PadBankManager } from '../sampler/PadBankManager';
import { toHex } from '../components/hex';
import type { PlayPlan, TrackPlace } from '../tracker/songGrid';
import { useHeardPlaces } from '../tracker/useHeardPlaces';
import { useSliPads } from '../sampler/useSliPads';
import { usePadPerfMode, usePerformanceMutes } from '../components/MuteSolo';
import type { SamplerParts } from '../sampler/SamplerPage';
import type { PadSlot } from '../sampler/usePadBank';
import { feelBpm } from '../tracker/halfTime';
import { cropPad, hasTrim, toggleLoopStart } from '../sampler/padPlay';
import { isTrackSoloedOut, latchOrHold, trackIsOn, withTrack } from '../audio/performanceMutes';
import { REC_BARS_OPTIONS, REC_QUANT_OPTIONS, type RecBars, type RecQuant } from '../tracker/recordQuantize';
import type { VelocityMode } from '../tracker/recordVelocity';
import { ResamplePanel } from '../sampler/ResamplePanel';
import { EVEN_SLICE_COUNTS } from '../sampler/sliceEdit';
import { BANKS, type PadBankApi } from '../sampler/usePadBank';
import './panel.css';
import './theme-dracula.css';
import './phrase-type.css';

const PANEL_W = 1080;
const PANEL_H = 740;
/** Portrait (screen fit, owner 2026-12-20): the same panel stacked in two halves, drawn at this size. */
const PORTRAIT_W = 760;
const PORTRAIT_H = 1000;

/** CHOP counts the jog picks from (even slices, up to every pad). */
const CHOP_COUNTS = EVEN_SLICE_COUNTS.filter((count) => count <= 64);
/** SNAP: holding this long reverts instead of taking a snapshot. */
const SNAP_HOLD_MS = 600;
/** SNAP: a second tap this soon clears the snapshot (back to neutral, light off). */
const SNAP_DOUBLE_TAP_MS = 350;
/** How long a short LED message stays up. */
const MESSAGE_MS = 1800;
const quantLabel = (q: RecQuant) => (q === 'off' ? 'OFF' : q);

const hex2 = (value: number) => Math.max(0, Math.min(255, Math.round(value))).toString(16).toUpperCase().padStart(2, '0');

/**
 * QUICK STRIP (2c): T1-T8 select the track the phrase shows and show its level (00-FF, a VT
 * command's live level while it plays); M mutes it (tap = latch, hold = only while held, as on the
 * MIXER); T5-T8 sit on bus B (v5 pink keys). MIXER ▸ opens the full mixer.
 */
function QuickStrip({ onOpenMixer }: { onOpenMixer: () => void }) {
  const mutes = usePerformanceMutes();
  const [selected, setSelected] = useState(() => projectController.getSelectedTrackIndex());
  const [saved, setSaved] = useState<number[]>(() => projectController.getState().settings.trackVolumes ?? Array.from({ length: 8 }, () => 1));
  const [live, setLive] = useState<readonly number[]>(() => audioEngine.getLiveTrackVolumes());
  const release = useRef<(() => void) | null>(null);
  useEffect(() => {
    const offProject = projectController.subscribe(() => {
      setSelected(projectController.getSelectedTrackIndex());
      setSaved(projectController.getState().settings.trackVolumes ?? Array.from({ length: 8 }, () => 1));
    });
    const offLive = audioEngine.subscribeLiveTrackVolumes(setLive);
    return () => { offProject(); offLive(); };
  }, []);
  const muteDown = (track: number) => {
    release.current = latchOrHold(() => trackIsOn(audioEngine.getPerformanceMutes(), 'mute', track),
      (on) => audioEngine.setPerformanceMutes(withTrack(audioEngine.getPerformanceMutes(), 'mute', track, on)));
  };
  const muteUp = () => { release.current?.(); release.current = null; };
  return (
    <section className="strip">
      {saved.map((volume, track) => {
        const level = live[track] ?? volume;
        const muted = trackIsOn(mutes, 'mute', track);
        const out = muted || isTrackSoloedOut(mutes, track);
        return (
          <div key={track} className={`tk ${track >= 4 ? 'deckb' : ''}`}>
            <button type="button" className={`btn sel-key ${selected === track ? 'on' : ''}`} aria-pressed={selected === track}
              aria-label={`Track ${track + 1}`} onClick={() => projectController.setSelectedTrackIndex(track)}>
              <span className="row"><span className={`led ${out ? '' : 'blue-on'}`} />T{track + 1}<span className="hx">{hex2(level * 255)}</span></span>
            </button>
            <button type="button" className={`btn mk ${muted ? 'active' : ''}`} aria-pressed={muted} aria-label={`Mute track ${track + 1}`}
              title="Tap: latch. Hold: only while held." onPointerDown={() => muteDown(track)} onPointerUp={muteUp} onPointerCancel={muteUp}>M</button>
          </div>
        );
      })}
      <button type="button" className="btn mixer-key" onClick={onOpenMixer}>MIXER ▸</button>
    </section>
  );
}

const slots = (count: number, key: string) => Array.from({ length: count }, (_, index) => <span key={`${key}${index}`} className="slot" aria-hidden="true" />);

/** BPM as the LED shows it: whole BPM as is, a fractional one to one place (85.7). */
function ledBpm(bpm: number): string {
  return Number.isInteger(bpm) ? String(bpm) : bpm.toFixed(1);
}

/**
 * JOG / VALUE turns whatever the LED shows (owner 2026-12-20): BPM by default (drag up = 1 BPM,
 * sideways = 0.1), or one step through a list while CHOP is picking a count.
 * Calibrated so a whole range needs no more than a turn or so: a few px per step, and faster drags
 * move further (drag-velocity acceleration, owner 2026-12-15).
 */
function useJog(onSteps: (steps: number, fine: boolean, accel: number) => void, pxPerStep: number) {
  const drag = useRef<{ x: number; y: number; t: number; moved: number } | null>(null);
  const [angle, setAngle] = useState(0);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ }
    drag.current = { x: event.clientX, y: event.clientY, t: event.timeStamp, moved: 0 };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = event.clientX - d.x;
    const dy = d.y - event.clientY;
    const fine = Math.abs(dx) > Math.abs(dy);
    const distance = fine ? dx : dy;
    const speed = Math.abs(distance) / Math.max(1, event.timeStamp - d.t); // px per ms
    const accel = speed > 1.4 ? 5 : speed > 0.6 ? 2 : 1;
    const steps = Math.trunc((d.moved + distance) / pxPerStep);
    d.x = event.clientX;
    d.y = event.clientY;
    d.t = event.timeStamp;
    if (steps === 0) { d.moved += distance; return; }
    d.moved = d.moved + distance - steps * pxPerStep;
    setAngle((value) => value + steps * 10);
    onSteps(steps, fine, accel);
  };
  const end = () => { drag.current = null; };
  return { angle, handlers: { onPointerDown, onPointerMove, onPointerUp: end, onPointerCancel: end } };
}

export interface PanelControls {
  bpm: number;
  onBpmChange: (bpm: number) => void;
  /** Back to the snapshot, with the transport's tempo and groove. False when there is none. */
  onRevert: () => boolean;
  onTapTempo: () => void;
  playing: boolean;
  /** What PLAY plays: the song, or the chain or phrase on screen. */
  onPlayStop: (mode: PlayPlan['mode']) => void;
  onOpenGroove: () => void;
  canUndo: boolean;
  onUndo: () => void;
  eraseHeld: boolean;
  /** The pad held while ERASE is held (shown on the LED), or null. */
  eraseTarget: string | null;
  onEraseHold: (held: boolean) => void;
  recQuant: RecQuant;
  recBars: RecBars;
  onRecBars: (bars: RecBars) => void;
  onRecQuant: (next: RecQuant) => void;
  velMode: VelocityMode;
  onVelMode: (next: VelocityMode) => void;
  padBank: PadBankApi;
  /** The app's recording-aware pad trigger (records live hits, live erase, CALIBRATE taps). */
  triggerPad: PadBankApi['triggerPad'];
  /** PHRASE REC arm (the utility strip's ● REC), for the MENU footer. */
  armed: boolean;
  onToggleArm: () => void;
  /** The existing views shown inside the MENU frame (step 3a). */
  renderMenuPage: (page: MenuPage, parts: SamplerParts) => ReactNode;
  /** The real phrase editor in its LCD look, for the PHRASE overlay (step 3b). */
  /** `place` = where the playing track is, while the small phrase follows it. */
  renderPhrase: (openTool: PhraseTool | null, place: TrackPlace | null) => ReactNode;
  /** SONG and CHAIN (step 2, owner 2026-12-30). */
  renderSong: (onOpenChain: () => void) => ReactNode;
  renderChain: (onOpenPhrase: () => void) => ReactNode;
  /** The full ⤢ phrase view (3c): the real editor in the full LCD look. */
  renderPhraseFull: (openTool: PhraseTool | null) => ReactNode;
  renderTable: (pad: { id: string; name: string }) => ReactNode;
  /** Step 4a: the old header strip's controls. */
  audioState: string;
  audioBlocked: boolean;
  onStartAudio: () => void;
  paused: boolean;
  onPause: () => void;
  onFill: (held: boolean) => void;
  fillActive: boolean;
  countIn: boolean;
  onCountIn: () => void;
  click: boolean;
  onClickToggle: () => void;
  moreOpen: boolean;
  onMore: () => void;
  /** ABORT while recording, KEEP / DISCARD after STOP (null when neither applies). */
  takeKeys: ReactNode;
  /** Transport, bundle and storage messages ('' when there is none). */
  notice: string;
  /** Step 4d: the step the LCD shows, what to do while audio is off, and the controls that sat on the old LCD. */
  step: number;
  audioHint: string;
  /** Voices, SAVED and KEPT, on the DISPLAY title line. */
  displayStatus: ReactNode;
  /** MASTER volume and output peak, under the LCD. */
  masterVolume: ReactNode;
}

export function MainPanel(props: PanelControls) {
  const { bpm, onBpmChange, onTapTempo, padBank } = props;
  const host = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [portrait, setPortrait] = useState(false);
  const [tapLit, setTapLit] = useState(false);
  // What the LED and jog are on: BPM, or a CHOP count being picked.
  const [mode, setMode] = useState<'bpm' | 'chop'>('bpm');
  const [chopIndex, setChopIndex] = useState(() => CHOP_COUNTS.indexOf(16));
  const [message, setMessage] = useState('');
  // MENU (step 3a): the page open in the full-screen MENU frame, or null when the panel shows.
  const [menuPage, setMenuPage] = useState<MenuPage | null>(null);
  // PHRASE (step 3b): the small phrase overlay over the LED, bays and strip.
  const [phraseOpen, setPhraseOpen] = useState(false);
  /** The full screens (step 2): SONG > CHAIN > PHRASE. EXIT goes back one, to the screen this one was opened from. */
  const [screen, setScreen] = useState<PlayPlan['mode'] | 'table' | null>(null);
  /** TABLE (owner 2026-12-31) opened from the phrase goes back to it. */
  const [tableFromPhrase, setTableFromPhrase] = useState(false);
  const [phraseFromChain, setPhraseFromChain] = useState(false);
  const phraseFull = screen === 'phrase';
  // FOLLOW: the small phrase goes along with what its track plays.
  const [follow, setFollow] = useState(true);
  const track = projectController.getSelectedTrackIndex();
  const heardHere = useHeardPlaces()[track];
  const [firstTool, setFirstTool] = useState<PhraseTool | null>(null);
  // SOUND (step 4e, owner 2026-12-23): the pad's VOL / ENV / FLT / MOD, opened and closed by its key.
  const [soundOpen, setSoundOpen] = useState(false);
  const [soundPage, setSoundPage] = useState<SoundTab>('SOUND');
  const [menuSound, setMenuSound] = useState(false);
  // EFFECTS stay behind HOLD · FX (owner 2026-12-26): hold to show them, slide to keep them up.
  // EUCLID and POCKET open from the small phrase's own keys.
  const [fxHeld, setFxHeld] = useState(false);
  const [smallTool, setSmallTool] = useState<PhraseTool | null>(null);
  const togglePhrase = () => {
    setSmallTool(null);
    const open = !phraseOpen;
    setPhraseOpen(open);
    setFxHeld(false);
    // Landscape: the phrase leaves the EFFECTS spot free, so the pad's sound opens there beside it.
    if (!portrait) setSoundOpen(open);
  };
  const openFull = (tool: PhraseTool | null) => { setPhraseOpen(false); setFxHeld(false); setSoundOpen(false); setFirstTool(tool); setPhraseFromChain(false); setScreen('phrase'); };
  const openScreen = (next: 'song' | 'chain' | 'table') => { setPhraseOpen(false); setFxHeld(false); setSoundOpen(false); setMenuPage(null); setScreen(next); };
  const exitScreen = () => {
    setMenuPage(null);
    setScreen(menuPage || !screen || screen === 'song' ? null : screen === 'table' ? (tableFromPhrase ? 'phrase' : null) : screen === 'chain' ? 'song' : phraseFromChain ? 'chain' : null);
  };
  // SONG and TABLE are screens of their own.
  const lastMenuPage = useRef<MenuPage>('sampler');
  const openMenu = (page: MenuPage) => {
    // GROOVE keeps its own window for now (its MENU page comes with step 5).
    if (page === 'groove') { props.onOpenGroove(); return; }
    if (page === 'song' || page === 'table') { setTableFromPhrase(screen === 'phrase'); openScreen(page); return; }
    lastMenuPage.current = page;
    setMenuPage(page);
  };
  const sli = useSliPads(padBank, props.triggerPad);
  const snapHold = useRef<{ timer: number; reverted: boolean } | null>(null);
  const snapLastTap = useRef(0);
  const [snapLit, setSnapLit] = useState(() => projectController.hasSnapshot());
  const [sidechainPad, setSidechainPad] = useState<string | null>(null);
  useEffect(() => {
    const read = () => {
      setSnapLit(projectController.hasSnapshot());
      const sidechain = projectController.getSidechain();
      setSidechainPad(sidechain.sourceKind === 'pad' ? sidechain.sourcePad : null);
    };
    read();
    return projectController.subscribe(read);
  }, []);
  const [typing, setTyping] = useState<string | null>(null);
  const [resampleOpen, setResampleOpen] = useState(false);
  // DELETE (3e, owner 2026-12-21): tap DELETE, tap the pads to remove, tap DELETE again for the warning
  // window; its DELETE is the only confirm. Tap DELETE with nothing picked to leave.
  const [deletePicking, setDeletePicking] = useState(false);
  const [deletePicked, setDeletePicked] = useState<string[]>([]);
  const [deleteWarn, setDeleteWarn] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  // SOUND's LINK and MULTI (step 4j): one pad job at a time, so starting any of them ends the others.
  const [linkFrom, setLinkFrom] = useState<string | null>(null);
  const [multi, setMulti] = useState<string[] | null>(null);
  const perfMode = usePadPerfMode();
  /** The longer line on the SOUND bay's SMP and PAD tabs; it leaves with the LED message. */
  const [soundNote, setSoundNote] = useState('');
  const say = (led: string, note: string) => { setMessage(led); setSoundNote(note); };
  const endDelete = () => { setDeletePicking(false); setDeletePicked([]); setDeleteWarn(false); };
  const pressDelete = () => {
    setCopyFrom(null); setLinkFrom(null); setMulti(null);
    if (!deletePicking) { setDeletePicking(true); setDeletePicked([]); setMessage('PICK PADS'); return; }
    if (deletePicked.length === 0) { endDelete(); return; }
    setDeleteWarn(true);
  };
  // COPY (owner 2026-12-23): tap COPY, then each empty pad to paste on, in any bank; tap COPY again to finish.
  // A loaded pad is refused, so a copy can never replace a sample.
  const [copyFrom, setCopyFrom] = useState<string | null>(null);
  const pressCopy = () => {
    if (copyFrom) { setCopyFrom(null); setMessage('COPY END'); return; }
    if (!padBank.selectedPad.sampleKey) { setMessage('EMPTY PAD'); return; }
    endDelete(); setLinkFrom(null); setMulti(null);
    setCopyFrom(padBank.selectedPad.id);
    setMessage('PICK PADS');
  };
  const pasteTo = (padId: string) => {
    if (!copyFrom) return;
    if (padId === copyFrom) { setCopyFrom(null); setMessage('COPY END'); return; }
    if (padBank.slots[padId]?.sampleKey) { setMessage(`${padId} FULL`); return; }
    padBank.copyPad(copyFrom, padId)
      .then(() => { projectController.copyPadSound(copyFrom, padId); setMessage(`${copyFrom}>${padId}`); })
      .catch(() => setMessage('COPY FAIL'));
  };
  // LINK: tap LINK, then the pad whose sound this pad should share. On a linked pad the key unlinks it.
  const pressLink = () => {
    const id = padBank.selectedPad.id;
    if (linkFrom) { setLinkFrom(null); say('LINK END', ''); return; }
    try {
      if (projectController.getPadLinkOwner(id)) { projectController.unlinkPad(id); say('UNLINKED', `${id} HAS ITS OWN SOUND AGAIN`); return; }
    } catch (error) { say('NO LINK', error instanceof Error ? error.message.toUpperCase() : ''); return; }
    endDelete(); setCopyFrom(null); setMulti(null);
    setLinkFrom(id);
    setMessage('PICK PAD');
  };
  const linkTo = (padId: string) => {
    if (!linkFrom) return;
    setLinkFrom(null);
    if (padId === linkFrom) { say('LINK END', ''); return; }
    try {
      projectController.linkPad(linkFrom, padId);
      say(`${linkFrom}=${padId}`, `${linkFrom} NOW PLAYS ${projectController.getPadLinkOwner(linkFrom) ?? padId}'S SOUND`);
    } catch (error) { say('NO LINK', error instanceof Error ? error.message.toUpperCase() : ''); }
  };
  // MULTI: tap more pads, then every knob in SOUND moves them all to the same value. It ends when SOUND closes.
  const pressMulti = () => {
    if (multi) { setMulti(null); return; }
    endDelete(); setCopyFrom(null); setLinkFrom(null);
    setMulti([padBank.selectedPad.id]);
    setMessage('PICK PADS');
  };
  const toggleMulti = (padId: string) => setMulti((list) => (list ? (list.includes(padId) ? list.filter((id) => id !== padId) : [...list, padId]) : list));
  const holdTimer = useRef<number | null>(null);
  const phraseShown = (follow || !phraseOpen ? heardHere?.phrase : undefined) ?? projectController.getViewedPhrase()?.number;
  const pad = padBank.selectedPad;
  const padSli = Boolean(projectController.getState().sampler.pads[pad.id]?.sliActive);

  const jog = useJog((steps, fine, accel) => {
    if (mode === 'chop') {
      setChopIndex((at) => Math.max(0, Math.min(CHOP_COUNTS.length - 1, at + Math.sign(steps))));
      return;
    }
    const live = projectController.getState().settings.bpm;
    onBpmChange(Math.round((live + steps * (fine ? 0.1 : 1) * accel) * 10) / 10);
  }, mode === 'bpm' ? 5 : 14);

  useEffect(() => {
    const element = host.current;
    if (!element) return undefined;
    const fit = () => {
      const upright = element.clientHeight > element.clientWidth;
      setPortrait(upright);
      const [w, h] = upright ? [PORTRAIT_W, PORTRAIT_H] : [PANEL_W, PANEL_H];
      setScale(Math.min(element.clientWidth / w, element.clientHeight / h));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const ledValue = mode === 'chop' ? String(CHOP_COUNTS[chopIndex]) : ledBpm(bpm);
  // HALF on (owner 2026-12-25): the LED shows the clock, and under it the tempo the beat is felt at.
  const { settings } = projectController.getState();
  const halfFeel = settings.halfTime ? `½ = ${ledBpm(feelBpm(settings))} BPM` : null;
  const ledSub = mode === 'chop' ? 'CHOP · TAP CHOP' : halfFeel ?? 'BPM / VALUE';
  // Words on the LED (2e fix, owner 2026-12-20): a short message, or ERASE while ERASE is held, shows
  // in the big readout itself (SP-404 style), not in the small label under it.
  const audioOff = props.audioState !== 'running';
  const audioWord = props.audioState === 'closed' ? 'RELOAD' : props.audioBlocked ? 'BLOCKED' : 'TAP';
  const ledText = (audioOff && mode === 'bpm' && !props.eraseHeld ? audioWord : '') || message || (props.eraseHeld ? (props.eraseTarget ? `ERASE ${props.eraseTarget}` : 'ERASE') : '');
  const ledTextSize = ledText.length <= 5 ? 'is-text' : ledText.length <= 8 ? 'is-text mid' : 'is-text long';
  useEffect(() => {
    if (!message) return undefined;
    const timer = window.setTimeout(() => { setMessage(''); setSoundNote(''); }, MESSAGE_MS);
    return () => window.clearTimeout(timer);
  }, [message]);

  // Hold the LED to type a BPM (owner 2026-12-20).
  const ledDown = () => {
    if (audioOff) { props.onStartAudio(); return; }
    if (mode !== 'bpm') return;
    holdTimer.current = window.setTimeout(() => setTyping(ledBpm(bpm)), 450);
  };
  const ledUp = () => { if (holdTimer.current !== null) window.clearTimeout(holdTimer.current); holdTimer.current = null; };
  const commitTyping = () => {
    if (typing === null) return;
    const value = Number(typing.trim());
    if (typing.trim() && Number.isFinite(value)) onBpmChange(value);
    setTyping(null);
  };

  const setTrigger = (triggerMode: 'one-shot' | 'gate' | 'legato') => {
    if (pad.buffer) padBank.updatePad(pad.id, { triggerMode });
  };
  const toggleSlice = () => {
    if (!pad.buffer) { setMessage('NO SAMPLE'); return; }
    sli.handleSetSliActive(!padSli);
  };
  // SNAP (v5): tap = keep a snapshot of the arrangement, hold = revert to it (UNDO brings edits back).
  const snapDown = () => {
    const hold = { timer: 0, reverted: false };
    hold.timer = window.setTimeout(() => {
      hold.reverted = true;
      setMessage(props.onRevert() ? 'REVERT' : 'NO SNAP');
    }, SNAP_HOLD_MS);
    snapHold.current = hold;
  };
  const snapUp = () => {
    const hold = snapHold.current;
    snapHold.current = null;
    if (!hold) return;
    window.clearTimeout(hold.timer);
    if (hold.reverted) return;
    const now = performance.now();
    if (now - snapLastTap.current < SNAP_DOUBLE_TAP_MS) {
      // Double-tap: no snapshot kept, SNAP (and the SNAPSHOT key) back to neutral.
      snapLastTap.current = 0;
      projectController.clearSnapshot();
      setSnapLit(false);
      setMessage('CLEAR');
      return;
    }
    snapLastTap.current = now;
    projectController.takeSnapshot();
    setSnapLit(true);
    setMessage('SNAP');
  };
  const sliceCount = pad.sliceMarkers.length >= 2 ? pad.sliceMarkers.length - 1 : 0;
  const sliShown = sli.effectiveSliActive || sli.selectedPadSliEnabled;
  const chop = () => {
    if (!pad.buffer || !pad.sampleKey) { setMessage('NO SAMPLE'); return; }
    if (mode !== 'chop') { setMode('chop'); return; }
    const count = CHOP_COUNTS[chopIndex];
    setMode('bpm');
    const bank = pad.id[0] as 'A' | 'B' | 'C' | 'D';
    padBank.chopToBank(pad.id, bank, count)
      .then(() => setMessage(`CHOP ${count}`))
      .catch((error: unknown) => setMessage(error instanceof Error && /empty pads/.test(error.message) ? 'NO ROOM' : 'CHOP FAILED'));
  };
  const nextQuant = () => {
    const at = REC_QUANT_OPTIONS.indexOf(props.recQuant);
    props.onRecQuant(REC_QUANT_OPTIONS[(at + 1) % REC_QUANT_OPTIONS.length]);
  };

  const tap = () => {
    onTapTempo();
    setTapLit(true);
    window.setTimeout(() => setTapLit(false), 90);
  };

  const copyKey = (
    <button type="button" className={`btn copy-key ${copyFrom ? 'active' : ''}`} aria-pressed={copyFrom !== null}
      aria-label={copyFrom ? `Copying ${copyFrom}: tap empty pads, then here to finish` : `Copy pad ${pad.id}`} onClick={pressCopy}>COPY{copyFrom ? <><br />{copyFrom}</> : null}</button>
  );
  const padGrid = (
    <PadBankManager look="panel" slots={padBank.slots} activeBank={padBank.activeBank} selectedPadId={padBank.selectedPadId}
      padPlayMode={padBank.padPlayMode} chromaticRootOffset={padBank.chromaticRootOffset}
      setPadPlayMode={sli.handleSetPadPlayMode} setChromaticRootOffset={padBank.setChromaticRootOffset}
      triggerPad={sli.handleTriggerPad} deletePads={padBank.deletePads} copyPad={padBank.copyPad}
      storageReady={padBank.storageReady} updatePad={padBank.updatePad}
      sliActive={sliShown && !copyFrom && !linkFrom && !multi} setSliActive={sli.handleSetSliActive}
      sliceNotes={sli.selectedPadSliceNotes} setSliceNotes={sli.setSliceNotes}
      slicePage={sli.slicePage} setSlicePage={sli.setSlicePage} sidechainSourcePad={sidechainPad}
      toolPick={linkFrom ? { lit: [linkFrom], onPick: linkTo } : multi ? { lit: multi, onPick: toggleMulti } : undefined}
      copyPick={copyFrom ? { source: copyFrom, onPaste: pasteTo } : undefined}
      deletePick={deletePicking ? {
        selected: deletePicked,
        onToggle: (padId) => setDeletePicked((list) => list.includes(padId) ? list.filter((id) => id !== padId) : [...list, padId]),
      } : undefined} />
  );

  const goToPage = (page: MenuPage) => { if (page !== 'groove') setScreen(null); openMenu(page); };
  const onSampler = menuPage === 'sampler';
  const targets = multi && multi.length > 0 ? multi : [pad.id];
  const clearHits = () => {
    const cleared = projectController.clearPadHere(pad.id);
    say(cleared > 0 ? `CLR ${cleared}` : 'NO HITS', cleared > 0 ? `${pad.id}: ${cleared} HIT${cleared > 1 ? 'S' : ''} CLEARED, ENVELOPE RESET` : `${pad.id} HAS NO HITS IN THESE PHRASES`);
  };
  const crop = () => {
    if (!hasTrim(pad)) { say('NO TRIM', 'MOVE S OR E FIRST, ON SAMPLER'); return; }
    cropPad(padBank, pad.id);
    say('CROPPED', `${pad.id} NOW HOLDS ONLY S TO E`);
  };
  const toolNote = copyFrom ? `COPYING ${copyFrom}: TAP EMPTY PADS, THEN COPY TO FINISH`
    : linkFrom ? `TAP THE PAD WHOSE SOUND ${linkFrom} SHOULD SHARE`
      : multi ? 'TAP MORE PADS; EACH CELL MOVES THEM ALL'
        : deletePicking ? 'PICK PADS, THEN DELETE AGAIN'
          : soundNote || (perfMode ? `PADS ${perfMode === 'mute' ? 'MUTE' : 'SOLO'} INSTEAD OF PLAYING; HOLD THE KEY TO CLEAR` : '');
  const tools = {
    onTrigger: setTrigger, onPly: (plyMode: PadSlot['plyMode']) => padBank.updatePad(pad.id, { plyMode }),
    onLoop: () => padBank.updatePad(pad.id, toggleLoopStart(pad)), onSli: toggleSlice, onNotes: () => sli.setSliceNotes(!sli.selectedPadSliceNotes),
    slicePage: sliShown && sliceCount > 64 ? sli.slicePage : undefined, onSlicePage: () => sli.setSlicePage(sli.slicePage === 0 ? 1 : 0),
    onCrop: crop, onResetEnvelope: () => targets.forEach((id) => projectController.resetPadAdsr(id, 'manual-reset')), onResample: onSampler ? undefined : () => setResampleOpen(true),
    onChoke: (group: number | null) => targets.forEach((id) => projectController.setPadChokeGroup(id, group)),
    onLink: pressLink, onMulti: pressMulti, onClearHits: clearHits, onErase: props.onEraseHold, onDelete: pressDelete, copyKey,
    sliOn: padSli, notesOn: sli.selectedPadSliceNotes && sliceCount >= 2, linking: linkFrom !== null, multiCount: multi?.length ?? 0,
    eraseHeld: props.eraseHeld, deleting: deletePicking ? deletePicked.length : null, note: toolNote,
  };
  // LINK and MULTI live in SOUND, so they end when it closes.
  const soundShown = onSampler || (menuPage || screen ? menuSound : soundOpen);
  useEffect(() => { if (!soundShown) { setLinkFrom(null); setMulti(null); } }, [soundShown]);
  const picking = copyFrom !== null || linkFrom !== null || multi !== null || deletePicking;
  const soundBay = (
    <SoundBay pad={pad} targets={targets} onPitch={(pitch) => targets.forEach((id) => padBank.updatePad(id, { pitch }))} tab={soundPage} onTab={setSoundPage}
      onTable={() => { showSoundTable(); setMenuSound(false); goToPage('table'); }} onSampler={onSampler ? undefined : () => goToPage('sampler')} tools={tools} />
  );
  const soundAtFx = soundOpen && phraseOpen && !portrait;
  // Opening or closing the phrase puts EFFECTS away, so the key starts over too.
  const fxKey = <HoldLatchKey key={`${phraseOpen} ${screen}`} label="HOLD · FX" name="Effects" shown={fxHeld} onShow={setFxHeld} />;

  const moreKey = (
    <button type="button" className={`btn more-key ${props.moreOpen ? 'active' : ''}`} aria-expanded={props.moreOpen} onClick={props.onMore}>⋯ MORE</button>
  );
  const fillKeys = {
    onPointerDown: () => props.onFill(true), onPointerUp: () => props.onFill(false),
    onPointerCancel: () => props.onFill(false), onBlur: () => props.onFill(false),
  };

  return (
    <div ref={host} className="fx-panel" aria-label="Main panel">
      <div className="fit" style={{ width: (portrait ? PORTRAIT_W : PANEL_W) * scale, height: (portrait ? PORTRAIT_H : PANEL_H) * scale }}>
        <div className={`chassis ${portrait ? 'is-portrait' : ''} ${phraseOpen ? 'phrase-on' : ''} ${fxHeld ? 'fx-held' : ''}`}
          style={{ transform: `scale(${scale})`, ['--fit' as string]: scale, ...(portrait ? { width: PORTRAIT_W, height: PORTRAIT_H } : {}) }}>
          {phraseOpen && (
            <PhraseOverlay body={props.renderPhrase(smallTool, follow && !smallTool ? heardHere : null)} follow={follow} onFollow={setFollow} portrait={portrait} tool={smallTool} onTool={(tool) => setSmallTool((open) => (open === tool ? null : tool))}
              onGroove={props.onOpenGroove} onClose={togglePhrase} onExpand={() => openFull(smallTool)} />
          )}
          <div className="screw tl" /><div className="screw tr" /><div className="screw bl" /><div className="screw br" />

          <section className="top-section">
            <div className="bay lcd-bay">
              <div className="bay-title"><span>DISPLAY</span><span className="lcd-status">{props.displayStatus}</span></div>
              <div className="lcd-bezel"><div className="lcd-screen">
                <MainLcd slots={padBank.slots} selectedPadId={padBank.selectedPadId} playing={props.playing} step={props.step} bpm={bpm}
                  active={!menuPage && !screen} notice={props.notice} audioHint={props.audioHint} takeKeys={props.takeKeys} />
              </div></div>
              <div className="q-row"><div className="lcd-master">{props.masterVolume}</div><div className="q-btns">{slots(3, 'qb')}<button type="button" className={`btn ${menuPage ? 'active' : ''}`} onClick={() => openMenu(lastMenuPage.current)}>MENU</button></div></div>
            </div>

            <div className="top-center">
              <div className="bezel"><div className="halo"><div className="led-glass">
                {typing !== null ? (
                  <input className="led-type" aria-label="Type a BPM" inputMode="decimal" autoFocus value={typing}
                    onChange={(event) => setTyping(event.target.value)} onBlur={commitTyping}
                    onKeyDown={(event) => { if (event.key === 'Enter') commitTyping(); if (event.key === 'Escape') setTyping(null); }} />
                ) : (
                  <div className={`led-readout ${ledText ? ledTextSize : ''}`} role="status" aria-label={ledText || `${ledSub} ${ledValue}`} title={audioOff ? 'Tap to start audio' : 'Hold to type a BPM'}
                    onPointerDown={ledDown} onPointerUp={ledUp} onPointerLeave={ledUp} onPointerCancel={ledUp}>{ledText || <PixelReadout text={ledValue} />}</div>
                )}
                <div className="led-sub">{ledText ? `${ledSub.split(' ')[0]} ${ledValue}` : ledSub}</div>
              </div></div></div>
              <div className="center-low">
                <div className="led-circle-wrap" style={{ gap: 3 }}>
                  <button type="button" className="tap-btn" aria-label="Tap tempo" onClick={tap}>
                    <span className={`led ${tapLit ? 'red-on' : ''}`} />
                  </button>
                  <span className="lbl dark">TAP<br />TEMPO</span>
                </div>
                <div className="jog-wrap">
                  <div className="jog-dial" role="slider" aria-label="Jog: tempo" aria-valuenow={bpm} aria-valuemin={20} aria-valuemax={300}
                    title="Drag up for whole BPM, sideways for 0.1" style={{ transform: `rotate(${jog.angle}deg)` }} {...jog.handlers}>
                    <div className="jog-dimple" />
                  </div>
                  <span className="lbl dark">JOG / VALUE</span>
                </div>
              </div>
            </div>

            <div className="top-right">
              <div className="brand-row"><span className="brand-main">SP-M8x</span>{!portrait && moreKey}</div>
              <div className="bay">
                <div className="bay-title"><span>SEQUENCER</span><span>{phraseShown ? `T${track + 1} · PHRASE ${toHex(phraseShown)}` : `T${track + 1} · NO PHRASE`}</span></div>
                <div className="g3">
                  <button type="button" className="btn icy" aria-label="Full phrase view" onClick={() => openFull(null)}>PHRASE</button>
                  <button type="button" className="btn icy" aria-label="Song" onClick={() => openScreen('song')}>SONG</button>
                  <button type="button" className="btn" onClick={props.onOpenGroove}>GROOVE</button>
                </div>
              </div>
              <div className={portrait ? 'g5' : 'g4'}>
                <button type="button" data-performance-touch className={`btn ${props.eraseHeld ? 'active' : ''}`} title="Hold to erase"
                  onPointerDown={() => props.onEraseHold(true)} onPointerUp={() => props.onEraseHold(false)} onPointerCancel={() => props.onEraseHold(false)}>ERASE</button>
                <button type="button" className={`btn pink ${padSli ? 'active' : ''}`} onClick={toggleSlice}>SLICE</button>
                <button type="button" className="btn icy" aria-label={`Record bars: ${props.recBars}. The length a recording gives a track with nothing in it`}
                  onClick={() => props.onRecBars(REC_BARS_OPTIONS[(REC_BARS_OPTIONS.indexOf(props.recBars) + 1) % REC_BARS_OPTIONS.length])}>REC BARS<br />{props.recBars}</button>
                {portrait && moreKey}
                <button type="button" className="btn red solid" onClick={() => setResampleOpen(true)}>RESAMPLE</button>
              </div>
              <div className="bay">
                <div className="bay-title"><span>PAD / REC</span><span>PAD {pad.id}</span></div>
                <div className="g3" style={{ marginBottom: 5 }}>
                  <button type="button" className="btn icy" onClick={nextQuant}>REC QUANT<br />{quantLabel(props.recQuant)}</button>
                  <button type="button" className={`btn ${props.velMode === 'zone' ? 'active' : ''}`} onClick={() => props.onVelMode(props.velMode === 'zone' ? 'fixed' : 'zone')}>VEL<br />{props.velMode === 'zone' ? 'ZONE' : 'FIXED'}</button>
                  <ImportKey padId={pad.id} disabled={!padBank.storageReady} onMessage={say}
                    onSample={(padId, buffer, name, audio, options) => { padBank.loadSample(padId, buffer, name, audio, options); projectController.resetPadAdsr(padId, 'sample-loaded'); }} />
                </div>
                <div className="g5">
                  <button type="button" className={`btn pink ${pad.triggerMode === 'one-shot' ? 'active' : ''}`} onClick={() => setTrigger('one-shot')}>1-SHOT</button>
                  <button type="button" className={`btn pink ${pad.triggerMode === 'gate' ? 'active' : ''}`} onClick={() => setTrigger('gate')}>GATE</button>
                  <button type="button" className={`btn pink ${pad.triggerMode === 'legato' ? 'active' : ''}`} onClick={() => setTrigger('legato')}>LEGATO</button>
                  {copyKey}
                  <button type="button" className={`btn red ${mode === 'chop' ? 'active' : ''}`} onClick={chop}>CHOP</button>
                </div>
              </div>
              {soundOpen && !soundAtFx && <div className="sound-over">{soundBay}</div>}
            </div>
          </section>

          <QuickStrip onOpenMixer={() => openMenu('mixer')} />

          <section className="bottom-section">
            <div className="bottom-left">
              <div className="fx-spot">
                <PanelFxBay />
                {soundAtFx && soundBay}
              </div>
              <div className="bay tr-bay">
                <div className="bay-title"><span>TRANSPORT</span>{!portrait && fxKey}</div>
                <div className="tr-keys">
                  <button type="button" className={`btn red rec ${props.armed ? 'active' : ''}`} aria-pressed={props.armed} onClick={props.onToggleArm}>● REC</button>
                  <button type="button" className={`btn pause ${props.paused ? 'active' : ''}`} aria-pressed={props.paused} disabled={!props.playing} onClick={props.onPause}>{props.paused ? 'PAUSED' : 'PAUSE'}</button>
                  <button type="button" className={`btn ${props.countIn ? 'active' : ''}`} aria-pressed={props.countIn} onClick={props.onCountIn}>COUNT IN</button>
                  <button type="button" className={`btn ${props.click ? 'active' : ''}`} aria-pressed={props.click} onClick={props.onClickToggle}>CLICK</button>
                  {portrait && fxKey}
                  <button type="button" className={`btn green play ${props.playing ? 'active' : ''}`} aria-pressed={props.playing} onClick={() => props.onPlayStop('song')}><PlayMark /> PLAY / STOP</button>
                </div>
              </div>
            </div>
            <div className="bottom-right">
              <div className="pad-zone">
                <div className="bank-strip">
                  {BANKS.map((bank) => (
                    <button key={bank} type="button" className={`btn icy ${padBank.activeBank === bank ? 'active' : ''}`}
                      aria-pressed={padBank.activeBank === bank} aria-label={`Bank ${bank}`} onClick={() => padBank.setActiveBank(bank)}>{bank}</button>
                  ))}
                  <button type="button" data-performance-touch className={`btn pink col ${snapLit ? 'active' : ''}`} aria-label="Snapshot: tap to keep, hold to revert, double-tap to clear"
                    onPointerDown={snapDown} onPointerUp={snapUp} onPointerCancel={() => { if (snapHold.current) window.clearTimeout(snapHold.current.timer); snapHold.current = null; }}>
                    SNAP<br /><span className="snap-sub">HOLD = REVERT</span>
                  </button>
                </div>
                {padGrid}
              </div>
              <div className="utility-strip">
                <button type="button" className={`btn icy ${phraseOpen ? 'active' : ''}`} aria-pressed={phraseOpen} onClick={togglePhrase}>PHRASE<br />▸</button>
                <button type="button" className="btn" disabled={!props.canUndo} onClick={props.onUndo}>UNDO</button>
                <button type="button" className={`btn red ${deletePicking ? 'active' : ''}`} aria-pressed={deletePicking}
                  aria-label={deletePicking ? (deletePicked.length ? `Delete ${deletePicked.join(', ')}: opens the warning` : 'Leave delete: no pads picked') : 'Delete pads: pick the pads next'}
                  onClick={pressDelete}>DELETE{deletePicking && deletePicked.length > 0 ? <><br />{deletePicked.length}</> : null}</button>
                <button type="button" className={`btn icy ${soundOpen ? 'active' : ''}`} aria-pressed={soundOpen}
                  aria-label={`Sound of pad ${pad.id}: volume, envelope, filter, modulation`} onClick={() => setSoundOpen((open) => !open)}>SOUND{perfMode ? <><br />{perfMode === 'mute' ? 'MUTE ON' : 'SOLO ON'}</> : null}</button>
                {sliShown && sliceCount > 64 && (
                  <button type="button" className="btn icy active" aria-label={`Slice page ${sli.slicePage + 1}: slices ${sli.slicePage * 64 + 1} to ${sli.slicePage * 64 + 64}`}
                    onClick={() => sli.setSlicePage(sli.slicePage === 0 ? 1 : 0)}>SLI<br />PG {sli.slicePage + 1}</button>
                )}
                <button type="button" data-performance-touch className={`btn pink util-lg ${props.fillActive ? 'active' : ''}`} aria-pressed={props.fillActive} {...fillKeys}>FILL<br />HOLD</button>
              </div>
            </div>
          </section>
        </div>
      </div>
      {(menuPage || screen) && (
        <MenuFrame page={menuPage ?? lastMenuPage.current} onPage={goToPage}
          onExit={exitScreen}
          onPath={!menuPage && (screen === 'chain' || screen === 'phrase' || screen === 'table') ? (part) => setScreen(part === 0 ? 'song' : part === 1 ? 'chain' : 'phrase') : undefined}
          title={menuPage ? undefined : screen === 'song' ? 'SONG' : screen === 'chain' ? 'SONG › CHAIN' : screen === 'table' ? 'SONG › CHAIN › PHRASE › TABLE' : 'SONG › CHAIN › PHRASE'} list={menuPage ? undefined : false} onGroove={menuPage ? undefined : props.onOpenGroove}
          needPads={picking || (menuSound && soundPage === 'PAD')}
          body={menuPage ? props.renderMenuPage(menuPage, {
            sound: soundBay, sliOn: sliShown, onSlice: (slice) => sli.handleTriggerPad(pad.id, undefined, 0, undefined, slice, false),
            pads: (
              <>
                <div className="bank-strip pop-banks">
                  {BANKS.map((bank) => (
                    <button key={bank} type="button" className={`btn icy ${padBank.activeBank === bank ? 'active' : ''}`}
                      aria-pressed={padBank.activeBank === bank} aria-label={`Bank ${bank}`} onClick={() => padBank.setActiveBank(bank)}>{bank}</button>
                  ))}
                </div>
                {padGrid}
              </>
            ),
          }) : screen === 'song' ? props.renderSong(() => setScreen('chain'))
            : screen === 'chain' ? props.renderChain(() => { setFirstTool(null); setPhraseFromChain(true); setScreen('phrase'); })
              : <div className="phr-screen phr-full-screen">{screen === 'table' ? props.renderTable({ id: pad.id, name: pad.name }) : props.renderPhraseFull(firstTool)}</div>}
          ledValue={message || ledBpm(bpm)} ledLabel={message ? '' : halfFeel ?? 'BPM'} playing={props.playing} onPlayStop={() => props.onPlayStop(menuPage || !screen ? 'song' : screen === 'table' ? 'phrase' : screen)}
          armed={props.armed} onToggleArm={props.onToggleArm}
          recQuantLabel={quantLabel(props.recQuant)} onRecQuant={nextQuant}
          velLabel={props.velMode === 'zone' ? 'ZONE' : 'FIXED'} onVel={() => props.onVelMode(props.velMode === 'zone' ? 'fixed' : 'zone')}
          snapLit={snapLit} onSnapDown={snapDown} onSnapUp={snapUp} pads={padGrid} copyKey={copyKey}
          canUndo={props.canUndo} onUndo={props.onUndo}
          sound={soundBay} soundOpen={menuSound} onSound={() => setMenuSound((open) => !open)}
          onMenu={menuPage ? undefined : () => goToPage(lastMenuPage.current)}
          activeBank={padBank.activeBank} onBank={padBank.setActiveBank}
          paused={props.paused} onPause={props.onPause} fillActive={props.fillActive} onFill={props.onFill}
          moreOpen={props.moreOpen} onMore={props.onMore} takeKeys={props.takeKeys} notice={props.notice} />
      )}
      {deleteWarn && (
        <div role="alertdialog" aria-modal="true" aria-label="Delete pads"
          className="resample-panel fixed inset-0 z-50 flex items-center justify-center bg-black/70">
          <div className="w-full max-w-md rounded-lg border border-cyan-800 bg-zinc-950 p-4 font-mono text-xs text-zinc-200 flex flex-col gap-3">
            <span className="text-cyan-300 font-bold">DELETE {deletePicked.length} PAD{deletePicked.length > 1 ? 'S' : ''}</span>
            <ul className="flex flex-col gap-1">
              {deletePicked.map((id) => <li key={id} className="text-amber-300">{id} · {padBank.slots[id]?.name || 'EMPTY'}</li>)}
            </ul>
            <p className="text-zinc-400">Their samples, sound settings and hits in every phrase are removed. UNDO can't bring them back.</p>
            <div className="flex justify-end gap-2">
              <button type="button" className="compact-block-button px-3 py-1" disabled={deleteBusy} onClick={endDelete}>CANCEL</button>
              <button type="button" className="compact-block-button px-3 py-1 bg-rose-900 text-rose-100" disabled={deleteBusy}
                onClick={() => {
                  const targets = [...deletePicked];
                  setDeleteBusy(true);
                  void padBank.deletePads(targets)
                    // A fresh pad (2026-12-07): its sound goes back to default and its hits leave every phrase, as on SAMPLER.
                    .then(() => { targets.forEach((id) => projectController.resetPadSound(id)); endDelete(); setMessage(`DEL ${targets.length}`); })
                    .catch(() => { setDeleteWarn(false); setMessage('DEL FAIL'); })
                    .finally(() => setDeleteBusy(false));
                }}>DELETE</button>
            </div>
          </div>
        </div>
      )}
      {resampleOpen && (
        <ResamplePanel selectedPadId={pad.id} getPadSettings={padBank.getPadSettings} onChopToEmptyPads={padBank.chopToBank}
          onLoadSample={(padId, buffer, name, audio, options) => { padBank.loadSample(padId, buffer, name, audio, options); projectController.resetPadAdsr(padId, 'manual-reset'); }}
          storageReady={padBank.storageReady} onClose={() => setResampleOpen(false)} />
      )}
    </div>
  );
}
