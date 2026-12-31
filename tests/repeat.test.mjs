// REP and RTO (owner 2026-12-31, as on the M8): a command and a REP make a ramp, in a phrase and in a table.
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
let moves = [];
let sends = [];
let mixes = [];
const BPM = 90;
const TICK = 60 / BPM / 24;
Object.assign(audioEngine, {
  initialize: async () => context, getContext: () => context, stopAllVoices() { hits = hits.filter((hit) => hit.time <= context.currentTime); },
  scheduleMetronomeClick() {}, cancelMetronomeClicks() {}, getPadBuffer: () => ({ length: 48000, sampleRate: 48000, duration: 1 }), hasVoice: () => true,
  stopVoice(id) { hits = hits.filter((hit) => hit.id !== id || hit.time <= context.currentTime); }, killVoiceAt() {}, releaseVoiceAt() {},
  stopVoiceAt() {}, changeVoiceAt(id, time, change) { moves.push({ id, time, change }); return true; },
  scheduleSendDelayChange(change, time) { sends.push([time, change]); }, scheduleMixerChange(change, time) { mixes.push([time, change]); }, releaseTrackGatedVoicesAt() {},
  triggerPad(pad, options) { const id = `v${++voices}`; hits.push({ id, pad, time: options.scheduledTime, track: options.trackIndex, mods: options.modulation ?? [], options, table: (options.modulation ?? []).map(({ offset }) => Math.round((offset / TICK) * 1000) / 1000) }); return id; },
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
  hits = []; moves = []; sends = []; mixes = [];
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


const at = (time) => Math.round(((time - 10.08) / TICK) * 1000) / 1000;
const put = (number, row, cells) => { const { patternIndex, slot } = grid.phraseSlot(number); pc.updateStep(patternIndex, row, cells, slot); };
const all = (cells = {}) => Object.fromEntries(Array.from({ length: 16 }, (_, row) => [row, { ...hit, ...(cells[row] ?? {}) }]));
const song = (phrases, chain = [1]) => project({ phrases, chains: { 1: chain }, song: [[1, 0, 0, 0, 0, 0, 0, 0]] });
/** The LPF cell value a cutoff stands for, with the sound's own filter at `own` Hz. */
const cell = (hz, own = 20000) => Math.round(Math.log2(hz / own) * 32 * 100) / 100;
const cutoffs = () => hits.slice().sort((a, b) => a.time - b.time).map((item) => cell(item.options.lowpassHz));
const steps = (from, by, count) => Array.from({ length: count }, (_, k) => from + by * k);
const near = (a, b, note) => assert.ok(Math.abs(a - b) < 1e-3, `${note ?? ''} ${a} is not ${b}`);

test('LPF and one REP open the filter over the bar, a hit at a time, and the command starts it over', async () => {
  song({ 1: all({ 0: fx('LPF', -127), 1: fx('REP', 8) }) });
  await play(192);
  assert.deepEqual(cutoffs().slice(0, 32), [...steps(-127, 8, 16), ...steps(-127, 8, 16)]);
});

test('REP goes on over the next phrase; REP 00 or another command stops it; RTO is where it stays', async () => {
  song({ 1: all({ 0: fx('LPF', -120), 1: fx('REP', 4) }), 2: all({ 8: fx('REP', 0) }) }, [1, 2]);
  await play(192);
  assert.deepEqual(cutoffs().slice(0, 32), [...steps(-120, 4, 24), ...Array(8).fill(0)]);
  song({ 1: all({ 0: fx('LPF', -127), 1: fx('REP', 16), 2: fx('RTO', -40), 12: fx('RES', 10) }) });
  await play(96);
  assert.deepEqual(cutoffs().slice(0, 16), [-127, -111, -95, -79, -63, -47, ...Array(6).fill(-40), 0, 0, 0, 0]);
  song({ 1: all({ 0: fx('LPF', -16), 1: fx('REP', -32) }) });
  await play(96);
  assert.deepEqual(cutoffs().slice(0, 6), [-16, -48, -80, -112, -127, -127], 'down, and never past the command\'s end');
  song({ 1: all({ 1: fx('REP', 8), 2: fx('RTO', 8) }) });
  await play(96);
  assert.deepEqual(cutoffs().slice(0, 16), Array(16).fill(0), 'with no command before it, nothing happens');
});

test('under one long sound the filter moves every tick, counted from the sound\'s own filter', async () => {
  for (const own of [20000, 200]) {
    song({ 1: { 0: { ...hit, ...fx('LPF', -127) }, 1: fx('REP', 8) } });
    pc.setPadLowpass('A1', own);
    await play(96);
    const started = hits[0].options.lowpassHz;
    const heard = moves.filter(({ time }) => at(time) < 95.5).sort((a, b) => a.time - b.time).map(({ time, change }) => [at(time), started * 2 ** change.sound.lowpassOctaves]);
    const wanted = (tick) => Math.max(80, own * 2 ** ((-127 + 8 * Math.floor(tick / 6) + Math.trunc((8 * (tick % 6)) / 6)) / 32));
    assert.equal(heard[0][0], 6);
    assert.equal(heard.length, 90, 'from REP\'s row on, once a tick');
    for (const [tick, hz] of heard) near(hz, wanted(tick), `tick ${tick}`);
  }
  pc.setPadLowpass('A1', 20000);
});

test('pitch climbs in whole notes, volume and pan too, and three lanes keep their own ramps', async () => {
  song({ 1: all({ 0: { fx: 'PIT', fxValue: 0, fx2: 'VOL', fx2Value: -100, fx3: 'PAN', fx3Value: -60 }, 1: { fx: 'REP', fxValue: 1, fx2: 'REP', fx2Value: 5, fx3: 'REP', fx3Value: 8 } }) });
  await play(96);
  const got = hits.slice().sort((a, b) => a.time - b.time).slice(0, 16).map(({ options }) => options);
  assert.deepEqual(got.map(({ semitoneOffset }) => semitoneOffset), steps(got[0].semitoneOffset, 1, 16));
  got.forEach(({ volume, pan }, k) => { near(volume, Math.max(0, got[0].volume + (5 * k) / 127), 'vol'); near(pan, Math.min(1, (-60 + 8 * k) / 64), 'pan'); });
  song({ 1: { 0: { ...hit, ...fx('PIT', 0) }, 1: fx('REP', 1) } });
  await play(96);
  assert.deepEqual(moves.map(({ time, change }) => [at(time), change.sound.semitones]).slice(0, 15), steps(1, 1, 15).map((n) => [n * 6, n]));
});

test('recorded hits, a held-back REP and RND: the lane is read as the hit plays it', async () => {
  const event = { id: 'a', note: 'C-4', padId: 0, instrumentId: 0, velocity: 100, subTickOffset: 0, playMode: 'one-shot', sliceStartFrame: 0, sliceEndFrame: 48000, isReversed: false };
  song({ 1: all() });
  for (let row = 0; row < 16; row++) put(1, row, { events: [{ ...event, id: `e${row}`, ...(row === 0 ? fx('LPF', -127) : row === 1 ? fx('REP', 8) : {}) }] });
  await play(96);
  assert.deepEqual(cutoffs().slice(0, 16), steps(-127, 8, 16));
  song({ 1: all({ 0: fx('LPF', -127), 1: { ...fx('REP', 8), fx2: 'CHA', fx2Value: 0xff }, 5: { fx2: 'CHA', fx2Value: 0x0f } }) });
  await play(96);
  assert.deepEqual(cutoffs().slice(0, 15), steps(-127, 8, 16).filter((_, row) => row !== 5), 'a hit that sits out does not hold the ramp up');
});

test('the shared delay and the DJ filter ramp too', async () => {
  song({ 1: { 0: fx('VDE', 0), 1: fx('REP', 12), 2: fx('RTO', 60) } });
  await play(96);
  const last = sends.filter(([time]) => at(time) < 95).at(-1)[1];
  assert.equal(last.ret, 60);
  assert.ok(sends.filter(([time]) => at(time) > 6 && at(time) < 12).length === 5);
  song({ 1: { 0: fx('DJC', 128), 1: fx('REP', 16), 2: fx('RTO', 224) } });
  await play(96);
  assert.equal(mixes.filter(([time]) => at(time) < 95).at(-1)[1].djCut, 224, 'RTO reaches past 7F');
});

test('pause, resume and a tempo change leave the ramp where it was', async () => {
  for (const change of ['pause', 'tempo', 'both']) {
    song({ 1: all({ 0: fx('LPF', -127), 1: fx('REP', 8) }) });
    hits = []; moves = [];
    context.currentTime = 10;
    const engine = new TrackerEngine(BPM);
    await engine.start(BPM, false, SONG);
    const go = (seconds) => { for (let step = 0; step < seconds / 0.025; step++) { context.currentTime += 0.025; interval?.(); } };
    go(0.9);
    if (change === 'tempo') engine.setBpm(140);
    else { engine.pause(); context.currentTime += 3; if (change === 'both') engine.setBpm(140); await engine.resume(); }
    go(2);
    engine.stop();
    const got = cutoffs();
    assert.ok(got.length > 16, change);
    got.forEach((value, k) => assert.equal(value, -127 + 8 * (k % 16), `${change} hit ${k}`));
  }
});

test('after the LOOPER the ramp is where it would have been without it', async () => {
  const cells = { 0: fx('LPF', -127), 1: fx('REP', 1) };
  song({ 1: all(cells), 2: all() }, [1, 2]);
  await play(192, SONG);
  const plain = new Map(hits.map((item) => [Math.round(at(item.time)), cell(item.options.lowpassHz)]));
  song({ 1: all(cells), 2: all() }, [1, 2]);
  let on = 0;
  await play(192, SONG, (engine, tick) => {
    if (on === 0 && tick > 40) { engine.startRmx('MST', 2); on = 1; } else if (on === 1 && tick > 88) { engine.stopRmx(); on = 2; }
  });
  const after = hits.filter((item) => at(item.time) > 108 && at(item.time) < 190);
  assert.ok(after.length > 10);
  for (const item of after) assert.equal(cell(item.options.lowpassHz), plain.get(Math.round(at(item.time))), `tick ${at(item.time)}`);
});

const table = (rows, length = 16) => { const id = pc.createTable(0); Object.entries(rows).forEach(([row, cells]) => pc.updateTableStep(id, Number(row), { pitch: null, volume: null, ...cells })); pc.setTableLength(id, length); return id; };
const lowpass = (item) => item.mods.filter(({ sound }) => sound?.lowpassOctaves !== undefined).map(({ offset, sound }) => [Math.round((offset / TICK) * 1000) / 1000, Math.round(sound.lowpassOctaves * 32)]);

test('a TBX with REP is one sweep over the bar: every hit starts where it is, and it moves on under the hit', async () => {
  song({ 1: all() });
  put(1, 0, { tableId: table({ 0: fx('LPF', -127), 1: fx('REP', 8) }) });
  await play(192);
  const heard = hits.slice().sort((a, b) => a.time - b.time);
  heard.slice(0, 32).forEach((item, k) => assert.deepEqual(lowpass(item)[0], [0, -127 + 8 * (k % 16)], `hit ${k}`));
  assert.deepEqual(lowpass(heard[4]).slice(0, 8), [[0, -95], [1, -94], [2, -93], [3, -91], [4, -90], [5, -89], [6, -87], [7, -86]]);
});

test('a hit in the middle of a table row starts in the middle of its ramp', async () => {
  song({ 1: all() });
  put(1, 0, { tableId: table({ 0: fx('LPF', -120), 1: fx('REP', 24) }), fx: 'TIC', fxValue: 24 });
  await play(96);
  const heard = hits.slice().sort((a, b) => a.time - b.time);
  assert.deepEqual(heard.slice(0, 12).map((item) => lowpass(item)[0][1]), [-120, -120, -120, -120, -96, -90, -84, -78, -72, -66, -60, -54]);
});

test('in a table: RTO holds, a HOP holds, the first row starts it over, and the other columns do not care', async () => {
  song({ 1: { 0: hit } });
  put(1, 0, { tableId: table({ 0: { fx: 'LPF', fxValue: -64, fx2: 'PAN', fx2Value: 0 }, 1: { fx: 'REP', fxValue: 8, fx2: 'REP', fx2Value: 2 }, 2: { fx2: 'RTO', fx2Value: 5 }, 3: { fx1Flow: { code: 'HOP', value: 4 } } }, 8), fx: 'TIC', fxValue: 1 });
  await play(96);
  assert.deepEqual(lowpass(hits[0]).slice(0, 4), [[0, -64], [1, -56], [2, -48]].concat(lowpass(hits[0]).slice(3, 4)));
  assert.equal(lowpass(hits[0]).length, 3, 'the HOP to itself holds the filter');
  const pans = hits[0].mods.filter(({ sound }) => sound?.pan !== undefined).map(({ offset, sound }) => [Math.round(offset / TICK), Math.round(sound.pan * 64)]);
  assert.deepEqual(pans.slice(0, 10), [[0, 0], [1, 2], [2, 4], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 0], [9, 2]]);
});

test('REP and RTO keep their signs when a project is saved and opened again', () => {
  song({ 1: { 0: { fx: 'REP', fxValue: -200, fx2: 'RTO', fx2Value: 300, fx3: 'REP', fx3Value: -8 } } });
  pc.importProjectJson(JSON.parse(JSON.stringify(pc.getState())));
  const step = pc.getState().tracker.patterns[0].tracks[0].steps[0];
  assert.deepEqual([step.fx, step.fxValue, step.fx2, step.fx2Value, step.fx3, step.fx3Value], ['REP', -127, 'RTO', 255, 'REP', -8]);
});
