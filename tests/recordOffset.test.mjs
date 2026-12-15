// Stage 6 step 5a (owner-approved 2026-12-15): recording delay compensation. A recorded hit moves back
// by this device's offset (CALIBRATE: median tap-to-beat gap; the browser's estimate until then).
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
      "export * from './src/tracker/recordOffset.ts';",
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

const beats = Array.from({ length: 12 }, (_, i) => 1 + i * 0.5); // 120 BPM
const tapsAt = (offsetsMs) => offsetsMs.map((ms, i) => beats[4 + i] + ms / 1000);

test('CALIBRATE keeps the median tap-to-beat gap and ignores the listen bar and slips', () => {
  assert.equal(m.calibrationOffsetMs(tapsAt([40, 42, 38, 41, 39, 40, 43, 37]), beats), 40);
  const withSlips = [beats[1] + 0.2, ...tapsAt([40, 42, 38, 160, 39, 40, -90, 41])];
  assert.equal(m.calibrationOffsetMs(withSlips, beats), 40, 'a tap in the listen bar and two slips are ignored');
  assert.equal(m.calibrationOffsetMs(tapsAt([40, 41, 39]), beats), null, 'too few taps: try again');
  assert.equal(m.calibrationOffsetMs(tapsAt([-20, -25, -18, -22, -21]), beats), 0, 'tapping ahead of the click gives 0');
});

test('the offset is saved on this device; RESET goes back to the browser estimate', () => {
  const clock = { currentTime: 5, baseLatency: 0.01, outputLatency: 0.02 };
  m.saveRecordOffsetMs(null);
  assert.equal(m.savedRecordOffsetMs(), null);
  assert.ok(Math.abs(m.recordOffsetSeconds(clock) - 0.03) < 1e-12, 'browser estimate: base + output latency');
  m.saveRecordOffsetMs(41.6);
  assert.equal(m.savedRecordOffsetMs(), 42);
  assert.ok(Math.abs(m.recordOffsetSeconds(clock) - 0.042) < 1e-12);
  assert.ok(Math.abs(m.compensatedRecordTime(2, clock) - 1.958) < 1e-12);
  m.saveRecordOffsetMs(9999);
  assert.equal(m.savedRecordOffsetMs(), m.MAX_RECORD_OFFSET_MS, 'kept within 300 ms');
  m.saveRecordOffsetMs(null);
});

test('a recorded hit lands where it was heard, and a first-beat hit still records on step 00', async () => {
  const { audioEngine, projectController, TrackerEngine } = m;
  const context = { currentTime: 10, state: 'running', sampleRate: 48000 };
  Object.assign(audioEngine, {
    initialize: async () => context, getContext: () => context, stopAllVoices() {},
    scheduleMetronomeClick() {}, cancelMetronomeClicks() {},
  });
  projectController.setPatternLength(projectController.getState().settings.activePatternIndex, 16);
  const engine = new TrackerEngine(120);
  await engine.start(120);
  const start = 10.08;
  const step = 0.125;
  context.currentTime = start + 0.5;
  interval?.();
  const heardOnStep4 = start + 4 * step + 0.04; // tapped 40 ms after step 04 was heard
  assert.deepEqual(engine.recordPosition(heardOnStep4).step, 4);
  assert.equal(engine.recordPosition(heardOnStep4).subTickOffset, 15, 'uncompensated: 40 ms late (MTT 0F)');
  const placed = engine.recordPositionHeard(heardOnStep4, 0.04);
  assert.deepEqual([placed.step, placed.subTickOffset], [4, 0], 'compensated: exactly on step 04');
  const firstBeat = engine.recordPositionHeard(start + 0.01, 0.04);
  assert.deepEqual([firstBeat.step, firstBeat.subTickOffset], [0, 0], 'never before playback began: step 00');
  engine.stop();
});
