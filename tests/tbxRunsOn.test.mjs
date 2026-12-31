// TBX (owner 2026-12-31, as on the M8): a table that belongs to the track. It runs on across hits, a row a step, until TBX 00.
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
      "export { freeTableLabel } from './src/project/instruments.ts';",
      "export * as playhead from './src/tracker/tablePlayhead.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic', logLevel: 'error',
});
const { trackerBridge, audioEngine, pc, TrackerEngine, grid, playhead, freeTableLabel } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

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
  triggerPad(pad, options) { const id = `v${++voices}`; hits.push({ id, pad, time: options.scheduledTime, track: options.trackIndex, mods: options.modulation ?? [], table: (options.modulation ?? []).map(({ offset }) => Math.round((offset / TICK) * 1000) / 1000) }); return id; },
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

const one = { chains: { 1: [1], 2: [2, 3] }, song: [[1, 0, 0, 0, 0, 0, 0, 0]] };
/** A free table whose row N sets the pitch to N (rows 0-F), or `rows`. */
function stairs(rows = Array.from({ length: 16 }, (_, row) => ({ pitch: row, volume: null }))) {
  const id = pc.createTable(0);
  rows.forEach((cells, row) => cells && pc.updateTableStep(id, row, cells));
  return id;
}
const put = (number, row, cells) => { const { patternIndex, slot } = grid.phraseSlot(number); pc.updateStep(patternIndex, row, cells, slot); };
/** The pitch a hit starts with, and the ticks its next pitches come at. */
const pitches = (item, count = 3) => item.mods.filter(({ semitoneOffset }) => semitoneOffset !== undefined).slice(0, count)
  .map(({ offset, semitoneOffset }) => [Math.round((offset / TICK) * 100) / 100, semitoneOffset]);
const starts = (items) => items.map((item) => {
  const now = item.mods.filter(({ offset, semitoneOffset }) => offset === 0 && semitoneOffset !== undefined);
  assert.equal(now.length, 1, 'one pitch, exactly on the hit');
  return now[0].semitoneOffset;
});
const run = async (ticks, plan, during) => { await play(ticks, plan, during); return hits.filter((item) => item.time < 10.08 + (ticks - 0.5) * TICK).sort((a, b) => a.time - b.time); };
const four = (cells = {}) => ({ 0: { ...hit, ...cells }, 4: hit, 8: hit, 12: hit });

test('TBX runs on across the hits, a row a step, and starts over only at its TBX (owner 2026-12-31)', async () => {
  project({ phrases: { 1: four() }, ...one });
  put(1, 0, { tableId: stairs() });
  const bars = await run(192);
  assert.deepEqual(starts(bars), [0, 4, 8, 12, 0, 4, 8, 12]);
  assert.deepEqual(pitches(bars[1]), [[0, 4], [6, 5], [12, 6]], 'and goes on under the hit');
});

test('TIC beside the TBX is its speed: a 4-bar move with the TBX in the first phrase only', async () => {
  project({ phrases: { 2: four(), 3: four() }, chains: { 1: [2, 3, 3, 3] }, song: [[1, 0, 0, 0, 0, 0, 0, 0]] });
  put(2, 0, { tableId: stairs(), fx: 'TIC', fxValue: 0x18 });
  assert.deepEqual(starts(await run(384)), Array.from({ length: 16 }, (_, row) => row));
});

test('TBX 00 stops it, on a hit, on an empty step, and when the chance on its step fails; a new TBX takes over', async () => {
  for (const stop of [{ ...hit }, {}, { fx: 'CHA', fxValue: 0x00 }]) {
    project({ phrases: { 1: { 0: hit, 4: hit, 12: hit } }, ...one });
    put(1, 0, { tableId: stairs() });
    put(1, 8, { ...stop, tableId: 0 });
    const heard = await run(96);
    assert.deepEqual(pitches(heard.at(-1)), []);
    assert.deepEqual(starts(heard.slice(0, 2)), [0, 4]);
  }
  project({ phrases: { 1: four() }, ...one });
  put(1, 0, { tableId: stairs() });
  put(1, 8, { tableId: stairs(Array.from({ length: 16 }, (_, row) => ({ pitch: row - 20, volume: null }))) });
  assert.deepEqual(starts(await run(96)), [0, 4, -20, -16]);
});

test('a TBX on any step, at any tempo: each hit has its row exactly on it, not a float error after it', async () => {
  for (let row = 1; row < 16; row++) {
    project({ phrases: { 1: Object.fromEntries(Array.from({ length: 16 }, (_, at) => [at, hit])) }, ...one });
    put(1, row, { tableId: stairs() });
    assert.deepEqual(starts((await run(96)).slice(row)), Array.from({ length: 16 - row }, (_, at) => at));
  }
});

test('TIC without a TBX is the speed of that hit\'s own table; beside a TBX the own table keeps its speed', async () => {
  project({ phrases: { 1: four() }, ...one });
  for (let row = 0; row < 16; row++) pc.updatePadTableStep('A1', row, { pitch: null, volume: 100 - row });
  put(1, 4, { fx: 'TIC', fxValue: 4 });
  put(1, 8, { tableId: stairs(), fx: 'TIC', fxValue: 4 });
  const own = (await run(96)).map(({ mods }) => mods.filter(({ volume }) => volume !== undefined).slice(0, 3).map(({ offset }) => Math.round(offset / TICK)));
  assert.deepEqual(own, [[0, 1, 2], [0, 4, 8], [0, 1, 2], [0, 1, 2]]);
});

test('what a row sets lasts until a later row changes it; what happens once is not repeated', async () => {
  // Pad A2: A1 has a table of its own from the test above.
  project({ phrases: { 1: Object.fromEntries([0, 4, 8, 12].map((row) => [row, { ...hit, instrumentId: 1 }])) }, ...one });
  const id = stairs([{ pitch: null, volume: 90, fx: 'LPF', fxValue: -32 }, { pitch: 3, volume: null, fx: 'ET1', fxValue: 1 }, { pitch: null, volume: null, fx: 'KIL', fxValue: 2, fx2: 'PAN', fx2Value: 64 }, ...Array.from({ length: 13 }, () => ({ pitch: null, volume: null }))]);
  put(1, 0, { tableId: id });
  const [, second] = await run(96);
  const now = second.mods.filter(({ offset }) => offset === 0);
  assert.equal(now.length, 1);
  assert.equal(now[0].semitoneOffset, 3);
  assert.ok(Math.abs(now[0].volume - 90 / 127) < 1e-9);
  assert.deepEqual(now[0].sound, { lowpassOctaves: -1, pan: 1 });
  assert.equal(now[0].killAfter, undefined);
  assert.equal(now[0].mod, undefined);
});

test('swing, POCKET, MTT and stacks: a hit takes the row its step is on', async () => {
  const id = () => stairs();
  project({ phrases: { 1: Object.fromEntries(Array.from({ length: 16 }, (_, row) => [row, { ...hit, subTickOffset: row % 3 === 1 ? -6 : 0 }])) }, ...one, grooves: [[8, 4]] });
  put(1, 0, { tableId: id() });
  pc.setTrackPocket(0, 0, { lean: -8 });
  assert.deepEqual(starts((await run(96)).slice(0, 14)), Array.from({ length: 14 }, (_, row) => row));
  project({ phrases: { 1: four() }, ...one });
  put(1, 0, { tableId: id() });
  put(1, 4, { events: [{ id: 'a', note: 'C-4', padId: 0, instrumentId: 0, velocity: 100, subTickOffset: 0, playMode: 'one-shot', sliceStartFrame: 0, sliceEndFrame: 48000, isReversed: false }, { id: 'b', note: 'C-4', padId: 1, instrumentId: 1, velocity: 100, subTickOffset: 0, playMode: 'one-shot', sliceStartFrame: 0, sliceEndFrame: 48000, isReversed: false }] });
  assert.deepEqual(starts(await run(96)), [0, 4, 4, 8, 12]);
});

test('pause, resume and a tempo change keep the table on its row, also a tempo changed while paused', async () => {
  for (const change of ['pause', 'tempo', 'both']) {
    project({ phrases: { 1: Object.fromEntries(Array.from({ length: 16 }, (_, row) => [row, hit])) }, ...one });
    put(1, 0, { tableId: stairs() });
    hits = [];
    context.currentTime = 10;
    const engine = new TrackerEngine(BPM);
    await engine.start(BPM, false, SONG);
    const go = (seconds) => { for (let step = 0; step < seconds / 0.025; step++) { context.currentTime += 0.025; interval?.(); } };
    go(0.9);
    if (change === 'tempo') engine.setBpm(140);
    else {
      engine.pause();
      context.currentTime += 3;
      if (change === 'both') engine.setBpm(140);
      await engine.resume();
    }
    go(3);
    engine.stop();
    const heard = [...new Map(hits.sort((a, b) => a.time - b.time).map((item) => [item.time.toFixed(4), item])).values()];
    assert.ok(heard.length > 20, change);
    assert.deepEqual(starts(heard), heard.map((_, index) => index % 16), change);
    const tick = (change === 'pause' ? 60 / BPM : 60 / 140) / 24;
    const last = heard.at(-1).mods.filter(({ semitoneOffset }) => semitoneOffset !== undefined);
    assert.ok(Math.abs(last[1].offset - 6 * tick) < 1e-6, `${change}: rows last a step at the tempo now`);
  }
});

test('RND and CHA in the table roll each row once, so overlapping hits agree and every PLAY is the same', async () => {
  project({ phrases: { 1: Object.fromEntries(Array.from({ length: 16 }, (_, row) => [row, hit])) }, ...one });
  put(1, 0, { tableId: stairs(Array.from({ length: 16 }, () => ({ pitch: null, volume: null, fx: 'PIT', fxValue: 5, fx2: 'RNL', fx2Value: 0x0c }))) });
  const semis = (item) => item.mods.filter(({ sound }) => sound?.semitones !== undefined).slice(0, 2).map(({ sound }) => sound.semitones);
  const first = (await run(96)).map(semis);
  for (let index = 1; index < first.length; index++) assert.equal(first[index][0], first[index - 1][1], `step ${index}`);
  assert.ok(new Set(first.map(([now]) => now)).size > 3);
  assert.deepEqual((await run(96)).map(semis), first);
});

test('RET re-hits hear the table go on, and EUCLID leaves a TBX its TIC', async () => {
  project({ phrases: { 1: { 0: hit, 1: { ...hit, fx: 'RET', fxValue: 0x02 } } }, ...one });
  put(1, 0, { tableId: stairs(), fx: 'TIC', fxValue: 2 });
  assert.deepEqual(starts(await run(24)), [0, 3, 4, 5]);
  const { patternIndex, slot } = grid.phraseSlot(1);
  pc.clearPadHere?.('A1');
  const step = pc.getState().tracker.patterns[patternIndex].tracks[slot].steps[0];
  if (step.instrumentId === null) assert.equal(step.fx, step.tableId === undefined ? undefined : 'TIC');
});

test('the table page shows the row being heard, also while the next hit is already planned', async () => {
  project({ phrases: { 1: four() }, ...one });
  const id = stairs();
  put(1, 0, { tableId: id });
  const seen = [];
  await play(90, SONG, (_, tick) => {
    if (tick < 0.5) return;
    const at = playhead.tableRowsAt(playhead.freeTableKey(id), context.currentTime);
    seen.push([Math.floor(tick / 6 + 1e-6), at.rows[0], at.playing]);
  });
  assert.ok(seen.length > 50);
  for (const [row, shown, playing] of seen) { assert.equal(shown, row); assert.equal(playing, true); }
});

test('free tables are named in hex, 80 to FF, as on the M8 (owner 2026-12-31)', () => {
  assert.deepEqual([1, 2, 11, 128].map(freeTableLabel), ['80', '81', '8A', 'FF']);
});
