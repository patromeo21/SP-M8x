import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const load = async (entry) => import(`data:text/javascript;base64,${Buffer.from((await build({
  entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node',
})).outputFiles[0].text).toString('base64')}`);
const lcd = await load('src/lcd/lcdMath.ts');
const { padReadout, noticeStays } = await load('src/lcd/lcdReadout.ts');
const { TrackMeters } = await load('src/audio/trackMeters.ts');
const near = (actual, wanted, slack, message) => assert.ok(Math.abs(actual - wanted) <= slack, `${message ?? ''} ${actual} is not ${wanted}`);

test('LCD height: -48 dB is the floor, 0 dB three quarters, +12 dB the top (2026-12-23)', () => {
  assert.equal(lcd.dbHeight(-Infinity), 0);
  assert.equal(lcd.dbHeight(-48), 0);
  assert.equal(lcd.dbHeight(0), lcd.ZERO_HEIGHT);
  near(lcd.dbHeight(-24), lcd.ZERO_HEIGHT / 2, 1e-9);
  assert.ok(lcd.dbHeight(0.5) > lcd.ZERO_HEIGHT, 'past 0 dB goes into the white zone');
  assert.equal(lcd.dbHeight(30), 1);
});

test('LCD dB text', () => {
  assert.deepEqual([-Infinity, -6.02, 0.01, 3].map(lcd.formatDb), ['-INF', '-6.0', '0.0', '+3.0']);
});

test('a mono sample keeps its level wherever it is panned; stereo reads its louder side', () => {
  for (const pan of [-1, -0.4, 0, 0.7, 1]) {
    const angle = ((pan + 1) * Math.PI) / 4;
    const wave = Float32Array.from({ length: 512 }, (_, i) => 0.5 * Math.sin(i * 0.3));
    near(lcd.peakLevel(wave.map((v) => v * Math.cos(angle)), wave.map((v) => v * Math.sin(angle)), 512, false), 0.5, 0.002, `pan ${pan}`);
  }
  assert.equal(lcd.peakLevel(new Float32Array([0.9, 0.2]), new Float32Array([0, 0.5]), 1, true), 0.5, 'only the newest samples count');
});

test('the stage puts a sound where it is panned, and stays put in silence', () => {
  for (const pan of [-1, -0.5, 0, 0.25, 1]) {
    const angle = ((pan + 1) * Math.PI) / 4;
    const quiet = () => new Float32Array(512).fill(-160);
    const left = quiet();
    const right = quiet();
    left[20] = 20 * Math.log10(Math.max(1e-8, Math.cos(angle)));
    right[20] = 20 * Math.log10(Math.max(1e-8, Math.sin(angle)));
    const power = new Float32Array(lcd.STAGE_BINS + 1);
    const out = new Float32Array(lcd.STAGE_BINS + 1);
    assert.equal(lcd.readStage(left, right, power, out), true);
    near(out.indexOf(Math.max(...out)), lcd.stageBin(pan), 0.51, `pan ${pan}`);
    const before = [...out];
    assert.equal(lcd.readStage(quiet(), quiet(), power, out), false);
    assert.deepEqual([...out], before);
  }
});

test('sample relief: a low tone stands at the low notes, where the sample is loud', () => {
  const rate = 44100;
  const tone = Float32Array.from({ length: rate }, (_, i) => (i < rate / 2 ? 0.8 * Math.sin((2 * Math.PI * 100 * i) / rate) : 0));
  const { peaks, bands } = lcd.sampleRelief([tone], rate, 100);
  near(Math.max(...peaks.slice(0, 50)), 0.8, 0.01);
  assert.equal(Math.max(...peaks.slice(52)), 0);
  const row = [...bands.slice(10 * lcd.RELIEF_BANDS, 11 * lcd.RELIEF_BANDS)];
  assert.ok(row.indexOf(Math.max(...row)) < lcd.RELIEF_BANDS / 3);
});

const pad = (over = {}) => ({
  id: 'A3', name: 'soul keys long name', buffer: { length: 40000 }, sampleKey: 'k', loading: false, startPct: 25, endPct: 75, pitch: 0,
  triggerMode: 'one-shot', plyMode: 'fwd', sliceMarkers: [], ...over,
});

test('LCD pad readout: start, end and mode without slices', () => {
  const read = padReadout(pad(), null, 0);
  assert.deepEqual([read.name, read.detail, read.start, read.end, read.slice, read.mode], ['SOUL KEYS LON', 'FORWARD', '2710', '7530', '--', '1SH']);
  assert.deepEqual(read.region, [0.25, 0.75]);
  assert.equal(padReadout(pad({ buffer: null, name: 'EMPTY' }), null, 0).name, 'EMPTY');
});

test('LCD pad readout: the playing slice, counted from S00, stays up between hits', () => {
  const sliced = pad({ sliceMarkers: [0, 10000, 20000, 30000, 40000], triggerMode: 'gate' });
  const playing = padReadout(sliced, 25000, 0);
  assert.deepEqual([playing.detail, playing.slice, playing.start, playing.end, playing.mode], ['SLICE S02', '02/03', '4E20', '7530', 'GATE']);
  assert.equal(padReadout(sliced, null, playing.sliceIndex).detail, 'SLICE S02');
  assert.equal(padReadout(sliced, null, 90).detail, 'SLICE S03', 'fewer slices than before: the last one');
});

test('LCD messages: warnings and CALIBRATE steps stay, plain messages leave', () => {
  assert.equal(noticeStays('⚠️ STEP FULL: T1'), true);
  assert.equal(noticeStays('CALIBRATE: listen for 4 clicks'), true);
  assert.equal(noticeStays('ERASED B5 AT STEP 5'), false);
});

test('track meters follow one track, and a reused voice slot moves with its new track', () => {
  const node = (name) => ({
    name, to: new Set(),
    connect(target) { this.to.add(target); return target; },
    disconnect(target) { assert.ok(this.to.delete(target), `${name} was not connected`); },
  });
  const context = { createAnalyser: () => node('analyser'), createChannelSplitter: () => node('splitter'), createGain: () => node('gain') };
  const meters = new TrackMeters(context);
  const slot = { duckGain: node('duck') };
  meters.route(slot, 2);
  meters.route(slot, 2);
  const [first] = slot.duckGain.to;
  meters.follow(2);
  assert.equal(first.to.size, 1, 'the followed track reaches the meter');
  meters.route(slot, 5);
  const [second] = slot.duckGain.to;
  assert.equal(slot.duckGain.to.size, 1);
  assert.notEqual(second, first);
  assert.equal(second.to.size, 0, 'T6 is not followed yet');
  meters.follow(5);
  assert.equal(first.to.size, 0);
  assert.equal(second.to.size, 1);
});

test('a sample picture made in slices is the same picture, and no slice does the whole job', () => {
  const data = Float32Array.from({ length: 90000 }, (_, i) => Math.sin(i / 9) * (1 - i / 90000));
  const whole = lcd.sampleRelief([data], 48000, 100);
  const work = lcd.sampleReliefSteps([data], 48000, 100);
  let slices = 0;
  let step = work.next();
  while (!step.done) { slices++; step = work.next(); }
  assert.deepEqual(step.value, whole);
  assert.ok(slices > 40, `${slices} slices`);
});
