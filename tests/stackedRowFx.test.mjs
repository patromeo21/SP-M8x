// A step with two hits: the first hit can hold its own copy of the row's FX (a pad recorded onto a typed
// step copies it). The FX edited last is the one that plays, whether it was edited on the row or on the hit.
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const saved = new Map();
globalThis.window ??= {};
globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, String(v)), removeItem: (k) => saved.delete(k) };
const bundle = await build({
  stdin: {
    contents: "export { projectController } from './src/project/projectController.ts'; export { trackerBridge } from './src/tracker/trackerBridge.ts'; export { audioEngine } from './src/audio/audioEngine.ts';",
    resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
});
const { projectController: pc, trackerBridge, audioEngine } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const index = pc.getState().settings.activePatternIndex;
const step = () => pc.getState().tracker.patterns[index].tracks[2].steps[0];

let hits = [];
let ends = [];
Object.assign(audioEngine, {
  getContext: () => ({ currentTime: 0, state: 'running', sampleRate: 48000 }),
  getPadBuffer: () => ({ length: 480000, sampleRate: 48000, duration: 10 }),
  triggerPad: (pad, options) => { hits.push({ pad, options }); return `v${hits.length}`; },
  hasVoice: () => true, stopVoice() {},
  killVoiceAt: (id, time) => ends.push({ id, time, how: 'KIL' }),
  releaseVoiceAt: (id, time) => ends.push({ id, time, how: 'OFF' }),
  releaseGatedVoice() {}, releaseTrackGatedVoicesAt() {},
});
trackerBridge.setPadSettingsProvider(() => ({}));
const play = () => { hits = []; ends = []; trackerBridge.scheduleStep(0, 1, 0.125, undefined, index, false, new Set([2])); return hits.filter((hit) => hit.pad === 'B2').length; };

const hit = (padId, mtt, more = {}) => ({
  id: `e${padId}-${mtt}`, note: 'C-4', instrumentId: padId, padId, velocity: 100, subTickOffset: mtt,
  playMode: 'one-shot', triggerMode: 'one-shot', plyMode: 'fwd', sliceStartFrame: 0, sliceEndFrame: 480000, isReversed: false, ...more,
});
/** A typed B2 with `cells`, then a recorded B3 on the same step. */
const stacked = (cells) => {
  pc.updateStep(index, 0, { note: '---', instrumentId: null, events: undefined, fx: 'OFF', fxValue: undefined, fx2: 'OFF', fx2Value: undefined, fx3: 'OFF', fx3Value: undefined }, 2);
  pc.updateStep(index, 0, { note: 'C-4', instrumentId: 17, ...cells }, 2);
  pc.recordPadHit(index, 0, 2, hit(18, 4), hit(17, 0, cells));
};

for (const [code, value] of [['fx', 'fxValue'], ['fx2', 'fx2Value'], ['fx3', 'fx3Value']]) {
  test(`row edit of ${code} is heard on a stacked step`, () => {
    stacked({ [code]: 'RET', [value]: 1 });
    assert.equal(play(), 6, 'RET 01: six hits');
    pc.updateStep(index, 0, { [value]: 3 }, 2);
    assert.equal(play(), 2, 'RET 03: two hits');
    pc.updateStep(index, 0, { [code]: 'OFF', [value]: undefined }, 2);
    assert.equal(play(), 1, 'OFF: one hit');
    pc.undo();
    assert.equal(play(), 2, 'undo brings RET 03 back');
  });
  test(`${code} edited on the first hit: the row follows, and OFF is off`, () => {
    stacked({ [code]: 'RET', [value]: 1 });
    pc.updateStepEvent(index, 0, 2, 0, { [value]: 3 });
    assert.equal(play(), 2);
    assert.equal(step()[value], 3, 'the row shows what plays');
    pc.updateStepEvent(index, 0, 2, 0, { [code]: 'OFF', [value]: undefined });
    assert.equal(play(), 1, 'the row\'s RET does not come back');
  });
}

test('a row edit leaves the other lanes and the second hit alone', () => {
  stacked({ fx: 'RET', fxValue: 1, fx2: 'PIT', fx2Value: -5 });
  pc.updateStepEvent(index, 0, 2, 1, { fx: 'PAN', fxValue: 20 });
  pc.updateStep(index, 0, { fxValue: 2 }, 2);
  assert.equal(step().events[0].fx2, 'PIT');
  assert.equal(step().events[0].fx2Value, -5);
  assert.equal(step().events[1].fx, 'PAN');
  assert.equal(step().events[1].fxValue, 20);
});

test('FX put on the first hit alone stays its own when the row lane is empty', () => {
  stacked({});
  pc.updateStepEvent(index, 0, 2, 0, { fx: 'RET', fxValue: 3 });
  assert.equal(play(), 2);
  assert.ok(!step().fx || step().fx === 'OFF', 'the row lane stays empty');
});

for (const [code, how] of [['NOFF', 'OFF'], ['KIL', 'KIL']]) {
  test(`${how} 30 typed on a recorded row ends the hit eight steps later`, () => {
    stacked({ fx: code, fxValue: 6 });
    pc.updateStep(index, 0, { fx: code, fxValue: 48 }, 2);
    play();
    assert.deepEqual(ends.filter((end) => end.id === 'v1').map((end) => [end.how, Math.round(end.time * 1000)]), [[how, 2000]]);
  });
}
