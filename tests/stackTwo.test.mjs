// Stage 6 step 5d (owner 2026-12-14/15): 2 hits per step; old saves with 3 drop the third on load;
// a new third pad spills to the bank partner track on the same step, or is not recorded (STEP FULL).
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const saved = new Map();
globalThis.window ??= {};
globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, String(v)), removeItem: (k) => saved.delete(k) };
const bundle = await build({
  stdin: { contents: "export { projectController } from './src/project/projectController.ts';", resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts' },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
});
const { projectController: pc } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const index = pc.getState().settings.activePatternIndex;
const hit = (padId, note = 'C-4') => ({
  id: `e${padId}-${note}-${Math.random()}`, note, instrumentId: padId, padId, velocity: 100, subTickOffset: 0,
  playMode: 'one-shot', sliceStartFrame: 0, sliceEndFrame: 100, isReversed: false,
});
const record = (step, track, padId) => pc.recordLiveHit(index, step, track, { note: 'C-4', instrumentId: padId, velocity: 100 }, hit(padId));

test('room on a step: empty, one hit, or the same pad (it replaces itself)', () => {
  assert.equal(pc.hasStackRoom(index, 3, 2, 17), true, 'empty');
  record(3, 2, 21);
  assert.equal(pc.hasStackRoom(index, 3, 2, 17), true, 'one hit');
  record(3, 2, 17);
  assert.equal(pc.hasStackRoom(index, 3, 2, 18), false, 'two hits: full for a new pad');
  assert.equal(pc.hasStackRoom(index, 3, 2, 17), true, 'the same pad replaces its own hit');
});

test('the spill track is the bank partner (T1-T2, T3-T4, T5-T6, T7-T8)', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((t) => pc.spillTrackFor(t)), [1, 0, 3, 2, 5, 4, 7, 6]);
});

test('older saves with 3 hits on a step drop the third on load', () => {
  const old = structuredClone(pc.getState());
  old.tracker.patterns[index].tracks[0].steps[6] = { note: 'C-4', instrumentId: 0, events: [hit(0), hit(1), hit(2)] };
  pc.importProjectJson(old);
  assert.deepEqual(pc.getState().tracker.patterns[index].tracks[0].steps[6].events.map((e) => e.padId), [0, 1]);
});

test('same pad: replaces near its own MTT, stacks further apart (grid point, or ±06 raw)', () => {
  const at = (padId, mtt) => ({ ...hit(padId), subTickOffset: mtt });
  const rec = (step, padId, mtt, within) => pc.recordLiveHit(index, step, 4, { note: 'C-4', instrumentId: padId, velocity: 100 }, at(padId, mtt), undefined, within);
  const mtts = (step) => pc.getState().tracker.patterns[index].tracks[4].steps[step].events?.map((e) => e.subTickOffset) ?? [];
  // Raw (±06): 00 then 04 replaces; then 14 stacks (a ghost double on the hats).
  rec(9, 22, 0, 6);
  rec(9, 22, 4, 6);
  assert.deepEqual(mtts(9), [4], 'the retake replaced it (one hit)');
  rec(9, 22, 0x14, 6);
  assert.deepEqual(mtts(9), [4, 0x14], 'far enough apart: stacked');
  assert.equal(pc.hasStackRoom(index, 9, 4, 22, 0x16, 6), true, 'a retake near 14 replaces it: room');
  assert.equal(pc.hasStackRoom(index, 9, 4, 22, 0x24, 6), false, 'a third position on a full step: no room (spill)');
  // On a grid (window 0): the same grid point replaces, another point stacks.
  rec(10, 22, 0, 0);
  rec(10, 22, 0x18, 0);
  assert.deepEqual(mtts(10), [0, 0x18], '1/32: 00 and 18 stack');
  rec(10, 22, 0x18, 0);
  assert.deepEqual(mtts(10), [0, 0x18], 'the same point replaces');
});
