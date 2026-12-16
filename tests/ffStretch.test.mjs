// Stage 5 (2026-12-13): throws (ECH, PM, LOF, BC) are 00-FF; panels show units.
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const saved = new Map();
globalThis.window ??= {};
globalThis.localStorage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: (key) => saved.delete(key) };
const bundle = await build({
  stdin: {
    contents: [
      "export { commandInfo } from './src/tracker/commandRegistry.ts';",
      "export { projectController } from './src/project/projectController.ts';",
      "export { toPunchInCommand, toVoiceFxCommand } from './src/tracker/tableModulation.ts';",
      "export { stepsUnit, percentUnit } from './src/components/units.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
});
const m = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

test('throws run 00-FF; FF is full, 80 is about half', () => {
  // Step 6b: PM and LOF retired; BC (the degrade) is the one 00-FF punch-in throw left.
  for (const code of ['BC']) {
    const info = m.commandInfo(code);
    assert.deepEqual([info.min, info.max, info.defaultValue], [0, 255, 128], code);
  }
  // ECH is ECH XY since Stage 6 step 3d: still 00-FF, but a new cell starts at 73 (1/8, light feedback).
  const ech = m.commandInfo('ECH');
  assert.deepEqual([ech.min, ech.max, ech.defaultValue], [0, 255, 0x73], 'ECH');
  assert.deepEqual(m.toPunchInCommand('BC', 300), { code: 'BC', value: 255 }, 'played values clamp at FF');
  assert.deepEqual(m.toVoiceFxCommand('ECH', 200), { code: 'DL', value: 200 }, 'ECH plays as the voice echo (DL inside) at its 00-FF value');
  const p = projectController => projectController.getState().settings.activePatternIndex;
  const pattern = p(m.projectController);
  m.projectController.updateStep(pattern, 0, { note: 'C-4', instrumentId: 0, fx3: 'BC', fx3Value: 300, fx: 'ECH', fxValue: 200 }, 0);
  const step = m.projectController.getState().tracker.patterns[pattern].tracks[0].steps[0];
  assert.deepEqual([step.fx3Value, step.fxValue], [255, 200], 'saved up to FF (was capped at 7F)');
});

test('unit readouts: ticks as steps, values as percent', () => {
  // M8 ticks since Stage 6 step 3a: 6 per step (was 8).
  assert.equal(m.stepsUnit(3), '0.5 st');
  assert.equal(m.stepsUnit(9), '1.5 st');
  assert.equal(m.stepsUnit(4), '0.67 st');
  assert.equal(m.percentUnit(128, 255), '50%');
  assert.equal(m.percentUnit(300, 255), '100%');
});
