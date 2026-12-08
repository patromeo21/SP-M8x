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

const { padSliceNumber, noteSliceNumber, sliceIfPresent, SLICE_PAGES } = await load('src/sampler/sliceMapping.ts');

test('SLI pads cover slices 1-64 across banks, PAGE 2 is 65-128; past the end is silent (Stage 4.5b)', () => {
  assert.deepEqual(['A1', 'A16', 'B1', 'D16'].map((id) => padSliceNumber(id)), [1, 16, 17, 64]);
  assert.deepEqual(['A1', 'D16'].map((id) => padSliceNumber(id, 1)), [65, 128]);
  assert.equal(SLICE_PAGES, 2);
  assert.equal(padSliceNumber('E1'), null);
  assert.equal(padSliceNumber('A17'), null);
  assert.equal(sliceIfPresent(17, 16), null, 'B1 on a 16-slice pad plays nothing');
  assert.equal(sliceIfPresent(16, 16), 16);
});

test('SLICE NOTES: C-1 is slice 1 and up by semitones (Stage 4.5b)', () => {
  assert.equal(noteSliceNumber(-36), 1, 'C-1');
  assert.equal(noteSliceNumber(-35), 2, 'C#1');
  assert.equal(noteSliceNumber(0), 37, 'C-4');
  assert.equal(sliceIfPresent(noteSliceNumber(-37), 16), null, 'below C-1 plays nothing');
});

const { samplerCommands, applySampleCommands } = await load('src/tracker/samplerCommands.ts');
const { SLICE_NOTES_ROOT_OFFSET } = await load('src/sampler/sliceMapping.ts');

test('sampler commands: SLI, STA, LEN, LOP, PLY read and trim the hit (Stage 4.5c)', () => {
  assert.deepEqual(samplerCommands([['STA', 128], ['PLY', 3], ['SLI', 300]]), { sta: 128, ply: 'rev-loop', sli: 128 });
  assert.deepEqual(samplerCommands([['LEN', undefined], ['VOL', 4]]), { len: 255 }, 'value-less LEN plays all');
  assert.deepEqual(applySampleCommands(1000, 2000, {}), { start: 1000, end: 2000 }, 'no commands, no change');
  assert.deepEqual(applySampleCommands(1000, 2000, { sta: 128 }), { start: 1500, end: 2000 }, 'STA 80 starts halfway');
  assert.deepEqual(applySampleCommands(1000, 2000, { sta: 128, len: 51 }), { start: 1500, end: 1600 }, 'LEN 33 plays a fifth of the rest');
  assert.deepEqual(applySampleCommands(1000, 2000, { lop: 128 }), { start: 1000, end: 2000, loopStart: 1500 });
  const end = applySampleCommands(1000, 2000, { sta: 255, len: 1 });
  assert.ok(end.end - end.start >= 1 && end.end <= 2000, 'always at least one frame, inside the hit');
  assert.equal(SLICE_NOTES_ROOT_OFFSET, -36, 'NOTES on puts the CHR root on C-1');
});

const { plannedSlice, sliceAtFrame, CHR_AND_NOTES_PARKED } = await load('src/sampler/sliceMapping.ts');

test('slice readout follows playback: SLI, then saved slice, then NOTES; past the end is "--" (Stage 4.5e)', () => {
  assert.equal(plannedSlice({ commandSlice: 3, storedSlice: 1, sliceNotes: true, noteOffset: -36, sliceCount: 8 }), 3, 'SLI wins');
  assert.equal(plannedSlice({ commandSlice: 9, sliceNotes: false, sliceCount: 8 }), null, 'SLI past the end: silent');
  assert.equal(plannedSlice({ storedSlice: 5, sliceNotes: true, noteOffset: -36, sliceCount: 8 }), 5, 'saved slice next');
  if (CHR_AND_NOTES_PARKED) {
    assert.equal(plannedSlice({ sliceNotes: true, noteOffset: -34, sliceCount: 8 }), undefined, 'NOTES parked (2026-12-07): notes play the whole sample');
  } else {
    assert.equal(plannedSlice({ sliceNotes: true, noteOffset: -34, sliceCount: 8 }), 3, 'NOTES: D-1 is slice 3');
    assert.equal(plannedSlice({ sliceNotes: true, noteOffset: 0, sliceCount: 8 }), null, 'NOTES: C-4 is slice 37, past 8');
  }
  assert.equal(plannedSlice({ sliceNotes: false, noteOffset: -36, sliceCount: 8 }), undefined, 'no slice involved');
  assert.equal(sliceAtFrame([0, 10, 20, 30], 15), 2);
  assert.equal(sliceAtFrame([0, 10, 20, 30], 30), null);
});

const { narrowestSlicePx, sliceLabelStride, CUT_GRAB_MIN_PX } = await load('src/sampler/sliceEdit.ts');
const { closeZoomDrawMode } = await load('src/sampler/waveformCanvasRendering.ts');

test('dense cuts lock and slice numbers thin out by on-screen spacing (2026-12-07)', () => {
  const even = (count, length) => Array.from({ length: count + 1 }, (_, index) => Math.round(index * length / count));
  const wide = narrowestSlicePx(even(16, 16000), 0, 16000, 800);
  assert.equal(wide, 50, '16 slices on 800 px: 50 px each');
  assert.ok(wide >= CUT_GRAB_MIN_PX, 'cuts can be grabbed');
  assert.equal(sliceLabelStride(wide), 1, 'every slice numbered');
  const dense = narrowestSlicePx(even(128, 128000), 0, 128000, 800);
  assert.ok(dense < CUT_GRAB_MIN_PX, '128 slices on 800 px: cuts locked so pinch and scroll work');
  assert.equal(sliceLabelStride(dense), 4, 'numbers every 4th slice at 6.25 px');
  const zoomed = narrowestSlicePx(even(128, 128000), 0, 16000, 800);
  assert.ok(zoomed >= CUT_GRAB_MIN_PX, 'zoomed 8x: cuts can be grabbed again');
  assert.equal(narrowestSlicePx([], 0, 100, 800), Infinity, 'no slices: nothing to lock');
});

test('close-zoom drawing: columns, then a smooth line, dots only when spaced out (2026-12-07)', () => {
  assert.equal(closeZoomDrawMode(5000, 800), 'columns', 'many samples per pixel: waveform columns');
  assert.equal(closeZoomDrawMode(1500, 800), 'line', 'about 2 samples per pixel: smooth line, no blocky dot band');
  assert.equal(closeZoomDrawMode(400, 800), 'line', 'samples 2 px apart: still a line, dots would merge');
  assert.equal(closeZoomDrawMode(100, 800), 'line-dots', 'samples 8 px apart: dots help place a marker');
});

const { waveformLevelIndex, DIRECT_DRAW_MAX_SAMPLES_PER_PX } = await load('src/sampler/waveformCanvasRendering.ts');

test('every zoom level draws from the audio or a summary no coarser than the view needs (2026-12-08)', () => {
  const total = 212000; // about 4.8 s at 44.1 kHz, like the owner's test sample
  const width = 800;
  const strides = [16, 64, 512, 4096];
  for (let zoom = 1; zoom <= 400; zoom *= 1.05) {
    const visible = total / zoom;
    const perPixel = visible / width;
    const index = waveformLevelIndex(total, visible, width);
    if (perPixel <= DIRECT_DRAW_MAX_SAMPLES_PER_PX) {
      assert.equal(index, null, `zoom ${zoom.toFixed(1)}x: drawn straight from the audio`);
    } else {
      assert.ok(index !== null && strides[index] <= perPixel, `zoom ${zoom.toFixed(1)}x: summary of ${strides[index]} samples per block fits ${perPixel.toFixed(1)} per pixel`);
    }
  }
});
