import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const load = async (entry) => import(`data:text/javascript;base64,${Buffer.from((await build({
  entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node',
})).outputFiles[0].text).toString('base64')}`);
const { addSliceMarker, removeSliceMarker, nearestSliceMarker, MAX_SLICES, EVEN_SLICE_COUNTS } = await load('src/sampler/sliceEdit.ts');
const { gridSliceMarkers } = await load('src/sampler/gridSlices.ts');

test('cuts by hand: add, refuse, remove (Stage 4.5a)', () => {
  assert.deepEqual(addSliceMarker([], 500, 100, 1000), [100, 500, 1000], 'the first cut makes two slices');
  assert.deepEqual(addSliceMarker([100, 500, 1000], 300, 100, 1000), [100, 300, 500, 1000], 'cuts stay in order');
  assert.equal(addSliceMarker([100, 500, 1000], 500, 100, 1000), null, 'not on an existing cut');
  assert.equal(addSliceMarker([100, 500, 1000], 100, 100, 1000), null, 'not on the edge');
  assert.equal(addSliceMarker([100, 500, 1000], 1200, 100, 1000), null, 'not outside the range');
  const full = Array.from({ length: MAX_SLICES + 1 }, (_, index) => index * 10);
  assert.equal(addSliceMarker(full, 5, 0, MAX_SLICES * 10), null, 'no more than 128 slices');
  assert.deepEqual(removeSliceMarker([100, 300, 500, 1000], 2), [100, 300, 1000]);
  assert.deepEqual(removeSliceMarker([100, 500, 1000], 1), [], 'removing the last cut means no slices');
  assert.equal(removeSliceMarker([100, 500, 1000], 0), null, 'the start edge is not a cut');
  assert.equal(nearestSliceMarker([100, 300, 500, 1000], 420), 2);
  assert.equal(nearestSliceMarker([100, 1000], 420), null);
});

test('EVEN goes up to 128 slices (Stage 4.5a)', () => {
  assert.equal(EVEN_SLICE_COUNTS.at(-1), 128);
  assert.equal(gridSliceMarkers(0, 100, 12800, 128).length, 129);
  assert.throws(() => gridSliceMarkers(0, 100, 12800, 129), /2 to 128/);
});
