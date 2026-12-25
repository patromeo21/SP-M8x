import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const load = async (entry) => import(`data:text/javascript;base64,${Buffer.from((await build({
  entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node',
})).outputFiles[0].text).toString('base64')}`);
const mst = await load('src/lcd/mstMath.ts');
const { TrackMeters } = await load('src/audio/trackMeters.ts');
const near = (actual, wanted, slack, message) => assert.ok(Math.abs(actual - wanted) <= slack, `${message ?? ''} ${actual} is not ${wanted}`);
const wave = (level) => { const data = Float32Array.from({ length: 4096 }, (_, i) => level * Math.sin(i * 0.3)); return [data, data]; };

test('NIGHT RANGE puts each note at its place, low to high, and stays put in silence', () => {
  for (const hz of [60, 400, 5000]) {
    const quiet = () => new Float32Array(2048).fill(-160);
    const left = quiet();
    left[Math.round(hz / (48000 / 4096))] = -10;
    const power = new Float32Array(mst.NOTE_BINS + 1);
    const out = new Float32Array(mst.NOTE_BINS + 1).fill(-1);
    assert.equal(mst.readNotes(left, quiet(), 48000, power, out), true);
    near(out.indexOf(Math.max(...out)) / mst.NOTE_BINS, mst.noteAt(hz), 0.04, `${hz} Hz`);
    const before = [...out];
    for (let i = 0; i < 80; i++) mst.readNotes(quiet(), quiet(), 48000, power, out);
    assert.equal(mst.readNotes(quiet(), quiet(), 48000, power, out), false);
    assert.equal(before.indexOf(Math.max(...before)), out.indexOf(Math.max(...out)));
  }
});

test('MST numbers: nothing held back at rest, and GLUE + LIMIT add up to what is held back', () => {
  const levels = new mst.MstLevels();
  const vol = 0.8;
  const unity = 20 * Math.log10(vol);
  levels.hear(0, 0.016, 800, wave(0.1 * vol), wave(0.1), unity, 0);
  near(levels.now, 20 * Math.log10(0.1 * vol), 0.05);
  near(levels.held, 0, 0.01, 'MASTER down is not gain reduction');
  assert.equal(levels.wanted, levels.out);
  levels.clear();
  levels.hear(16, 0.016, 800, wave(0.8), wave(2), unity, -4);
  near(levels.held, 6.02, 0.05);
  near(levels.glue + levels.limit, -levels.held, 0.001);
  near(levels.wanted, 4.08, 0.05, 'where the mix wanted to be');
});

test('MST numbers fall to silence', () => {
  const levels = new mst.MstLevels();
  levels.hear(0, 0.016, 800, wave(0.5), wave(0.5), 0, 0);
  for (let t = 0; t < 9000; t += 16) levels.hear(t, 0.016, 800, wave(1e-5), wave(1e-5), 0, 0);
  assert.deepEqual([levels.now, levels.peak, levels.average].map(mst.wholeDb), ['---', '---', '---']);
  assert.deepEqual([-0.2, -12.6, 0].map(mst.wholeDb), ['0', '-13', '0']);
});

test('GRAVITY reads each track: level, place and width', () => {
  const [left] = wave(0.5);
  const right = left.map((value) => value * 0);
  const hard = mst.readPlayer(left, right, 2048, false);
  near(hard.db, -6.02, 0.05);
  near(hard.pan, -1, 0.01);
  const middle = mst.readPlayer(left, left, 2048, true);
  near(middle.pan, 0, 0.01);
  near(middle.width, 0, 0.01);
  const wide = mst.readPlayer(left, Float32Array.from(left, (_, i) => 0.5 * Math.sin(i * 0.71)), 2048, true);
  assert.ok(wide.width > 0.8);
});

test('the eight-track taps rest while GRAVITY is off the screen', () => {
  const node = () => ({
    to: new Set(),
    connect(target) { this.to.add(target); return target; },
    disconnect(target) { assert.ok(this.to.delete(target), 'was not connected'); },
  });
  const gains = [];
  const context = { createAnalyser: node, createChannelSplitter: node, createGain: () => { const gain = node(); gains.push(gain); return gain; } };
  const meters = new TrackMeters(context);
  meters.follow(0);
  assert.equal(meters.listenToAll().length, 8);
  meters.listenToAll();
  assert.deepEqual(gains.map((gain) => gain.to.size), [2, 1, 1, 1, 1, 1, 1, 1]);
  meters.restAll();
  meters.restAll();
  assert.deepEqual(gains.map((gain) => gain.to.size), [1, 0, 0, 0, 0, 0, 0, 0], 'the followed track keeps its own meter');
});
