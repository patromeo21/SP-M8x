// Stage 6 step 3a (2026-12-13): every tick value counts M8 ticks (6 per step). Saved projects
// convert once ('m8-v3'): x 6/8, rounded to the nearest tick; SUB waits for MTT (3c).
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
      "export { migrateToM8Ticks } from './src/project/m8CommandMigration.ts';",
      "export { m8TicksFromOld, TICKS_PER_STEP, SUB_TICKS_PER_STEP } from './src/tracker/timingGrid.ts';",
      "export { commandInfo } from './src/tracker/commandRegistry.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
});
const m = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const { projectController } = m;
const row = (extra = {}) => ({ pitch: null, volume: null, ...extra });

test('old ticks to M8 ticks: x 6/8, nearest tick, multiples of 4 exact, never 0 from non-zero, early mirrors late', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 6, 8, 16, 32, 255].map(m.m8TicksFromOld), [0, 1, 2, 2, 3, 5, 6, 12, 24, 191]);
  assert.deepEqual([-1, -2, -8].map(m.m8TicksFromOld), [-1, -2, -6]);
  assert.equal(m.TICKS_PER_STEP, 6);
  assert.equal(m.SUB_TICKS_PER_STEP, 8, 'SUB keeps eighths until MTT');
});

test('the tick pass converts every tick value and nothing else', () => {
  const state = {
    settings: { sidechain: { hold: 8, release: 16, offset: -8 } },
    sampler: { instruments: [{
      tableTic: 4,
      modSlots: [{ attackTicks: 8, holdTicks: 4, decayTicks: 16, releaseTicks: 2, lfoPeriodTicks: 32 }, { lfoPeriodTicks: 1 }],
      table: { steps: [row({ fx: 'PSL', fxValue: 16, fx2: 'VOL', fx2Value: 8, fx3: 'RET', fx3Value: 0x44, flow: { code: 'TIC', value: 2 }, fx1Flow: { code: 'HOP', value: 8 } })] },
    }] },
    tracker: {
      patterns: [{ tracks: [{ steps: [
        { fx: 'DEL', fxValue: 4, fx2: 'KIL', fx2Value: 8, fx3: 'NOFF', fx3Value: 3, subTickOffset: 4 },
        { fx: 'RET', fxValue: 0x40, fx2: 'PIT', fx2Value: 8, events: [{ fx: 'DEL', fxValue: 8 }] },
      ] }] }],
      tables: [{ steps: [row({ fx: 'KIL', fxValue: 2, fx2Flow: { code: 'TIC', value: 8 } })] }],
    },
  };
  assert.equal(m.migrateToM8Ticks(state), true);
  const [a, b] = state.tracker.patterns[0].tracks[0].steps;
  assert.deepEqual([a.fxValue, a.fx2Value, a.fx3Value, a.subTickOffset], [3, 6, 2, 4], 'DEL 4 -> 3, KIL 8 -> 6, OFF 3 -> 2; SUB waits for MTT');
  assert.deepEqual([b.fxValue, b.fx2Value, b.events[0].fxValue], [0x30, 8, 6], 'RET 40 (single, 4 ticks in) -> 30; PIT untouched; stacked hits too');
  const instrument = state.sampler.instruments[0];
  assert.equal(instrument.tableTic, 3, 'sound TIC 4 -> 3');
  assert.deepEqual(instrument.modSlots[0], { attackTicks: 6, holdTicks: 3, decayTicks: 12, releaseTicks: 2, lfoPeriodTicks: 24 });
  assert.equal(instrument.modSlots[1].lfoPeriodTicks, 1, 'an LFO period never reaches 0');
  const tableRow = instrument.table.steps[0];
  assert.deepEqual([tableRow.fxValue, tableRow.fx2Value, tableRow.fx3Value, tableRow.flow.value, tableRow.fx1Flow.value], [12, 8, 0x43, 2, 8],
    'PSL 16 -> 12; VOL untouched; RET 44 keeps its ramp X and re-hits every 3 ticks; FLOW TIC 2 -> 2; a column HOP row is not a tick');
  const free = state.tracker.tables[0].steps[0];
  assert.deepEqual([free.fxValue, free.fx2Flow.value], [2, 6], 'free tables: KIL 2 -> 2, column TIC 8 -> 6');
  assert.deepEqual(state.settings.sidechain, { hold: 6, release: 12, offset: -6 });
  assert.equal(m.migrateToM8Ticks({ settings: {}, sampler: { instruments: [] }, tracker: { patterns: [] } }), false, 'nothing to convert');
});

test('a saved project converts once on load; new projects start on M8 ticks', () => {
  assert.equal(projectController.getState().settings.commandSet, 'm8-v5', 'new projects need no conversion (m8-v5 since the ECH XY pass, 3d)');
  assert.deepEqual([m.commandInfo('KIL').defaultValue, m.commandInfo('NOFF').defaultValue, m.commandInfo('PSL').defaultValue], [3, 6, 6],
    'new cells default to the same lengths as before, in M8 ticks');
  const old = structuredClone(projectController.getState());
  old.settings.commandSet = 'm8-v2';
  old.settings.sidechain = { ...old.settings.sidechain, offset: 8, hold: 16 };
  const index = old.settings.activePatternIndex;
  old.tracker.patterns[index].tracks[0].steps[0] = { note: 'C-4', instrumentId: 0, fx: 'DEL', fxValue: 8 };
  const a1 = old.sampler.padInstruments.A1;
  old.sampler.instruments[a1].tableTic = 8;
  projectController.importProjectJson(old);
  const now = projectController.getState();
  assert.equal(now.settings.commandSet, 'm8-v5', 'every pass ran, MTT (3c) and ECH XY (3d) included');
  assert.equal(now.tracker.patterns[index].tracks[0].steps[0].fxValue, 6, 'DEL 08 (one step) -> 06');
  assert.equal(now.sampler.instruments[a1].tableTic, 6);
  assert.deepEqual([now.settings.sidechain.offset, now.settings.sidechain.hold], [6, 12], 'OFFSET 8 -> 6 (converted before the new clamp), HOLD 16 -> 12');
  projectController.importProjectJson(structuredClone(now));
  assert.equal(projectController.getState().tracker.patterns[index].tracks[0].steps[0].fxValue, 6, 'converted once: loading again changes nothing');
});
