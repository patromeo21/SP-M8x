// Stage 6 step 3b-2 (owner 2026-12-14, choice A + c): GRV gives one track its own groove clock (M8-exact
// drift), RMX XY re-syncs tracks 1 to X (0 = all) left of the conductor at row Y on its next step.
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

const context = { currentTime: 10, state: 'running', sampleRate: 48000 };
Object.assign(audioEngine, {
  initialize: async () => context, getContext: () => context, stopAllVoices() {},
  scheduleMetronomeClick() {}, cancelMetronomeClicks() {},
});
const STEP = 0.125; // 120 BPM, a straight step
const START = 10.08;
const HATS = 2;
const index = projectController.getState().settings.activePatternIndex;
projectController.setPatternLength(index, 16);
projectController.setGrooveRows(1, [5, 5, 5, 5, 4]); // Chris Dave: five steps in one beat

const clear = () => {
  for (let track = 0; track < 8; track++) {
    for (let step = 0; step < 16; step++) projectController.updateStep(index, step, { note: '---', instrumentId: null, fx: '', fxValue: 0 }, track);
  }
};

/** Plays `seconds`; returns [track, row, time] for every track scheduled, in schedule order. */
async function play(engine, seconds, during) {
  const log = [];
  const original = trackerBridge.scheduleStep.bind(trackerBridge);
  trackerBridge.scheduleStep = (step, time, duration, rmx, pattern, boundary, tracks, pass, rows, passes, ...rest) => {
    for (const track of tracks) log.push([track, rows ? rows[track] : step, +time.toFixed(6)]);
    return original(step, time, duration, rmx, pattern, boundary, tracks, pass, rows, passes, ...rest);
  };
  try {
    context.currentTime = 10;
    await engine.start(120);
    for (let elapsed = 0; elapsed < seconds; elapsed += 0.025) {
      context.currentTime += 0.025;
      interval?.();
      during?.(context.currentTime);
    }
  } finally {
    trackerBridge.scheduleStep = original;
  }
  return log;
}
const of = (log, track) => log.filter(([t]) => t === track).map(([, row, time]) => [row, time]);

test('GRV: one track runs its own groove from its own row and drifts through the phrase (M8-exact)', async () => {
  clear();
  projectController.updateStep(index, 0, { note: '---', instrumentId: null, fx: 'GRV', fxValue: 1 }, HATS);
  const engine = new TrackerEngine(120);
  const rows = [];
  const unsubscribe = engine.subscribeTrackRows((all) => rows.push(all[HATS]));
  const log = await play(engine, 2.4);
  unsubscribe();
  const hats = of(log, HATS);
  const kick = of(log, 1);
  assert.deepEqual(hats[0], [0, START], 'step 00, where the GRV sits');
  assert.deepEqual(hats.slice(1, 6).map(([row]) => row), [1, 2, 3, 4, 5]);
  const five = 5 * 60 / 120 / 24;
  // Owner 2026-12-25: a groove starts on the row that holds it (was: from the next step).
  assert.ok(Math.abs(hats[1][1] - hats[0][1] - five) < 1e-5, 'the GRV row is already the groove: 05 ticks');
  assert.ok(Math.abs(hats[2][1] - hats[1][1] - five) < 1e-5, '05 ticks');
  assert.ok(Math.abs(hats[5][1] - hats[0][1] - 4 * STEP) < 1e-5, 'five hat steps fill one straight beat');
  const wrap = hats.findIndex(([row], at) => at > 0 && row === 0);
  const kickWrap = kick.findIndex(([row], at) => at > 0 && row === 0);
  assert.ok(Math.abs(kick[kickWrap][1] - hats[wrap][1] - 19 * STEP / 6) < 1e-5, 'the hats come round to row 00 nineteen ticks before the kick: polymeter');
  assert.ok(Math.abs(kick[1][1] - kick[0][1] - STEP) < 1e-5, 'the other tracks keep the song groove');
  assert.equal(engine.isTrackOnOwnGroove(HATS), true);
  assert.ok(rows.includes(5), 'the hats cursor follows the hats rows');
  const recent = hats.filter(([, time]) => time < context.currentTime).at(-2); // a row the hats just played
  const recorded = engine.recordPosition(recent[1] + five * 0.1, HATS);
  // MTT counts fixed 1/8 ticks since groove parity A2 (was 48ths of the row: 05): half a tick late = 04.
  assert.deepEqual([recorded.step, recorded.subTickOffset], [recent[0], 4], 'a hit records onto the hats own row (a tenth of its 5-tick row late: MTT 04)');
  engine.stop();
  assert.equal(engine.isTrackOnOwnGroove(HATS), false, 'STOP ends it; the next PLAY follows the song groove');
});

test('RMX 00: every track to the left restarts at row Y on the conductor\'s next step, drifting ones too', async () => {
  clear();
  projectController.updateStep(index, 0, { note: '---', instrumentId: null, fx: 'GRV', fxValue: 1 }, HATS);
  projectController.updateStep(index, 7, { note: '---', instrumentId: null, fx: 'RMX', fxValue: 0x00 }, 4); // T5 conducts
  const engine = new TrackerEngine(120);
  const log = await play(engine, 1.3);
  engine.stop();
  const restart = START + 8 * STEP;
  const hatsAfter = of(log, HATS).filter(([, time]) => time >= restart - 1e-9);
  assert.deepEqual(hatsAfter[0], [0, +restart.toFixed(6)], 'the drifting hats land back on row 00 exactly on the conductor\'s next step');
  const kickAfter = of(log, 1).find(([, time]) => Math.abs(time - restart) < 1e-5);
  assert.equal(kickAfter[0], 0, 'the kick (song clock) also restarts at row 00');
  const oneShot = of(log, 4).find(([, time]) => Math.abs(time - restart) < 1e-5);
  assert.equal(oneShot[0], 8, 'the conductor itself carries on');
  const right = of(log, 5).find(([, time]) => Math.abs(time - restart) < 1e-5);
  assert.equal(right[0], 8, 'tracks to its right are never moved');
});

test('RMX X picks tracks 1 to X (choice c); Y picks the row', async () => {
  clear();
  projectController.updateStep(index, 3, { note: '---', instrumentId: null, fx: 'RMX', fxValue: 0x26 }, 4);
  const engine = new TrackerEngine(120);
  const log = await play(engine, 0.7);
  engine.stop();
  const next = START + 4 * STEP;
  const rowOf = (track) => of(log, track).find(([, time]) => Math.abs(time - next) < 1e-5)[0];
  assert.deepEqual([rowOf(0), rowOf(1), rowOf(2), rowOf(3)], [6, 6, 4, 4], 'RMX 26 on T5: T1-T2 jump to row 06; T3-T4 carry on');
  clear();
});
