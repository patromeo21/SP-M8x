// Every command the FX lists offer must be accepted where it is offered, stacked or not, and survive a reload.
// (Audit 2026-12-26: PSL was offered in FX2 / FX3 and in tables, and refused.)
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

globalThis.window ??= {};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const bundle = await build({
  stdin: {
    contents: "export { projectController } from './src/project/projectController.ts'; export { commandsFor, isVoiceCommand } from './src/tracker/commandRegistry.ts';",
    resolveDir: process.cwd(), loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
});
const { projectController: pc, commandsFor, isVoiceCommand } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const event = (pad) => ({ id: `e${pad}`, note: 'C-4', instrumentId: pad, padId: pad, velocity: 90, subTickOffset: 0, playMode: 'one-shot', sliceStartFrame: 0, sliceEndFrame: 9, isReversed: false });
const offered = (place) => [1, 2, 3].flatMap((column) => commandsFor(place, column).flatMap(({ commands }) =>
  commands.map(({ code, min, max, phraseRange }) => {
    const [low, high] = place === 'phrase' && phraseRange ? phraseRange : [min, max];
    return { code, lane: column === 1 ? 'fx' : `fx${column}`, min: low, max: high };
  })));

test('phrase: every offered command goes in, on the step and on a stacked hit', () => {
  for (const { code, lane, min, max } of offered('phrase')) for (const value of [min, max]) {
    const cell = { [lane]: code, [`${lane}Value`]: value };
    pc.clearTrackSteps(0, 0);
    pc.updateStep(0, 0, { note: 'C-4', instrumentId: 1, ...cell }, 0);
    pc.updateStep(0, 1, { note: 'C-4', instrumentId: 1 }, 0);
    pc.addStepEvent(0, 1, 0, event(2), event(1));
    // Track commands (HOP, GRV and so on) sit on the step, not on one hit of a stack.
    const stacks = isVoiceCommand(code);
    if (stacks) pc.updateStepEvent(0, 1, 0, 1, cell);
    pc.importProjectJson(structuredClone(pc.getState()));
    const [step, stack] = pc.getState().tracker.patterns[0].tracks[0].steps;
    assert.deepEqual([step[lane], step[`${lane}Value`], stacks ? stack.events[1][lane] : code], [code, value, code], `${code} in ${lane}`);
  }
});

test('tables: every offered command goes in', () => {
  const id = pc.createTable();
  // TIC, HOP and THO are a column's flow in a table, kept in their own field.
  for (const { code, lane, min, max } of offered('table').filter((item) => !['TIC', 'HOP', 'THO'].includes(item.code))) for (const value of [min, max]) {
    pc.updateTableStep(id, 0, { [lane]: code, [`${lane}Value`]: value });
    const row = pc.getTables().find((table) => table.id === id).steps[0];
    assert.deepEqual([row[lane], row[`${lane}Value`]], [code, value], `${code} in ${lane}`);
  }
});
