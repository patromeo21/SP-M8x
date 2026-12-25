import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const load = async (entry) => import(`data:text/javascript;base64,${Buffer.from((await build({
  entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node',
})).outputFiles[0].text).toString('base64')}`);
const { toHex, toSignedHex, hexDigits, parseHex, clampValue, hexFrom1, sliceTag, rangePosition, positionValue } = await load('src/components/hex.ts');

test('hex display: plain and signed (2026-12-08)', () => {
  assert.equal(toHex(127), '7F');
  assert.equal(toHex(5), '05');
  assert.equal(toHex(255), 'FF');
  assert.equal(toHex(300, 3), '12C');
  assert.equal(toHex(9, 1), '9');
  assert.equal(toSignedHex(-12), '−0C', 'down an octave');
  assert.equal(toSignedHex(12), '+0C');
  assert.equal(toSignedHex(0), '00', 'zero has no sign');
  assert.equal(hexDigits(15), 1);
  assert.equal(hexDigits(255), 2);
  assert.equal(hexDigits(512), 3);
});

test('typed hex: accepted forms, typos change nothing', () => {
  assert.equal(parseHex('7f'), 127);
  assert.equal(parseHex(' +0C '), 12);
  assert.equal(parseHex('-0c'), -12);
  assert.equal(parseHex('−0C'), -12);
  assert.equal(parseHex('zz'), null);
  assert.equal(parseHex(''), null);
  assert.equal(parseHex('1.5'), null);
});

test('drag nudge: up / down big, sideways one at a time, in range', async () => {
  // The value boxes turn with the knobs' drag (owner 2026-12-25), in place of the up / down only one.
  const { KnobDrag, PX_PER_NOTCH } = await load('src/components/dragEngine.ts');
  const drag = (start, min, max, dx, dy) => {
    const knob = new KnobDrag(start - min, max - min, 0, 0, 0);
    let value = start;
    // Slowly, so only the travel counts.
    for (let k = 1; k <= 60; k++) value = min + knob.move((dx * k) / 60, (dy * k) / 60, k * 60);
    return value;
  };
  const px = PX_PER_NOTCH;
  assert.equal(drag(64, 0, 15, 0, -px * 3), 15, 'small range clamps at its max');
  assert.equal(drag(4, 0, 15, 0, -px * 3), 7, 'one step per few pixels');
  assert.equal(drag(4, 0, 15, 0, px * 10), 0);
  assert.equal(drag(100, 0, 255, 0, -px * 5), 120, 'wide ranges move four at a time');
  assert.equal(drag(100, 0, 255, px * 5, 0), 105, 'sideways is one at a time on any range');
  assert.equal(drag(100, 0, 255, -px * 5, 0), 95);
  assert.equal(drag(0, -128, 127, 0, -px * 3), 12, 'MTT: half a tick at a time');
  assert.equal(drag(0, -128, 127, px * 3, 0), 3);
  assert.equal(drag(0, -127, 127, 0, -2), 0, 'under one step of travel changes nothing');
  assert.equal(clampValue(200, -127, 127), 127);
});

test('counting from 00: steps, rows and slices (2026-12-08)', () => {
  assert.equal(hexFrom1(1), '00', 'the first step, row or slice is 00');
  assert.equal(hexFrom1(16), '0F');
  assert.equal(hexFrom1(17), '10');
  assert.equal(hexFrom1(512), '1FF', 'long tables need three digits');
  assert.equal(sliceTag(1), 'S00');
  assert.equal(sliceTag(128), 'S7F');
});

test('real-unit sliders: hex position 00-7F, centred controls -40..+40', () => {
  assert.equal(rangePosition(0, 0, 1), 0);
  assert.equal(rangePosition(1, 0, 1), 127, 'full = 7F');
  assert.equal(rangePosition(0.5, 0, 1), 64);
  assert.equal(positionValue(64, 0, 1, 0.01), 0.5, 'snaps to the slider step');
  assert.equal(rangePosition(-1, -1, 1), -64, 'pan hard left');
  assert.equal(rangePosition(0, -1, 1), 0, 'pan centre = 00');
  assert.equal(positionValue(32, -1, 1, 0.02), 0.5);
  assert.equal(positionValue(127, 80, 20000, 10), 20000, 'top of the LPF');
  assert.equal(positionValue(0, 0.005, 3, 0.005), 0.005, 'never below the slider minimum');
  for (const [min, max, step] of [[0, 1, 0.01], [80, 20000, 10], [0.005, 3, 0.005], [0, 2, 0.005]]) {
    for (let p = 0; p <= 127; p++) {
      assert.equal(rangePosition(positionValue(p, min, max, step), min, max), p, `${min}-${max}: position ${p} round-trips`);
    }
  }
  for (let p = -64; p <= 64; p++) assert.equal(rangePosition(positionValue(p, -1, 1, 0.02), -1, 1), p, `pan ${p}`);
});
