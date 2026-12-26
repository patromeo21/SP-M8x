/**
 * The main LCD (CSS step 4d, approved look "SHARP", owner 2026-12-23): the followed track (T1-T8 keys).
 * Playing: its sound on a stereo stage, left to right as heard, at its real dB; past 0 dB turns white.
 * Stopped: the selected pad's sample, start to end, with its slices. The canvas is drawn outside React.
 * TRK / MST (step 4g): MST shows the whole mix after the master chain and stays latched when the track changes.
 * It opens on NIGHT RANGE; a tap on the picture flips it with GRAVITY. The delay shows as rain and wind.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { BAND_SAMPLES, METER_SAMPLES, STAGE_SAMPLES } from '../audio/trackMeters';
import { projectController } from '../project/projectController';
import { instrumentIdToPadId } from '../sampler/padIds';
import type { PadSlot } from '../sampler/usePadBank';
import { getDisplaySubtick } from '../tracker/subtickReadout';
import { trackSteps } from '../tracker/timingGrid';
import { trackerEngine } from '../tracker/trackerEngine';
import { dbHeight, formatDb, peakLevel, toDb } from './lcdMath';
import { ReliefStore } from './reliefStore';
import { NOTICE_MS, noticeStays, padReadout, type PadReadout } from './lcdReadout';
import { DOTS_H, DOTS_W, K, LCD_COLORS as C, box, dottedLine, drawBig, drawSmall, smallWidth } from './lcdText';
import { NOTE_BINS, MstLevels, noteAt, readNotes, readPlayer, wholeDb } from './mstMath';
import { MstScene, type MstLook } from './mstScene';
import { Weather } from './weather';
import { FRONT_W, SCENE_X, SCENE_Y, WaveScene, clamp, heightColor } from './waveScene';

const FALL_DB_PER_SECOND = 55;
const PEAK_HOLD_MS = 1600;
/** The TRK / MST switch on the top line, in LCD dots, and the knob's travel. */
const SWITCH = { x: 184, width: 150, knob: 48, travel: 99 } as const;
const TAP_PX = 8;

export interface MainLcdProps {
  slots: Record<string, PadSlot>;
  selectedPadId: string;
  playing: boolean;
  /** The step the panel shows (playhead, or the paused position). */
  step: number;
  bpm: number;
  /** False while a full-screen page covers the panel: the LCD then stops drawing. */
  active: boolean;
  /** App message; `noticeStuck` keeps a failure up until it is cleared. */
  notice: string;
  noticeStuck: boolean;
  /** Shown while audio is not running. */
  audioHint: string;
  /** ABORT / KEEP / DISCARD, when they apply. */
  takeKeys: ReactNode;
}

const reliefs = new ReliefStore();

/** The top line and the frame both views share. */
function paintTop(g: CanvasRenderingContext2D, tag: string, name: string, phrase: number, bpm: number): void {
  box(g, C.black, 0, 0, DOTS_W, DOTS_H);
  box(g, C.purple, 4, 3, smallWidth(tag) + 8, 20);
  drawSmall(g, 8, 6, tag, C.black);
  drawSmall(g, smallWidth(tag) + 22, 6, name, C.text);
  drawSmall(g, 504, 6, `P${String(phrase + 1).padStart(2, '0')} ${bpm.toFixed(1)}`, C.orange, 2, true);
  dottedLine(g, 28);
  dottedLine(g, 170);
  for (const x of [128, 256, 384]) for (let y = 176; y < 215; y += 3) box(g, C.line, x, y, 1, 1);
  drawSmall(g, 8, 252, 'STEP', C.orange);
  drawSmall(g, 100, 259, 'SUB', C.label, 1);
}

/** What stands still in MST. */
function paintMstStill(g: CanvasRenderingContext2D, look: MstLook, phrase: number, bpm: number): void {
  paintTop(g, 'MST', 'MIX', phrase, bpm);
  drawSmall(g, 504, 112, 'MASTER OUT', C.text, 2, true);
  drawSmall(g, 504, 134, 'AFTER CHAIN', C.cyan, 2, true);
  drawSmall(g, 504, 156, 'DB NOW', C.label, 1, true);
  if (look === 'range') {
    ([[30, '30'], [100, '100'], [300, '300'], [1000, '1K'], [3000, '3K'], [10000, '10K']] as const)
      .forEach(([hz, label]) => drawSmall(g, SCENE_X + Math.round(noteAt(hz) * FRONT_W), 156, label, C.label, 1));
  } else {
    drawSmall(g, 5, 156, 'L', C.label, 1);
    drawSmall(g, 121, 156, 'C', C.label, 1);
    drawSmall(g, 238, 156, 'R', C.label, 1);
  }
  ['PEAK', 'AVG', 'GLUE', 'LIMIT'].forEach((label, index) => drawSmall(g, Math.round(64 + 128 * index - smallWidth(label, 1) / 2), 178, label, C.label, 1));
}

/** The latching TRK / MST switch; `at` is the knob, 0 = TRK, 1 = MST. */
function drawSwitch(g: CanvasRenderingContext2D, at: number): void {
  const { x, width, knob, travel } = SWITCH;
  const master = at > 0.5;
  box(g, C.line, x, 4, width, 18);
  box(g, C.black, x + 1, 5, width - 2, 16);
  drawSmall(g, x + 9, 10, 'TRK', C.label, 1);
  drawSmall(g, x + width - 25, 10, 'MST', C.label, 1);
  box(g, master ? C.orange : C.purple, x + 3 + at * travel - (at > 0.99 ? 1 : 0), 6, knob, 14);
  drawSmall(g, Math.round(x + 18 + at * travel), 10, master ? 'MST' : 'TRK', C.black, 1);
}

const heat = (db: number, calm: string): string => (db > -0.5 ? C.red : db > -6 ? C.orange : calm);

/** Everything still between hits: header, pad, numbers, slice ticks. Redrawn only when it changes. */
function paintStill(g: CanvasRenderingContext2D, track: number, padId: string, pad: PadReadout, phrase: number, bpm: number, playing: boolean): void {
  paintTop(g, `T${track + 1}`, track < 4 ? 'BUS A' : 'BUS B', phrase, bpm);
  drawBig(g, 504, 55, padId, C.purple, 'pad');
  drawSmall(g, 504, 112, pad.name, C.text, 2, true);
  drawSmall(g, 504, 134, pad.detail, C.cyan, 2, true);
  if (playing) {
    drawSmall(g, 5, 156, 'L', C.label, 1);
    drawSmall(g, 121, 156, 'C', C.label, 1);
    drawSmall(g, 238, 156, 'R', C.label, 1);
  } else {
    pad.marks.forEach((mark, index) => {
      const lit = pad.sliceIndex >= 0 && (index === pad.sliceIndex || index === pad.sliceIndex + 1);
      box(g, lit ? C.cyan : C.label, SCENE_X + Math.round(mark * FRONT_W), 154, 1, lit ? 8 : 5);
    });
  }
  ([['STRT', pad.start, C.value], ['END', pad.end, C.value], ['SLC', pad.slice, C.cyan], ['MODE', pad.mode, C.cyan]] as const)
    .forEach(([label, value, color], index) => {
      const x = 64 + 128 * index;
      drawSmall(g, Math.round(x - smallWidth(label, 1) / 2), 178, label, C.label, 1);
      drawBig(g, x, 197, value, color, 'value');
    });
}

export function MainLcd(props: MainLcdProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef(props);
  live.current = props;
  const tilt = useRef(0.6);
  const drag = useRef<{ x: number; y: number; tilt: number; width: number; height: number; onSwitch: boolean; onPicture: boolean; knob: number; moved: boolean } | null>(null);
  const view = useRef<{ master: boolean; look: MstLook; knob: number }>({ master: false, look: 'range', knob: 0 });
  const [masterShown, setMasterShown] = useState(false);
  const showMaster = (master: boolean) => { view.current.master = master; setMasterShown(master); };
  const { active, notice, noticeStuck } = props;

  const [expired, setExpired] = useState('');
  useEffect(() => {
    setExpired('');
    if (!notice || noticeStuck || noticeStays(notice)) return;
    const timer = window.setTimeout(() => setExpired(notice), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice, noticeStuck]);
  const message = (notice && notice !== expired ? notice : '') || props.audioHint;

  useEffect(() => {
    const screen = canvas.current?.getContext('2d', { alpha: false });
    const stillCanvas = document.createElement('canvas');
    stillCanvas.width = DOTS_W * K;
    stillCanvas.height = DOTS_H * K;
    const still = stillCanvas.getContext('2d', { alpha: false });
    if (!active || !screen || !still) return;
    const scene = new WaveScene();
    const mstScene = new MstScene();
    const weather = new Weather();
    const levels = new MstLevels();
    const stereo = (size: number) => [new Float32Array(size), new Float32Array(size)] as const;
    const mixOut = stereo(METER_SAMPLES);
    const mixInto = stereo(METER_SAMPLES);
    const mixNotes = stereo(METER_SAMPLES / 2);
    const trackPair = stereo(BAND_SAMPLES);
    const echo = new Float32Array(1024);
    const notePower = new Float32Array(NOTE_BINS + 1);
    const noteCurve = new Float32Array(NOTE_BINS + 1).fill(-1);
    let mstLook: MstLook | null = null;
    const left = new Float32Array(METER_SAMPLES);
    const right = new Float32Array(METER_SAMPLES);
    const leftDb = new Float32Array(STAGE_SAMPLES / 2);
    const rightDb = new Float32Array(STAGE_SAMPLES / 2);
    let frame = 0;
    let last = 0;
    let heardAt = 0;
    let heardTrack = -1;
    let deafUntil = 0;
    let level = -Infinity;
    let peak = -Infinity;
    let peakAt = 0;
    let shown: { track: number; padId: string } | null = null;
    let slice = 0;
    let stillKey = '';
    let sample: AudioBuffer | null | undefined;
    let shownRelief = false;

    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const dt = Math.min(0.05, last ? (now - last) / 1000 : 0);
      last = now;
      if (document.hidden) return;
      const { slots, selectedPadId, playing, step, bpm } = live.current;
      const state = projectController.getState();
      const patternIndex = state.settings.activePatternIndex;
      const pattern = state.tracker.patterns[patternIndex];
      // The track on screen everywhere else too: a pad with a track of its own selects it when hit (4h).
      const track = projectController.getSelectedTrackIndex();
      const steps = pattern?.tracks[track]?.steps;

      const { master, look } = view.current;
      if (!drag.current?.onSwitch) view.current.knob += ((master ? 1 : 0) - view.current.knob) * Math.min(1, dt * 18);
      const at = Math.max(0, step);
      const page = Math.floor(at / 16) * 16;
      if (master) {
        drawMaster(now, dt, look, patternIndex, at, page);
        return;
      }
      if (mstLook) {
        // Back to the track: its meters start fresh.
        mstLook = null;
        audioEngine.meterAllTracks(false);
        heardTrack = -1;
      }

      // Which pad: playing, the newest one on this track; stopped, the selected pad.
      const voice = audioEngine.getLatestVoice(playing ? { trackIndex: track } : { padId: selectedPadId });
      let padId = selectedPadId;
      if (playing) {
        padId = voice?.padId ?? (shown?.track === track ? shown.padId : '');
        if (!padId) padId = steps?.map((item) => instrumentIdToPadId(item?.instrumentId ?? null)).find(Boolean) ?? selectedPadId;
      }
      if (shown?.padId !== padId) slice = 0;
      shown = { track, padId };
      const pad = slots[padId];
      const frameAt = voice && pad?.buffer ? voice.position * pad.buffer.sampleRate : null;
      const readout = padReadout(pad, frameAt, slice);
      slice = Math.max(0, readout.sliceIndex);

      // What it sounds like, read from the audio itself.
      const meterTrack = playing ? track : voice?.trackIndex ?? (heardTrack < 0 ? track : heardTrack);
      if (meterTrack !== heardTrack) {
        heardTrack = meterTrack;
        scene.clear();
        level = peak = -Infinity;
        // The analysers still hold the old track for a moment: wait until they only hold the new one.
        const context = audioEngine.getContext();
        deafUntil = context ? context.currentTime + STAGE_SAMPLES / context.sampleRate + 0.02 : 0;
      }
      const meter = audioEngine.meterTrack(meterTrack);
      const context = audioEngine.getContext();
      let heardDb = -Infinity;
      level -= dt * FALL_DB_PER_SECOND;
      if (level < -99) level = -Infinity;
      const hearing = Boolean(meter && context && context.currentTime >= deafUntil);
      if (meter && context && hearing) {
        meter.level[0].getFloatTimeDomainData(left);
        meter.level[1].getFloatTimeDomainData(right);
        const fresh = Math.round((context.currentTime - heardAt) * context.sampleRate);
        heardAt = context.currentTime;
        heardDb = toDb(peakLevel(left, right, Math.max(1, Math.min(METER_SAMPLES, fresh)), (pad?.buffer?.numberOfChannels ?? 1) > 1));
        if (heardDb > level) level = heardDb;
        meter.stage[0].getFloatFrequencyData(leftDb);
        meter.stage[1].getFloatFrequencyData(rightDb);
      }
      if (level >= peak || now - peakAt > PEAK_HOLD_MS) {
        peak = level;
        peakAt = now;
      }
      scene.hear(now, dt, playing ? heardDb : -Infinity, hearing && playing ? leftDb : null, hearing && playing ? rightDb : null);
      if (!playing) {
        const buffer = pad?.buffer ?? null;
        if (buffer !== sample) {
          // The new picture goes up on the next frame, so it never lands on top of the tap's own work.
          sample = buffer;
          shownRelief = false;
          if (!buffer) scene.setSample(null);
        } else if (buffer && !shownRelief) {
          const relief = reliefs.get(buffer);
          if (relief) scene.setSample(relief);
          shownRelief = relief !== null;
        }
        if (voice && buffer) scene.sound(voice.position / buffer.duration, heardDb);
        else scene.silence();
      }

      if (!playing) reliefs.work(slots, sample ?? null, sample && !shownRelief ? 5 : 1.5);

      const key = [track, padId, readout.name, readout.detail, readout.start, readout.end, readout.slice, readout.mode, readout.marks.length, patternIndex, bpm, playing].join('|');
      if (key !== stillKey) {
        stillKey = key;
        paintStill(still, track, padId, readout, patternIndex, bpm, playing);
      }
      screen.drawImage(stillCanvas, 0, 0);
      screen.drawImage(scene.draw({ now, dt, playing, region: readout.region, tilt: tilt.current }), SCENE_X * K, SCENE_Y * K);
      drawSmall(screen, 504, 156, `PEAK ${formatDb(peak)} DB`, C.label, 1, true);
      drawSwitch(screen, view.current.knob);

      // A looping track (LOOP) lights its own steps, on its own row, and none past the loop.
      const phraseLength = pattern?.length ?? 16;
      const length = trackSteps(pattern?.tracks[track]?.loop, phraseLength);
      const own = length < phraseLength ? (trackerEngine.heardRow(track) ?? at) % length : at;
      drawFoot(own, Math.floor(own / 16) * 16, length, (index) => {
        const item = steps?.[index];
        return item && instrumentIdToPadId(item.instrumentId) !== null ? (item.velocity ?? 127) / 127 : null;
      }, `${playing ? `T${meterTrack + 1}` : padId} ${formatDb(level)}`);
    };

    /** The 16 step lights and the bottom line. `hit`: the step's loudness 0-1, null for an empty step. */
    const drawFoot = (at: number, page: number, length: number, hit: (index: number) => number | null, reading: string) => {
      for (let i = 0; i < 16; i++) {
        if (page + i >= length) continue;
        const x = 10 + 30 * i + 6 * (i >> 2);
        const now16 = page + i === at;
        const loud = hit(page + i);
        if (loud !== null) box(screen, now16 ? C.orange : heightColor(dbHeight(toDb(loud))), x, 226, 22, 14);
        else box(screen, now16 ? C.orange : C.label, x + 9, 231, 4, 4);
      }
      drawSmall(screen, 72, 252, (at % 16).toString(16), C.orange);
      drawSmall(screen, 129, 259, String(getDisplaySubtick()), C.label, 1);
      drawSmall(screen, 504, 252, reading, C.label, 2, true);
    };

    /** MST: the whole mix, read from the audio before and after the master chain. */
    const drawMaster = (now: number, dt: number, look: MstLook, patternIndex: number, at: number, page: number) => {
      const { slots, playing, bpm } = live.current;
      const state = projectController.getState();
      const context = audioEngine.getContext();
      const meter = audioEngine.meterMaster();
      if (look !== mstLook) {
        mstScene.clear();
        if (!mstLook) {
          levels.clear();
          weather.clear();
          heardAt = context?.currentTime ?? 0;
        }
        mstLook = look;
        if (look === 'range') audioEngine.meterAllTracks(false);
      }
      const delay = audioEngine.getLiveSendDelay();
      let echoPeak = 0;
      if (meter && context) {
        const fresh = Math.max(1, Math.round((context.currentTime - heardAt) * context.sampleRate));
        heardAt = context.currentTime;
        for (const side of [0, 1] as const) {
          meter.out[side].getFloatTimeDomainData(mixOut[side]);
          meter.into[side].getFloatTimeDomainData(mixInto[side]);
        }
        levels.hear(now, dt, fresh, mixOut, mixInto, meter.unityDb + toDb(audioEngine.getMasterVolume()), meter.glueDb());
        meter.echo.getFloatTimeDomainData(echo);
        for (const value of echo) echoPeak = Math.max(echoPeak, Math.abs(value));
        if (look === 'range') {
          for (const side of [0, 1] as const) meter.out[side].getFloatFrequencyData(mixNotes[side]);
          readNotes(mixNotes[0], mixNotes[1], context.sampleRate, notePower, noteCurve);
        } else {
          audioEngine.meterTrack(projectController.getSelectedTrackIndex());
          const players = (audioEngine.meterAllTracks(true) ?? []).map(([left, right], track) => {
            left.getFloatTimeDomainData(trackPair[0]);
            right.getFloatTimeDomainData(trackPair[1]);
            const voice = audioEngine.getLatestVoice({ trackIndex: track });
            return readPlayer(trackPair[0], trackPair[1], fresh, ((voice && slots[voice.padId]?.buffer?.numberOfChannels) || 1) > 1);
          });
          mstScene.hearPlayers(now, dt, levels.wanted, levels.out, levels.held, players);
        }
      } else levels.rest(now, dt);
      if (look === 'range') mstScene.hearNotes(dt, levels.wanted, levels.out, noteCurve);
      weather.follow(dt, echoPeak, delay.ret, delay.feedback);

      const key = ['MST', look, patternIndex, bpm].join('|');
      if (key !== stillKey) {
        stillKey = key;
        paintMstStill(still, look, patternIndex, bpm);
      }
      screen.drawImage(stillCanvas, 0, 0);
      weather.draw(screen, now, dt, false);
      const picture = mstScene.draw({ now, dt, look, playing, step: at, averageDb: levels.average, wantedDb: levels.wanted, held: levels.held, wind: weather.wind, tilt: tilt.current });
      screen.drawImage(picture, SCENE_X * K, SCENE_Y * K);
      weather.draw(screen, now, dt, true);
      if (look === 'gravity') {
        mstScene.playerLabels(tilt.current).forEach(({ x, y, height }, track) =>
          drawSmall(screen, Math.round(SCENE_X + x), Math.round(SCENE_Y + y), String(track + 1), height > 0.25 ? heightColor(height) : C.label, 1));
      }
      drawSwitch(screen, view.current.knob);
      drawBig(screen, 504, 55, wholeDb(levels.now), heat(levels.now, C.purple), 'pad');
      ([[levels.peak, heat(levels.peak, C.value)], [levels.average, C.value], [levels.glue, C.cyan], [levels.limit, levels.limit <= -1 ? C.red : C.cyan]] as const)
        .forEach(([value, color], index) => drawBig(screen, 64 + 128 * index, 197, wholeDb(value), color, 'value'));

      const pattern = state.tracker.patterns[patternIndex];
      const volumes = state.settings.trackVolumes;
      drawFoot(at, page, pattern?.length ?? 16, (index) => {
        let loud: number | null = null;
        pattern?.tracks.forEach((item, track) => {
          // Hits past a track's loop are not heard.
          if (index >= trackSteps(item.loop, pattern.length)) return;
          const hit = item.steps[index];
          if (hit && instrumentIdToPadId(hit.instrumentId) !== null) loud = Math.max(loud ?? 0, ((hit.velocity ?? 127) / 127) * (volumes?.[track] ?? 1));
        });
        return loud;
      }, `MST ${formatDb(levels.now)}`);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      audioEngine.meterAllTracks(false);
    };
  }, [active]);

  return (
    <div className="lcd-main">
      <canvas ref={canvas} width={DOTS_W * K} height={DOTS_H * K} role="img"
        aria-label={masterShown
          ? 'Master display: the whole mix after the master chain. Tap the picture for the other look, drag to tilt, tap the switch on the top line for the track.'
          : "Track display: the followed track's waveform, level and slices. Drag up or down to tilt it, tap the switch on the top line for the master."}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          const box = event.currentTarget.getBoundingClientRect();
          const x = ((event.clientX - box.left) / box.width) * DOTS_W;
          const y = ((event.clientY - box.top) / box.height) * DOTS_H;
          drag.current = { x: event.clientX, y: event.clientY, tilt: tilt.current, width: box.width, height: box.height,
            onSwitch: y < 46 && x > SWITCH.x - 24 && x < SWITCH.x + SWITCH.width + 24, onPicture: y >= 28 && y < 172 && x < 340, knob: view.current.knob, moved: false };
        }}
        onPointerMove={(event) => {
          const held = drag.current;
          if (!held) return;
          const dx = event.clientX - held.x;
          const dy = event.clientY - held.y;
          if (Math.hypot(dx, dy) > TAP_PX) held.moved = true;
          if (!held.moved) return;
          if (held.onSwitch) view.current.knob = clamp(held.knob + ((dx / held.width) * DOTS_W) / SWITCH.travel, 0, 1);
          else tilt.current = clamp(held.tilt + (dy / held.height) * 1.8, 0, 1);
        }}
        onPointerUp={() => {
          const held = drag.current;
          drag.current = null;
          if (held?.onSwitch) showMaster(held.moved ? view.current.knob > 0.5 : !view.current.master);
          else if (held?.onPicture && !held.moved && view.current.master) view.current.look = view.current.look === 'range' ? 'gravity' : 'range';
        }} onPointerCancel={() => { drag.current = null; }} />
      <div className={`lcd-line ${message ? 'is-up' : ''} ${message === props.audioHint ? 'is-hint' : ''}`} role={message === props.audioHint ? 'status' : 'alert'}>{message}</div>
      {props.takeKeys && <div className="lcd-takes">{props.takeKeys}</div>}
    </div>
  );
}
