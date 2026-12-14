// Stage 6 step 3c (owner 2026-12-13/14): the phrase SUB column becomes MTT, 48ths of a step in M8
// wrapped hex (01-2F late, FF-D0 early), early and late in their own colours. Saved SUB eighths
// convert once ('m8-v4', x 6). Live hits record raw 48ths (owner choice A).
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const saved = new Map();
globalThis.window ??= {};
globalThis.localStorage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: (key) => saved.delete(key) };
const bundle = await build({
  stdin: {
    contents: [
      "export { projectController } from './src/project/projectController.ts';",
      "export { migrateToMtt } from './src/project/m8CommandMigration.ts';",
      "export { clampMtt, mttFromOldSub, mttHex, parseMtt, MTT_EARLIEST, MTT_LATEST, MTT_PER_STEP } from './src/tracker/timingGrid.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
});
const m = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const { projectController } = m;

test('MTT is 48ths of a step, D0 (a step early) to 2F (47/48 late)', () => {
  assert.deepEqual([m.MTT_PER_STEP, m.MTT_EARLIEST, m.MTT_LATEST], [48, -48, 47]);
  assert.deepEqual([-99, -48, 0, 47, 48, 2.4, Number.NaN, '5'].map(m.clampMtt), [-48, -48, 0, 47, 47, 2, 0, 0]);
});

test('MTT shows and types as M8 wrapped hex', () => {
  assert.deepEqual([0, 1, 0x2f, -1, -48, -12].map(m.mttHex), ['00', '01', '2F', 'FF', 'D0', 'F4']);
  assert.deepEqual(['00', '2f', 'FF', 'd0', 'F4', '-01', '−0C'].map(m.parseMtt), [0, 47, -1, -48, -12, -1, -12]);
  assert.deepEqual(['30', 'CF', '-31', 'zz', '100'].map(m.parseMtt), [null, null, null, null, null], 'out of range or not hex: no change');
});

test('old SUB eighths become MTT x 6 (exact); +8 (a whole step late) becomes 2F', () => {
  assert.deepEqual([0, 1, -1, 4, -4, -8, 8].map(m.mttFromOldSub), [0, 6, -6, 24, -24, -48, 47]);
  const state = { tracker: { patterns: [{ tracks: [{ steps: [
    { subTickOffset: 2, events: [{ subTickOffset: 2 }, { subTickOffset: -3 }] },
    { subTickOffset: 0 }, null, {},
  ] }] }] } };
  assert.equal(m.migrateToMtt(state), true);
  const [first] = state.tracker.patterns[0].tracks[0].steps;
  assert.deepEqual([first.subTickOffset, first.events[0].subTickOffset, first.events[1].subTickOffset], [12, 12, -18]);
  assert.equal(m.migrateToMtt({ tracker: { patterns: [] } }), false, 'nothing to convert');
});

test('a saved project converts SUB to MTT once on load; new projects start on m8-v4', () => {
  assert.equal(projectController.getState().settings.commandSet, 'm8-v5', 'm8-v5 since the ECH XY pass (3d)');
  const old = structuredClone(projectController.getState());
  old.settings.commandSet = 'm8-v3';
  const index = old.settings.activePatternIndex;
  old.tracker.patterns[index].tracks[0].steps[3] = { note: 'C-4', instrumentId: 0, subTickOffset: -2 };
  projectController.importProjectJson(old);
  const now = projectController.getState();
  assert.equal(now.settings.commandSet, 'm8-v5', 'MTT, then ECH XY (3d)');
  assert.equal(now.tracker.patterns[index].tracks[0].steps[3].subTickOffset, -12, 'SUB -2 (a quarter step early) -> MTT F4');
  projectController.importProjectJson(structuredClone(now));
  assert.equal(projectController.getState().tracker.patterns[index].tracks[0].steps[3].subTickOffset, -12, 'converted once');
});

test('typed MTT saves full 48ths on a step and clamps past 2F', () => {
  const index = projectController.getState().settings.activePatternIndex;
  projectController.updateStep(index, 5, { note: 'C-4', instrumentId: 0 }, 1);
  projectController.updateStep(index, 5, { subTickOffset: 0x13 }, 1);
  assert.equal(projectController.getState().tracker.patterns[index].tracks[1].steps[5].subTickOffset, 19);
  projectController.updateStep(index, 5, { subTickOffset: -47 }, 1);
  assert.equal(projectController.getState().tracker.patterns[index].tracks[1].steps[5].subTickOffset, -47);
});
