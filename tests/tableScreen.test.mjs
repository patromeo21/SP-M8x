// The M8's table view (owner 2026-12-31): FILL, THO in the FX columns, and the FLOW cells of older saves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

globalThis.window = { setInterval() { return 1; }, clearInterval() {}, addEventListener() {}, removeEventListener() {} };
globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' };
const saved = new Map();
globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k) };
const bundle = await build({
  stdin: {
    contents: [
      "export { projectController as pc } from './src/project/projectController.ts';",
      "export { moveTableFlow, moveProjectFlow } from './src/project/tableFlow.ts';",
      "export { fillBetween } from './src/tracker/tableFill.ts';",
      "export { buildTrigTableChanges } from './src/tracker/tableModulation.ts';",
    ].join('\n'), resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic', logLevel: 'error',
});
const { pc, moveTableFlow, moveProjectFlow, fillBetween, buildTrigTableChanges } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const row = (more = {}) => ({ pitch: null, volume: null, ...more });
const flow = (code, value) => ({ flow: { code, value } });
const play = (steps, tic = 2) => buildTrigTableChanges(steps, steps.length, tic, 0.01, 4);

test('FILL writes the values between two rows, in every column, as one undo step', () => {
  const id = pc.createTable(0);
  pc.updateTableStep(id, 0, { pitch: 0, volume: 127, fx: 'LPF', fxValue: -120 });
  pc.updateTableStep(id, 8, { pitch: 12, volume: 0, fx: 'LPF', fxValue: 0, fx2: 'PAN', fx2Value: 3 });
  const steps = () => pc.getTables().find((table) => table.id === id).steps;
  assert.deepEqual(fillBetween(steps(), 0, 8, 0).map(([at, { pitch }]) => [at, pitch]), [[1, 2], [2, 3], [3, 5], [4, 6], [5, 8], [6, 9], [7, 11]]);
  assert.deepEqual(fillBetween(steps(), 0, 8, 1).map(([, { volume }]) => volume), [111, 95, 79, 64, 48, 32, 16]);
  pc.editTableRows({ tableId: id }, fillBetween(steps(), 0, 8, 2));
  assert.deepEqual(steps().slice(0, 9).map(({ fx, fxValue }) => [fx, fxValue]), Array.from({ length: 9 }, (_, k) => ['LPF', -120 + 15 * k]));
  pc.undo();
  assert.equal(steps()[4].fx, undefined, 'one UNDO takes the whole fill back');
  assert.equal(fillBetween(steps(), 0, 8, 3), null, 'one end only');
  assert.equal(fillBetween(steps(), 0, 1, 2), null, 'nothing between');
  pc.updateTableStep(id, 8, { fx: 'HPF', fxValue: 0 });
  assert.equal(fillBetween(steps(), 0, 8, 2), null, 'two different commands');
});

test('THO in an FX column sends every column to its row', () => {
  const steps = [row({ pitch: 1 }), row({ pitch: 2 }), row({ fx2Flow: { code: 'THO', value: 1 } }), row({ pitch: 3 })];
  assert.deepEqual(play(steps).slice(0, 5).map(({ semitoneOffset }) => semitoneOffset), [1, 2, 1, 2, 1]);
});

test('old FLOW cells move into the FX columns where the table then plays the same, and stay where it would not', () => {
  const hop = [row({ pitch: 5 }), row({ fx: 'PAN', fxValue: 9, ...flow('THO', 1) })];
  const before = play(hop);
  assert.equal(moveTableFlow(hop), true);
  assert.deepEqual([hop[1].flow, hop[1].fx, hop[1].fx2Flow], [undefined, 'PAN', { code: 'THO', value: 1 }], 'the first empty column takes it');
  assert.deepEqual(play(hop), before);
  const speed = [row({ fx: 'LPF', fxValue: 3 }), row(flow('TIC', 5)), row({ fx: 'LPF', fxValue: 9 })];
  const heard = play(speed);
  assert.equal(moveTableFlow(speed), true);
  assert.deepEqual([speed[1].fx1Flow, speed[1].fx2Flow], [{ code: 'TIC', value: 5 }, undefined]);
  assert.deepEqual(play(speed), heard);
  for (const kept of [[row({ pitch: 1 }), row(flow('TIC', 5))], [row({ fx: 'LPF', fxValue: 1, ...flow('TIC', 3) })], [row({ fx1Flow: { code: 'TIC', value: 2 } }), row(flow('THO', 1))],
    [row({ fx: 'LPF', fxValue: 1, fx2: 'PAN', fx2Value: 1, fx3: 'RES', fx3Value: 1, ...flow('THO', 1) })]]) {
    const copy = structuredClone(kept);
    assert.equal(moveTableFlow(kept), false);
    assert.deepEqual(kept, copy);
  }
});

test('3,000 random old tables play exactly as before once their FLOW cells have moved', () => {
  let seed = 7;
  const r = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return Math.floor((seed / 0x80000000) * n); };
  let moved = 0;
  for (let k = 0; k < 3000; k++) {
    const notes = r(2) === 0;
    const steps = Array.from({ length: 2 + r(10) }, () => row({
      ...(notes && r(3) === 0 ? { pitch: r(24) - 12 } : {}), ...(notes && r(4) === 0 ? { volume: r(127) } : {}),
      ...(r(4) === 0 ? { fx: ['LPF', 'VOL', 'RET', 'KIL', 'CHA', 'RND', r(9) ? 'PAN' : 'DEL'][r(7)], fxValue: 1 + r(60) } : {}),
      ...(r(5) === 0 ? { fx2: ['PAN', 'RNL', 'REP'][r(3)], fx2Value: 1 + r(30) } : {}), ...(r(9) === 0 ? { fx3: 'RES', fx3Value: r(60) } : {}),
      ...(r(6) === 0 ? flow(r(2) ? 'TIC' : 'THO', 1 + r(6)) : {}), ...(r(60) === 0 ? { fx2: undefined, fx2Flow: { code: 'HOP', value: 1 + r(4) } } : {}),
    }));
    // Dice in another order are still the same dice, so every roll here lands the same.
    const rolls = () => () => 0.37;
    const tic = 1 + r(6);
    const heard = buildTrigTableChanges(steps, steps.length, tic, 0.01, 1.5, undefined, rolls());
    if (moveTableFlow(steps)) moved += 1;
    assert.deepEqual(buildTrigTableChanges(steps, steps.length, tic, 0.01, 1.5, undefined, rolls()), heard, `table ${k}`);
  }
  assert.ok(moved > 500, `${moved} moved`);
});

test('a TIC on a sound table\'s first row becomes the table\'s own speed, unless a phrase steers tables', () => {
  const state = (step) => ({ tracker: { tables: [], patterns: [{ tracks: [{ steps: [step] }] }] }, sampler: { instruments: [{ tableTic: 1, table: { steps: [row({ pitch: 1, ...flow('TIC', 6) }), row({ pitch: 2 })] } }] } });
  const plain = state({});
  assert.equal(moveProjectFlow(plain), true);
  assert.deepEqual([plain.sampler.instruments[0].tableTic, plain.sampler.instruments[0].table.steps[0].flow], [6, undefined]);
  for (const step of [{ tbl: 128 }, { fx2: 'TIC', fx2Value: 3 }]) {
    const steered = state(step);
    assert.equal(moveProjectFlow(steered), false);
    assert.deepEqual(steered.sampler.instruments[0].table.steps[0].flow, { code: 'TIC', value: 6 });
  }
});
