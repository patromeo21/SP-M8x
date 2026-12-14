// Stage 5 M8 alignment, Part 1 (2026-12-12): RET single retrig, NTH / CHA / RND / RNL in M8 form,
// phrase HOP, mod commands 1-2 by slot type, ET / LT M8 meaning, and the one-time conversion.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { build } from 'esbuild';
import { withGrid } from './helpers/timingGridModule.mjs';

const saved = new Map();
globalThis.window ??= {};
globalThis.localStorage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: (key) => saved.delete(key) };
const moduleUrl = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
const bundle = await build({
  stdin: {
    contents: [
      "export { trackerBridge } from './src/tracker/trackerBridge.ts';",
      "export { audioEngine } from './src/audio/audioEngine.ts';",
      "export { projectController } from './src/project/projectController.ts';",
      "export * as variation from './src/tracker/variation.ts';",
      "export { buildInstrumentTableModulation, modCommands } from './src/tracker/tableModulation.ts';",
      "export { modCommandsToSlots, applyModRowCommands, buildModCurves } from './src/audio/modulation.ts';",
      "export { migrateToM8Commands, holdTbxStops } from './src/project/m8CommandMigration.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
});
const m = await import(moduleUrl(bundle.outputFiles[0].text));
const { trackerBridge, audioEngine, projectController, variation } = m;

const row = (extra = {}) => ({ pitch: null, volume: null, ...extra });
const plain = { volume: 1, fineTune: 0, pan: 0, lowpassHz: 20000, highpassHz: 20, resonance: 0, modSlots: [], tableTic: 1, table: null, delaySend: 0 };

/** Runs one phrase step through the bridge with fake audio; returns the triggerPad calls. */
function withFakeAudio(state, body) {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    killVoiceAt: audioEngine.killVoiceAt, hasVoice: audioEngine.hasVoice, changeVoiceAt: audioEngine.changeVoiceAt,
    getPadInstrument: projectController.getPadInstrument, getState: projectController.getState,
  };
  const hits = [];
  let voice = 0;
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = (padId) => (state.loaded ?? ['A1']).includes(padId) ? { length: 100, sampleRate: 100, duration: 1 } : null;
    audioEngine.triggerPad = (padId, options) => { hits.push({ padId, ...options }); return `v${voice++}`; };
    audioEngine.killVoiceAt = () => {};
    audioEngine.hasVoice = () => true;
    audioEngine.changeVoiceAt = () => {};
    projectController.getPadInstrument = () => state.instrument ?? plain;
    projectController.getState = () => ({
      settings: { bpm: 120, activePatternIndex: 0 },
      sampler: { pads: { A1: {}, A2: {}, A3: {} } },
      tracker: { patterns: [state.pattern], tables: state.tables ?? [] },
    });
    trackerBridge.setPadSettingsProvider(() => ({}));
    trackerBridge.resetVariationMemory();
    return body(hits);
  } finally {
    Object.assign(audioEngine, {
      getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad,
      killVoiceAt: originals.killVoiceAt, hasVoice: originals.hasVoice, changeVoiceAt: originals.changeVoiceAt,
    });
    Object.assign(projectController, { getPadInstrument: originals.getPadInstrument, getState: originals.getState });
    trackerBridge.setPadSettingsProvider(null);
  }
}

const pattern = (steps) => ({ id: 0, name: 'P', length: 16, seed: 7, tracks: [{ id: 0, steps }] });

test('NTH counts like the M8: digit N plays every (N+1)th loop, X the hit side, Y the FX side', () => {
  const { nthFires, phraseGates, gatedLanes } = variation;
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((pass) => nthFires(3, pass)), [false, false, false, true, false, false, false, true], 'NTH 3 = loops 4 and 8');
  assert.deepEqual([0, 1, 2, 3].map((pass) => nthFires(1, pass)), [false, true, false, true]);
  // NTH 13 in FX2: the hit (and FX1) on loops 2 and 4, FX3 on loop 4 only.
  const cells = { fx: 'PIT', fxValue: 3, fx2: 'NTH', fx2Value: 0x13, fx3: 'VOL', fx3Value: 9 };
  const loops = [0, 1, 2, 3].map((pass) => gatedLanes(phraseGates(cells, pass, () => 0)));
  assert.deepEqual(loops.map((loop) => loop.hit), [false, true, false, true]);
  assert.deepEqual(loops.map((loop) => loop.lanes), [
    [false, true, false], [true, true, false], [false, true, false], [true, true, true],
  ], 'the NTH cell itself always stays');
});

test('CHA X / Y roll the two sides separately; 0 never, F always', () => {
  const { phraseGates, gatedLanes } = variation;
  const half = { fx: 'CHA', fxValue: 0x0F, fx2: 'VOL', fx2Value: 9 };
  assert.deepEqual(gatedLanes(phraseGates(half, 0, () => 0.5)), { hit: false, lanes: [true, true, true] }, 'CHA 0F: never the hit, always the FX');
  const flip = { fx3: 'CHA', fx3Value: 0xF0, fx: 'VOL', fx2: 'PIT' };
  assert.deepEqual(gatedLanes(phraseGates(flip, 0, () => 0.99)), { hit: true, lanes: [true, true, true] }, 'nothing to the right of FX3');
  const rolls = [];
  phraseGates({ fx2: 'CHA', fx2Value: 0x88 }, 0, (salt) => { rolls.push(salt); return 0.5; });
  assert.deepEqual(rolls, [1, 2], 'one roll per side');
});

test('phrase steps: a skipped hit lets its right-side FX act on the ringing note; RND re-plays the lane', () => {
  const steps = [
    { note: 'C-4', instrumentId: 0, fx: 'VOL', fxValue: 60 },
    { note: 'C-4', instrumentId: 0, fx: 'RND', fxValue: 0x00 },
    { note: '---', instrumentId: null, fx: 'RND', fxValue: 0x00 },
  ];
  withFakeAudio({ pattern: pattern(steps) }, (hits) => {
    for (let step = 0; step < 2; step++) trackerBridge.scheduleStep(step, 1 + step * 0.125, 0.125, undefined, 0, false, new Set([0]), 0);
    assert.equal(hits.length, 2);
    assert.ok(Math.abs(hits[1].volume - hits[0].volume) < 1e-9, 'RND 00 plays VOL 60 again on the next hit');
  });
  withFakeAudio({ pattern: pattern([{ note: 'C-4', instrumentId: 0, fx: 'RND', fxValue: 0x0F }]) }, (hits) => {
    trackerBridge.scheduleStep(0, 1, 0.125, undefined, 0, false, new Set([0]), 0);
    assert.equal(hits.length, 1, 'with nothing played before, RND does nothing');
  });
  // NTH 30 in FX1 skips the hit on loops 1-3; the PIT to its right still bends the ringing note.
  const bends = [];
  withFakeAudio({ pattern: pattern([{ note: 'C-4', instrumentId: 0, fx: 'NTH', fxValue: 0x30, fx2: 'PIT', fx2Value: 5 }]) }, (hits) => {
    audioEngine.changeVoiceAt = (_id, _when, change) => bends.push(change);
    trackerBridge.triggerEvent({ note: 'C-4', instrumentId: 0 }, 0.5, 0, undefined, 0.125, false, 0);
    trackerBridge.scheduleStep(0, 1, 0.125, undefined, 0, false, new Set([0]), 0);
    assert.equal(hits.length, 1, 'only the warm-up hit played');
    assert.equal(bends.at(-1)?.sound?.semitones, 5, 'the FX side still moved the ringing note');
    trackerBridge.scheduleStep(0, 2, 0.125, undefined, 0, false, new Set([0]), 3);
    assert.equal(hits.length, 2, 'loop 4 plays the hit');
  });
});

test('RNL: in FX2 it randomises the cell to its left; in FX1 it moves the note and picks a loaded pad', () => {
  const { applyRandomLeft, xyWobble } = variation;
  assert.equal(xyWobble(0x21, () => 1), 33, 'X moves the left digit (x16), Y the right');
  assert.equal(xyWobble(0x21, () => 0), -33);
  assert.deepEqual(applyRandomLeft({ fx: 'VOL', fxValue: 100, fx2: 'RNL', fx2Value: 0x20 }, () => 1), { fx: 'VOL', fxValue: 127, fx2: 'RNL', fx2Value: 0x20 }, 'kept in range');
  withFakeAudio({ pattern: pattern([{ note: 'C-4', instrumentId: 0, fx: 'RNL', fxValue: 0x13 }]), loaded: ['A1', 'A2'] }, (hits) => {
    const seen = new Set();
    const pads = new Set();
    for (let pass = 0; pass < 40; pass++) {
      hits.length = 0;
      trackerBridge.scheduleStep(0, 1, 0.125, undefined, 0, false, new Set([0]), pass);
      seen.add(hits[0].semitoneOffset);
      pads.add(hits[0].padId);
    }
    assert.ok([...seen].every((offset) => offset >= -3 && offset <= 3) && seen.size > 2, 'the note moves up to 3 semitones');
    assert.deepEqual([...pads].sort(), ['A1', 'A2'], 'X 1 picks a neighbouring pad only if it has a sample (A3 is empty)');
  });
});

test('RET single retrig (Y = 0): one re-hit X ticks later, on hits, ringing notes and table rows', () => {
  withFakeAudio({ pattern: pattern([{ note: 'C-4', instrumentId: 0, fx: 'RET', fxValue: 0x30 }]) }, (hits) => {
    trackerBridge.scheduleStep(0, 1, 0.12, undefined, 0, false, new Set([0]), 0);
    assert.deepEqual(hits.map((hit) => +hit.scheduledTime.toFixed(4)), [1, 1.06], 'hit + one re-hit 3 ticks later (6 M8 ticks a step since Stage 6 step 3a; step 0.12 s keeps a tick at 0.02 s)');
  });
  withFakeAudio({ pattern: pattern([{ note: '---', instrumentId: null, fx: 'RET', fxValue: 0x20 }]) }, (hits) => {
    trackerBridge.triggerEvent({ note: 'C-4', instrumentId: 0 }, 0.5, 0, undefined, 0.12, false, 0);
    trackerBridge.scheduleStep(0, 1, 0.12, undefined, 0, false, new Set([0]), 0);
    assert.deepEqual(hits.map((hit) => +hit.scheduledTime.toFixed(4)), [0.5, 1.04], 'the ringing note re-hits once, 2 ticks in');
  });
  const table = { tableTic: 8, table: { start: 'trig', length: 1, steps: [row({ fx: 'RET', fxValue: 0x30 })] } };
  const [first] = m.buildInstrumentTableModulation(table, 0.01, 0.05);
  assert.deepEqual(first.retrigger, { every: 0.03, ramp: 0, within: 0.08, count: 1 });
  const none = m.buildInstrumentTableModulation({ ...table, table: { ...table.table, steps: [row({ fx: 'RET', fxValue: 0 })] } }, 0.01, 0.05);
  assert.equal(none, undefined, 'RET 00 does nothing');
});

test('tables: CHA gates the columns to its left, RND re-plays a column, RNL in FX1 moves pitch and volume', () => {
  const steps = [row({ pitch: 2, fx: 'VOL', fxValue: 20, fx2: 'CHA', fx2Value: 0 }), row({ fx: 'RND', fxValue: 0 })];
  const table = { tableTic: 1, table: { start: 'trig', length: 2, steps } };
  const changes = m.buildInstrumentTableModulation(table, 0.01, 0.02, () => 0.5);
  assert.ok(!changes?.some((change) => change.semitoneOffset !== undefined || change.sound?.volume === 20 / 127 && change.offset === 0), 'CHA 00 holds back pitch and FX1 on row 0');
  const open = m.buildInstrumentTableModulation({ ...table, table: { ...table.table, steps: [row({ fx: 'VOL', fxValue: 20, fx2: 'CHA', fx2Value: 255 }), row({ fx: 'RND', fxValue: 0 })] } }, 0.01, 0.02, () => 0.5);
  assert.deepEqual(open.map((change) => change.sound?.volume), [20 / 127, 20 / 127], 'row 1 RND plays row 0 VOL again');
  const moved = m.buildInstrumentTableModulation({ tableTic: 1, table: { start: 'trig', length: 1, steps: [row({ pitch: 0, volume: 64, fx: 'RNL', fxValue: 0x21 })] } }, 0.01, 0.01, () => 1);
  assert.deepEqual([moved[0].semitoneOffset, Math.round(moved[0].volume * 127)], [2, 72], 'X 2 semitones up, Y 1 x 8 louder');
});

test('mod commands: 1-2 count the sound\'s envelope / LFO slots; ET restarts now, LT sets the start phase', () => {
  assert.deepEqual(m.modCommands([['ET1', 0], ['ET2', 9], ['LT1', 0x80]], 0.01), [
    { slot: 1, kind: 'env', restartAfter: 0 }, { slot: 0, kind: 'lfo', restartAfter: 0, phase: 0.5 },
  ], 'ET 00 does nothing');
  const mods = [{ kind: 'lfo', slot: 0 }, { slot: 1 }, { slot: 3 }];
  assert.deepEqual(m.modCommandsToSlots([{ slot: 0, kind: 'env', amount: 10 }, { slot: 1, kind: 'env', amount: 5 }, { slot: 1, kind: 'lfo', amount: 1 }], mods),
    [{ slot: 1, kind: 'env', amount: 10 }, { slot: 3, kind: 'env', amount: 5 }], 'EA1 = MOD2 (first envelope), EA2 = MOD4; no second LFO');
  const lfo = { kind: 'lfo', slot: 0, destination: 'pan', amount: 1, shape: 'ramp-up', trigger: 'free', period: 1, seed: 1 };
  const [restarted] = m.applyModRowCommands([lfo], [{ offset: 0.5, mod: [{ slot: 0, kind: 'lfo', restartAfter: 0, phase: 0.5 }] }]);
  assert.deepEqual([restarted.restarts, restarted.restartPhases], [[0.5], [0.5]]);
  const pan = m.buildModCurves([restarted], 0, { noteStart: 0, lfoWindow: 1 }).find((curve) => curve.destination === 'pan');
  const at = (t) => pan.values[Math.round((t / pan.duration) * (pan.values.length - 1))];
  assert.ok(Math.abs(at(0.5)) < 0.05, 'LT 80 restarts a ramp halfway (0) instead of at the bottom (-1)');
  // A phrase EA1 lifts the first envelope slot even when MOD1 is an LFO.
  const env = { type: 'ahd', destination: 'pitch', amount: 20, attackTicks: 0, holdTicks: 0, decayTicks: 8, sustain: 0, releaseTicks: 0, lfoShape: 'tri', lfoTrigger: 'retrig', lfoPeriodTicks: 32 };
  const sound = { ...plain, modSlots: [{ ...env, type: 'lfo', destination: 'pan' }, env] };
  withFakeAudio({ pattern: pattern([{ note: 'C-4', instrumentId: 0, fx: 'EA1', fxValue: 30 }]), instrument: sound }, (hits) => {
    trackerBridge.scheduleStep(0, 1, 0.125, undefined, 0, false, new Set([0]), 0);
    assert.deepEqual(hits[0].modulators.map((mod) => [mod.slot, mod.amount]), [[0, 0.2], [1, 0.5]]);
  });
});

test('phrase HOP: the bridge reports a HOP that played; NTH can hold it back', () => {
  withFakeAudio({ pattern: pattern([{ note: '---', instrumentId: null, fx: 'HOP', fxValue: 4 }, { note: '---', instrumentId: null, fx: 'NTH', fxValue: 0x01, fx2: 'HOP', fx2Value: 0xFF }]) }, () => {
    trackerBridge.scheduleStep(0, 1, 0.125, undefined, 0, false, new Set([0]), 0);
    assert.equal(trackerBridge.takeHop(0), 4);
    assert.equal(trackerBridge.takeHop(0), undefined, 'taken once');
    trackerBridge.scheduleStep(1, 1, 0.125, undefined, 0, false, new Set([0]), 0);
    assert.equal(trackerBridge.takeHop(0), undefined, 'NTH 01 holds the HOP back on loop 1');
    trackerBridge.scheduleStep(1, 1, 0.125, undefined, 0, false, new Set([0]), 1);
    assert.equal(trackerBridge.takeHop(0), 0xFF, 'and lets it through on loop 2');
  });
});

test('phrase HOP in the transport: a track loops short, HOP FF stops it, COND counts its own loops', async () => {
  const calls = [];
  const context = { currentTime: 10, state: 'running' };
  let interval;
  const hops = { 0: { 2: 0 }, 1: { 1: 0xFF } };
  globalThis.window = { setInterval(callback) { interval = callback; return 1; }, clearInterval() {} };
  globalThis.m8HopAudio = { initialize: () => Promise.resolve(context), getContext: () => context, stopAllVoices() {}, scheduleMetronomeClick() {}, cancelMetronomeClicks() {} };
  globalThis.m8HopBridge = {
    scheduleStep: (step, _time, _duration, _rmx, _pattern, _boundary, tracks, _pass, rows, passes) => calls.push({ step, tracks: [...tracks], rows: [...rows], passes: [...passes] }),
    cancelPending() {},
    takeHop(track) { const last = calls.at(-1); return last && last.tracks.includes(track) ? hops[track]?.[last.rows[track]] : undefined; },
  };
  const steps = Array.from({ length: 16 }, () => ({}));
  steps[0] = { trig: { cycleCondition: '2:2' } };
  const trackSteps = (id) => {
    if (id === 2) return steps;
    const own = Array.from({ length: 16 }, () => ({}));
    if (id === 0) own[2] = { fx: 'HOP', fxValue: 0 };
    if (id === 1) own[1] = { fx2: 'HOP', fx2Value: 0xFF };
    return own;
  };
  const tracks = Array.from({ length: 8 }, (_, id) => ({ id, steps: trackSteps(id) }));
  globalThis.m8HopProject = {
    getState: () => ({ settings: { activePatternIndex: 0 }, tracker: { patterns: [{ length: 16, tracks }] } }),
  };
  const compile = async (path) => ts.transpileModule(await readFile(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const pool = moduleUrl(withGrid(await compile('../src/fx/VoiceFxPool.ts')));
  const fx = moduleUrl(withGrid(await compile('../src/fx/fxEngine.ts')).replace("'./VoiceFxPool'", `'${pool}'`));
  const stepTypes = moduleUrl(await compile('../src/tracker/stepTypes.ts'));
  const source = withGrid(await compile('../src/tracker/trackerEngine.ts'))
    .replace("'./trackerBridge'", `'${moduleUrl('export const trackerBridge = globalThis.m8HopBridge;')}'`)
    .replace("'./trigEvaluator'", `'${moduleUrl((await compile('../src/tracker/trigEvaluator.ts')).replace("'./stepTypes'", `'${stepTypes}'`))}'`)
    .replace("'../audio/audioEngine'", `'${moduleUrl('export const audioEngine = globalThis.m8HopAudio;')}'`)
    .replace("'../fx/fxEngine'", `'${fx}'`)
    .replace("'../project/projectController'", `'${moduleUrl('export const projectController = globalThis.m8HopProject;')}'`);
  const { TrackerEngine } = await import(moduleUrl(source));
  const engine = new TrackerEngine(120);
  engine.setCallbacks(() => {}, () => {});
  await engine.start();
  for (let i = 0; i < 160 && calls.length < 34; i++) {
    context.currentTime += 0.03;
    interval();
  }
  // A late timer (iPad busy): about 6 steps are skipped. HOP loops and HOP FF stops must survive it.
  const before = calls.length;
  context.currentTime += 0.75;
  interval();
  for (let i = 0; i < 20; i++) {
    context.currentTime += 0.03;
    interval();
  }
  engine.stop();
  const after = calls.slice(before);
  assert.ok(after.length > 0 && after[0].step - calls[before - 1].step !== 1, 'steps were skipped');
  assert.ok(after.every((call) => call.rows[0] < 3), 'track 1 keeps its 3-step HOP loop through the hiccup');
  assert.ok(after.every((call) => !call.tracks.includes(1)), 'track 2 stays stopped through the hiccup');
  assert.ok(after.every((call) => call.rows[3] === call.step), 'other tracks follow the shared step');
  const rows = (track) => calls.slice(0, 9).map((call) => call.rows[track]);
  assert.deepEqual(rows(0), [0, 1, 2, 0, 1, 2, 0, 1, 2], 'HOP 00 on row 2: a 3-step loop');
  assert.deepEqual(rows(3), [0, 1, 2, 3, 4, 5, 6, 7, 8], 'other tracks carry on');
  assert.deepEqual(calls.slice(0, 4).map((call) => call.tracks.includes(1)), [true, true, false, false], 'HOP FF stops track 2');
  assert.deepEqual(calls.slice(0, 4).map((call) => call.passes[0]), [0, 0, 0, 1], 'a HOP starts the next loop');
  const track3 = calls.filter((call) => call.rows[2] === 0).map((call) => call.tracks.includes(2));
  assert.deepEqual(track3.slice(0, 2), [false, true], 'COND 2:2 plays on the track\'s second loop');
});

test('TBX is held on the track until TBX 00; PLAY starts with none', () => {
  const table = { id: 5, trackIndex: 0, length: 1, steps: [row({ pitch: 7 })] };
  const steps = [
    { note: 'C-4', instrumentId: 0, tableId: 5 },
    { note: 'C-4', instrumentId: 0 },
    { note: '---', instrumentId: null, tableId: 0 },
    { note: 'C-4', instrumentId: 0 },
  ];
  withFakeAudio({ pattern: pattern(steps), tables: [table] }, (hits) => {
    for (let step = 0; step < 4; step++) trackerBridge.scheduleStep(step, 1 + step * 0.125, 0.125, undefined, 0, false, new Set([0]), 0);
    const runsAux = (hit) => Boolean(hit.modulation?.some((change) => change.semitoneOffset === 7));
    assert.deepEqual(hits.map(runsAux), [true, true, false], 'step 2 keeps the aux table; the TBX 00 on the empty step 3 stops it');
    trackerBridge.resetVariationMemory();
    hits.length = 0;
    trackerBridge.scheduleStep(1, 2, 0.125, undefined, 0, false, new Set([0]), 0);
    assert.equal(runsAux(hits[0]), false, 'after PLAY nothing is held');
  });
  const state = { tracker: { patterns: [{ length: 4, tracks: [{ steps: [{ tableId: 3 }, {}, { tableId: 4 }, { tableId: 2 }] }] }] } };
  m.holdTbxStops(state);
  assert.deepEqual(state.tracker.patterns[0].tracks[0].steps.map((step) => step.tableId), [3, 0, 4, 2],
    'old TBX steps get a TBX 00 after them, unless the next step has its own (step 4 wraps to step 1)');
});

test('old projects convert once: RND -> RNL, CHA -> FX3 X F, NTH -> FX1 0Y, mods by slot type, ET / LT', () => {
  const state = structuredClone(projectController.getState());
  delete state.settings.commandSet;
  const lfoSlot = { type: 'lfo', destination: 'pan', amount: 0, attackTicks: 0, holdTicks: 0, decayTicks: 8, sustain: 0, releaseTicks: 0, lfoShape: 'tri', lfoTrigger: 'retrig', lfoPeriodTicks: 32 };
  const envSlot = { ...lfoSlot, type: 'ahd' };
  const a1 = state.sampler.padInstruments.A1;
  state.sampler.instruments[a1].modSlots = [lfoSlot, envSlot, { ...envSlot, type: 'off' }, envSlot];
  state.sampler.instruments[a1].table = { start: 'trig', length: 2, steps: [row({ fx: 'ET4', fxValue: 6, fx2: 'LT1', fx2Value: 9 }), row({ fx: 'PIT', fxValue: 1, fx2: 'RND', fx2Value: 4 })] };
  const steps = state.tracker.patterns[0].tracks[0].steps;
  steps[0] = { note: 'C-4', instrumentId: 0, fx: 'CHA', fxValue: 128, fx2: 'ECH', fx2Value: 9, fx3: 'SLI', fx3Value: 2 };
  steps[1] = { note: 'C-4', instrumentId: 0, fx: 'VOL', fxValue: 3, fx2: 'PIT', fx2Value: 1, fx3: 'NTH', fx3Value: 4 };
  steps[2] = { note: 'C-4', instrumentId: 0, fx: 'EA2', fxValue: 10, fx2: 'LA1', fx2Value: 5, fx3: 'RND', fx3Value: 8 };
  steps[3] = { note: 'C-4', instrumentId: 0, fx: 'NTH', fxValue: 40 };
  projectController.importProjectJson(state);
  const now = projectController.getState();
  const cells = (index) => { const s = now.tracker.patterns[0].tracks[0].steps[index]; return [s.fx, s.fxValue, s.fx2, s.fx2Value, s.fx3, s.fx3Value]; };
  // The ECH XY pass (3d) also runs: old ECH 09 (a very short echo) becomes 23, 1/16 triplet with feedback 3.
  assert.deepEqual(cells(0), ['ECH', 0x23, 'SLI', 2, 'CHA', 0x8F], 'CHA 80 -> FX3 CHA 8F: one roll still decides the whole step');
  assert.deepEqual(cells(1), ['NTH', 0x03, 'VOL', 3, 'PIT', 1], 'NTH 4 -> FX1 NTH 03: every FX to its right, the hit always plays');
  assert.deepEqual(cells(2), ['EA1', 10, 'LA1', 5, 'RNL', 8], 'EA2 on MOD2 (the first envelope) -> EA1; RND -> RNL');
  assert.deepEqual(cells(3).slice(0, 2), ['NTH', 0x0F], 'NTH over 16 caps at every 16th loop');
  const table = now.sampler.instruments[a1].table.steps;
  assert.deepEqual([table[0].fx, table[0].fxValue, table[0].fx2, table[0].fx2Value], ['ET2', 1, 'LT1', 0], 'ET4 = second envelope; ET restarts now, LT from the top');
  assert.equal(table[1].fx2, 'RNL');
  assert.equal(now.settings.commandSet, 'm8-v5', 'all passes ran, up to the ECH XY pass (Stage 6 step 3d; was m8-v4, the MTT pass)');
  assert.equal(now.tracker.patterns[0].tracks[0].steps[1].tableId ?? null, null, 'no TBX in this project: no TBX 00 added');
  const again = structuredClone(now);
  projectController.importProjectJson(again);
  assert.deepEqual(projectController.getState().tracker.patterns[0].tracks[0].steps[1].fx3Value, 1, 'converted once: loading again changes nothing');
  assert.deepEqual(m.migrateToM8Commands({ sampler: { instruments: [], padInstruments: {} }, tracker: { patterns: [], tables: [{ steps: [row({ fx: 'EA3', fxValue: 1 })] }] } }).notes.modUnmatched, 1,
    'free tables have no sound to read: their mod codes stay as they were');
});
