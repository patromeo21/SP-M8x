import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const load = async (entry) => import(`data:text/javascript;base64,${Buffer.from((await build({
  entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node',
})).outputFiles[0].text).toString('base64')}`);

test('a marker outside the waveform view is named by its side, never drawn on the edge', async () => {
  const { markerSide, viewStartFor, tagTime } = await load('src/sampler/waveformView.ts');
  assert.equal(markerSide(500, 0, 400), 'right');
  assert.equal(markerSide(50, 100, 400), 'left');
  assert.equal(markerSide(400, 100, 400), 'in');
  assert.equal(markerSide(100, 100, 400), 'in');
  // Tapping the tag always brings the marker into the view, at any zoom and any place.
  for (const zoom of [1, 1.5, 7.3, 13, 52.3, 64]) {
    const length = 19_845_000, view = Math.ceil(length / zoom);
    for (const at of [0, 1, 0.1, 0.33, 0.5, 0.999]) {
      for (const edge of ['start', 'end']) {
        const frame = Math.round(at * length);
        const start = viewStartFor(edge, frame, view, length);
        assert.ok(start >= 0 && start <= length - view);
        assert.equal(markerSide(frame, start, start + view), 'in', `${edge} at ${at}, ${zoom}x`);
      }
    }
  }
  assert.equal(tagTime(3.2), '3.2s');
  assert.equal(tagTime(450.05), '7:30');
  assert.equal(tagTime(59.97), '1:00');
});

test('a slip under 4 px moves no marker, and a real drag starts without a jump', async () => {
  const { dragPastSlip } = await load('src/sampler/waveformView.ts');
  for (const x of [100, 101, 97, 103.9]) assert.equal(dragPastSlip(100, x), null);
  assert.equal(dragPastSlip(100, 104), 100);
  assert.equal(dragPastSlip(100, 90), 94);
});

test('PLY, LOP and CROP work as the SAMPLER toolbar did', async () => {
  const { cropPad, hasTrim, nextPlyMode, toggleLoopStart } = await load('src/sampler/padPlay.ts');
  assert.deepEqual(['fwd', 'rev', 'fwd-loop', 'rev-loop'].map(nextPlyMode), ['rev', 'fwd-loop', 'rev-loop', 'fwd']);
  assert.deepEqual(toggleLoopStart({ buffer: { length: 1000 }, startPct: 20, endPct: 60 }), { loopStartFrame: 400 });
  assert.deepEqual(toggleLoopStart({ buffer: { length: 1000 }, startPct: 0, endPct: 100, loopStartFrame: 7 }), { loopStartFrame: undefined });
  assert.equal(hasTrim({ startPct: 0, endPct: 100 }), false);
  assert.equal(hasTrim({ startPct: 0, endPct: 99 }), true);
  globalThis.AudioBuffer = class {
    constructor({ numberOfChannels, length, sampleRate }) { Object.assign(this, { numberOfChannels, length, sampleRate, data: Array.from({ length: numberOfChannels }, () => new Float32Array(length)) }); }
    copyToChannel(source, channel) { this.data[channel].set(source); }
    getChannelData(channel) { return this.data[channel]; }
  };
  try {
    const buffer = new AudioBuffer({ numberOfChannels: 2, length: 100, sampleRate: 44100 });
    for (let i = 0; i < 100; i++) { buffer.data[0][i] = i / 100; buffer.data[1][i] = -i / 100; }
    const calls = [];
    cropPad({ slots: { A1: { name: 'LOOP', buffer, startPct: 25, endPct: 75 } }, loadSample: (...args) => calls.push(['load', ...args]), updatePad: (...args) => calls.push(['update', ...args]) }, 'A1');
    const [, padId, cropped, name, , options] = calls[0];
    assert.deepEqual([padId, name, cropped.length, options], ['A1', 'LOOP', 50, { keepNormalization: true }]);
    assert.ok(Math.abs(cropped.data[0][0] - 0.25) < 1e-6 && Math.abs(cropped.data[1][49] + 0.74) < 1e-6, 'only S to E is kept');
    assert.deepEqual(calls[1], ['update', 'A1', { startPct: 0, endPct: 100 }]);
  } finally { delete globalThis.AudioBuffer; }
});

test('empty pads are named, and a short list stays short', async () => {
  const { emptyPadsMessage } = await load('src/sampler/emptyPads.ts');
  assert.equal(emptyPadsMessage([]), '');
  assert.equal(emptyPadsMessage(['B2']), 'B2 EMPTY');
  assert.equal(emptyPadsMessage(['B2', 'B3', 'B4', 'C1', 'C2']), 'B2, B3, B4 +2 EMPTY');
});

test('a phrase row under the popups scrolls clear; a visible one stays put', async () => {
  const { clearRowScroll } = await load('src/tracker/rowClear.ts');
  const header = 24, rowHeight = 27, free = 81;
  for (let scrollTop = 0; scrollTop <= 400; scrollTop += 9) {
    for (let row = 0; row < 16; row++) {
      const rowTop = header + row * rowHeight;
      const next = clearRowScroll({ rowTop, rowHeight, scrollTop, header, free });
      const y = rowTop - next;
      assert.ok(y >= header && y + rowHeight <= header + free, `row ${row} from ${scrollTop}`);
      const before = rowTop - scrollTop;
      if (before >= header && before + rowHeight <= header + free) assert.equal(next, scrollTop);
    }
  }
});

test('deleting a pad leaves none of its hits, in any phrase, and the others alone', async () => {
  const store = new Map();
  globalThis.window = {};
  globalThis.localStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  try {
    const { projectController: c } = await load('src/project/projectController.ts');
    c.createPattern();
    for (const pattern of [0, 1]) for (const [step, pad] of [[0, 17], [4, 17], [8, 20]]) c.updateStep(pattern, step, { note: 'C-4', instrumentId: pad, velocity: 100 }, 3);
    c.resetPadSound('B2');
    const hits = (pattern, pad) => c.getState().tracker.patterns[pattern].tracks[3].steps.filter((step) => step.instrumentId === pad).length;
    assert.deepEqual([hits(0, 17), hits(1, 17), hits(0, 20), hits(1, 20)], [0, 0, 1, 1]);
  } finally { delete globalThis.window; delete globalThis.localStorage; }
});
