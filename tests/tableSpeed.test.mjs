// Tables run on fixed ticks (owner 2026-12-31, as on the M8): swing moves when a hit comes, not how fast its table runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const saved = new Map();
let interval;
globalThis.window = { setInterval(callback) { interval = callback; return 1; }, clearInterval() { interval = undefined; }, addEventListener() {}, removeEventListener() {} };
globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' };
globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k) };
const bundle = await build({
  stdin: {
    contents: [
      "export { trackerBridge } from './src/tracker/trackerBridge.ts';",
      "export { audioEngine } from './src/audio/audioEngine.ts';",
      "export { projectController as pc } from './src/project/projectController.ts';",
      "export { TrackerEngine } from './src/tracker/trackerEngine.ts';",
      "export * as grid from './src/tracker/songGrid.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic', logLevel: 'error',
});
const { trackerBridge, audioEngine, pc, TrackerEngine, grid } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const context = { currentTime: 10, state: 'running', sampleRate: 48000 };
let hits = [];
let voices = 0;
const BPM = 90;
const TICK = 60 / BPM / 24;
Object.assign(audioEngine, {
  initialize: async () => context, getContext: () => context, stopAllVoices() { hits = hits.filter((hit) => hit.time <= context.currentTime); },
  scheduleMetronomeClick() {}, cancelMetronomeClicks() {}, getPadBuffer: () => ({ length: 48000, sampleRate: 48000, duration: 1 }), hasVoice: () => true,
  stopVoice(id) { hits = hits.filter((hit) => hit.id !== id || hit.time <= context.currentTime); }, killVoiceAt() {}, releaseVoiceAt() {},
  stopVoiceAt() {}, changeVoiceAt() {}, releaseTrackGatedVoicesAt() {},
  triggerPad(pad, options) { const id = `v${++voices}`; hits.push({ id, pad, time: options.scheduledTime, track: options.trackIndex, table: (options.modulation ?? []).map(({ offset }) => Math.round((offset / TICK) * 1000) / 1000) }); return id; },
});
trackerBridge.setPadSettingsProvider(() => ({}));
const EMPTY = { note: '---', instrumentId: null, fx: '', fxValue: 0, trig: undefined };

/** A new project: `phrases` = number -> rows {row: cells}; `chains` = number -> phrases; `song` = rows of chain numbers. */
function project({ phrases = {}, chains = {}, song, grooves }) {
  const fresh = JSON.parse(JSON.stringify(pc.getState()));
  const block = (id) => ({ id, name: `Pattern 0${id}`, length: 16, tracks: Array.from({ length: 8 }, (_, slot) => ({ id: slot, steps: Array.from({ length: 16 }, () => ({ note: '---', instrumentId: null })) })) });
  fresh.tracker = { patterns: [block(1), block(2), block(3)], chains: [null], song };
  fresh.settings.activePatternIndex = 0;
  delete fresh.settings.grooves;
  delete fresh.settings.defaultGroove;
  for (const [number, rows] of Object.entries(chains)) fresh.tracker.chains[number] = rows.map((row) => (typeof row === 'number' ? { phrase: row, tsp: 0 } : row));
  fresh.tracker.chains = Array.from(fresh.tracker.chains, (chain) => chain ?? null);
  pc.importProjectJson(fresh);
  (grooves ?? []).forEach((rows, id) => rows && pc.setGrooveRows(id, rows));
  for (const [number, rows] of Object.entries(phrases)) {
    const { patternIndex, slot } = grid.phraseSlot(Number(number));
    for (const [row, cells] of Object.entries(rows)) pc.updateStep(patternIndex, Number(row), { ...EMPTY, ...cells }, slot);
  }
}
const hit = { note: 'C-4', instrumentId: 0 };
const fx = (code, value, more = {}) => ({ fx: code, fxValue: value, ...more });
const SONG = { mode: 'song', row: 0, track: 0, chainRow: 0 };

/** Plays for `ticks` and returns each track's hits, in ticks from PLAY. */
async function play(ticks, plan = SONG, during = () => {}) {
  hits = [];
  context.currentTime = 10;
  const engine = new TrackerEngine(BPM);
  await engine.start(BPM, false, plan);
  for (let step = 1; step * 0.025 < ticks * TICK + 0.2; step++) {
    context.currentTime = 10 + step * 0.025;
    interval?.();
    during(engine, (context.currentTime - 10.08) / TICK);
  }
  engine.stop();
  const heard = hits.filter((item) => item.time - 10.08 < (ticks - 0.5) * TICK);
  return Array.from({ length: 8 }, (_, track) => heard.filter((item) => item.track === track).map((item) => Math.round(((item.time - 10.08) / TICK) * 100) / 100));
}

/** Four rows of a volume fade and the last one kept: rows on ticks 0, 1, 2, 3. */
const fade = () => [0, 1, 2, 3].forEach((row) => pc.updatePadTableStep('A1', row, { pitch: null, volume: 100 - row * 25 }));
const every = Object.fromEntries(Array.from({ length: 16 }, (_, row) => [row, hit]));
const one = { chains: { 1: [1] }, song: [[1, 0, 0, 0, 0, 0, 0, 0]] };
const tables = async (ticks = 96, plan, during) => { await play(ticks, plan, during); return hits.filter((item) => item.time < 10.08 + (ticks - 0.5) * TICK).map(({ table }) => table.slice(0, 5)); };
const same = (runs) => runs.every((run) => JSON.stringify(run) === JSON.stringify(runs[0]));

test("a sound's table runs just as fast on a swung step, whatever the groove (owner 2026-12-31, M8)", async () => {
  let straight;
  for (const groove of [[6], [8, 4], [7, 5], [9, 3], [5, 4, 3]]) {
    project({ phrases: { 1: every }, ...one, grooves: [groove] });
    fade();
    const runs = await tables();
    straight ??= runs[0];
    assert.ok(runs.length >= 15);
    assert.ok(same(runs), `every hit alike with ${groove}`);
    assert.deepEqual(runs[0], straight, `as on straight steps with ${groove}`);
  }
  assert.deepEqual(straight.slice(1, 4).map((at, index) => at - straight[index]), [1, 1, 1], 'one row a tick');
});

test('the same for TBL, TBX, POCKET swing and a phrase with its own groove', async () => {
  for (const cells of [{ tbl: 5 }, { tableId: 5 }]) {
    project({ phrases: { 1: Object.fromEntries(Object.keys(every).map((row) => [row, { ...hit, ...cells }])) }, ...one, grooves: [[8, 4], [4, 8]] });
    const id = pc.createTable(0);
    for (let row = 0; row < 16; row++) pc.updateStep(0, row, 'tbl' in cells ? { tbl: id } : { tableId: id }, 0);
    [0, 1, 2, 3].forEach((row) => pc.updateTableStep(id, row, { pitch: row, volume: null }));
    const runs = await tables();
    assert.ok(runs[0].length > 2, JSON.stringify(cells));
    assert.ok(same(runs), JSON.stringify(cells));
    pc.getState().tracker.patterns[0].tracks[0].groove = 1;
    assert.deepEqual(await tables(), runs);
  }
  project({ phrases: { 1: every }, ...one });
  fade();
  const plain = await tables();
  pc.setTrackPocket(0, 0, { swing: 66 });
  const swung = await tables();
  assert.ok(same(swung));
  assert.deepEqual(swung[0], plain[0]);
});

test('HALF keeps the speed of tables, swung or not', async () => {
  project({ phrases: { 1: every }, ...one, grooves: [[8, 4]] });
  fade();
  const [before] = await tables();
  const fresh = JSON.parse(JSON.stringify(pc.getState()));
  fresh.settings.bpm = BPM;
  pc.importProjectJson(fresh);
  pc.setHalfTime(true);
  hits = [];
  context.currentTime = 10;
  const engine = new TrackerEngine(BPM * 2);
  await engine.start(BPM * 2, false, SONG);
  for (let step = 1; step <= 60; step++) { context.currentTime = 10 + step * 0.025; interval?.(); }
  engine.stop();
  assert.ok(hits.length > 5);
  for (const { table } of hits) assert.deepEqual(table.slice(0, 5), before);
  pc.setHalfTime(false);
});
