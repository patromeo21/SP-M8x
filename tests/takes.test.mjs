// Stage 6 step 5c (owner 2026-12-15, choice B): a take is one loop pass. DISCARD (after STOP) or ABORT
// (while recording) removes only the last pass; earlier passes stay. Count-in bypass starts playback at
// the hit (SP-404 style).
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const saved = new Map();
let interval;
globalThis.window = { setInterval(callback) { interval = callback; return 1; }, clearInterval() { interval = undefined; }, addEventListener() {}, removeEventListener() {} };
globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' };
globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, String(v)), removeItem: (k) => saved.delete(k) };

const bundle = await build({
  stdin: {
    contents: [
      "export { projectController } from './src/project/projectController.ts';",
      "export { audioEngine } from './src/audio/audioEngine.ts';",
      "export { TrackerEngine } from './src/tracker/trackerEngine.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
});
const { projectController: pc, audioEngine, TrackerEngine } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const index = pc.getState().settings.activePatternIndex;
const instrument = pc.getState().sampler.padInstruments.A1;
const hit = (step, track = 0) => pc.updateStep(index, step, { note: 'C-4', instrumentId: instrument }, track);
const notes = (track = 0) => pc.getState().tracker.patterns[index].tracks[track].steps.map((s) => s.note);
const clear = () => {
  for (let t = 0; t < 3; t++) for (let s = 0; s < 16; s++) pc.updateStep(index, s, { note: '---', instrumentId: null }, t);
};

test('each pass is one take; DISCARD removes only the last pass', () => {
  clear();
  pc.openTake();
  hit(0); hit(8);             // pass 1: kicks
  assert.equal(pc.commitTake(), true);
  hit(4, 1); hit(12, 1);      // pass 2: snares
  assert.equal(pc.commitTake(), true);
  hit(2, 2); hit(6, 2);       // pass 3: fumbled hats
  assert.equal(pc.closeTake(), true);
  assert.equal(pc.lastChangeIsTake(), true);
  assert.equal(pc.discardLastTake(), true);
  assert.deepEqual([notes(2)[2], notes(2)[6]], ['---', '---'], 'pass 3 is gone');
  assert.deepEqual([notes(1)[4], notes(1)[12], notes(0)[0], notes(0)[8]], ['C-4', 'C-4', 'C-4', 'C-4'], 'passes 1 and 2 stay');
  assert.equal(pc.discardLastTake(), false, 'DISCARD removes one pass only');
});

test('a pass with nothing recorded is not a take', () => {
  clear();
  pc.openTake();
  assert.equal(pc.commitTake(), false);
  hit(0);
  assert.equal(pc.commitTake(), true);
  assert.equal(pc.closeTake(), false, 'the last pass was empty');
});

test('ABORT removes only the pass in progress', () => {
  clear();
  pc.openTake();
  hit(0);
  pc.commitTake();
  hit(4); hit(5);
  assert.equal(pc.abortTake(), true);
  assert.deepEqual([notes()[0], notes()[4], notes()[5]], ['C-4', '---', '---']);
  assert.equal(pc.isTakeOpen(), false);
});

test('an edit after the take keeps it (DISCARD no longer applies); UNDO still steps pass by pass', () => {
  clear();
  pc.openTake();
  hit(0);
  pc.commitTake();
  hit(4);
  pc.closeTake();
  hit(9, 2); // a normal edit after STOP
  assert.equal(pc.lastChangeIsTake(), false);
  assert.equal(pc.discardLastTake(), false);
  pc.undo(); // the edit
  pc.undo(); // pass 2
  assert.deepEqual([notes()[0], notes()[4]], ['C-4', '---']);
});

test('count-in bypass: a hit during the count-in starts playback there (step 00)', async () => {
  const context = { currentTime: 10, state: 'running', sampleRate: 48000 };
  Object.assign(audioEngine, {
    initialize: async () => context, getContext: () => context, stopAllVoices() {},
    scheduleMetronomeClick() {}, cancelMetronomeClicks() {},
  });
  const engine = new TrackerEngine(120);
  await engine.start(120, true);
  context.currentTime = 10.9;
  interval?.();
  assert.equal(engine.isCountingIn(), true, 'one bar of count-in at 120 BPM runs to 12.08');
  assert.equal(engine.skipCountIn(10.92), true);
  assert.equal(engine.isCountingIn(), false);
  const position = engine.recordPositionHeard(10.92, 0);
  assert.deepEqual([position.step, position.subTickOffset], [0, 0], 'the hit is the downbeat');
  context.currentTime = 11.06;
  interval?.();
  assert.equal(engine.recordPositionHeard(11.045, 0).step, 1, 'playback runs from the hit (one 1/16 = 0.125 s)');
  assert.equal(engine.skipCountIn(11.1), false, 'no count-in left');
  engine.stop();
});
