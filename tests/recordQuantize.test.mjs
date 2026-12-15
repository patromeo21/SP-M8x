// Stage 6 step 5b (owner-approved 2026-12-15): REC QUANT, default 1/16, follows the groove, written
// as step + MTT; OFF keeps raw 48ths.
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const saved = new Map();
globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, String(v)), removeItem: (k) => saved.delete(k) };
const bundle = await build({
  stdin: { contents: "export * from './src/tracker/recordQuantize.ts';", resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts' },
  bundle: true, write: false, format: 'esm', platform: 'node',
});
const m = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const q = (step, mtt, grid, length = 16) => {
  const r = m.quantizeRecordPosition(step, mtt, length, grid);
  return [r.step, r.subTickOffset];
};

test('1/16 is the default and is saved on this device', () => {
  assert.equal(m.REC_QUANT_DEFAULT, '1/16');
  assert.equal(m.savedRecQuant(), '1/16');
  m.saveRecQuant('1/32T');
  assert.equal(m.savedRecQuant(), '1/32T');
  saved.set('spm8x.recQuant', 'nonsense');
  assert.equal(m.savedRecQuant(), '1/16', 'anything unknown falls back to 1/16');
  assert.deepEqual([...m.REC_QUANT_OPTIONS], ['off', '1/4', '1/8', '1/16', '1/32', '1/64', '1/128', '1/8T', '1/16T', '1/32T']);
});

test('OFF keeps the raw 48ths', () => {
  assert.deepEqual(q(4, 7, 'off'), [4, 7]);
  assert.deepEqual(q(4, -3, 'off'), [4, -3]);
});

test('1/16 snaps to the nearest step (MTT 00); a late hit on the last step wraps to the downbeat', () => {
  assert.deepEqual(q(4, 7, '1/16'), [4, 0]);
  assert.deepEqual(q(4, -20, '1/16'), [4, 0]);
  assert.deepEqual(q(4, 30, '1/16'), [5, 0]);
  assert.deepEqual(q(15, 30, '1/16'), [0, 0]);
});

test('finer grids land on whole MTT values', () => {
  assert.deepEqual(q(4, 20, '1/32'), [4, 24]);
  assert.deepEqual(q(4, 10, '1/64'), [4, 12]);
  assert.deepEqual(q(4, 5, '1/128'), [4, 6]);
  assert.deepEqual(q(4, -5, '1/128'), [3, 42]);
});

test('coarse and triplet grids count from the top of the phrase', () => {
  assert.deepEqual(q(5, 0, '1/4'), [4, 0]);
  assert.deepEqual(q(6, 1, '1/4'), [8, 0]);
  assert.deepEqual(q(3, 0, '1/8'), [4, 0], 'halfway rounds up');
  assert.deepEqual(q(1, -10, '1/16T'), [0, 32], '1/16T points: 0, 2/3, 4/3 ... steps');
  assert.deepEqual(q(1, 20, '1/16T'), [1, 16]);
  assert.deepEqual(q(1, 0, '1/8T'), [1, 16]);
  assert.deepEqual(q(0, 20, '1/32T'), [0, 16]);
});
