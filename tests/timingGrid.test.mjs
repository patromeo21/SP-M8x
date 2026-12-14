// Stage 6 step 2: the engine runs on 48 positions per step with one shared grid, a worker clock
// where the browser has one, and nothing audible moves.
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
      "export * from './src/tracker/timingGrid.ts';",
      "export { trackerBridge } from './src/tracker/trackerBridge.ts';",
      "export { audioEngine } from './src/audio/audioEngine.ts';",
      "export { projectController } from './src/project/projectController.ts';",
      "export { TrackerEngine } from './src/tracker/trackerEngine.ts';",
      "export { TICKS_PER_STEP as INSTRUMENT_TICKS } from './src/project/instruments.ts';",
      "export { SUBTICKS_PER_STEP } from './src/tracker/tableModulation.ts';",
      "export { RMX_TICKS_PER_STEP } from './src/fx/fxEngine.ts';",
      "export { SIDECHAIN_TICKS_PER_STEP } from './src/fx/sidechain.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
});
const m = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const { trackerBridge, audioEngine, projectController, TrackerEngine } = m;

const context = { currentTime: 10, state: 'running', sampleRate: 48000 };
Object.assign(audioEngine, {
  initialize: async () => context, getContext: () => context, stopAllVoices() {},
  scheduleMetronomeClick() {}, cancelMetronomeClicks() {},
});

/** Step start times the engine schedules over `seconds`, as [step, time]. */
async function scheduledTimes(engine, bpm, seconds) {
  const times = [];
  const original = trackerBridge.scheduleStep;
  trackerBridge.scheduleStep = (step, time) => { times.push([step, time]); };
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

test('one grid: 48 positions per step, 8 per M8 tick; tick values in M8 ticks, SUB and RMX in eighths', () => {
  assert.equal(m.POSITIONS_PER_STEP, 48);
  assert.equal(m.POSITIONS_PER_BAR, 768);
  assert.equal(m.POSITIONS_PER_TICK, 8, 'one M8 tick = 8 positions (step 3a)');
  assert.equal(m.POSITIONS_PER_SUB_TICK, 6, 'one SUB unit = 6 positions until MTT (3c)');
  assert.equal(m.M8_TICKS_PER_STEP, 6);
  assert.equal(m.POSITIONS_PER_M8_TICK, 8);
  assert.deepEqual([m.INSTRUMENT_TICKS, m.SUBTICKS_PER_STEP, m.RMX_TICKS_PER_STEP, m.SIDECHAIN_TICKS_PER_STEP], [6, 8, 8, 6]);
  assert.equal(m.ticksToPositions(3), 24);
  assert.ok(Math.abs(m.tickSeconds(0.125) - 0.125 / 6) < 1e-15);
  assert.ok(Math.abs(m.positionSeconds(0.144) - 0.003) < 1e-15);
});

test('every groove plays its steps exactly on its tick lengths, across the loop wrap', async () => {
  // Since step 3b-1 the grooves are the M8's, typed in M8 ticks (they replaced the 8-eighths presets).
  const state = projectController.getState();
  projectController.setPatternLength(state.settings.activePatternIndex, 16);
  for (const bpm of [83.4, 120, 174]) {
    for (const rows of [[6, 6], [7, 5], [8, 4], [7, 7, 5, 5], [5, 5, 5, 5, 4]]) {
      projectController.setGrooveRows(1, rows);
      projectController.setDefaultGroove(1);
      const preset = rows.join('-');
      const engine = new TrackerEngine(bpm);
      const times = await scheduledTimes(engine, bpm, (240 / bpm) * 2.2);
      const start = times[0][1];
      let expected = start;
      for (let index = 0; index < times.length; index++) {
        const [step, time] = times[index];
        assert.equal(step, index % 16, `${preset} @ ${bpm}: steps run in order and wrap after 0F`);
        assert.ok(Math.abs(time - expected) < 1e-9, `${preset} @ ${bpm}: step ${index} at ${time}, expected ${expected}`);
        expected += (rows[index % rows.length] * 60) / bpm / 4 / 6;
      }
      assert.ok(times.length > 32, 'more than two bars scheduled, so the loop wrap is covered');
    }
  }
  projectController.setDefaultGroove(0);
});

test('the scheduler beat comes from a worker where there is one, and stops with the transport', async () => {
  const messages = [];
  let created = 0;
  class FakeWorker {
    constructor(url) { created++; this.url = url; FakeWorker.last = this; }
    postMessage(message) { messages.push(message); }
    terminate() {}
  }
  const saved = { Worker: globalThis.Worker, createObjectURL: URL.createObjectURL };
  globalThis.Worker = FakeWorker;
  URL.createObjectURL = () => 'blob:clock';
  interval = undefined;
  try {
    const engine = new TrackerEngine(120);
    const steps = [];
    const original = trackerBridge.scheduleStep;
    trackerBridge.scheduleStep = (step) => steps.push(step);
    try {
      context.currentTime = 10;
      await engine.start(120);
      assert.equal(created, 1);
      assert.equal(interval, undefined, 'no main-thread timer while the worker runs');
      assert.deepEqual(messages, ['start']);
      const before = steps.length;
      context.currentTime = 10.3;
      FakeWorker.last.onmessage({ data: 0 });
      assert.ok(steps.length > before, 'a worker beat schedules the next steps');
      engine.stop();
      assert.equal(messages.at(-1), 'stop');
      const after = steps.length;
      FakeWorker.last.onmessage({ data: 0 });
      assert.equal(steps.length, after, 'a late beat after STOP does nothing');
      await engine.start(120);
      assert.equal(created, 1, 'the same worker is reused');
      FakeWorker.last.onerror();
      assert.equal(typeof interval, 'function', 'a worker that fails hands over to the plain timer');
      engine.stop();
      assert.equal(interval, undefined);
    } finally {
      trackerBridge.scheduleStep = original;
    }
  } finally {
    globalThis.Worker = saved.Worker;
    URL.createObjectURL = saved.createObjectURL;
  }
});

test('the cursor shows what is heard: the audio clock minus the device sound delay', async () => {
  assert.equal(m.soundDelaySeconds({ currentTime: 1 }), 0, 'no reading, no delay');
  assert.ok(Math.abs(m.soundDelaySeconds({ currentTime: 1, baseLatency: 0.01, outputLatency: 0.03 }) - 0.04) < 1e-12);
  assert.equal(m.soundDelaySeconds({ currentTime: 1, baseLatency: 0.2, outputLatency: 9 }), 0.5, 'bad readings are capped');
  assert.equal(m.soundDelaySeconds({ currentTime: 1, baseLatency: -1, outputLatency: Number.NaN }), 0);
  assert.ok(Math.abs(m.heardTime({ currentTime: 5, outputLatency: 0.03 }) - 4.97) < 1e-12);

  const engine = new TrackerEngine(120);
  const shown = [];
  const scheduled = [];
  const original = trackerBridge.scheduleStep;
  trackerBridge.scheduleStep = (step, time) => scheduled.push([step, time]);
  engine.setCallbacks((step) => shown.push(step), () => {});
  const delayed = { currentTime: 10, state: 'running', sampleRate: 48000, baseLatency: 0.01, outputLatency: 0.03 };
  const savedContext = audioEngine.getContext;
  const savedInit = audioEngine.initialize;
  audioEngine.getContext = () => delayed;
  audioEngine.initialize = async () => delayed;
  try {
    await engine.start(120);
    const firstStep = scheduled[0][1];
    assert.ok(Math.abs(firstStep - 10.08) < 1e-9, 'the sound is still scheduled on the audio clock');
    delayed.currentTime = firstStep + 0.125 + 0.02;
    interval();
    assert.equal(shown.at(-1), 0, '20 ms into step 01 on the clock, step 01 is not heard yet: the cursor stays on 00');
    delayed.currentTime = firstStep + 0.125 + 0.05;
    interval();
    assert.equal(shown.at(-1), 1, 'once the 40 ms delay has passed, the cursor moves to 01');
    assert.ok(scheduled.some(([step]) => step === 2), 'scheduling still looks ahead from the real clock');
    engine.stop();
  } finally {
    trackerBridge.scheduleStep = original;
    audioEngine.getContext = savedContext;
    audioEngine.initialize = savedInit;
  }
});
