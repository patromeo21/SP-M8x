import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { inlineProjectModules } from './helpers/inlineProjectModules.mjs';

const compile = async (path) => ts.transpileModule(
  await readFile(new URL(path, import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;
const dataUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;

async function loadController(saved = new Map()) {
  globalThis.window = {};
  globalThis.localStorage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
  const source = inlineProjectModules(await compile('../src/project/projectController.ts'));
  return (await import(dataUrl(`${source}\n// ${Math.random()}`))).projectController;
}

test('step 9: SNAPSHOT / REVERT brings the arrangement back as one undo step, session only', async () => {
  try {
    const saved = new Map();
    const controller = await loadController(saved);
    assert.equal(controller.hasSnapshot(), false);
    assert.equal(controller.revertToSnapshot(), false, 'nothing to revert to yet');
    controller.updateStep(0, 0, { note: 'C-4', instrumentId: 3 });
    controller.setBpm(90);
    controller.setGrooveRows(1, [8, 4]);
    controller.setDefaultGroove(1);
    controller.takeSnapshot();
    assert.equal(controller.hasSnapshot(), true);
    // Wild edits.
    controller.updateStep(0, 0, { note: 'G-4', instrumentId: 5 });
    controller.updateStep(0, 1, { note: 'D-4', instrumentId: 2 });
    controller.setBpm(140);
    controller.setGrooveRows(1, [6, 6]);
    controller.setDefaultGroove(0);
    controller.updatePadMetadata('A1', { name: 'KICK' });
    assert.equal(controller.revertToSnapshot(), true);
    const state = controller.getState();
    const steps = state.tracker.patterns[0].tracks[0].steps;
    assert.deepEqual([steps[0].note, steps[0].instrumentId, steps[1].note], ['C-4', 3, '---'], 'phrases come back');
    assert.equal(state.settings.bpm, 90, 'BPM comes back');
    assert.deepEqual(state.settings.grooves[1], [8, 4], 'grooves come back');
    assert.equal(state.settings.defaultGroove, 1, 'the song groove comes back');
    assert.equal(state.sampler.pads.A1.name, 'KICK', 'pads and sounds are not part of the snapshot');
    assert.equal(controller.hasSnapshot(), true, 'the snapshot stays for another REVERT');
    assert.equal(controller.undo(), true, 'REVERT is one undo step');
    const undone = controller.getState();
    assert.deepEqual([undone.tracker.patterns[0].tracks[0].steps[0].note, undone.settings.bpm], ['G-4', 140], 'UNDO brings the edits back');
    // Session only: a reload has no snapshot.
    const reloaded = await loadController(saved);
    assert.equal(reloaded.hasSnapshot(), false, 'not saved with the project');
  } finally {
    delete globalThis.window;
    delete globalThis.localStorage;
  }
});
