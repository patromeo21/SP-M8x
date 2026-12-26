// Stage 6 step 3b-1 (owner 2026-12-13): M8 grooves replace the presets. 32 grooves of 1-16 rows in
// M8 ticks (06 = straight, 00 skips the step), a song groove, and GGR to switch every track.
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
      "export * from './src/tracker/grooves.ts';",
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

const context = { currentTime: 10, state: 'running', sampleRate: 48000 };
const clicks = [];
Object.assign(audioEngine, {
  initialize: async () => context, getContext: () => context, stopAllVoices() {},
  scheduleMetronomeClick: (time, volume, downbeat) => clicks.push([time, downbeat]), cancelMetronomeClicks() {},
});

/** Runs the engine for `seconds`; returns [step, time] for every scheduled step. */
async function run(engine, seconds, bpm = 120) {
  const times = [];
  const original = trackerBridge.scheduleStep.bind(trackerBridge);
  trackerBridge.scheduleStep = (step, time, ...rest) => { times.push([step, time]); return original(step, time, ...rest); };
  try {
    context.currentTime = 10;
    await engine.start(bpm);
    for (let elapsed = 0; elapsed < seconds; elapsed += 0.025) {
      context.currentTime += 0.025;
      interval?.();
    }
    engine.stop();
  } finally {
    trackerBridge.scheduleStep = original;
  }
  return times;
}

test('grooves: 32 of them, groove 00 editable like the rest (M8, owner 2026-12-18), bad saves become straight; swing and late steps', () => {
  const grooves = m.normalizeGrooves([[7, 5], [7, 5], [0, 0], 'x', [6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6]]);
  assert.equal(grooves.length, 32);
  assert.deepEqual(grooves.slice(0, 5), [[7, 5], [7, 5], [6, 6], [6, 6], [6, 6]],
    'groove 00 keeps its saved rows; all-00, non-lists and 17 rows are not grooves');
  assert.equal(m.isValidGroove([8, 8, 8, 0]), true, 'a skipped row is fine');
  assert.equal(m.isValidGroove([0]), false, 'a groove needs a step that takes time');
  assert.equal(m.isValidGroove([6, 256]), false);
  assert.equal(m.swingPercent([7, 5]), 58);
  assert.equal(m.swingPercent([8, 4]), 67);
  assert.equal(m.swingPercent([6, 6, 6]), null, 'swing % is for two-row grooves');
  assert.deepEqual(m.grooveDelayedSteps([7, 5]).slice(0, 4), [false, true, false, true], 'every second 16th lands late');
  assert.deepEqual(m.grooveDelayedSteps([6, 6]), Array(16).fill(false));
  assert.equal(m.grooveCycleTicks([5, 5, 5, 5, 4]), 24, 'Chris Dave: five hits in one beat');
});

test('the song keeps its grooves: 00-1F editable (groove 00 too, M8), a song groove 00-1F', () => {
  assert.deepEqual(projectController.getGrooves()[0], [6, 6]);
  assert.equal(projectController.getDefaultGroove(), 0);
  projectController.setGrooveRows(3, [7, 5]);
  assert.deepEqual(projectController.getGrooves()[3], [7, 5]);
  projectController.setGrooveRows(0, [7, 5]);
  assert.deepEqual(projectController.getGrooves()[0], [7, 5], 'groove 00 is editable (M8 manual: "Swing 1" edits groove 00)');
  projectController.setGrooveRows(0, [6, 6]);
  assert.throws(() => projectController.setGrooveRows(3, [0, 0]), /above 00/);
  assert.throws(() => projectController.setGrooveRows(32, [6, 6]));
  projectController.setDefaultGroove(3);
  assert.equal(projectController.getDefaultGroove(), 3);
  assert.throws(() => projectController.setDefaultGroove(32));
  const copy = structuredClone(projectController.getState());
  copy.settings.grooves[0] = [9, 3];
  copy.settings.defaultGroove = 99;
  projectController.importProjectJson(copy);
  assert.deepEqual(projectController.getGrooves()[0], [9, 3], 'a saved groove 00 loads as saved');
  projectController.setGrooveRows(0, [6, 6]);
  assert.deepEqual(projectController.getGrooves()[3], [7, 5]);
  assert.equal(projectController.getDefaultGroove(), 0, 'a bad song groove falls back to 00');
});

test('the song groove times every step; 00 rows are skipped; the click stays on every 4th step', async () => {
  const index = projectController.getState().settings.activePatternIndex;
  projectController.setPatternLength(index, 16);
  projectController.setGrooveRows(2, [8, 8, 8, 0]);
  projectController.setDefaultGroove(2);
  const engine = new TrackerEngine(120);
  engine.setMetronome(true);
  clicks.length = 0;
  const times = await run(engine, 2.1);
  const steps = times.map(([step]) => step);
  assert.deepEqual(steps.slice(0, 9), [0, 1, 2, 4, 5, 6, 8, 9, 10], 'every 4th step (row 00) never plays');
  const tripletStep = 8 * 60 / 120 / 24;
  assert.ok(Math.abs(times[1][1] - times[0][1] - tripletStep) < 1e-9, '08 ticks: a triplet 16th');
  assert.ok(Math.abs(times[3][1] - times[0][1] - 4 * 6 * 60 / 120 / 24) < 1e-9, 'three triplets fill one straight beat');
  assert.ok(clicks.some(([, downbeat]) => downbeat), 'the bar click');
  assert.equal(engine.getGroove().id, 2);
  projectController.setDefaultGroove(0);
  engine.refreshGroove();
  assert.deepEqual(engine.getGroove(), { id: 0, rows: [6, 6] }, 'a stopped transport shows the song groove');
});

test('GGR switches every track on its own row; STOP goes back to the song groove', async () => {
  const index = projectController.getState().settings.activePatternIndex;
  projectController.setGrooveRows(4, [9, 3]);
  projectController.updateStep(index, 1, { note: '---', instrumentId: null, fx: 'GGR', fxValue: 4 }, 0);
  const engine = new TrackerEngine(120);
  const seen = [];
  const unsubscribe = engine.subscribeGroove((id) => seen.push(id));
  const times = await run(engine, 1.2);
  unsubscribe();
  const at = (step) => times.find(([s]) => s === step)[1];
  const straight = 6 * 60 / 120 / 24;
  // Owner 2026-12-25: a groove starts on the row that holds it (was: from the next step).
  assert.ok(Math.abs(at(1) - at(0) - straight) < 1e-9, 'the step before keeps the old groove');
  assert.ok(Math.abs(at(2) - at(1) - 3 * 60 / 120 / 24) < 1e-9, 'the GGR row itself is already the new groove (an odd step: its 03)');
  assert.ok(Math.abs(at(3) - at(2) - 9 * 60 / 120 / 24) < 1e-9, 'then 09, still on the beat');
  assert.ok(seen.includes(4), 'listeners hear the switch (the GROOVE button shows it)');
  projectController.updateStep(index, 1, { note: '---', instrumentId: null, fx: '', fxValue: 0 }, 0);
  const again = await run(new TrackerEngine(120), 0.5);
  assert.ok(Math.abs(again[2][1] - again[1][1] - straight) < 1e-9, 'a new PLAY starts on the song groove');
});
