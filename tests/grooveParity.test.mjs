// Groove parity step, part 1 (owner 2026-12-18): one fixed tick length (M8: 24 ticks per quarter note,
// a groove row only says how many ticks its step lasts), groove 00 editable, and GGR reaching every
// track including tracks on their own GRV clock (M8 manual: GGR "sets the groove number for all tracks").
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const saved = new Map();
let interval;
globalThis.window = {
  setInterval(callback) { interval = callback; return 1; },
  clearInterval() { interval = undefined; },
  addEventListener() {}, removeEventListener() {},
};
globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' };
globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k) };

const bundle = await build({
  stdin: {
    contents: [
      "export { trackerBridge } from './src/tracker/trackerBridge.ts';",
      "export { audioEngine } from './src/audio/audioEngine.ts';",
      "export { projectController } from './src/project/projectController.ts';",
      "export { TrackerEngine } from './src/tracker/trackerEngine.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
});
const m = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const { trackerBridge, audioEngine, projectController, TrackerEngine } = m;

const TICK = 60 / 120 / 24; // one M8 tick at 120 BPM

test('A: DEL, KIL and RET count fixed ticks on a swung 07 row; no transport tempo falls back to the step', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    killVoiceAt: audioEngine.killVoiceAt, releaseVoiceAt: audioEngine.releaseVoiceAt,
    getPadInstrument: projectController.getPadInstrument, getState: projectController.getState,
  };
  const log = [];
  let next = 0;
  const plain = { volume: 1, fineTune: 0, pan: 0, lowpassHz: 20000, highpassHz: 20, resonance: 0, modSlots: [], tableTic: 1, table: null };
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 100, sampleRate: 100, duration: 1 });
    audioEngine.triggerPad = (padId, options) => { const id = `v${next++}`; log.push(['hit', id, +options.scheduledTime.toFixed(6)]); return id; };
    audioEngine.killVoiceAt = (id, time) => log.push(['kill', id, +time.toFixed(6)]);
    audioEngine.releaseVoiceAt = (id, time) => log.push(['off', id, +time.toFixed(6)]);
    projectController.getPadInstrument = () => plain;
    projectController.getState = () => ({ settings: { bpm: 120, activePatternIndex: 0 }, sampler: { pads: { A1: {} } }, tracker: { tables: [] } });
    trackerBridge.setPadSettingsProvider(() => ({}));
    const swungRow = 7 * TICK; // a 07 row at 120 BPM
    trackerBridge.setTempo(120);
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', fx: 'DEL', fxValue: 3 }, 1, 0, undefined, swungRow, false, 0);
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', fx: 'KIL', fxValue: 2 }, 1, 0, undefined, swungRow, false, 0);
    assert.deepEqual(log, [
      ['hit', 'v0', +(1 + 3 * TICK).toFixed(6)],
      ['hit', 'v1', 1], ['kill', 'v1', +(1 + 2 * TICK).toFixed(6)],
    ], 'DEL 03 and KIL 02 use the fixed tick on a 07 row (not 7/6 of it)');
    log.length = 0;
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', velocity: 127, fx: 'RET', fxValue: 0x03 }, 1, 0, undefined, swungRow, false, 0);
    assert.deepEqual(log.filter(([kind]) => kind === 'hit').map(([, , at]) => at), [1, +(1 + 3 * TICK).toFixed(6), +(1 + 6 * TICK).toFixed(6)],
      'RET 03 on a 07 row: hits on ticks 0, 3 and 6, all inside the 7-tick step');
    log.length = 0;
    trackerBridge.setTempo(null);
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', fx: 'DEL', fxValue: 3 }, 1, 0, undefined, 0.12, false, 0);
    assert.deepEqual(log, [['hit', `v${next - 1}`, 1.06]], 'no transport tempo: the step length gives the tick, as before');
  } finally {
    trackerBridge.setTempo(null);
    Object.assign(audioEngine, { getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad, killVoiceAt: originals.killVoiceAt, releaseVoiceAt: originals.releaseVoiceAt });
    Object.assign(projectController, { getPadInstrument: originals.getPadInstrument, getState: originals.getState });
    trackerBridge.setPadSettingsProvider(null);
  }
});

const context = { currentTime: 10, state: 'running', sampleRate: 48000 };
const realEngine = {
  initialize: audioEngine.initialize, getContext: audioEngine.getContext, stopAllVoices: audioEngine.stopAllVoices,
  scheduleMetronomeClick: audioEngine.scheduleMetronomeClick, cancelMetronomeClicks: audioEngine.cancelMetronomeClicks,
};
const fakeTransport = () => Object.assign(audioEngine, {
  initialize: async () => context, getContext: () => context, stopAllVoices() {}, scheduleMetronomeClick() {}, cancelMetronomeClicks() {},
});
const index = projectController.getState().settings.activePatternIndex;
const clear = () => {
  for (let track = 0; track < 8; track++) {
    for (let step = 0; step < 16; step++) projectController.updateStep(index, step, { note: '---', instrumentId: null, fx: '', fxValue: 0 }, track);
  }
};

/** Plays `seconds`; returns [track, row, time] for every track scheduled. */
async function play(engine, seconds) {
  const log = [];
  const original = trackerBridge.scheduleStep.bind(trackerBridge);
  trackerBridge.scheduleStep = (step, time, duration, rmx, pattern, boundary, tracks, pass, rows, passes, ownClock) => {
    for (const track of tracks) log.push([track, rows ? rows[track] : step, time]);
    return original(step, time, duration, rmx, pattern, boundary, tracks, pass, rows, passes, ownClock);
  };
  try {
    context.currentTime = 10;
    await engine.start(120);
    for (let elapsed = 0; elapsed < seconds; elapsed += 0.025) {
      context.currentTime += 0.025;
      interval?.();
    }
    engine.stop();
  } finally {
    trackerBridge.scheduleStep = original;
  }
  return log;
}

test('groove 00 is editable and is what PLAY uses as the song groove (M8)', async () => {
  fakeTransport();
  try {
    clear();
    projectController.setPatternLength(index, 16);
    projectController.setGrooveRows(0, [7, 5]);
    projectController.setDefaultGroove(0);
    const times = (await play(new TrackerEngine(120), 0.6)).filter(([track]) => track === 0).map(([, , time]) => time);
    assert.ok(Math.abs(times[1] - times[0] - 7 * TICK) < 1e-9, 'row 0 of groove 00: 07 ticks');
    assert.ok(Math.abs(times[2] - times[1] - 5 * TICK) < 1e-9, 'row 1: 05 ticks');
  } finally {
    projectController.setGrooveRows(0, [6, 6]);
    Object.assign(audioEngine, realEngine);
  }
});

test('GGR reaches a track on its own GRV clock, from that track\'s own next step', async () => {
  fakeTransport();
  try {
    clear();
    projectController.setPatternLength(index, 16);
    projectController.setGrooveRows(1, [5, 5, 5, 5, 4]);
    projectController.setGrooveRows(3, [8, 4]);
    const HATS = 2;
    projectController.updateStep(index, 0, { note: '---', instrumentId: null, fx: 'GRV', fxValue: 1 }, HATS);
    projectController.updateStep(index, 4, { note: '---', instrumentId: null, fx: 'GGR', fxValue: 3 }, 0);
    const engine = new TrackerEngine(120);
    const log = await play(engine, 1.6);
    const ggrAt = 10.08 + 4 * 6 * TICK; // song step 04 on the straight song groove
    const hats = log.filter(([track, , time]) => track === HATS && time > ggrAt + 6 * TICK + 1e-9).map(([, , time]) => time);
    const gaps = hats.slice(1, 7).map((time, at) => Math.round((time - hats[at]) / TICK));
    assert.ok(gaps.length >= 4 && gaps.every((ticks) => ticks === 8 || ticks === 4), `after GGR 03 the hats play 08 04, not their old 05s (got ${gaps.join(' ')})`);
    const kick = log.filter(([track, , time]) => track === 1 && time > ggrAt + 6 * TICK + 1e-9).map(([, , time]) => time);
    assert.ok([8, 4].includes(Math.round((kick[1] - kick[0]) / TICK)), 'song-clock tracks switch too');
  } finally {
    clear();
    Object.assign(audioEngine, realEngine);
  }
});
