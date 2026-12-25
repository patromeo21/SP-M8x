/**
 * Stage 5 T3 (owner decisions 2026-12-11): one shared delay send, M8 style.
 *
 * Each pad feeds it through its own DEL send (00-FF, like the M8 instrument DEL send). The delay is
 * a stereo delay with cross feedback (ping-pong) whose left and right times use the M8 TIME L:R format: the first hex digit is
 * whole beats, the second is sixteenths of a beat ("40" = 4 beats, "08" = half a beat). Its return
 * joins MST before MST's punch-ins, so MST FILTER / MUTE shape the echoes too; it never feeds back
 * into bus A or B. Built once; changing settings only moves AudioParams.
 */

export interface SendDelaySettings {
  /** Left time, M8 format: high digit beats, low digit 1/16 beat (00-FF). */
  timeL: number;
  /** Right time, same format. */
  timeR: number;
  /** Feedback 00-FF. */
  feedback: number;
  /** Return volume 00-FF (the M8's VDE). */
  ret: number;
}

export const DEFAULT_SEND_DELAY: Readonly<SendDelaySettings> = { timeL: 0x0C, timeR: 0x08, feedback: 0x60, ret: 0xC0 };
export const SEND_DELAY_MAX_SECONDS = 4;
export const SEND_DELAY_MIN_SECONDS = 0.01;
/** Feedback never quite reaches 1, so echoes always die away. */
export const SEND_DELAY_MAX_FEEDBACK = 0.9;
/** Loop filters keep repeats from turning harsh or muddy. */
const LOOP_LOWPASS_HZ = 7000;
const LOOP_HIGHPASS_HZ = 90;
const PARAM_TC = 0.02;

const byte = (value: number): number => (Number.isFinite(value) ? Math.max(0, Math.min(255, Math.round(value))) : 0);

/**
 * Beats for an M8 TIME byte: high digit whole beats, low digit sixteenths, so beats = byte / 16
 * ("40" = 4 beats, "08" = half a beat). A 00 time plays as one sixteenth.
 */
export function sendDelayBeats(time: number): number {
  return Math.max(1, byte(time)) / 16;
}

/** Seconds for an M8 TIME byte at a tempo, kept within the delay line. */
export function sendDelaySeconds(time: number, bpm: number): number {
  const safeBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : 120;
  const seconds = (sendDelayBeats(time) * 60) / safeBpm;
  return Math.max(SEND_DELAY_MIN_SECONDS, Math.min(SEND_DELAY_MAX_SECONDS - 0.01, seconds));
}

export function sendDelayFeedbackGain(feedback: number): number {
  return (byte(feedback) / 255) * SEND_DELAY_MAX_FEEDBACK;
}

export function sendDelayReturnGain(ret: number): number {
  return byte(ret) / 255;
}

/** A pad's DEL send byte as a gain. */
export function sendLevelGain(send: number): number {
  return byte(send) / 255;
}

export function isSendDelaySettings(value: unknown): value is SendDelaySettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = ['timeL', 'timeR', 'feedback', 'ret'] as const;
  return Object.keys(record).length === keys.length &&
    keys.every((key) => typeof record[key] === 'number' && Number.isFinite(record[key]));
}

/** Whole bytes 0-255; anything else is rounded and clamped. */
export function normalizeSendDelay(value: SendDelaySettings): SendDelaySettings {
  return { timeL: byte(value.timeL), timeR: byte(value.timeR), feedback: byte(value.feedback), ret: byte(value.ret) };
}

/** T3b: a change some phrase or table commands make to the delay (unset keys stay as they are). */
export type SendFxChange = Partial<SendDelaySettings>;

/** The delay commands (M8 VDE, XDF, XDT; XDL / XDR are SP-M8x's fine-time additions). */
export const SEND_FX_CODES: ReadonlySet<string> = new Set(['VDE', 'XDF', 'XDT', 'XDL', 'XDR']);

/**
 * The delay change in a row's lanes (FX1, FX2, FX3 order). FX1 wins per setting: XDL in FX1 and
 * XDT in FX2 set the left time from XDL and only the right time from XDT. XDT XY sets whole beats
 * (X left, Y right: "21" = 2 beats left, 1 beat right; 0 plays as one sixteenth), our reading of the
 * M8's "large increments". XDL / XDR take the MIXER's full TIME format.
 */
export function sendFxCommands(cells: readonly (readonly [unknown, unknown])[]): SendFxChange | undefined {
  const change: SendFxChange = {};
  let found = false;
  const set = (key: keyof SendDelaySettings, value: number) => {
    if (change[key] !== undefined) return;
    change[key] = byte(value);
    found = true;
  };
  for (const [code, raw] of cells) {
    if (typeof code !== 'string' || typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    if (code === 'VDE') set('ret', raw);
    else if (code === 'XDF') set('feedback', raw);
    else if (code === 'XDL') set('timeL', raw);
    else if (code === 'XDR') set('timeR', raw);
    else if (code === 'XDT') {
      const value = byte(raw);
      set('timeL', (value >> 4) << 4);
      set('timeR', (value & 0x0f) << 4);
    }
  }
  return found ? change : undefined;
}

/** Adds `from` into `into` where `into` has no value yet (the first track on a step wins). */
export function mergeSendFx(into: SendFxChange, from: SendFxChange): void {
  for (const key of ['timeL', 'timeR', 'feedback', 'ret'] as const) {
    if (into[key] === undefined && from[key] !== undefined) into[key] = from[key];
  }
}

export class SendDelay {
  /** Mono send input: every pad's DEL send connects here. */
  public readonly input: GainNode;
  private readonly delayL: DelayNode;
  private readonly delayR: DelayNode;
  private readonly feedbackL: GainNode;
  private readonly feedbackR: GainNode;
  /** The echoes alone, after the return volume. */
  public readonly returnGain: GainNode;

  constructor(context: BaseAudioContext, destination: AudioNode) {
    this.input = context.createGain();
    this.input.channelCount = 1;
    this.input.channelCountMode = 'explicit';
    this.input.channelInterpretation = 'speakers';
    this.delayL = context.createDelay(SEND_DELAY_MAX_SECONDS);
    this.delayR = context.createDelay(SEND_DELAY_MAX_SECONDS);
    this.feedbackL = context.createGain();
    this.feedbackR = context.createGain();
    const lowpass = context.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = LOOP_LOWPASS_HZ;
    const highpass = context.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = LOOP_HIGHPASS_HZ;
    // Hard-panned left and right echoes (panners rather than a channel merger).
    const panL = context.createStereoPanner();
    const panR = context.createStereoPanner();
    panL.pan.value = -1;
    panR.pan.value = 1;
    this.returnGain = context.createGain();

    // Cross-feedback (ping-pong): the send feeds both sides; each side's echo feeds the other side
    // through the loop filters. The loop gain is feedback squared, always below 1.
    this.input.connect(this.delayL);
    this.input.connect(this.delayR);
    this.delayL.connect(lowpass).connect(highpass).connect(this.feedbackL).connect(this.delayR);
    this.delayR.connect(this.feedbackR).connect(this.delayL);
    this.delayL.connect(panL).connect(this.returnGain);
    this.delayR.connect(panR).connect(this.returnGain);
    this.returnGain.connect(destination);
    this.apply(DEFAULT_SEND_DELAY, 120, 0, true);
  }

  /** Moves the delay to these settings; `immediate` skips the glide (construction only). */
  public apply(settings: SendDelaySettings, bpm: number, time: number, immediate = false): void {
    const left = sendDelaySeconds(settings.timeL, bpm);
    const right = sendDelaySeconds(settings.timeR, bpm);
    const feedback = sendDelayFeedbackGain(settings.feedback);
    const ret = sendDelayReturnGain(settings.ret);
    const targets: [AudioParam, number][] = [
      [this.delayL.delayTime, left],
      [this.delayR.delayTime, right],
      [this.feedbackL.gain, feedback],
      [this.feedbackR.gain, feedback],
      [this.returnGain.gain, ret],
    ];
    for (const [param, value] of targets) {
      if (immediate) {
        param.value = value;
        continue;
      }
      if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(time);
      else param.setValueAtTime(param.value, time);
      param.setTargetAtTime(value, time, PARAM_TC);
    }
  }
}

/**
 * MIXER commands (2026-12-13), song-wide like the delay commands: DJC / DJR / DJT set the DJ filter's
 * cutoff (80 = off), resonance and type (00 LP/HP, 01 LP/BS, 02 BS/HP) on MST; VT1-VT8 set a track's
 * MIXER volume (FF = full). They last until changed; STOP returns to the MIXER values.
 */
export interface MixerFxChange {
  djCut?: number;
  djRes?: number;
  djType?: number;
  /** Track index (0-7) to volume byte 00-FF. */
  tracks?: Partial<Record<number, number>>;
}

export const MIXER_FX_CODES: ReadonlySet<string> = new Set([
  'DJC', 'DJR', 'DJT', 'VT1', 'VT2', 'VT3', 'VT4', 'VT5', 'VT6', 'VT7', 'VT8',
]);

/** DJT values past 02 play as 02. */
export function djTypeByte(value: number): 0 | 1 | 2 {
  const v = byte(value);
  return v === 0 ? 0 : v === 1 ? 1 : 2;
}

/** The MIXER change in a row's lanes (FX1, FX2, FX3 order); FX1 wins per setting. */
export function mixerFxCommands(cells: readonly (readonly [unknown, unknown])[]): MixerFxChange | undefined {
  const change: MixerFxChange = {};
  let found = false;
  for (const [code, raw] of cells) {
    if (typeof code !== 'string' || typeof raw !== 'number' || !Number.isFinite(raw) || !MIXER_FX_CODES.has(code)) continue;
    const value = byte(raw);
    if (code === 'DJC') {
      if (change.djCut === undefined) { change.djCut = value; found = true; }
    } else if (code === 'DJR') {
      if (change.djRes === undefined) { change.djRes = value; found = true; }
    } else if (code === 'DJT') {
      if (change.djType === undefined) { change.djType = djTypeByte(value); found = true; }
    } else {
      const track = Number(code.slice(2)) - 1;
      const tracks = change.tracks ?? (change.tracks = {});
      if (tracks[track] === undefined) { tracks[track] = value; found = true; }
    }
  }
  return found ? change : undefined;
}

/** Adds `from` into `into` where `into` has no value yet (the first track on a step wins). */
export function mergeMixerFx(into: MixerFxChange, from: MixerFxChange): void {
  if (into.djCut === undefined && from.djCut !== undefined) into.djCut = from.djCut;
  if (into.djRes === undefined && from.djRes !== undefined) into.djRes = from.djRes;
  if (into.djType === undefined && from.djType !== undefined) into.djType = from.djType;
  if (from.tracks) {
    const tracks = into.tracks ?? (into.tracks = {});
    for (const [key, value] of Object.entries(from.tracks)) {
      const track = Number(key);
      if (tracks[track] === undefined && value !== undefined) tracks[track] = value;
    }
  }
}
