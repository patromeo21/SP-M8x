// Stage 6 step 3d (owner-approved 2026-12-14): ECH XY. X = tempo-locked echo time from a list of 16
// (with "drunk but exact" quintuplets, septuplets and 5/16, 7/16), Y = feedback 0-F. Saved ECH values
// convert once ('m8-v5') to the nearest time and feedback at the project's tempo.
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
      "export { migrateToEchXy } from './src/project/m8CommandMigration.ts';",
      "export * from './src/fx/echoTimes.ts';",
      "export { commandInfo } from './src/tracker/commandRegistry.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
});
const m = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} vs ${expected}`);

test('16 times, shortest to longest, with the drunk ones in place', () => {
  assert.equal(m.ECH_TIMES.length, 16);
  assert.deepEqual(m.ECH_TIMES.map((t) => t.label), ['1/32', '1/16 septuplet', '1/16 triplet', '1/16 quintuplet', '1/16', '1/8 triplet',
    '1/8 quintuplet', '1/8', '1/4 triplet', '3/16', '1/4', '5/16', '3/8', '7/16', '1/2', '3/4']);
  for (let i = 1; i < 16; i++) assert.ok(m.ECH_TIMES[i].sixteenths > m.ECH_TIMES[i - 1].sixteenths, `X ${i} is longer than X ${i - 1}`);
});

test('echo times are exact at the tempo; Y is feedback', () => {
  near(m.echSeconds(0x40, 120), 0.125, '1/16 at 120');
  near(m.echSeconds(0x30, 120), 0.1, '1/16 quintuplet at 120: five in a beat');
  near(m.echSeconds(0x10, 120), 0.5 / 7, '1/16 septuplet at 120: seven in a beat');
  near(m.echSeconds(0xB0, 83.4), (5 * 15) / 83.4, '5/16 at 83.4');
  near(m.echSeconds(0xD0, 90), (7 * 15) / 90, '7/16 at 90');
  assert.equal(m.echFeedback(0x70), 0, 'Y 0: one echo');
  near(m.echFeedback(0x7F), m.ECH_MAX_FEEDBACK, 'Y F: the longest tail, never 1');
  assert.equal(m.echLabel(0xB6), '5/16 · feedback 6 of F');
});

test('a time too long for the 2 s echo line halves until it fits, staying on the grid', () => {
  near(m.echSeconds(0xF0, 120), 1.5, '3/4 at 120 fits');
  near(m.echSeconds(0xF0, 83.4), (12 * 15) / 83.4 / 2, '3/4 at 83.4 (2.16 s) plays as 3/8');
  near(m.echSeconds(0xE0, 40), 1.5, '1/2 at 40 BPM (3 s) plays as 1/4');
  for (let x = 0; x < 16; x++) assert.ok(m.echSeconds(x << 4, 40) <= m.ECH_MAX_SECONDS, `X ${x} fits at 40 BPM`);
});

test('ECH is an XY command; a new cell starts at 73 (1/8, light feedback)', () => {
  const info = m.commandInfo('ECH');
  assert.deepEqual([info.valueKind, info.min, info.max, info.defaultValue], ['xy', 0, 255, 0x73]);
  assert.ok(info.help.length <= 90);
});

test('old ECH values convert to the nearest time and feedback, in phrases, stacks and tables', () => {
  assert.equal(m.echFromOld(128, 120), 0x99, 'old 80 (0.41 s, feedback 0.41) at 120 -> 3/16, feedback 9');
  assert.equal(m.echFromOld(0, 120), 0x02, 'old 00 (1/16 s) -> 1/32, feedback 2');
  assert.equal(m.echFromOld(255, 120), 0xCF, 'old FF (0.75 s, longest tail) -> 3/8 at 120 (exactly 0.75 s), feedback F');
  const state = {
    settings: { bpm: 120 },
    sampler: { instruments: [{ table: { steps: [{ fx2: 'ECH', fx2Value: 128 }] } }, null] },
    tracker: {
      patterns: [{ tracks: [{ steps: [{ fx: 'ECH', fxValue: 128, events: [{ fx: 'ECH', fxValue: 0 }] }, null, { fx: 'PM', fxValue: 128 }] }] }],
      tables: [{ steps: [{ fx: 'DL', fxValue: 128 }] }],
    },
  };
  assert.equal(m.migrateToEchXy(state), true);
  const step = state.tracker.patterns[0].tracks[0].steps[0];
  assert.deepEqual([step.fxValue, step.events[0].fxValue], [0x99, 0x02]);
  assert.equal(state.sampler.instruments[0].table.steps[0].fx2Value, 0x99);
  assert.equal(state.tracker.tables[0].steps[0].fxValue, 0x99);
  assert.equal(state.tracker.patterns[0].tracks[0].steps[2].fxValue, 128, 'other commands are left alone');
});

test('a saved project converts ECH once on load; new projects start on the newest set', () => {
  const { projectController } = m;
  assert.equal(projectController.getState().settings.commandSet, 'm8-v7');
  const old = structuredClone(projectController.getState());
  old.settings.commandSet = 'm8-v4';
  old.settings.bpm = 120;
  const index = old.settings.activePatternIndex;
  old.tracker.patterns[index].tracks[0].steps[2] = { note: 'C-4', instrumentId: 0, fx: 'ECH', fxValue: 128 };
  projectController.importProjectJson(old);
  const now = projectController.getState();
  assert.equal(now.settings.commandSet, 'm8-v7');
  assert.equal(now.tracker.patterns[index].tracks[0].steps[2].fxValue, 0x99);
  projectController.importProjectJson(structuredClone(now));
  assert.equal(projectController.getState().tracker.patterns[index].tracks[0].steps[2].fxValue, 0x99, 'converted once');
});
