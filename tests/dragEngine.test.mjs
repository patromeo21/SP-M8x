import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { readFile } from 'node:fs/promises';

const compile = async (path) => ts.transpileModule(
  await readFile(new URL(path, import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } },
).outputText;
const d = await import(`data:text/javascript;base64,${Buffer.from(await compile('../src/components/dragEngine.ts')).toString('base64')}`);

/** Drags from (0,0) in `count` equal moves of (dx, dy) every `ms`. */
function run(total, start, dx, dy, count, ms) {
  const drag = new d.KnobDrag(start, total, 0, 0, 0);
  let x = 0, y = 0, t = 0, notch = start;
  for (let i = 0; i < count; i++) { x += dx; y += dy; t += ms; notch = drag.move(x, y, t); }
  return { notch, axis: drag.currentAxis() };
}

test('knob drag: sideways is fine (1 per notch), up is coarse (1/64 of the range)', () => {
  assert.equal(d.coarseNotches(255), 4, '00-FF moves in 4s');
  assert.equal(d.coarseNotches(10), 1, 'never below one notch');
  const fine = run(255, 100, 1, 0, 60, 40); // 60 px slowly sideways
  assert.equal(fine.axis, 'fine');
  assert.equal(fine.notch, 110, '60 px slow = 10 notches of 1');
  const coarse = run(255, 100, 0, -1, 60, 40); // 60 px slowly up
  assert.equal(coarse.axis, 'coarse');
  assert.equal(coarse.notch, 140, '60 px slow = 10 coarse steps of 4');
  assert.equal(run(255, 100, 0, 1, 60, 40).notch, 60, 'down lowers');
  assert.equal(run(255, 100, -1, 0, 60, 40).notch, 90, 'left lowers');
});

test('knob drag: slow drags hit every value, fast drags speed up to at most 4x, ends pin', () => {
  const values = new Set();
  const drag = new d.KnobDrag(0, 255, 0, 0, 0);
  for (let i = 1; i <= 120; i++) values.add(drag.move(i, 0, i * 50));
  for (let n = 1; n <= 19; n++) assert.ok(values.has(n), `slow fine drag lands on ${n}`);
  assert.equal(d.speedGain(0.1), 1);
  assert.equal(d.speedGain(10), d.MAX_GAIN);
  const fast = run(255, 0, 0, -20, 6, 10); // a quick 120 px flick
  assert.ok(fast.notch > 4 * 20 * 2, `a flick covers far more than a slow drag (${fast.notch})`);
  assert.equal(run(255, 250, 0, -20, 20, 10).notch, 255, 'pinned at the top');
  assert.equal(run(255, 5, 0, 20, 20, 10).notch, 0, 'pinned at the bottom');
});

test('knob drag: a few pixels pick nothing; a pause lets the direction change', () => {
  const drag = new d.KnobDrag(50, 255, 0, 0, 0);
  assert.equal(drag.move(2, -2, 16), 50);
  assert.equal(drag.hasMoved(), false, 'still a tap');
  let notch = 50;
  for (let i = 1; i <= 12; i++) notch = drag.move(2, -2 - i * 2, 16 + i * 30); // coarse up
  assert.equal(drag.currentAxis(), 'coarse');
  const afterCoarse = notch;
  for (let i = 1; i <= 12; i++) notch = drag.move(2 + i * 2, -26, 16 + 12 * 30 + 400 + i * 30); // pause, then sideways
  assert.equal(drag.currentAxis(), 'fine');
  assert.ok(notch > afterCoarse && notch - afterCoarse <= 4, `fine nudge after the pause (${afterCoarse} -> ${notch})`);
});

test('double-tap: two quick still taps; a drag or a slow second tap is not one', () => {
  const tap = new d.DoubleTap();
  tap.press(10, 10, 0); assert.equal(tap.release(11, 10, 80), false);
  tap.press(10, 10, 200); assert.equal(tap.release(10, 11, 260), true, 'second tap in time');
  tap.press(10, 10, 1000); assert.equal(tap.release(10, 10, 1050), false);
  tap.press(10, 10, 1500); assert.equal(tap.release(10, 10, 1550), false, 'too slow: a new first tap');
  tap.press(10, 10, 2000); assert.equal(tap.release(40, 10, 2050), false, 'moved: a drag');
  tap.press(10, 10, 2100); assert.equal(tap.release(10, 10, 2150), false, 'a drag resets the count');
});

test('knob values: linear notches round to the step, log knobs span 255 notches', async () => {
  const src = (await compile('../src/components/Knob.tsx'))
    .replace(/^import .*$/gm, '')
    .replace(/export function Knob[\s\S]*$/, '');
  const k = await import(`data:text/javascript;base64,${Buffer.from(`const toHex = () => ''; ${src}`).toString('base64')}`);
  assert.equal(k.knobNotches(0, 2, 0.005, 'linear'), 400);
  assert.equal(k.notchToValue(60, 0, 2, 0.005, 'linear'), 0.3, 'no float drift');
  assert.equal(k.valueToNotch(0.3, 0, 2, 0.005, 'linear'), 60);
  assert.equal(k.knobNotches(80, 20000, 10, 'log'), 255);
  assert.equal(Math.round(k.notchToValue(255, 80, 20000, 10, 'log')), 20000);
  assert.equal(k.valueToNotch(80, 80, 20000, 10, 'log'), 0);
  assert.equal(k.valueToNotch(k.notchToValue(128, 80, 20000, 10, 'log'), 80, 20000, 10, 'log'), 128, 'round trip');
});

test('a number box slides sideways one at a time at any speed; a knob still speeds up', () => {
  const fast = (steady) => {
    const drag = new d.KnobDrag(0, 255, 0, 0, 0, steady);
    let value = 0;
    for (let move = 1; move <= 6; move++) value = drag.move(move * 20, 0, move * 8);
    return value;
  };
  assert.equal(fast(true), 20, '120 px at 6 px each');
  assert.ok(fast(false) > 20);
});
