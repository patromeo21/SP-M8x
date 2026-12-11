// S5 (2026-12-11): slices that play follow start/end, the red "--" explains itself, and clearing
// a step clears its whole row.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { build } from 'esbuild';
import { inlineProjectModules } from './helpers/inlineProjectModules.mjs';

const bundle = async (entry) => import(`data:text/javascript;base64,${Buffer.from((await build({
  entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node',
})).outputFiles[0].text).toString('base64')}`);
const { refitSliceMarkers, gridSliceMarkers } = await bundle('src/sampler/gridSlices.ts');
const { silentSliceReason, plannedSlice } = await bundle('src/sampler/sliceMapping.ts');

test('moving start/end re-cuts even slices and trims hand-placed ones', () => {
  const even = gridSliceMarkers(0, 100, 8000, 8); // 8 even slices over 0-8000
  assert.deepEqual(refitSliceMarkers(even, 0, 4000), [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000], 'still 8, evenly over the new range');
  assert.deepEqual(refitSliceMarkers(even, 0, 8000), even, 'same range: unchanged');
  const uneven = [0, 900, 2500, 2600, 7000, 8000];
  assert.deepEqual(refitSliceMarkers(uneven, 1000, 7500), [1000, 2500, 2600, 7000, 7500], 'hand markers keep their place; outside ones go');
  assert.deepEqual(refitSliceMarkers(uneven, 3000, 6000), [3000, 6000], 'nothing inside: one slice');
  assert.deepEqual(refitSliceMarkers([], 0, 10), [], 'no slices: nothing to fit');
  assert.deepEqual(refitSliceMarkers(even, 0, 5), [0, 5], 'too short for 8 even slices: trims instead');
});

test('the red "--" says why the step is silent', () => {
  const sli = { commandSlice: 11, sliceNotes: false, sliceCount: 8 };
  assert.equal(plannedSlice(sli), null);
  assert.match(silentSliceReason(sli), /SLI 0A is past this pad's last slice; it has 8 slices \(00-07\)/);
  const recorded = { storedSlice: 7, sliceNotes: false, sliceCount: 4 };
  assert.match(silentSliceReason(recorded), /recorded slice 06, but the pad now has 4 slices \(00-03\)/);
  const notes = { sliceNotes: true, noteOffset: 0, sliceCount: 8 };
  assert.equal(plannedSlice(notes), null, 'C-4 on an 8-slice NOTES pad is silent');
  assert.match(silentSliceReason(notes), /NOTES is on, so C-4 plays slice 24; the pad has 8 slices \(00-07\) \(C-1 to G-1\)\. Turn NOTES off/);
});

test('clearing a step clears the whole row in one undo step; the notes-only clear is unchanged', async () => {
  const saved = new Map();
  globalThis.window = {};
  globalThis.localStorage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
  try {
    const source = inlineProjectModules(ts.transpileModule(
      await readFile(new URL('../src/project/projectController.ts', import.meta.url), 'utf8'),
      { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
    ).outputText);
    const { projectController } = await import(`data:text/javascript;base64,${Buffer.from(`${source}\n// s5`).toString('base64')}`);
    projectController.updateStep(0, 0, {
      note: 'C-4', instrumentId: 0, velocity: 90, subTickOffset: 2, tableId: 130,
      fx: 'XDF', fxValue: 0xF0, fx2: 'VOL', fx2Value: 10, fx3: 'PM', fx3Value: 64,
    }, 0);
    projectController.updateStep(0, 1, { fx: 'VDE', fxValue: 0x40 }, 0);
    projectController.clearStepRows(0, [0, 1, 1], 0);
    const steps = projectController.getState().tracker.patterns[0].tracks[0].steps;
    assert.deepEqual(steps[0], { note: '---', instrumentId: null }, 'note, volume, SUB, TBL/X and FX1-3 all gone');
    assert.deepEqual(steps[1], { note: '---', instrumentId: null }, 'a step with only FX clears too');
    projectController.undo();
    const restored = projectController.getState().tracker.patterns[0].tracks[0].steps;
    assert.equal(restored[0].fx, 'XDF', 'one undo brings the row back');
    assert.equal(restored[1].fx, 'VDE');
    let updates = 0;
    const unsubscribe = projectController.subscribe(() => updates++);
    projectController.clearStepRows(0, [5], 0);
    assert.equal(updates, 0, 'an empty step changes nothing');
    unsubscribe();
  } finally {
    delete globalThis.window;
    delete globalThis.localStorage;
  }
});
