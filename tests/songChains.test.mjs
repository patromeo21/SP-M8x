// SONG > CHAIN > PHRASE (step 2, owner 2026-12-30): every track goes through its own chains, whatever the others do.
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
      "export { projectController as pc, ProjectController } from './src/project/projectController.ts';",
      "export { TrackerEngine } from './src/tracker/trackerEngine.ts';",
      "export { chainSteps } from './src/tracker/chainLength.ts';",
      "export * as grid from './src/tracker/songGrid.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic', logLevel: 'error',
});
const { trackerBridge, audioEngine, pc, TrackerEngine, chainSteps, grid } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const context = { currentTime: 10, state: 'running', sampleRate: 48000 };
let hits = [];
let voices = 0;
Object.assign(audioEngine, {
  initialize: async () => context, getContext: () => context, stopAllVoices() { hits = hits.filter((hit) => hit.time <= context.currentTime); },
  scheduleMetronomeClick() {}, cancelMetronomeClicks() {}, getPadBuffer: () => ({ length: 48000, sampleRate: 48000, duration: 1 }), hasVoice: () => true,
  stopVoice(id) { hits = hits.filter((hit) => hit.id !== id || hit.time <= context.currentTime); }, killVoiceAt() {}, releaseVoiceAt() {},
  stopVoiceAt() {}, changeVoiceAt() {}, releaseTrackGatedVoicesAt() {},
  triggerPad(pad, options) { const id = `v${++voices}`; hits.push({ id, pad, time: options.scheduledTime, track: options.trackIndex, tsp: options.semitoneOffset }); return id; },
});
trackerBridge.setPadSettingsProvider(() => ({}));
const BPM = 90;
const TICK = 60 / BPM / 24;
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

test('a new project plays: song row 00 holds chains 01-08, each with a phrase of its own', () => {
  const { chains, song } = pc.getState().tracker;
  assert.deepEqual(song, [[1, 2, 3, 4, 5, 6, 7, 8]]);
  assert.deepEqual(chains.slice(1).map((chain) => chain.map(({ phrase }) => phrase)), [[1], [2], [3], [4], [5], [6], [7], [8]]);
});

test('each track moves on when its own chain ends; at a -- it goes back to the first chain of its run', async () => {
  project({
    phrases: { 1: { 0: hit }, 2: { 4: hit }, 3: { 0: hit, 14: fx('HOP', 0) } },
    chains: { 1: [1, 1], 2: [2], 3: [3] },
    song: [[1, 2, 3, 0, 0, 0, 0, 0], [2, 0, 3, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0], [2, 0, 0, 0, 0, 0, 0, 0]],
  });
  const [t1, t2, t3, t4] = await play(96 * 6);
  // T1: 01 01, then 02, and round again; the chain past the gap is never reached.
  assert.deepEqual(t1, [0, 96, 192 + 24, 288, 384, 480 + 24]);
  assert.deepEqual(t2, [24, 120, 216, 312, 408, 504]);
  // T3: 7/8 slides across the others.
  assert.deepEqual(t3, [0, 84, 168, 252, 336, 420, 504]);
  assert.deepEqual(t4, []);
  // Started past the gap, that part is a song of its own.
  assert.deepEqual((await play(96 * 3, { ...SONG, row: 3 })).slice(0, 2), [[24, 120, 216], []]);
});

test('PLAY on a chain or a phrase plays that alone, round and round', async () => {
  project({ phrases: { 1: { 0: hit }, 2: { 4: hit }, 9: { 8: hit } }, chains: { 1: [1, 9], 2: [2] }, song: [[1, 2, 0, 0, 0, 0, 0, 0], [2, 2, 0, 0, 0, 0, 0, 0]] });
  assert.deepEqual((await play(96 * 4, { ...SONG, mode: 'chain' })).slice(0, 2), [[0, 144, 192, 336], []]);
  assert.deepEqual((await play(96 * 3, { ...SONG, mode: 'phrase', chainRow: 1 })).slice(0, 2), [[48, 144, 240], []]);
});

test('an empty phrase keeps its place in silence; a chain with nothing in it takes no time', async () => {
  project({ phrases: { 1: { 0: hit } }, chains: { 1: [1, 5], 2: [] }, song: [[1, 1, 0, 0, 0, 0, 0, 0], [2, 1, 0, 0, 0, 0, 0, 0], [1, 2, 0, 0, 0, 0, 0, 0]] });
  const [t1, t2] = await play(96 * 6);
  assert.deepEqual(t1, [0, 192, 384]);
  assert.deepEqual(t2, [0, 192, 384]);
});

test('the five 8-bar structures come home on bar 9, and HOLD: STEPS says 128 for all of them', async () => {
  const swing = [8, 4];
  const seven = [7, 7, 7, 6, 7, 7, 7];
  const five = [10, 9, 10, 9, 10];
  const times = (count, phrase) => Array.from({ length: count }, () => phrase);
  const grooves = [undefined, swing, [8, 4, 8, 4, 8, 4, 8, 4, 8, 4, 8, 4, 5, 5, 5, 9], seven, five, [8]];
  const structures = {
    'Dilla / Glasper': { rows: { 2: { 0: fx('GRV', 1, hit) }, 3: { 0: fx('GRV', 2, hit) } }, chain: [...times(7, 2), 3] },
    'Chris Dave': { rows: { 2: { 0: fx('GRV', 3, hit), 7: fx('HOP', 0) }, 3: { 0: fx('GRV', 4, hit), 5: fx('HOP', 0) } }, chain: [...times(15, 2), 3] },
    'Yussef Dayes': { rows: { 2: { 0: fx('GRV', 5, hit), 12: fx('HOP', 0) }, 3: { 0: fx('GRV', 0, hit) } }, chain: [...times(7, 2), 3] },
    'JD Beck': { rows: { 2: { 0: hit, 14: fx('HOP', 0) }, 3: { 0: hit, 2: fx('HOP', 0) } }, chain: [...times(9, 2), 3] },
    'Flying Lotus': { rows: { 2: { 0: fx('GRV', 0, hit), 10: fx('HOP', 0) }, 3: { 0: fx('GRV', 4, hit), 5: fx('HOP', 0) } }, chain: [...times(12, 2), 3] },
  };
  for (const [name, { rows, chain }] of Object.entries(structures)) {
    project({ phrases: { 1: { 0: hit }, ...rows }, chains: { 1: times(8, 1), 2: chain, 3: [1] }, song: [[1, 2, 0, 0, 0, 0, 0, 0], [3, 3, 0, 0, 0, 0, 0, 0]], grooves });
    assert.equal(chainSteps(pc.getState(), 2), 128, name);
    const [drums, odd] = await play(768 + 90);
    assert.equal(odd.length, chain.length + 1, name);
    assert.equal(odd.at(-1), 768, name);
    assert.equal(drums.at(-1), 768, name);
  }
});

test('a 5-beat loop over 4/4 is a chain of 16 and 4 steps, and meets the drums every 5 bars', async () => {
  project({ phrases: { 1: { 0: hit }, 2: { 0: hit }, 3: { 0: hit, 4: fx('HOP', 0) } }, chains: { 1: [1], 2: [2, 3] }, song: [[1, 2, 0, 0, 0, 0, 0, 0]] });
  assert.equal(chainSteps(pc.getState(), 2), 20);
  const [drums, loop] = await play(96 * 5 + 10);
  assert.deepEqual(loop.filter((_, index) => index % 2 === 0), [0, 120, 240, 360, 480]);
  assert.deepEqual(loop.filter((at) => drums.includes(at)), [0, 96, 480].filter((at) => loop.includes(at)));
  assert.ok(loop.includes(480) && drums.includes(480));
});

test('a chain transposes its phrases, and COND counts how often a track played that phrase', async () => {
  project({
    phrases: { 1: { 0: hit, 8: { ...hit, trig: { cycleCondition: '2:2' } } }, 2: { 4: hit } },
    chains: { 1: [{ phrase: 1, tsp: 3 }, 2, { phrase: 1, tsp: -12 }, 2] }, song: [[1, 0, 0, 0, 0, 0, 0, 0]],
  });
  const [t1] = await play(96 * 4);
  assert.deepEqual(t1, [0, 96 + 24, 192, 192 + 48, 288 + 24]);
  assert.deepEqual(hits.slice(0, 5).map(({ tsp }) => tsp), [3, 0, -12, -12, 0]);
});

test("a phrase's own groove is its track's alone; shared by all tracks it carries the whole song", async () => {
  const seven = [...Array(14).fill(6), 0, 0];
  const state = { phrases: { 1: { 0: hit }, 2: { 0: hit } }, chains: { 1: [1], 2: [2] }, song: [[1, 2, 0, 0, 0, 0, 0, 0]], grooves: [undefined, seven] };
  project(state);
  pc.setPhraseGroove(0, 1, 1);
  assert.deepEqual((await play(96 * 3)).slice(0, 2), [[0, 96, 192], [0, 84, 168, 252]]);
  pc.setPhraseGroove(0, 1, 0);
  let bar = 0;
  const both = await play(84 * 3, SONG, (engine, at) => { if (at > 5 && !bar) bar = (engine.nextBar(context.currentTime).time - 10.08) / TICK; });
  assert.deepEqual(both.slice(0, 2), [[0, 84, 168], [0, 84, 168]]);
  assert.equal(Math.round(bar), 84);
});

test('a hit records into the phrase its track is on, and a late one into the next', async () => {
  project({ phrases: { 1: { 0: hit } }, chains: { 1: [1, 9] }, song: [[1, 0, 0, 0, 0, 0, 0, 0]] });
  const found = [];
  await play(96 * 2, SONG, (engine, at) => {
    if (at < 90 || found.length) return;
    found.push(engine.recordPosition(10.08 + 30 * TICK, 0), engine.recordPosition(10.08 + 95 * TICK, 0), engine.recordPosition(10.08 + 30 * TICK, 1));
  });
  const [early, late, silent] = found;
  assert.deepEqual([early.patternIndex, early.slot, early.step], [0, 0, 5]);
  assert.deepEqual([late.patternIndex, late.slot, late.step, late.subTickOffset], [1, 0, 0, -8]);
  assert.deepEqual(late.near, [13, 14, 15, 0, 1, 2, 3]);
  assert.deepEqual(late.nearPhrases, [1, 1, 1, 9, 9, 9, 9]);
  assert.equal(silent, null, 'a track with no chain has nowhere to record');
});

test('screens: edits are one undo step each, a free number is empty and unused, +PHR lengthens the chain', () => {
  project({ phrases: { 1: { 0: hit }, 9: { 0: hit } }, chains: { 1: [1], 2: [2] }, song: [[1, 2, 0, 0, 0, 0, 0, 0]] });
  const { tracker } = pc.getState();
  assert.equal(grid.freePhrase(tracker), 3, 'phrase 09 holds a hit and 01, 02 are in chains');
  assert.equal(grid.freeChain(tracker), 3);
  pc.setView({ row: 0, chainRow: 0, track: 0 });
  assert.equal(pc.addPhrase(), 3);
  assert.deepEqual(pc.getViewedPhrase(), { number: 3, chainRow: 1, patternIndex: 0, slot: 2 });
  assert.equal(pc.getViewedPhrase(1).number, 2, 'a shorter chain shows its last phrase');
  pc.setSongCell(5, 3, 0x20, false);
  pc.setSongCell(5, 3, 0x21);
  assert.equal(pc.getState().tracker.song[5][3], 0x21);
  pc.undo();
  assert.equal(pc.getState().tracker.song[5], undefined, 'a slide is one step');
  pc.undo();
  assert.deepEqual(pc.getState().tracker.chains[1], [{ phrase: 1, tsp: 0 }]);
  pc.setChainRow(1, 1, { phrase: 0x40, tsp: 0 });
  assert.equal(pc.getState().tracker.patterns.length, 8, 'room up to phrase 40');
  pc.setChainRow(1, 1, null);
  assert.ok(pc.getState().tracker.patterns.length <= 3, 'and given back');
  assert.throws(() => pc.setChainRow(1, 0, { phrase: 256, tsp: 0 }), RangeError);
  assert.throws(() => pc.setSongCell(0, 8, 1), RangeError);
});

test('an older project: a phrase of 64 steps is one song row again, LOOPs keep their length, grooves go to their phrases', async () => {
  const old = JSON.parse(JSON.stringify(pc.getState()));
  const track = (id, length, rows, more = {}) => ({ id, steps: Array.from({ length }, (_, step) => (rows.includes(step) ? { ...hit } : { note: '---', instrumentId: null })), ...more });
  const tracks = (length, first, second, third) => [track(0, length, ...first), track(1, length, ...second), track(2, length, ...third), ...[3, 4, 5, 6, 7].map((id) => track(id, length, []))];
  old.settings.commandSet = 'm8-v5';
  old.settings.activePatternIndex = 0;
  delete old.settings.grooves;
  old.tracker = { patterns: [
    { id: 1, name: 'Pattern 01', length: 64, groove: 2, tracks: tracks(64, [[0, 20, 40, 60]], [[0], { loop: 12 }], [[0, 20], { loop: 24 }]) },
    { id: 2, name: 'Pattern 02', length: 16, tracks: tracks(16, [[4]], [[4]], [[4]]) },
  ] };
  pc.importProjectJson(old);
  const { song, chains, patterns } = pc.getState().tracker;
  assert.deepEqual(song, [[1, 2, 3, 4, 5, 6, 7, 8], [9, 10, 11, 12, 13, 14, 15, 16]]);
  assert.deepEqual([1, 2, 3, 9].map((chain) => chains[chain].map(({ phrase }) => phrase)), [[1, 17, 25, 33], [2], [3, 19], [9]]);
  assert.equal(patterns[0].groove, undefined);
  assert.ok([0, 2, 3, 4].every((index) => patterns[index].tracks.every(({ groove }) => groove === 2)));
  assert.equal(patterns[1].tracks[0].groove, undefined);
  const row = await play(64 * 6, { ...SONG, mode: 'chain', track: 0 });
  assert.deepEqual(row[0], [0, 120, 240, 360]);
  assert.deepEqual((await play(64 * 6, { ...SONG, mode: 'chain', track: 1 }))[1], [0, 72, 144, 216, 288, 360]);
  assert.deepEqual((await play(64 * 6, { ...SONG, mode: 'chain', track: 2 }))[2], [0, 120, 144, 264, 288]);
  const again = JSON.stringify(pc.getState().tracker);
  pc.importProjectJson(JSON.parse(JSON.stringify(pc.getState())));
  assert.equal(JSON.stringify(pc.getState().tracker), again, 'converted once');
});
