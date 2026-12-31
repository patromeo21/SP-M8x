// Step 3 (owner 2026-12-31): CLONE, DEEP CLONE, and a recording that makes its own phrases and chain (REC BARS).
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

const chainOf = (row, track) => grid.chainPhrases(pc.getState().tracker, grid.songCell(pc.getState().tracker, row, track)).map(({ phrase }) => phrase);
const trackOf = (number) => grid.savedPhrase(pc.getState().tracker, number).track;
const cells = (number) => trackOf(number).steps;
const BAR = 96;
const NEW_PROJECT = JSON.stringify(pc.getState());

/** Plays hits by hand while the song plays: `taps` = [ticks from PLAY, track]. Records them the way the pads do, and returns the engine. */
async function record(taps, { bars = 1, plan = SONG, ticks = 0, after = () => {} } = {}) {
  hits = [];
  context.currentTime = 10;
  const engine = new TrackerEngine(BPM);
  engine.setRecordBars(bars);
  await engine.start(BPM, false, plan);
  const wait = [...taps];
  const last = Math.max(ticks, ...taps.map(([at]) => at));
  for (let step = 1; step * 0.025 < last * TICK + 0.2; step++) {
    context.currentTime = 10 + step * 0.025;
    interval?.();
    while (wait.length && 10.08 + wait[0][0] * TICK <= context.currentTime) {
      const [at, track] = wait.shift();
      const time = 10.08 + at * TICK;
      const row = engine.openRow(track, time);
      if (row !== null) {
        assert.ok(pc.fillTrack(row, track, bars, engine.sharedPhraseGroove));
        engine.trackFilled(track, row);
      }
      const position = engine.recordPositionHeard(time, 0, track);
      assert.ok(position, `T${track + 1} can be recorded on`);
      pc.updateStep(position.patternIndex, position.step, { ...EMPTY, ...hit, subTickOffset: position.subTickOffset }, position.slot);
    }
    after(engine, (context.currentTime - 10.08) / TICK);
  }
  engine.stop();
  return engine;
}

test('CLONE on the chain screen: one row plays a copy, and changing it leaves the others alone', () => {
  project({ phrases: { 3: { 0: hit, 4: { ...hit, ...fx('RND', 0x22) } } }, chains: { 3: [3, 3, 3, { phrase: 3, tsp: 5 }] }, song: [[0, 0, 3, 0, 0, 0, 0, 0]] });
  const copy = pc.clonePhrase(3, 3);
  assert.equal(copy, 1, 'the lowest number nothing uses');
  assert.deepEqual(pc.getState().tracker.chains[3], [{ phrase: 3, tsp: 0 }, { phrase: 3, tsp: 0 }, { phrase: 3, tsp: 0 }, { phrase: 1, tsp: 5 }]);
  assert.deepEqual(cells(1), cells(3));
  const before = JSON.stringify(cells(3));
  const { patternIndex, slot } = grid.phraseSlot(copy);
  pc.updateStep(patternIndex, 14, { ...EMPTY, ...hit }, slot);
  assert.equal(JSON.stringify(cells(3)), before);
  assert.ok(pc.undo() && pc.undo());
  assert.deepEqual(chainOf(0, 2), [3, 3, 3, 3], 'the copy itself is one undo step');
});

test('CLONE on the song screen: a new chain with the same phrases; DEEP CLONE copies them too, a phrase that comes back once', () => {
  project({ phrases: { 1: { 0: hit }, 2: { 4: hit } }, chains: { 1: [1, 1, { phrase: 2, tsp: -12 }, 1] }, song: [[1, 0, 0, 0, 0, 0, 0, 0], [1, 0, 0, 0, 0, 0, 0, 0]] });
  const same = pc.cloneChain(1, 0);
  assert.equal(grid.songCell(pc.getState().tracker, 0, 0), 1);
  assert.equal(grid.songCell(pc.getState().tracker, 1, 0), same);
  assert.deepEqual(chainOf(1, 0), [1, 1, 2, 1]);
  pc.setChainRow(same, 0, { phrase: 2, tsp: 0 });
  assert.deepEqual(chainOf(0, 0), [1, 1, 2, 1], 'the order of the first one stays');
  const deep = pc.cloneChain(0, 0, true);
  assert.notEqual(deep, same);
  assert.deepEqual(chainOf(0, 0), [3, 3, 4, 3]);
  assert.deepEqual([cells(3), cells(4)], [cells(1), cells(2)]);
  assert.equal(pc.getState().tracker.chains[deep][2].tsp, -12);
  assert.ok(pc.undo());
  assert.deepEqual(chainOf(0, 0), [1, 1, 2, 1]);
});

test('a copy sounds the same: grooves, feel, and every roll of RND, CHA and NTH', async () => {
  const rows = Object.fromEntries(Array.from({ length: 16 }, (_, row) => [row, { ...hit, ...fx('CHA', 0x80), ...(row % 5 === 0 ? { fx2: 'RND', fx2Value: 0x44 } : {}) }]));
  for (const from of [1, 6, 12]) {
    const track = (from + 2) % 8;
    project({ phrases: { [from]: rows, 2: { 0: hit } }, chains: { 1: [from] }, song: [Array.from({ length: 8 }, (_, at) => (at === track ? 1 : 0))], grooves: [undefined, [8, 4]] });
    const at = grid.phraseSlot(from);
    pc.getState().tracker.patterns[at.patternIndex].tracks[at.slot].groove = 1;
    const first = await play(BAR * 8);
    pc.cloneChain(0, track, true);
    assert.notEqual(chainOf(0, track)[0], from);
    assert.ok(first[track].length > 20);
    assert.deepEqual(await play(BAR * 8), first);
  }
});

test('with too few numbers left nothing changes', () => {
  project({ phrases: { 1: { 0: hit } }, chains: { 1: [1, 2] }, song: [[1, 0, 0, 0, 0, 0, 0, 0]] });
  for (let chain = 2, number = 3; number <= 254; chain++) for (let row = 0; row < 16 && number <= 254; row++) pc.setChainRow(chain, row, { phrase: number++, tsp: 0 });
  const before = JSON.stringify(pc.getState().tracker);
  assert.equal(pc.cloneChain(0, 0, true), null);
  assert.equal(pc.fillTrack(0, 4, 4), null);
  assert.equal(JSON.stringify(pc.getState().tracker), before);
  assert.equal(pc.clonePhrase(1, 0), 255);
  assert.equal(pc.clonePhrase(1, 1), null);
});

test('recording on an empty track: 4 bars counted from PLAY, wherever the first hit comes', async () => {
  for (const first of [0, 2, 5]) {
    project({ phrases: { 1: { 0: hit } }, chains: { 1: [1] }, song: [[1, 0, 0, 0, 0, 0, 0, 0]] });
    await record([[first * BAR + 24, 4], [(first + 1) * BAR + 6.5, 4]], { bars: 4 });
    const phrases = chainOf(0, 4);
    assert.deepEqual(phrases, [2, 3, 4, 5]);
    assert.deepEqual(chainOf(0, 0), [1], 'the drums stay as they are');
    const home = ((first % 4) * BAR + 24);
    const next = ((first + 1) % 4) * BAR + 6.5;
    const expected = [home, next, home + 4 * BAR, next + 4 * BAR].sort((a, b) => a - b);
    assert.deepEqual((await play(BAR * 8))[4].map((at) => Math.round(at * 4) / 4), expected);
  }
});

test('an empty song row can be recorded on, and so can an empty chain; every pass goes into the same phrases', async () => {
  project({ chains: { 1: [] }, song: [[1, 0, 0, 0, 0, 0, 0, 0]] });
  const engine = await record([[12, 0], [2 * BAR + 48, 0]], { bars: 2 });
  assert.equal(engine.openRow(0, context.currentTime), null, 'stopped: nothing to record on');
  assert.deepEqual(chainOf(0, 0), [1, 2]);
  assert.deepEqual(cells(1).flatMap((step, row) => (step.instrumentId === null ? [] : [row])), [2, 8]);
  project({ song: [] });
  await record([[0, 3]], { bars: 1, plan: { mode: 'chain', row: 6, track: 3, chainRow: 0 } });
  assert.deepEqual(chainOf(6, 3).length, 1);
});

test('REC BARS leaves alone what was made: hits, a longer chain, a song in place, a chain or phrase used twice, a groove', () => {
  const open = (row, track) => grid.isOpenTrack(pc.getState().tracker, row, track);
  project({
    phrases: { 1: { 0: hit } },
    chains: { 1: [1, 2], 2: [3, 4], 3: [5], 4: [6], 5: [7, 7], 6: [8], 7: [9] },
    song: [[1, 2, 3, 4, 5, 6, 0, 7], [0, 0, 3, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 6, 0, 0]],
  });
  pc.getState().tracker.patterns[1].tracks[0].groove = 2;
  assert.deepEqual(Array.from({ length: 8 }, (_, track) => open(0, track)), [false, true, false, true, false, false, true, false]);
  assert.deepEqual(pc.fillTrack(0, 1, 1), { chain: 2, bars: 2 }, 'two bars made with +PHR stay two');
  assert.throws(() => pc.fillTrack(0, 0, 4));
  assert.deepEqual(chainOf(0, 0), [1, 2]);
});

test('a new project: the track recorded on becomes REC BARS long, the other seven stay one bar', async () => {
  pc.importProjectJson(JSON.parse(NEW_PROJECT));
  await record([[BAR * 3, 0]], { bars: 4 });
  assert.deepEqual(chainOf(0, 0), [1, 9, 10, 11]);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((track) => chainOf(0, track).length), [1, 1, 1, 1, 1, 1, 1]);
  assert.equal(cells(11)[0].instrumentId, 0);
});

test('undo while it plays opens the track again, and the next take lands right', async () => {
  project({ phrases: { 1: { 0: hit } }, chains: { 1: [1] }, song: [[1, 0, 0, 0, 0, 0, 0, 0]] });
  pc.openTake();
  let undone = false;
  await record([[BAR + 12, 4], [BAR * 6 + 36, 4]], { bars: 4, after: (_, now) => {
    if (undone || now < BAR * 3) return;
    undone = true;
    pc.commitTake();
    assert.ok(pc.undo());
    assert.deepEqual(chainOf(0, 4), [], 'the chain goes with its take');
  } });
  pc.closeTake();
  assert.deepEqual(chainOf(0, 4).length, 4);
  assert.deepEqual((await play(BAR * 4))[4], [BAR * 2 + 36]);
});

test('with the whole song in 7/8 the new phrases are too', async () => {
  const seven = [6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 0, 0];
  project({ phrases: { 1: { 0: hit }, 2: { 4: hit } }, chains: { 1: [1], 2: [2] }, song: [[1, 2, 0, 0, 0, 0, 0, 0]], grooves: [undefined, seven] });
  pc.getState().tracker.patterns[0].tracks[0].groove = 1;
  pc.getState().tracker.patterns[0].tracks[1].groove = 1;
  const drums = (await play(84 * 4)).slice(0, 2);
  assert.deepEqual(drums[0], [0, 84, 168, 252]);
  await record([[84 + 18, 4]], { bars: 2 });
  assert.deepEqual(chainOf(0, 4).map((number) => trackOf(number).groove), [1, 1]);
  const all = await play(84 * 4);
  assert.deepEqual(all[4], [84 + 18, 84 * 3 + 18]);
  assert.deepEqual(all.slice(0, 2), drums, 'the drums keep their time');
});
