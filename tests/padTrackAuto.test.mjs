import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const load = async (entry) => import(`data:text/javascript;base64,${Buffer.from((await build({
  entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node',
})).outputFiles[0].text).toString('base64')}`);

test('a pad has a track of its own only once one is chosen; AUTO goes back to the bank default', async () => {
  const store = new Map();
  globalThis.window = {};
  globalThis.localStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  try {
    const { projectController: c } = await load('src/project/projectController.ts');
    assert.equal(c.assignedPadTrack('B5'), null);
    assert.equal(c.recordTrackForPad('B5'), 2, 'AUTO still plays and records on the bank default');
    c.setPadTargetTrack('B5', 2);
    assert.equal(c.assignedPadTrack('B5'), 2, 'choosing the default track counts as chosen');
    c.setPadTargetTrack('B5', 1);
    assert.equal(c.assignedPadTrack('B5'), 1);
    c.setPadTrackAuto('B5');
    assert.equal(c.assignedPadTrack('B5'), null);
    assert.equal(c.recordTrackForPad('B5'), 2);
  } finally {
    delete globalThis.window;
    delete globalThis.localStorage;
  }
});
