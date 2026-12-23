import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { euclidPattern } = await import(`data:text/javascript;base64,${Buffer.from((await build({
  entryPoints: ['src/tracker/euclidPattern.ts'], bundle: true, write: false, format: 'esm', platform: 'node',
})).outputFiles[0].text).toString('base64')}`);
const row = (...args) => euclidPattern(...args).map((hit) => (hit ? 'x' : '.')).join('');

test('EUCLID at ROT 00 starts on step 0 for every STEPS and HITS, and ROT moves it later', () => {
  for (let steps = 1; steps <= 64; steps++) {
    for (let hits = 1; hits <= steps; hits++) {
      const pattern = euclidPattern(steps, hits, 0);
      assert.equal(pattern[0], true, `${hits} in ${steps}`);
      assert.equal(pattern.filter(Boolean).length, hits);
    }
  }
  assert.equal(row(16, 4, 0), 'x...x...x...x...');
  assert.equal(row(16, 4, 2), '..x...x...x...x.');
  assert.equal(row(8, 3, 0), 'x..x..x.');
});
