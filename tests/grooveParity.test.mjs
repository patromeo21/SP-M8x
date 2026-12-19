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
      "export { mttRowLimits, mttFromStepShare } from './src/tracker/timingGrid.ts';",
      "export { migrateMttToTicks } from './src/project/m8CommandMigration.ts';",
      "export { quantizeRecordPosition } from './src/tracker/recordQuantize.ts';",
      "export { grooveDelayedSteps, grooveSpeed, groovePositions, normalizeGroovePpq, straightRow } from './src/tracker/grooves.ts';",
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

// Part 2 (A2): MTT counts fixed 1/8 ticks, up to one step of its own row.
test('A2: one MTT value is the same time on a straight, a swung and a long row; it reaches one step of its row', () => {
  const originals = { getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    getPadInstrument: projectController.getPadInstrument, getState: projectController.getState };
  const hits = [];
  const plain = { volume: 1, fineTune: 0, pan: 0, lowpassHz: 20000, highpassHz: 20, resonance: 0, modSlots: [], tableTic: 1, table: null };
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 100, sampleRate: 100, duration: 1 });
    audioEngine.triggerPad = (padId, options) => { hits.push(options.scheduledTime); return `v${hits.length}`; };
    projectController.getPadInstrument = () => plain;
    projectController.getState = () => ({ settings: { bpm: 120, activePatternIndex: 0 }, sampler: { pads: { A1: {} } }, tracker: { tables: [] } });
    trackerBridge.setPadSettingsProvider(() => ({}));
    trackerBridge.setTempo(120);
    const hit = (mtt, rowTicks) => trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', subTickOffset: mtt }, 1, 0, undefined, rowTicks * TICK, false, 0);
    hit(0x0a, 6); hit(0x0a, 7); hit(0x0a, 8);
    const late = hits.map((time) => +((time - 1) / (TICK / 8)).toFixed(6));
    assert.deepEqual(late, [10, 10, 10], 'MTT 0A = 10 eighth-ticks late on 06, 07 and 08 rows (35 ms at 88 BPM)');
    hits.length = 0;
    hit(0x7f, 6); hit(0x7f, 8); hit(-0x80, 8); hit(0x0a, 0);
    assert.deepEqual(hits.map((time) => +((time - 1) / (TICK / 8)).toFixed(6)), [47, 63, -64, 0],
      '7F stops at one step of its row (2F on 06, 3F on 08), 80 at one step early (C0 on 08); a skipped 00 row has no MTT');
  } finally {
    trackerBridge.setTempo(null);
    Object.assign(audioEngine, { getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad });
    Object.assign(projectController, { getPadInstrument: originals.getPadInstrument, getState: originals.getState });
    trackerBridge.setPadSettingsProvider(null);
  }
});

test('A2: the row limits and the one-time load conversion', () => {
  assert.deepEqual([6, 8, 16, 0].map((ticks) => m.mttRowLimits(ticks * 8)), [
    { earliest: -48, latest: 47 }, { earliest: -64, latest: 63 }, { earliest: -128, latest: 127 }, { earliest: 0, latest: 0 },
  ], 'one step of the row each way, inside 80-7F');
  const state = { tracker: { patterns: [{ tracks: [{ steps: [
    { subTickOffset: 12, events: [{ subTickOffset: 12 }, { subTickOffset: -6 }] }, { subTickOffset: 12 }, null, { subTickOffset: 0 },
  ] }] }] } };
  assert.equal(m.migrateMttToTicks(state, [7, 5]), true);
  const [first, second] = state.tracker.patterns[0].tracks[0].steps;
  assert.deepEqual([first.subTickOffset, first.events[0].subTickOffset, first.events[1].subTickOffset, second.subTickOffset], [14, 14, -7, 10],
    'a quarter of a 07 row (12/48) is 14 eighth-ticks, of a 05 row 10: each hit stays where it was heard');
  assert.equal(m.migrateMttToTicks(state, [6, 6]), false, 'a straight song groove changes nothing');
});

test('A2: a project saved before part 2 converts its swung MTT once on load; new projects need nothing', () => {
  assert.equal(projectController.getState().settings.mttUnits, 'ticks-v1');
  const old = structuredClone(projectController.getState());
  delete old.settings.mttUnits;
  old.settings.grooves = Array.from({ length: 32 }, (_, id) => (id === 1 ? [7, 5] : [6, 6]));
  old.settings.defaultGroove = 1;
  const at = old.settings.activePatternIndex;
  old.tracker.patterns[at].tracks[0].steps[2] = { note: 'C-4', instrumentId: 0, subTickOffset: 24 };
  projectController.importProjectJson(old);
  assert.equal(projectController.getState().tracker.patterns[at].tracks[0].steps[2].subTickOffset, 28, 'half a 07 row: 18 -> 1C');
  projectController.importProjectJson(structuredClone(projectController.getState()));
  assert.equal(projectController.getState().tracker.patterns[at].tracks[0].steps[2].subTickOffset, 28, 'converted once');
  projectController.setDefaultGroove(0);
  projectController.setGrooveRows(1, [6, 6]);
});

test('A2: REC QUANT still follows the groove with MTT in fixed units', () => {
  assert.deepEqual(m.quantizeRecordPosition(3, 25, 16, '1/32'), { step: 3, subTickOffset: 24 }, 'straight rows: as before');
  assert.deepEqual(m.quantizeRecordPosition(0, 30, 16, '1/32', [40, 56, 40]), { step: 0, subTickOffset: 28 }, 'half a 07 row = 1C');
  assert.deepEqual(m.quantizeRecordPosition(1, -20, 16, '1/32', [56, 40, 56]), { step: 0, subTickOffset: 28 },
    'an early hit on a 05 row snaps to the middle of the 07 row before it');
  assert.deepEqual(m.quantizeRecordPosition(1, 22, 16, '1/16', [56, 40, 56]), { step: 2, subTickOffset: 0 }, 'past half a 05 row: the next swung step');
});

// Part 3: PPQ per groove (M8 manual: 24, 48, 96 or 192).
test('P3: PPQ sets the size of a groove tick; rows stay as typed', () => {
  assert.deepEqual([24, 48, 96, 192].map(m.straightRow), [6, 12, 24, 48], 'a straight row: 06, 0C, 18, 30');
  assert.deepEqual(m.groovePositions([13, 11], 48), [52, 44], '0D 0B at 48: 54% of a straight pair (96 positions)');
  assert.deepEqual(m.groovePositions([7, 5], 24), [56, 40]);
  assert.equal(m.grooveSpeed([7, 5], 48), 2, '07 05 left at 48 plays twice as fast');
  assert.equal(m.grooveSpeed([13, 11], 48), 1);
  assert.equal(m.grooveSpeed([8, 8, 8, 0], 24), 1, 'M8 triplets: 3 hits in a beat, the phrase still takes a beat per 4 steps');
  assert.deepEqual(m.grooveDelayedSteps([13, 11], 48).slice(0, 4), [false, true, false, true], 'swing marks follow the PPQ');
  assert.deepEqual(m.normalizeGroovePpq([48, 7, '96', 192]).slice(0, 5), [48, 24, 24, 192, 24], 'unknown values load as 24');
});

test('P3: the project keeps each groove\'s PPQ; changing it keeps the rows; PLAY uses it', async () => {
  assert.equal(projectController.getGroovePpq().length, 32);
  assert.throws(() => projectController.setGroovePpq(1, 50), /24, 48, 96 or 192/);
  projectController.setGrooveRows(1, [7, 5]);
  projectController.setGroovePpq(1, 48);
  assert.deepEqual(projectController.getGrooves()[1], [7, 5], 'rows stay as typed');
  assert.equal(projectController.getGroovePpq()[1], 48);
  projectController.setGrooveRows(1, [13, 11]);
  fakeTransport();
  try {
    clear();
    projectController.setPatternLength(index, 16);
    projectController.setDefaultGroove(1);
    const times = (await play(new TrackerEngine(120), 0.6)).filter(([track]) => track === 0).map(([, , time]) => time);
    assert.ok(Math.abs(times[1] - times[0] - 6.5 * TICK) < 1e-9, '0D at PPQ 48 = 6.5 M8 ticks');
    assert.ok(Math.abs(times[2] - times[1] - 5.5 * TICK) < 1e-9, '0B at PPQ 48 = 5.5 M8 ticks (54% swing)');
    const saved = structuredClone(projectController.getState());
    projectController.importProjectJson(saved);
    assert.equal(projectController.getGroovePpq()[1], 48, 'PPQ survives a reload');
  } finally {
    projectController.setDefaultGroove(0);
    projectController.setGroovePpq(1, 24);
    projectController.setGrooveRows(1, [6, 6]);
    Object.assign(audioEngine, realEngine);
  }
});
