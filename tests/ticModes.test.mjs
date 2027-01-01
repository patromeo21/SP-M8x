// The M8's TIC modes, THO in a phrase, and UNDO for a sound's own table (owner 2026-12-31).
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
      "export * as playhead from './src/tracker/tablePlayhead.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic', logLevel: 'error',
});
const { trackerBridge, audioEngine, pc, TrackerEngine, grid, playhead } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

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
  for (const sound of fresh.sampler.instruments) Object.assign(sound, { table: null, tableTic: 1 });
  for (const pad of Object.keys(fresh.sampler.padInstruments)) fresh.sampler.padInstruments[pad] = 'ABCDEFGH'.indexOf(pad[0]) * 16 + Number(pad.slice(1)) - 1;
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
    await during(engine, (context.currentTime - 10.08) / TICK);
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
/** A1's own table: row N sets the pitch to N, or `rows`; `tic` = its TIC. */
function own(tic, rows = Array.from({ length: 16 }, (_, row) => ({ pitch: row, volume: null }))) {
  rows.forEach((cells, row) => cells && pc.updatePadTableStep('A1', row, cells));
  pc.setPadTableTic('A1', tic);
}
const first = (track = 0) => hits.filter((item) => item.track === track).map((item) => pitches(item, 1)[0]?.[1] ?? null);
const every = (gap, more = () => ({})) => Object.fromEntries(Array.from({ length: 16 / gap }, (_, k) => [k * gap, { ...hit, ...more(k) }]));

test('TIC 00: every hit plays the next row and stays on it; PLAY starts at the top', async () => {
  project({ phrases: { 1: every(4) }, ...one });
  own(0);
  await play(96 * 5);
  assert.deepEqual(first().slice(0, 20), [...Array(16).keys(), 0, 1, 2, 3], 'wraps after the last row');
  assert.ok(hits.every((item) => item.mods.length === 1), 'one row a hit');
  await play(96);
  assert.deepEqual(first().slice(0, 2), [0, 1]);
});

test('TIC 00: a THO in the table takes no time, a HOP moves its own column', async () => {
  project({ phrases: { 1: every(2) }, ...one });
  own(0, [{ pitch: 1, fx2: 'PAN', fx2Value: 1 }, { pitch: 2, fx2: 'PAN', fx2Value: 2 }, { pitch: 3, fx2Flow: { code: 'HOP', value: 1, count: 0 } }, { pitch: 4 }, { fx1Flow: { code: 'THO', value: 1 } }]);
  await play(96);
  assert.deepEqual(first().slice(0, 6), [1, 2, 3, 4, 1, 2]);
  const pans = hits.map(({ mods }) => mods.find(({ sound }) => sound?.pan)?.sound.pan).map((pan) => pan && Math.round(pan * 64));
  assert.deepEqual(pans.slice(0, 5), [1, 2, 1, 2, 1]);
});

test('TIC FC, FD and FE: octave, velocity and note pick the row', async () => {
  const note = (name) => ({ ...hit, note: name });
  project({ phrases: { 1: { 0: note('C-4'), 2: note('B-4'), 4: note('C-5'), 6: note('C-3') } }, ...one });
  own(0xfc);
  await play(48);
  assert.deepEqual(first().slice(0, 4), [4, 4, 5, 3]);
  project({ phrases: { 1: { 0: { ...hit, velocity: 127 }, 2: { ...hit, velocity: 64 }, 4: { ...hit, velocity: 63 }, 6: { ...hit, velocity: 1 } } }, ...one });
  own(0xfd);
  await play(48);
  assert.deepEqual(first().slice(0, 4), [15, 8, 7, 0]);
  const notes = { 0: note('C-4'), 2: note('D-4'), 4: note('B-4'), 6: note('C-5'), 8: note('D-3') };
  project({ phrases: { 1: notes }, ...one });
  own(0xfe);
  await play(60);
  assert.deepEqual(first().slice(0, 5), [0, 2, 11, 12, 6], '16 rows, C-4 on the first');
  // The manual's tip: HOP 00 on row 0C leaves 12 rows, one a note, in every octave. N goes with FX1.
  pc.updatePadTableStep('A1', 12, { fx1Flow: { code: 'HOP', value: 1, count: 0 } });
  await play(60);
  assert.deepEqual(first().slice(0, 5), [0, 2, 11, 0, 2]);
  // A chain's transpose moves the note.
  project({ phrases: { 1: notes }, chains: { 1: [{ phrase: 1, tsp: 1 }] }, song: one.song });
  own(0xfe);
  await play(60);
  assert.deepEqual(first().slice(0, 3), [1, 3, 12]);
});

test('TIC FF: 200 rows a second at any tempo', async () => {
  project({ phrases: { 1: { 0: hit } }, ...one });
  own(0xff);
  await play(20);
  assert.deepEqual(hits[0].mods.slice(0, 4).map(({ offset }) => Math.round(offset * 1e6) / 1000), [0, 5, 10, 15]);
});

test('a TIC on the last row is the column\'s speed from the start', async () => {
  project({ phrases: { 1: { 0: hit } }, ...one });
  own(1, Array.from({ length: 16 }, (_, row) => ({ pitch: row, ...(row < 15 ? { fx2: 'PAN', fx2Value: row + 1 } : { fx2Flow: { code: 'TIC', value: 6 } }) })));
  await play(30);
  const at = (key) => hits[0].mods.filter((item) => key === 'pan' ? item.sound : item.semitoneOffset !== undefined).slice(0, 3).map(({ offset }) => Math.round(offset / TICK));
  assert.deepEqual([at('pan'), at('pitch')], [[0, 6, 12], [0, 1, 2]]);
});

test('THO in a phrase starts the hit\'s table at a row; with TIC 00 the next hits go on from there', async () => {
  project({ phrases: { 1: { 0: { ...hit, fx2: 'THO', fx2Value: 5 }, 8: hit } }, ...one });
  own(2);
  await play(90);
  assert.deepEqual(pitches(hits[0]), [[0, 5], [2, 6], [4, 7]]);
  assert.deepEqual(pitches(hits[1])[0], [0, 0], 'that hit only');
  project({ phrases: { 1: every(4, (k) => (k === 2 ? { fx: 'THO', fxValue: 9 } : {})) }, ...one });
  own(0);
  await play(96);
  assert.deepEqual(first().slice(0, 4), [0, 1, 9, 10]);
});

test('TBX: THO beside it picks its first row; TIC 00 beside it moves it by hits, TIC FD by velocity', async () => {
  project({ phrases: { 1: every(4) }, ...one });
  const id = stairs();
  put(1, 0, { tableId: id, fx: 'THO', fxValue: 4 });
  await play(96);
  assert.deepEqual(first().slice(0, 4), [4, 8, 12, 0], 'a row a step from row 4');
  put(1, 0, { tableId: id, fx: 'TIC', fxValue: 0 });
  await play(96 * 2);
  assert.deepEqual(first().slice(0, 8), [0, 1, 2, 3, 0, 1, 2, 3], 'from its top at every TBX');
  put(1, 0, { tableId: id, fx: 'TIC', fxValue: 0, fx2: 'THO', fx2Value: 6 });
  await play(96);
  assert.deepEqual(first().slice(0, 4), [6, 7, 8, 9]);
  put(1, 0, { tableId: id, fx: 'TIC', fxValue: 0xfd, fx2: '', velocity: 8 });
  put(1, 4, { velocity: 40 });
  await play(96);
  assert.deepEqual(first().slice(0, 3), [1, 5, 15]);
});

test('TIC 00: a PAUSE and a tempo change lose no row, and RET re-hits stay on theirs', async () => {
  project({ phrases: { 1: every(1) }, ...one });
  own(0);
  await play(300);
  const plain = first();
  await play(300, SONG, (() => { let done = false; return (engine, at) => { if (at > 50 && !done) { done = true; engine.setBpm(BPM + 20); } }; })());
  assert.deepEqual(first().slice(0, 40), plain.slice(0, 40));
  const during = (() => { let stage = 0; return (engine, at) => { if (at > 50 && stage === 0) { stage = 1; engine.pause(); } else if (at > 90 && stage === 1) { stage = 2; return engine.resume(); } }; })();
  await play(300, SONG, during);
  assert.deepEqual(first().slice(0, 30), plain.slice(0, 30));
  project({ phrases: { 1: every(4, () => ({ fx: 'RET', fxValue: 3 })) }, ...one });
  own(0);
  await play(48);
  assert.deepEqual(first().slice(0, 4), [0, 0, 1, 1]);
});

test('saved TIC FC, FD and FE become FB once, everywhere; new ones are the modes', () => {
  project({ phrases: { 1: { 0: { ...hit, fx: 'TIC', fxValue: 0xfe }, 1: { ...hit, fx2: 'TIC', fx2Value: 9 } } }, ...one });
  const id = stairs([{ fx1Flow: { code: 'TIC', value: 0xfc } }]);
  own(0xfd, [{ fx3Flow: { code: 'TIC', value: 0xfd } }]);
  const save = JSON.parse(JSON.stringify(pc.getState()));
  const read = () => [pc.getPadInstrument('A1').tableTic, pc.getPadInstrumentTable('A1').steps[0].fx3Flow.value, pc.getTables().find((table) => table.id === id).steps[0].fx1Flow.value,
    pc.getState().tracker.patterns[0].tracks[0].steps[0].fxValue, pc.getState().tracker.patterns[0].tracks[0].steps[1].fx2Value];
  pc.importProjectJson(structuredClone(save));
  assert.deepEqual(read(), [0xfd, 0xfd, 0xfc, 0xfe, 9]);
  save.settings.commandSet = 'm8-v6';
  pc.importProjectJson(save);
  assert.deepEqual(read(), [0xfb, 0xfb, 0xfb, 0xfb, 9]);
});

test('UNDO and REDO cover a sound\'s own table and its TIC, FILL included; the rest of the sound stays', () => {
  project({ phrases: {}, ...one });
  const rows = () => pc.getPadInstrumentTable('A1')?.steps.slice(0, 3).map(({ pitch }) => pitch) ?? null;
  pc.updatePadTableStep('A1', 0, { pitch: 1 });
  pc.updatePadTableStep('A1', 2, { pitch: 5 });
  pc.editTableRows({ padId: 'A1' }, [[1, { pitch: 3 }]]);
  pc.setPadTableTic('A1', 6);
  pc.getPadInstrument('A1').volume = 0.4;
  pc.undo();
  assert.equal(pc.getPadInstrument('A1').tableTic, 1);
  pc.undo();
  assert.deepEqual(rows(), [1, null, 5]);
  pc.undo(); pc.undo();
  assert.equal(pc.getPadInstrumentTable('A1'), null);
  assert.equal(pc.getPadInstrument('A1').volume, 0.4);
  for (let k = 0; k < 4; k++) pc.redo();
  assert.deepEqual([rows(), pc.getPadInstrument('A1').tableTic], [[1, 3, 5], 6]);
});

test('a slide of an FX value is one undo step, in a table and in a phrase', () => {
  project({ phrases: {}, ...one });
  pc.updatePadTableStep('A1', 0, { fx: 'LPF', fxValue: 0 });
  for (let value = -1; value >= -60; value--) { pc.beginSlide(); pc.updatePadTableStep('A1', 0, { fxValue: value }); }
  pc.endSlide();
  for (let value = 1; value <= 40; value++) { pc.beginSlide(); put(1, 0, { fx: 'LPF', fxValue: value }); }
  pc.endSlide();
  pc.undo();
  assert.equal(pc.getPadInstrumentTable('A1').steps[0].fxValue, -60);
  pc.undo();
  assert.equal(pc.getPadInstrumentTable('A1').steps[0].fxValue, 0);
});

test('UNDO never puts an old sound\'s table on a new sound', () => {
  project({ phrases: {}, ...one });
  pc.updatePadTableStep('A2', 0, { pitch: 7 });
  pc.updatePadTableStep('A1', 0, { pitch: 1 });
  pc.setBpm(100);
  pc.copyPadSound('A1', 'A2');
  pc.undo();
  assert.notEqual(pc.getState().settings.bpm, 100, 'COPY is no step of its own, as before');
  assert.equal(pc.getPadInstrumentTable('A2').steps[0].pitch, 1);
  pc.resetPadSound('A1');
  while (pc.undo());
  assert.equal(pc.getPadInstrumentTable('A1'), null);
  assert.equal(pc.getPadInstrumentTable('A2').steps[0].pitch, 1);
});
