import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const saved = new Map();
let interval;
globalThis.window ??= {};
Object.assign(globalThis.window, { setInterval(callback) { interval = callback; return 1; }, clearInterval() { interval = undefined; }, addEventListener() {}, removeEventListener() {} });
globalThis.document ??= { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' };
globalThis.localStorage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: (key) => saved.delete(key) };

const bundle = await build({
  stdin: {
    contents: [
      "export * from './src/tracker/halfTime.ts';",
      "export { grooveDelayedSteps } from './src/tracker/grooves.ts';",
      "export { replaceWindowFor } from './src/tracker/recordQuantize.ts';",
      "export { trackerBridge } from './src/tracker/trackerBridge.ts';",
      "export { TrackerEngine } from './src/tracker/trackerEngine.ts';",
      "export { audioEngine } from './src/audio/audioEngine.ts';",
      "export { projectController } from './src/project/projectController.ts';",
    ].join('\n'),
    resolveDir: process.cwd(), loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic', logLevel: 'error',
});
const m = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const { projectController: pc, audioEngine, trackerBridge, TrackerEngine } = m;

const context = { currentTime: 10, state: 'running', sampleRate: 48000 };
let calls = [];
const note = (kind, time, extra) => calls.push([kind, Math.round((time - 10) * 1e6) / 1e6, extra]);
Object.assign(audioEngine, {
  initialize: async () => context, getContext: () => context,
  getPadBuffer: () => ({ length: 48000, sampleRate: 48000, duration: 1 }),
  triggerPad(pad, options) {
    note('hit', options.scheduledTime, [pad, options.volume, options.modulators?.map(({ seed: _seed, ...rest }) => rest)]);
    return `v${calls.length}`;
  },
  scheduleMetronomeClick: (time) => note('click', time),
  killVoiceAt: (_id, time) => note('kill', time), releaseVoiceAt: (_id, time) => note('release', time),
  changeVoiceAt: (_id, time, change) => note('change', time, change.pitchTo),
  hasVoice: () => true, stopVoice() {}, stopAllVoices() {}, cancelMetronomeClicks() {}, releaseTrackGatedVoicesAt() {},
});
trackerBridge.setPadSettingsProvider(() => ({}));

async function play(seconds, countIn = false) {
  calls = [];
  context.currentTime = 10;
  const engine = new TrackerEngine(pc.getState().settings.bpm);
  engine.setMetronome(true);
  await engine.start(pc.getState().settings.bpm, countIn);
  for (let k = 1; k * 0.025 <= seconds; k++) { context.currentTime = 10 + k * 0.025; interval?.(); }
  engine.stop();
  // Hits near the end can be scheduled in one run and not yet in the other.
  return calls.filter(([, time]) => time < seconds - 0.4).sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));
}

function beat() {
  if (pc.getState().settings.halfTime) pc.setHalfTime(false);
  pc.setBpm(85.7);
  pc.setGrooveRows(0, [7, 5]);
  pc.setGrooveRows(1, [8, 8, 8, 0]);
  pc.setPadModSlot('A1', 0, { type: 'lfo', amount: 60, lfoPeriodTicks: 24 });
  pc.setPadModSlot('A1', 1, { type: 'ahd', amount: 40, decayTicks: 18 });
  const step = (at, patch, track = 0) => pc.updateStep(0, at, { note: 'C-4', instrumentId: 0, velocity: 100, ...patch }, track);
  step(0, {});
  step(2, { subTickOffset: 11 });
  step(3, { subTickOffset: -9, fx: 'RET', fxValue: 0x22 });
  step(4, { fx: 'DEL', fxValue: 3 });
  step(6, { fx: 'KIL', fxValue: 5 });
  step(8, { fx: 'NOFF', fxValue: 4, fx3: 'RET', fx3Value: 0x30 });
  step(10, { instrumentId: null, note: 'E-4', fx: 'PSL', fxValue: 9 });
  step(1, { fx: 'GRV', fxValue: 1 }, 1);
  step(5, { subTickOffset: 7 }, 1);
}

test('HALF doubles the clock and changes nothing you hear: hits, re-hits, cuts, glides, MOD, click and count-in', async () => {
  for (const countIn of [false, true]) {
    beat();
    const before = await play(12, countIn);
    assert.ok(before.filter(([kind]) => kind === 'hit').length > 15 && before.some(([kind]) => kind === 'change') && before.some(([kind]) => kind === 'kill'));
    assert.equal(pc.setHalfTime(true), 0);
    assert.equal(pc.getState().settings.bpm, 171.4);
    assert.deepEqual(pc.getGrooves()[0], [14, 10]);
    const after = await play(12, countIn);
    assert.deepEqual(after, before);
  }
});

test('HALF off gives the project back, and one UNDO takes HALF back whole', () => {
  beat();
  const before = JSON.stringify([pc.getState().tracker, pc.getGrooves(), pc.getState().settings.bpm]);
  const now = () => JSON.stringify([pc.getState().tracker, pc.getGrooves(), pc.getState().settings.bpm]);
  pc.setHalfTime(true);
  assert.notEqual(now(), before);
  pc.setHalfTime(false);
  assert.equal(now(), before);
  pc.setHalfTime(true);
  const on = now();
  assert.ok(pc.undo());
  assert.equal(now(), before);
  assert.equal(pc.getState().settings.halfTime, undefined);
  assert.ok(pc.redo());
  assert.equal(now(), on);
  assert.equal(pc.getState().settings.halfTime, true);
});

test('a groove edit is its own undo step, so undoing a later note never loses it', () => {
  beat();
  pc.setGrooveRows(0, [8, 4]);
  pc.updateStep(0, 12, { note: 'C-4', instrumentId: 0 }, 0);
  pc.undo();
  assert.deepEqual(pc.getGrooves()[0], [8, 4]);
  pc.undo();
  assert.deepEqual(pc.getGrooves()[0], [7, 5]);
});

test('values with no exact match are counted, and halving a groove keeps its total', () => {
  assert.deepEqual(m.scaleGroove([13, 11], false), { rows: [7, 5], lossy: true });
  assert.deepEqual(m.scaleGroove([12, 12], false), { rows: [6, 6], lossy: false });
  assert.deepEqual(m.scaleGroove([16, 16, 16, 0], false), { rows: [8, 8, 8, 0], lossy: false });
  assert.deepEqual(m.scaleCommand('DEL', 200, true), { value: 255, lossy: true });
  assert.deepEqual(m.scaleCommand('RET', 0x23, true), { value: 0x26, lossy: false });
  assert.deepEqual(m.scaleCommand('RET', 0x40, true), { value: 0x80, lossy: false });
  assert.deepEqual(m.scaleCommand('DEL', 1, false), { value: 1, lossy: true });
  assert.equal(m.scaleCommand('VOL', 10, true), null);
  assert.equal(m.scaleCommand('ECH', 0x73, true), null);
});

test('HALF stays inside the clock range, and the parts that follow the beat read the felt tempo', () => {
  assert.equal(m.halfTimeBlocked({ bpm: 150 }), null);
  assert.match(m.halfTimeBlocked({ bpm: 150.1 }), /150 BPM/);
  assert.match(m.halfTimeBlocked({ bpm: 79, halfTime: true }), /80 BPM/);
  assert.equal(m.feelBpm({ bpm: 170, halfTime: true }), 85);
  assert.equal(m.feelBpm({ bpm: 170 }), 170);
  assert.equal(m.straightTicks({ halfTime: true }), 12);
  assert.deepEqual(m.grooveDelayedSteps([13, 11], 12), m.grooveDelayedSteps([7, 5]));
  assert.equal(m.replaceWindowFor('off', true), 12);
  assert.equal(m.replaceWindowFor('1/16', true), 0);
});
