/**
 * The main LCD (CSS step 4d, approved look "SHARP", owner 2026-12-23): the followed track (T1-T8 keys).
 * Playing: its sound on a stereo stage, left to right as heard, at its real dB; past 0 dB turns white.
 * Stopped: the selected pad's sample, start to end, with its slices. The canvas is drawn outside React.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { METER_SAMPLES, STAGE_SAMPLES } from '../audio/trackMeters';
import { projectController } from '../project/projectController';
import { instrumentIdToPadId } from '../sampler/padIds';
import type { PadSlot } from '../sampler/usePadBank';
import { getDisplaySubtick } from '../tracker/subtickReadout';
import { dbHeight, formatDb, peakLevel, toDb } from './lcdMath';
import { ReliefStore } from './reliefStore';
import { NOTICE_MS, noticeStays, padReadout, type PadReadout } from './lcdReadout';
import { DOTS_H, DOTS_W, K, LCD_COLORS as C, box, dottedLine, drawBig, drawSmall, smallWidth } from './lcdText';
import { FRONT_W, SCENE_X, SCENE_Y, WaveScene, heightColor } from './waveScene';

const FALL_DB_PER_SECOND = 55;
const PEAK_HOLD_MS = 1600;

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

/** Everything still between hits: header, pad, numbers, slice ticks. Redrawn only when it changes. */
function paintStill(g: CanvasRenderingContext2D, track: number, padId: string, pad: PadReadout, phrase: number, bpm: number, playing: boolean): void {
  box(g, C.black, 0, 0, DOTS_W, DOTS_H);
  const tag = `T${track + 1}`;
  box(g, C.purple, 4, 3, smallWidth(tag) + 8, 20);
  drawSmall(g, 8, 6, tag, C.black);
  drawSmall(g, smallWidth(tag) + 22, 6, track < 4 ? 'BUS A' : 'BUS B', C.text);
  drawSmall(g, 504, 6, `P${String(phrase + 1).padStart(2, '0')} ${bpm.toFixed(1)}`, C.orange, 2, true);
  dottedLine(g, 28);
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
  dottedLine(g, 170);
  for (const x of [128, 256, 384]) for (let y = 176; y < 215; y += 3) box(g, C.line, x, y, 1, 1);
  ([['STRT', pad.start, C.value], ['END', pad.end, C.value], ['SLC', pad.slice, C.cyan], ['MODE', pad.mode, C.cyan]] as const)
    .forEach(([label, value, color], index) => {
      const x = 64 + 128 * index;
      drawSmall(g, Math.round(x - smallWidth(label, 1) / 2), 178, label, C.label, 1);
      drawBig(g, x, 197, value, color, 'value');
    });
  drawSmall(g, 8, 252, 'STEP', C.orange);
  drawSmall(g, 100, 259, 'SUB', C.label, 1);
}

export function MainLcd(props: MainLcdProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef(props);
  live.current = props;
  const tilt = useRef(0.6);
  const drag = useRef<{ y: number; tilt: number; height: number } | null>(null);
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
      // Playing: the followed track. Stopped: the track the shown pad plays on.
      const track = playing ? projectController.getSelectedTrackIndex() : state.sampler.pads[selectedPadId]?.targetTrack ?? projectController.getSelectedTrackIndex();
      const steps = pattern?.tracks[track]?.steps;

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

      const at = Math.max(0, step);
      const page = Math.floor(at / 16) * 16;
      for (let i = 0; i < 16; i++) {
        const item = steps?.[page + i];
        const x = 10 + 30 * i + 6 * (i >> 2);
        const now16 = page + i === at;
        if (pattern && page + i >= pattern.length) continue;
        if (item && instrumentIdToPadId(item.instrumentId) !== null) {
          box(screen, now16 ? C.orange : heightColor(dbHeight(toDb((item.velocity ?? 127) / 127))), x, 226, 22, 14);
        } else box(screen, now16 ? C.orange : C.label, x + 9, 231, 4, 4);
      }
      drawSmall(screen, 72, 252, (at % 16).toString(16), C.orange);
      drawSmall(screen, 129, 259, String(getDisplaySubtick()), C.label, 1);
      drawSmall(screen, 504, 252, `${playing ? `T${meterTrack + 1}` : padId} ${formatDb(level)}`, C.label, 2, true);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [active]);

  return (
    <div className="lcd-main">
      <canvas ref={canvas} width={DOTS_W * K} height={DOTS_H * K} role="img"
        aria-label="Track display: the followed track's waveform, level and slices. Drag up or down to tilt it."
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { y: event.clientY, tilt: tilt.current, height: event.currentTarget.getBoundingClientRect().height };
        }}
        onPointerMove={(event) => {
          if (drag.current) tilt.current = Math.max(0, Math.min(1, drag.current.tilt + ((event.clientY - drag.current.y) / drag.current.height) * 1.8));
        }}
        onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} />
      <div className={`lcd-line ${message ? 'is-up' : ''} ${message === props.audioHint ? 'is-hint' : ''}`} role={message === props.audioHint ? 'status' : 'alert'}>{message}</div>
      {props.takeKeys && <div className="lcd-takes">{props.takeKeys}</div>}
    </div>
  );
}
