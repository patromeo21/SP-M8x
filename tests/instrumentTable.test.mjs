import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

globalThis.window ??= {};
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const bundle = await build({
  stdin: {
    contents: [
      "export { audioEngine } from './src/audio/audioEngine.ts';",
      "export { projectController, freeTableNumber, freeTableLabel, MAX_FREE_TABLES } from './src/project/projectController.ts';",
      "export { trackerBridge } from './src/tracker/trackerBridge.ts';",
      "export * from './src/tracker/tableModulation.ts';",
      "export * as playhead from './src/tracker/tablePlayhead.ts';",
      "export * as variation from './src/tracker/variation.ts';",
      "export * as tableUsage from './src/tracker/tableUsage.ts';",
      "export { validateInstrumentTable } from './src/project/instruments.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node',
});
const {
  audioEngine, projectController, trackerBridge,
  buildInstrumentTableModulation, mergeVoiceModulation, noteWindowSeconds, tableRowToModulation, toVoiceFxCommand,
  MAX_TABLE_CHANGES_PER_NOTE, playhead, freeTableNumber, freeTableLabel, MAX_FREE_TABLES, variation, tableUsage,
  validateInstrumentTable,
} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const row = (pitch = null, volume = null, extra = {}) => ({ pitch, volume, ...extra });
const near = (a, b) => Math.abs(a - b) < 1e-9;

test('a TRIG table starts at row 0 on the note and advances every TIC ticks (Stage 4.4b)', () => {
  const instrument = { tableTic: 2, table: { start: 'trig', steps: [row(12), row(), row(-5)] } };
  const changes = buildInstrumentTableModulation(instrument, 0.01, 0.2);
  assert.deepEqual(changes.map((c) => [Math.round(c.offset * 1000) / 1000, c.semitoneOffset]),
    [[0, 12], [0.04, -5], [0.06, 12], [0.1, -5], [0.12, 12], [0.16, -5], [0.18, 12]],
    'empty rows add nothing and the table wraps at its end');
  assert.ok(changes.every((c) => c.offset < 0.2), 'nothing is scheduled past the note window');
  const fastest = buildInstrumentTableModulation({ tableTic: 1, table: { start: 'trig', steps: [row(7)] } }, 0.01, 0.035);
  assert.deepEqual(fastest.map((c) => Math.round(c.offset * 1000)), [0, 10, 20, 30], 'TIC 1 is one row per tick');
});

test('GRID is gone: a table saved as GRID loads as TRIG and starts at row 0 on every note (2026-12-08)', () => {
  const loaded = validateInstrumentTable({ start: 'grid', steps: [row(12), row(), row(-5)] });
  assert.equal(loaded.start, 'trig', 'old GRID tables convert on load');
  assert.equal(validateInstrumentTable({ steps: [row(1)] }).start, 'trig', 'tables saved before Stage 4.4 (no start) load as TRIG too');
  assert.throws(() => validateInstrumentTable({ start: 'free', steps: [] }), /TRIG/);
  const changes = buildInstrumentTableModulation({ tableTic: 2, table: loaded }, 0.01, 0.1);
  assert.deepEqual([changes[0].offset, changes[0].semitoneOffset], [0, 12], 'row 0 plays at the note, whatever the song position');
});

test('table rows convert like track table rows, and edge cases stay quiet (Stage 4.4b)', () => {
  const tick = 0.08;
  // Step 6b: PM retired; the FX3 punch-in here is BC (the degrade).
  const change = tableRowToModulation(row(3, 127, { subTickOffset: 4, fx: 'ECH', fxValue: 40, fx3: 'BC', fx3Value: 9 }), 0.5, tick);
  assert.ok(near(change.offset, 0.5 + (4 * tick) / 8), 'microtiming moves the row within its tick');
  assert.deepEqual([change.semitoneOffset, change.volume, change.fx, change.punchIn],
    [3, 1, { code: 'DL', value: 40 }, { code: 'BC', value: 9 }]);
  assert.equal(tableRowToModulation(row(), 0, tick), null, 'an empty row changes nothing');
  assert.equal(tableRowToModulation(undefined, 0, tick), null);
  assert.ok(tableRowToModulation(row(1, null, { subTickOffset: -8 }), 0, tick).offset >= 0, 'offsets never go negative');
  assert.equal(buildInstrumentTableModulation({ tableTic: 1, table: null }, 0.01, 1), undefined, 'no table, no changes');
  assert.equal(buildInstrumentTableModulation({ tableTic: 1, table: { start: 'trig', steps: [] } }, 0.01, 1), undefined);
  assert.equal(buildInstrumentTableModulation({ tableTic: 1, table: { start: 'trig', steps: [row(1)] } }, 0.01, 0), undefined, 'no window, no changes');
  const long = buildInstrumentTableModulation({ tableTic: 1, table: { start: 'trig', steps: [row(1)] } }, 0.001, 60);
  assert.equal(long.length, MAX_TABLE_CHANGES_PER_NOTE, 'a held note on a short table is capped');
  assert.deepEqual(mergeVoiceModulation(undefined, undefined), undefined);
  assert.deepEqual(mergeVoiceModulation([{ offset: 0 }], undefined), [{ offset: 0 }]);
  assert.deepEqual(mergeVoiceModulation([{ offset: 0 }], [{ offset: 1 }]), [{ offset: 0 }, { offset: 1 }]);
});

test('the note window is the play length, or the cap for loops and held gates (Stage 4.4b)', () => {
  assert.equal(noteWindowSeconds(2, 0, false), 2);
  assert.ok(near(noteWindowSeconds(2, 12, false), 1), 'an octave up halves the length');
  assert.equal(noteWindowSeconds(2, 0, true), 60);
  assert.equal(noteWindowSeconds(500, 0, false), 60);
  assert.equal(noteWindowSeconds(-1, 0, false), 0);
});

test('phrase notes run the instrument table from the note start (Stage 4.4b)', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    getPadInstrument: projectController.getPadInstrument, getState: projectController.getState,
  };
  const triggered = [];
  const instrument = {
    volume: 1, fineTune: 0, pan: 0, lowpassHz: 20000, highpassHz: 20, resonance: 0, modSlots: [], tableTic: 2,
    table: { start: 'trig', steps: [row(12), row(), row(-5)] },
  };
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 100, sampleRate: 100, duration: 1 });
    audioEngine.triggerPad = (padId, options) => { triggered.push(options); return 'voice'; };
    projectController.getPadInstrument = () => instrument;
    projectController.getState = () => ({ settings: { bpm: 120, activePatternIndex: 0 }, sampler: { pads: { A1: {} } }, tracker: { tables: [] } });
    trackerBridge.setPadSettingsProvider(() => ({}));
    const tick = 0.125 / 6; // M8 ticks: 6 per step since Stage 6 step 3a (was 8)
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4' }, 1, 0, undefined, 0.125, false, 1);
    const changes = triggered[0].modulation;
    assert.deepEqual(changes.slice(0, 3).map((c) => [Math.round(c.offset / tick), c.semitoneOffset]), [[0, 12], [4, -5], [6, 12]],
      'a TRIG table starts at row 0 whatever step the note is on');
    assert.ok(changes.at(-1).offset < 1, 'rows stop at the end of the 1 s sample');

    // GRID was removed 2026-12-08: a note later in the phrase still starts the table at row 0.
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4' }, 5, 0, undefined, 0.125, false, 1);
    assert.deepEqual(triggered[1].modulation.slice(0, 3).map((c) => [Math.round(c.offset / tick), c.semitoneOffset]), [[0, 12], [4, -5], [6, 12]],
      'a note on step 6 also starts at row 0');

    instrument.table = null;
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4' }, 1, 0, undefined, 0.125, false, 1);
    assert.equal(triggered[2].modulation, undefined, 'an instrument without a table plays as before');
  } finally {
    Object.assign(audioEngine, { getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad });
    Object.assign(projectController, { getPadInstrument: originals.getPadInstrument, getState: originals.getState });
    trackerBridge.setPadSettingsProvider(null);
  }
});

test('note-start BND selects FX1 before FX2 and uses the phrase glide', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    getPadInstrument: projectController.getPadInstrument, getState: projectController.getState,
  };
  const hits = [];
  const instrument = { volume: 1, fineTune: 25, pan: 0, lowpassHz: 20000, highpassHz: 20, resonance: 0, modSlots: [], tableTic: 1, table: null };
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 200, sampleRate: 100, duration: 2 });
    audioEngine.triggerPad = (_padId, options) => { hits.push(options); return `bend-${hits.length}`; };
    projectController.getPadInstrument = () => instrument;
    projectController.getState = () => ({ settings: { bpm: 120, activePatternIndex: 0 }, sampler: { pads: { A1: {} } }, tracker: { tables: [] } });
    trackerBridge.setPadSettingsProvider(() => ({ pitch: 2 }));
    const play = (step) => trackerBridge.triggerEvent({ instrumentId: 0, note: 'D-4', ...step }, 1, 0, undefined, 0.125);
    play({ fx: 'BND', fxValue: 12, fx2: 'PIT', fx2Value: 3, fx3: 'FIN', fx3Value: -50 });
    play({ fx2: 'BND', fx2Value: -12 });
    play({ fx: 'BND', fxValue: 12, fx2: 'BND', fx2Value: -12 });
    assert.deepEqual(hits.map((hit) => hit.bend), [
      { semitones: 12, glide: 0.0625 },
      { semitones: -12, glide: 0.0625 },
      { semitones: 12, glide: 0.0625 },
    ]);
    assert.equal(hits[0].semitoneOffset, 7, 'pad + note + PIT form the starting pitch');
    assert.equal(hits[0].fineTuneCents, -25, 'instrument fine tune and phrase FIN combine');
  } finally {
    Object.assign(audioEngine, { getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad });
    Object.assign(projectController, { getPadInstrument: originals.getPadInstrument, getState: originals.getState });
    trackerBridge.setPadSettingsProvider(null);
  }
});

test('LEN hides rows without deleting them and old tables keep playing every row (Stage 4.4c)', () => {
  const rows = [row(12), row(), row(-5), row(7)];
  const hidden = buildInstrumentTableModulation({ tableTic: 1, table: { start: 'trig', length: 2, steps: rows } }, 0.01, 0.045);
  assert.deepEqual(hidden.map((c) => [Math.round(c.offset * 1000), c.semitoneOffset]), [[0, 12], [20, 12], [40, 12]],
    'a 2-row table wraps after row 1 and never plays rows 2 and 3');
  const longer = buildInstrumentTableModulation({ tableTic: 1, table: { start: 'trig', length: 4, steps: rows } }, 0.01, 0.035);
  assert.deepEqual(longer.map((c) => c.semitoneOffset), [12, -5, 7], 'lengthening brings the hidden rows back');
  const padded = buildInstrumentTableModulation({ tableTic: 1, table: { start: 'trig', length: 16, steps: [row(9)] } }, 0.01, 0.2);
  assert.deepEqual(padded.map((c) => Math.round(c.offset * 1000)), [0, 160], 'empty rows up to LEN keep the wrap at LEN, not at the last filled row');
  const old = buildInstrumentTableModulation({ tableTic: 1, table: { start: 'trig', steps: rows } }, 0.01, 0.035);
  assert.deepEqual(old.map((c) => c.semitoneOffset), [12, -5, 7], 'a table with no length plays all its rows');
});

test('the controller keeps LEN, extends it when a later row is edited and survives a reload (Stage 4.4c)', async () => {
  assert.equal(projectController.getPadInstrumentTable('A1'), null, 'no table until a row is edited');
  projectController.updatePadTableStep('A1', 3, { pitch: 5 });
  assert.equal(projectController.getPadInstrumentTable('A1').length, 16, 'a new table is 16 rows');
  projectController.updatePadTableStep('A1', 20, { pitch: -2 });
  assert.equal(projectController.getPadInstrumentTable('A1').length, 32, 'editing row 20 extends LEN to the next 16');
  projectController.setPadTableLength('A1', 8);
  const table = projectController.getPadInstrumentTable('A1');
  assert.equal(table.length, 8);
  assert.equal(table.steps[20].pitch, -2, 'shortening keeps the hidden rows');
  projectController.setPadTableLength('A1', 32);
  assert.equal(projectController.getPadInstrumentTable('A1').steps[20].pitch, -2, 'lengthening again brings them back');
  for (const bad of [0, 513, 1.5, NaN]) assert.throws(() => projectController.setPadTableLength('A1', bad), /Table length/);
  assert.equal(projectController.getPadInstrumentTable('A1').length, 32, 'a refused length changes nothing');
});

test('two pads on one step each run their own table (Stage 4.4c)', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    getPadInstrument: projectController.getPadInstrument, getState: projectController.getState,
  };
  const triggered = [];
  const make = (tableTic, pitch) => ({
    volume: 1, fineTune: 0, pan: 0, lowpassHz: 20000, highpassHz: 20, resonance: 0, modSlots: [], tableTic,
    table: { start: 'trig', length: 4, steps: [row(pitch), row(), row(), row()] },
  });
  const byPad = { A1: make(2, 12), A2: make(1, -7) };
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 100, sampleRate: 100, duration: 1 });
    audioEngine.triggerPad = (padId, options) => { triggered.push({ padId, options }); return 'voice'; };
    projectController.getPadInstrument = (padId) => byPad[padId];
    projectController.getState = () => ({ settings: { bpm: 120, activePatternIndex: 0 }, sampler: { pads: { A1: {}, A2: {} } }, tracker: { tables: [] } });
    trackerBridge.setPadSettingsProvider(() => ({}));
    const tick = 0.125 / 6; // M8 ticks: 6 per step since Stage 6 step 3a (was 8)
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4' }, 1, 0, undefined, 0.125, false, 1);
    trackerBridge.triggerEvent({ instrumentId: 1, note: 'C-4' }, 1, 0, undefined, 0.125, false, 1);
    const [first, second] = triggered.map((item) => item.options.modulation);
    assert.deepEqual(first.slice(0, 2).map((c) => [Math.round(c.offset / tick), c.semitoneOffset]), [[0, 12], [8, 12]], 'pad 1 repeats every 4 rows at TIC 2');
    assert.deepEqual(second.slice(0, 2).map((c) => [Math.round(c.offset / tick), c.semitoneOffset]), [[0, -7], [4, -7]], 'pad 2 repeats every 4 rows at TIC 1');
  } finally {
    Object.assign(audioEngine, { getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad });
    Object.assign(projectController, { getPadInstrument: originals.getPadInstrument, getState: originals.getState });
    trackerBridge.setPadSettingsProvider(null);
  }
});

test('table rows can be pasted, cleared, inserted and deleted (Stage 4.4c-2)', () => {
  projectController.updatePadTableStep('C3', 0, { pitch: 5 });
  projectController.updatePadTableStep('C3', 1, { pitch: 7, volume: 90 });
  projectController.setPadTableRow('C3', 3, { pitch: 7, volume: 90, fx: 'ECH', fxValue: 40 });
  const rows = () => projectController.getPadInstrumentTable('C3').steps.map((r) => [r.pitch, r.volume]);
  assert.deepEqual(rows(), [[5, null], [7, 90], [null, null], [7, 90]], 'paste writes a whole row and pads the gap');
  projectController.insertPadTableRow('C3', 1);
  assert.deepEqual(rows(), [[5, null], [null, null], [7, 90], [null, null], [7, 90]], 'insert pushes later rows down');
  projectController.deletePadTableRow('C3', 0);
  assert.deepEqual(rows(), [[null, null], [7, 90], [null, null], [7, 90]], 'delete pulls later rows up');
  projectController.setPadTableRow('C3', 1, { pitch: null, volume: null });
  assert.deepEqual(rows(), [[null, null], [null, null], [null, null], [7, 90]], 'clear empties one row only');
  assert.equal(projectController.getPadInstrumentTable('C3').steps[1].fx, undefined, 'clearing leaves no stale FX on the row');
  projectController.setPadTableRow('C3', 40, { pitch: 1, volume: null });
  assert.equal(projectController.getPadInstrumentTable('C3').length, 48, 'pasting past LEN extends it to the next 16');
  assert.throws(() => projectController.setPadTableRow('C3', 600, { pitch: 1, volume: null }), /Table row/);
  assert.throws(() => projectController.setPadTableRow('C3', 0, { pitch: 99, volume: null }), /pitch/);
  projectController.insertPadTableRow('C3', 200);
  projectController.deletePadTableRow('C3', 200);
  assert.equal(projectController.getPadInstrumentTable('C3').steps.length, 41, 'rows beyond the data are left alone');
});

test('TIC changes the row rate and THO jumps the playhead in TRIG tables (Stage 4.4d)', () => {
  const at = (changes) => changes.map((c) => [Math.round(c.offset * 1000), c.semitoneOffset]);
  const withTic = { tableTic: 1, table: { start: 'trig', length: 3, steps: [row(1), row(2, null, { flow: { code: 'TIC', value: 3 } }), row(3)] } };
  assert.deepEqual(at(buildInstrumentTableModulation(withTic, 0.01, 0.12)),
    [[0, 1], [10, 2], [40, 3], [70, 1], [100, 2]],
    'TIC 3 on row 2 makes every row from there last 3 ticks, and the new rate stays after the wrap');
  // A jump takes no time and its row plays nothing (owner 2026-12-31, as on the M8).
  const hold = { tableTic: 2, table: { start: 'trig', steps: [row(7), row(null, null, { flow: { code: 'THO', value: 1 } })] } };
  assert.deepEqual(at(buildInstrumentTableModulation(hold, 0.01, 0.09)), [[0, 7], [20, 7], [40, 7], [60, 7], [80, 7]],
    'THO 1 on row 2 sends the playhead back to row 1 to hold the pitch');
  const skip = { tableTic: 1, table: { start: 'trig', length: 4, steps: [row(1, null, { flow: { code: 'THO', value: 3 } }), row(2), row(3), row(4)] } };
  assert.deepEqual(at(buildInstrumentTableModulation(skip, 0.01, 0.045)), [[0, 3], [10, 4], [20, 3], [30, 4], [40, 3]], 'THO 3 on row 1 goes straight to row 3');
  const wrap = { tableTic: 1, table: { start: 'trig', length: 2, steps: [row(1, null, { flow: { code: 'THO', value: 99 } }), row(2)] } };
  assert.deepEqual(at(buildInstrumentTableModulation(wrap, 0.01, 0.03)), [[0, 1], [10, 1], [20, 1]], 'a jump past the end wraps inside LEN (row 99 of a 2-row table is row 1)');
  const loop = { tableTic: 1, table: { start: 'trig', steps: [row(1, null, { flow: { code: 'THO', value: 1 } })] } };
  assert.ok(buildInstrumentTableModulation(loop, 0.0001, 60).length <= MAX_TABLE_CHANGES_PER_NOTE, 'a one-row THO loop stays capped');
});

test('table flow commands are validated (Stage 4.4d)', () => {
  projectController.updatePadTableStep('D2', 0, { flow: { code: 'TIC', value: 254 } });
  projectController.updatePadTableStep('D2', 1, { flow: { code: 'THO', value: 512 } });
  assert.deepEqual(projectController.getPadInstrumentTable('D2').steps[1].flow, { code: 'THO', value: 512 });
  // TIC 00 and FF are the M8's modes since 2026-12-31 (owner).
  for (const bad of [{ code: 'TIC', value: -1 }, { code: 'TIC', value: 256 }, { code: 'THO', value: 0 }, { code: 'THO', value: 513 }, { code: 'HOP', value: 1 }, { code: 'THO', value: 1.5 }]) {
    assert.throws(() => projectController.updatePadTableStep('D2', 0, { flow: bad }), /Table/);
  }
  assert.deepEqual(projectController.getPadInstrumentTable('D2').steps[0].flow, { code: 'TIC', value: 254 }, 'a refused flow changes nothing');
  projectController.updatePadTableStep('D2', 0, { flow: undefined });
  assert.equal(projectController.getPadInstrumentTable('D2').steps[0].flow, undefined, 'flow can be cleared');
});

test('one table pool: free tables are numbered 128-255, shared by every track (Stage 4.4d-2)', () => {
  assert.equal(freeTableNumber(1), 128);
  assert.equal(freeTableLabel(128), 'FF');
  const before = projectController.getTables().length;
  projectController.setSelectedTrackIndex(2);
  const id = projectController.createTable();
  const table = projectController.getTables().find((item) => item.id === id);
  assert.deepEqual([table.start, table.length, table.name], ['trig', 16, freeTableLabel(id)], 'a new free table starts at the note, 16 rows');
  projectController.setSelectedTrackIndex(5);
  projectController.updateTableStep(id, 0, { pitch: 3 }, 5);
  assert.equal(table.steps[0].pitch, 3, 'any track can edit a free table');
  projectController.updateTableStep(id, 20, { pitch: -1 });
  assert.equal(table.length, 32, 'editing past LEN extends it');
  projectController.setTableLength(id, 16);
  assert.equal(table.steps[20].pitch, -1, 'shortening keeps hidden rows');
  projectController.setTableRow(id, 1, { pitch: 7, volume: 90 });
  projectController.insertTableRow(id, 0);
  assert.deepEqual([table.steps[1].pitch, table.steps[2].pitch, table.steps.length], [3, 7, 512], 'insert keeps the table size');
  projectController.deleteTableRow(id, 0);
  assert.deepEqual([table.steps[0].pitch, table.steps.length], [3, 512], 'delete keeps the table size');
  assert.throws(() => projectController.setTableLength(id, 0), /Table length/);
  assert.equal(projectController.getTables().length, before + 1);
  projectController.setSelectedTrackIndex(0);
});

test('a free table (TBX) runs from the note a row a step, or at the TIC beside it (owner 2026-12-31; was the sound\'s TIC)', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    getPadInstrument: projectController.getPadInstrument, getState: projectController.getState,
  };
  const triggered = [];
  const instrument = { volume: 1, fineTune: 0, pan: 0, lowpassHz: 20000, highpassHz: 20, resonance: 0, modSlots: [], tableTic: 2, table: null };
  const freeTable = { id: 9, name: 'T136', trackIndex: 0, start: 'trig', length: 2, steps: [row(5), row(-3)] };
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 100, sampleRate: 100, duration: 1 });
    audioEngine.triggerPad = (padId, options) => { triggered.push(options); return 'voice'; };
    projectController.getPadInstrument = () => instrument;
    projectController.getState = () => ({ settings: { bpm: 120, activePatternIndex: 0 }, sampler: { pads: { A1: {} } }, tracker: { tables: [freeTable] } });
    trackerBridge.setPadSettingsProvider(() => ({}));
    const tick = 0.125 / 6; // M8 ticks: 6 per step since Stage 6 step 3a (was 8)
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', tableId: 9, fx: 'TIC', fxValue: 2 }, 1, 0, undefined, 0.125, false, 5);
    assert.deepEqual(triggered[0].modulation.slice(0, 3).map((c) => [Math.round(c.offset / tick), c.semitoneOffset]), [[0, 5], [2, -3], [4, 5]],
      'row 0 on the note whatever step it is on, then every 2 ticks, wrapping at LEN');
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', tableId: 9 }, 1, 0, undefined, 0.125, false, 5);
    assert.deepEqual(triggered[1].modulation.slice(0, 3).map((c) => [Math.round(c.offset / tick), c.semitoneOffset]), [[0, 5], [6, -3], [12, 5]],
      'without a TIC a row lasts one step, whatever the sound\'s own TIC (2) says');
  } finally {
    Object.assign(audioEngine, { getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad });
    Object.assign(projectController, { getPadInstrument: originals.getPadInstrument, getState: originals.getState });
    trackerBridge.setPadSettingsProvider(null);
  }
});

test('each FX column has its own playhead: HOP and TIC move one column only (Stage 4.4d-3)', () => {
  const at = (changes, key) => changes.filter((c) => c[key] !== undefined).map((c) => [Math.round(c.offset * 1000), key === 'fx' ? c.fx.value : c[key]]).sort((a, b) => a[0] - b[0]);
  const fl = (value) => ({ fx: 'ECH', fxValue: value });
  // FX1 loops with HOP, and N and V go with it, as on the M8 (owner 2026-12-31; pitch ran on before).
  const steps = [row(1, null, fl(10)), row(2, null, { fx1Flow: { code: 'HOP', value: 1 } }), row(3), row(4)];
  const hop = buildInstrumentTableModulation({ tableTic: 1, table: { start: 'trig', length: 4, steps } }, 0.01, 0.055);
  assert.deepEqual(at(hop, 'semitoneOffset'), [[0, 1], [10, 1], [20, 1], [30, 1], [40, 1], [50, 1]], 'pitch goes with the FX1 HOP');
  assert.deepEqual(at(hop, 'fx'), [[0, 10], [10, 10], [20, 10], [30, 10], [40, 10], [50, 10]], 'HOP 1 on row 2 is a loop of one row (owner 2026-12-31: a jump takes no time)');
  // HOP with a count jumps that many times, then runs on.
  const counted = [row(null, null, fl(1)), row(null, null, { fx1Flow: { code: 'HOP', value: 1, count: 1 } }), row(null, null, fl(3)), row()];
  const once = buildInstrumentTableModulation({ tableTic: 1, table: { start: 'trig', length: 4, steps: counted } }, 0.01, 0.055);
  assert.deepEqual(at(once, 'fx'), [[0, 1], [10, 1], [20, 3], [40, 1], [50, 3]], 'HOP 1 x1 loops once, then goes straight on to row 3');
  // A column TIC slows only that column.
  const slow = [row(5, null, { fx2Flow: { code: 'TIC', value: 3 } }), row(6, null, { fx2: 'ECH', fx2Value: 20 })];
  const mixed = buildInstrumentTableModulation({ tableTic: 1, table: { start: 'trig', length: 2, steps: slow } }, 0.01, 0.04);
  assert.deepEqual(at(mixed, 'semitoneOffset'), [[0, 5], [10, 6], [20, 5], [30, 6]], 'pitch keeps TIC 1');
  assert.deepEqual(mixed.filter((c) => c.fx2).map((c) => [Math.round(c.offset * 1000), c.fx2.value]), [[30, 20]], 'FX2 waits 3 ticks on row 1, then plays row 2');
  // THO in the FLOW column moves every column, and wins over a HOP on the same row.
  const both = [row(1, null, fl(1)), row(2, null, { flow: { code: 'THO', value: 1 }, fx1Flow: { code: 'HOP', value: 3 } }), row(9, null, fl(9))];
  const tho = buildInstrumentTableModulation({ tableTic: 1, table: { start: 'trig', length: 3, steps: both } }, 0.01, 0.035);
  assert.deepEqual(at(tho, 'semitoneOffset'), [[0, 1], [10, 1], [20, 1], [30, 1]]);
  assert.deepEqual(at(tho, 'fx'), [[0, 1], [10, 1], [20, 1], [30, 1]], 'FX1 follows THO back to row 1 and never reaches row 3');
});

test('column flow commands are validated (Stage 4.4d-3)', () => {
  projectController.updatePadTableStep('D3', 0, { fx2Flow: { code: 'HOP', value: 512, count: 15 } });
  assert.deepEqual(projectController.getPadInstrumentTable('D3').steps[0].fx2Flow, { code: 'HOP', value: 512, count: 15 });
  for (const bad of [{ code: 'HOP', value: 0 }, { code: 'HOP', value: 1, count: 16 }, { code: 'TIC', value: 256 }, { code: 'TIC', value: 2, count: 1 }, { code: 'THO', value: 513 }, { code: 'THO', value: 1, count: 1 }]) {
    assert.throws(() => projectController.updatePadTableStep('D3', 0, { fx1Flow: bad }), /Table/);
  }
});

test('the table window can read where each column is playing (Stage 4.4d-3b)', () => {
  const table = { start: 'trig', length: 4, steps: [row(1), row(2, null, { fx2Flow: { code: 'HOP', value: 1 } }), row(3), row(4)] };
  playhead.recordTableRun('pad:T1', table, 1, 10, 0.01, 0.06);
  assert.deepEqual(playhead.tableRowsAt('pad:T1', 9.99).rows, [null, null, null, null], 'nothing before the note');
  assert.deepEqual(playhead.tableRowsAt('pad:T1', 10).rows, [0, 0, 0, 0], 'every column starts on row 1');
  assert.deepEqual(playhead.tableRowsAt('pad:T1', 10.015).rows, [1, 1, 0, 1], 'FX2 hops back while the others run on, without stopping on the HOP');
  assert.deepEqual(playhead.tableRowsAt('pad:T1', 10.025).rows, [2, 2, 0, 2]);
  assert.deepEqual(playhead.tableRowsAt('pad:T1', 10.035).rows, [3, 3, 0, 3]);
  const after = playhead.tableRowsAt('pad:T1', 11);
  assert.equal(after.playing, false, 'stopped after the note');
  assert.deepEqual(after.rows, [1, 1, 0, 1], 'a stopped view stays where the playheads ended');
  playhead.recordTableRun('pad:T2', { start: 'trig', steps: [] }, 1, 0, 0.01, 1);
  assert.equal(playhead.tableRowsAt('pad:T2', 0.5), null, 'an empty table shows no playhead');
});

test('TBL swaps the table for that hit only; TBX runs alongside; both act on the first event only (Stage 4.4d-4)', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    getPadInstrument: projectController.getPadInstrument, getState: projectController.getState, getTables: projectController.getTables,
  };
  const triggered = [];
  const own = { volume: 1, fineTune: 0, pan: 0, lowpassHz: 20000, highpassHz: 20, resonance: 0, modSlots: [], tableTic: 1,
    table: { start: 'trig', length: 1, steps: [row(1)] } };
  const other = { ...own, table: { start: 'trig', length: 1, steps: [row(7)] } };
  const free = { id: 2, name: 'T129', trackIndex: 0, start: 'trig', length: 1, steps: [row(-5)] };
  const byPad = { A1: own, A2: other };
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 100, sampleRate: 100, duration: 1 });
    audioEngine.triggerPad = (padId, options) => { triggered.push({ padId, pitches: (options.modulation ?? []).filter((c) => c.offset === 0).map((c) => c.semitoneOffset).sort((a, b) => a - b) }); return 'voice'; };
    projectController.getPadInstrument = (padId) => byPad[padId] ?? own;
    projectController.getTables = () => [free];
    projectController.getState = () => ({ settings: { bpm: 120, activePatternIndex: 0 }, sampler: { pads: { A1: {}, A2: {} } }, tracker: { tables: [free] } });
    trackerBridge.setPadSettingsProvider(() => ({}));
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4' }, 1, 0, undefined, 0.125, false, 0);
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', tbl: 1 }, 1, 0, undefined, 0.125, false, 0);
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', tbl: 129 }, 1, 0, undefined, 0.125, false, 0);
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4' }, 1, 0, undefined, 0.125, false, 0);
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', tableId: 2 }, 1, 0, undefined, 0.125, false, 0);
    assert.deepEqual(triggered.map((t) => t.pitches), [[1], [7], [-5], [1], [-5, 1]],
      'own table; TBL A2 table; TBL T129; own again next hit; TBX adds T129 beside the own table');
    triggered.length = 0;
    const first = { instrumentId: 0, padId: 0, note: 'C-4' };
    const second = { instrumentId: 1, padId: 1, note: 'C-4' };
    const stacked = { instrumentId: 0, note: 'C-4', tbl: 129, events: [first, second] };
    trackerBridge.triggerEvent(stacked, 1, 0, first, 0.125, false, 0);
    trackerBridge.triggerEvent(stacked, 1, 0, second, 0.125, false, 0);
    assert.deepEqual(triggered.map((t) => [t.padId, t.pitches]), [['A1', [-5]], ['A2', [7]]], 'the stacked pad keeps its own table');
  } finally {
    Object.assign(audioEngine, { getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad });
    Object.assign(projectController, { getPadInstrument: originals.getPadInstrument, getState: originals.getState, getTables: originals.getTables });
    trackerBridge.setPadSettingsProvider(null);
  }
});

test('TBL on a phrase step is saved and validated (Stage 4.4d-4)', () => {
  projectController.updateStep(0, 3, { note: 'C-4', instrumentId: 0, tbl: 200 }, 0);
  assert.equal(projectController.getState().tracker.patterns[0].tracks[0].steps[3].tbl, 200);
  assert.throws(() => projectController.updateStep(0, 3, { tbl: 256 }, 0), /TBL/);
  assert.throws(() => projectController.updateStep(0, 3, { tbl: 1.5 }, 0), /TBL/);
  projectController.updateStep(0, 3, { tbl: null }, 0);
  assert.equal(projectController.getState().tracker.patterns[0].tracks[0].steps[3].tbl, null);
});

test('step FX belong to the first pad of a stack; track commands never reach a voice (Stage 4.4e-2)', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    getPadInstrument: projectController.getPadInstrument, getState: projectController.getState,
  };
  const triggered = [];
  const plain = { volume: 1, fineTune: 0, pan: 0, lowpassHz: 20000, highpassHz: 20, resonance: 0, modSlots: [], tableTic: 1, table: null };
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 100, sampleRate: 100, duration: 1 });
    audioEngine.triggerPad = (padId, options) => { triggered.push([padId, options.fx?.code ?? null, options.punchIn?.code ?? null]); return 'voice'; };
    projectController.getPadInstrument = () => plain;
    projectController.getState = () => ({ settings: { bpm: 120, activePatternIndex: 0 }, sampler: { pads: { A1: {}, A2: {}, A3: {} } }, tracker: { tables: [] } });
    trackerBridge.setPadSettingsProvider(() => ({}));
    const first = { instrumentId: 0, padId: 0, note: 'C-4' };
    const second = { instrumentId: 1, padId: 1, note: 'C-4' };
    const third = { instrumentId: 2, padId: 2, note: 'C-4', fx: 'DL', fxValue: 40 };
    // Step 6b: PM retired; BC stands in as the step's FX3 punch-in.
    const step = { instrumentId: 0, note: 'C-4', fx: 'ECH', fxValue: 64, fx3: 'BC', events: [first, second, third] };
    for (const event of step.events) trackerBridge.triggerEvent(step, 1, 0, event, 0.125, false, 0);
    assert.deepEqual(triggered, [['A1', 'DL', 'BC'], ['A2', null, null], ['A3', 'DL', null]],
      'first pad gets the step FX, the second gets none, the third keeps its own');
    triggered.length = 0;
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', fx: 'CHA', fxValue: 64 }, 1, 0, undefined, 0.125, false, 0);
    assert.deepEqual(triggered, [['A1', null, null]], 'a track-scope command is kept off the voice');
  } finally {
    Object.assign(audioEngine, { getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad });
    Object.assign(projectController, { getPadInstrument: originals.getPadInstrument, getState: originals.getState });
    trackerBridge.setPadSettingsProvider(null);
  }
});

test('note commands: DEL, OFF, KIL and RET act on the hit (Stage 4.4e-3)', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    killVoiceAt: audioEngine.killVoiceAt, releaseVoiceAt: audioEngine.releaseVoiceAt,
    getPadInstrument: projectController.getPadInstrument, getState: projectController.getState,
  };
  const log = [];
  let next = 0;
  const plain = { volume: 1, fineTune: 0, pan: 0, lowpassHz: 20000, highpassHz: 20, resonance: 0, modSlots: [], tableTic: 1, table: null };
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 100, sampleRate: 100, duration: 1 });
    audioEngine.triggerPad = (padId, options) => { const id = `v${next++}`; log.push(['hit', id, +options.scheduledTime.toFixed(4), +options.volume.toFixed(4)]); return id; };
    audioEngine.killVoiceAt = (id, time) => log.push(['kill', id, +time.toFixed(4)]);
    audioEngine.releaseVoiceAt = (id, time) => log.push(['off', id, +time.toFixed(4)]);
    projectController.getPadInstrument = () => plain;
    projectController.getState = () => ({ settings: { bpm: 120, activePatternIndex: 0 }, sampler: { pads: { A1: {} } }, tracker: { tables: [] } });
    trackerBridge.setPadSettingsProvider(() => ({}));
    // step = 0.12 s, so a tick = 0.02 s (6 M8 ticks per step since Stage 6 step 3a; was 0.16 s at 8 ticks)
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', fx: 'DEL', fxValue: 3 }, 1, 0, undefined, 0.12, false, 0);
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', fx2: 'NOFF', fx2Value: 2 }, 1, 0, undefined, 0.12, false, 0);
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', fx3: 'KIL', fx3Value: 1, fx2: 'NOFF', fx2Value: 5 }, 1, 0, undefined, 0.12, false, 0);
    assert.deepEqual(log, [
      ['hit', 'v0', 1.06, 1],
      ['hit', 'v1', 1, 1], ['off', 'v1', 1.04],
      ['hit', 'v2', 1, 1], ['kill', 'v2', 1.02],
    ], 'DEL 3 starts 3 ticks late; OFF 2 releases after 2 ticks; KIL wins over OFF');
    log.length = 0;
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', velocity: 127, fx: 'RET', fxValue: 0x42 }, 1, 0, undefined, 0.12, false, 0);
    assert.deepEqual(log, [
      ['hit', 'v3', 1, 1],
      ['kill', 'v3', 1.04], ['hit', 'v4', 1.04, 0.75],
      ['kill', 'v4', 1.08], ['hit', 'v5', 1.08, 0.5625],
    ], 'RET 42: a re-hit every 2 ticks until the next step, each one quieter, each cutting the last (RET 43 fits only one re-hit in a 6-tick step)');
  } finally {
    Object.assign(audioEngine, { getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad, killVoiceAt: originals.killVoiceAt, releaseVoiceAt: originals.releaseVoiceAt });
    Object.assign(projectController, { getPadInstrument: originals.getPadInstrument, getState: originals.getState });
    trackerBridge.setPadSettingsProvider(null);
  }
});

test('table OFF/KIL rows end the note; PS keeps negative slides; note values are saved (Stage 4.4e-3)', () => {
  const change = tableRowToModulation({ pitch: null, volume: null, fx: 'NOFF', fxValue: 3, fx3: 'KIL', fx3Value: 6 }, 0.1, 0.01);
  assert.deepEqual([change.offset, change.noteOffAfter, change.killAfter].map((n) => +n.toFixed(4)), [0.1, 0.03, 0.06]);
  assert.equal(toVoiceFxCommand('PS', -12).value, -12, 'negative slides survive');
  projectController.updatePadTableStep('D4', 0, { fx: 'PS', fxValue: -12, fx2: 'KIL', fx2Value: 200 });
  const row = projectController.getPadInstrumentTable('D4').steps[0];
  assert.deepEqual([row.fxValue, row.fx2, row.fx2Value], [-12, 'KIL', 200]);
  projectController.updateStep(0, 5, { note: 'C-4', instrumentId: 0, fx: 'RET', fxValue: 0x34, fx3: 'NOFF', fx3Value: 16 }, 0);
  const step = projectController.getState().tracker.patterns[0].tracks[0].steps[5];
  assert.deepEqual([step.fx, step.fxValue, step.fx3, step.fx3Value], ['RET', 0x34, 'NOFF', 16]);
});

test('sound commands add up: phrase values shift the hit, table rows carry only what they name (Stage 4.4e-4)', () => {
  const change = tableRowToModulation({ pitch: null, volume: null, fx: 'PIT', fxValue: 7, fx2: 'PIT', fx2Value: 5, fx3: 'LPF', fx3Value: -127 }, 0, 0.01);
  // Step 6b: filter steps are 1/32 octave (20 = one octave), so LPF -7F is just under 4 octaves down.
  assert.deepEqual(change.sound, { semitones: 7, lowpassOctaves: -127 / 32 }, 'two PITs: FX1 wins (M8 order, S2 2026-12-10); LPF -7F is about 4 octaves down; nothing else is set');
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    getPadInstrument: projectController.getPadInstrument, getState: projectController.getState,
  };
  const seen = [];
  const plain = { volume: 1, fineTune: 10, pan: 0, lowpassHz: 8000, highpassHz: 20, resonance: 0.2, modSlots: [], tableTic: 1, table: null };
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 100, sampleRate: 100, duration: 1 });
    audioEngine.triggerPad = (padId, options) => { seen.push(options); return 'v'; };
    projectController.getPadInstrument = () => plain;
    projectController.getState = () => ({ settings: { bpm: 120, activePatternIndex: 0 }, sampler: { pads: { A1: {} } }, tracker: { tables: [] } });
    trackerBridge.setPadSettingsProvider(() => ({}));
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', velocity: 64, fx: 'PIT', fxValue: 12, fx2: 'LPF', fx2Value: -127, fx3: 'PAN', fx3Value: 64 }, 1, 0, undefined, 0.16, false, 0);
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', velocity: 64, fx: 'VOL', fxValue: 127, fx2: 'RES', fx2Value: 127, fx3: 'FIN', fx3Value: -10 }, 1, 0, undefined, 0.16, false, 0);
    const [a, b] = seen;
    // Step 6b: LPF -7F is 127/32 octaves (20 = one octave): 8 kHz -> about 511 Hz (was 500 at exactly 4 octaves).
    assert.deepEqual([a.semitoneOffset, Math.round(a.lowpassHz), a.pan], [12, Math.round(8000 * 2 ** (-127 / 32)), 1], 'PIT +12, LPF just under 4 octaves down from 8 kHz, PAN hard right');
    assert.deepEqual([b.volume, b.resonance, b.fineTuneCents], [1, 1, 0], 'VOL and RES add and clamp; FIN adds cents');
  } finally {
    Object.assign(audioEngine, { getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad });
    Object.assign(projectController, { getPadInstrument: originals.getPadInstrument, getState: originals.getState });
    trackerBridge.setPadSettingsProvider(null);
  }
});

test('table DEL holds a column; table RET re-hits within its row (Stage 4.4e-4)', () => {
  const steps = [row(1, null, { fx2: 'DEL', fx2Value: 2 }), row(2, null, { fx2: 'ECH', fx2Value: 9 })];
  const changes = buildInstrumentTableModulation({ tableTic: 1, table: { start: 'trig', length: 2, steps } }, 0.01, 0.045);
  const fx = changes.filter((c) => c.fx2).map((c) => Math.round(c.offset * 1000));
  const pitch = changes.filter((c) => c.semitoneOffset !== undefined).map((c) => Math.round(c.offset * 1000));
  assert.deepEqual(pitch, [0, 10, 20, 30, 40], 'pitch runs on');
  assert.deepEqual(fx, [30], 'FX2 waits 2 extra ticks on row 1 before reaching row 2');
  const ret = buildInstrumentTableModulation({ tableTic: 8, table: { start: 'trig', length: 1, steps: [row(null, null, { fx: 'RET', fxValue: 0x02 })] } }, 0.01, 0.05);
  assert.deepEqual(ret[0].retrigger, { every: 0.02, ramp: 0, within: 0.08 }, 'RET 02 on a TIC 8 row: every 2 ticks within the 8-tick row');
});

test('mod commands: EA/LA/ET/LT are saved and table rows carry them; phrase EA adds to the slot (Stage 4.4e-5)', async () => {
  const change = tableRowToModulation({ pitch: null, volume: null, fx: 'EA2', fxValue: -30, fx2: 'LT4', fx2Value: 8, fx3: 'EA2', fx3Value: 10 }, 0.1, 0.01);
  assert.deepEqual(change.mod.map((m) => ({ ...m, ...(m.restartAfter !== undefined ? { restartAfter: +m.restartAfter.toFixed(4) } : {}) })), [
    // M8 alignment (2026-12-12): LT restarts at its row; XX is the start point in the cycle (08 = 1/32).
    { slot: 1, kind: 'env', amount: -30 }, { slot: 3, kind: 'lfo', restartAfter: 0, phase: 0.03125 },
  ], 'EA2 in FX1 and FX3: FX1 wins (M8 order, S2 2026-12-10)');
  projectController.updatePadTableStep('D4', 1, { fx: 'EA1', fxValue: -250, fx3: 'ET1', fx3Value: 300 });
  const saved = projectController.getPadInstrumentTable('D4').steps[1];
  assert.deepEqual([saved.fx, saved.fxValue, saved.fx3, saved.fx3Value], ['EA1', -100, 'ET1', 255], 'EA clamps to ±100, ET to 0-255');
  projectController.setPadModSlot('A1', 0, { type: 'ahd', destination: 'pitch', amount: 20, sustain: 50, releaseTicks: 4 });
  projectController.updateStep(0, 6, { note: 'C-4', instrumentId: 0, fx: 'EA1', fxValue: 30 }, 0);
  const step = projectController.getState().tracker.patterns[0].tracks[0].steps[6];
  assert.deepEqual([step.fx, step.fxValue], ['EA1', 30]);
  assert.throws(() => projectController.setPadModSlot('A1', 0, { sustain: 101 }), /sustain/);
});

test('a phrase EA adds to its envelope slot for that hit; an LA aimed at it does nothing (Stage 4.4e-5)', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    getPadInstrument: projectController.getPadInstrument, getState: projectController.getState,
  };
  const amounts = [];
  const env = { type: 'ahd', destination: 'pitch', amount: 20, attackTicks: 0, holdTicks: 0, decayTicks: 8, sustain: 0, releaseTicks: 0,
    lfoShape: 'tri', lfoTrigger: 'retrig', lfoPeriodTicks: 32 };
  const sound = { volume: 1, fineTune: 0, pan: 0, lowpassHz: 20000, highpassHz: 20, resonance: 0, modSlots: [env], tableTic: 1, table: null };
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 100, sampleRate: 100, duration: 1 });
    audioEngine.triggerPad = (padId, options) => { amounts.push(options.modulators.map((mod) => mod.amount)); return 'voice'; };
    projectController.getPadInstrument = () => sound;
    projectController.getState = () => ({ settings: { bpm: 120, activePatternIndex: 0 }, sampler: { pads: { A1: {} } }, tracker: { tables: [] } });
    trackerBridge.setPadSettingsProvider(() => ({}));
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', fx: 'EA1', fxValue: 30, fx2: 'LA1', fx2Value: 50 }, 1, 0, undefined, 0.125, false, 0);
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4' }, 1, 0, undefined, 0.125, false, 0);
    assert.deepEqual(amounts, [[0.5], [0.2]], '20% + EA 30 = 50% for that hit only');
  } finally {
    Object.assign(audioEngine, { getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad });
    Object.assign(projectController, { getPadInstrument: originals.getPadInstrument, getState: originals.getState });
    trackerBridge.setPadSettingsProvider(null);
  }
});

test('old FX names take their new names: DL->ECH, PS->BND, LF->LOF, FL->LPF (Stage 4.4e-6a)', async () => {
  const { renameFxCells } = await import(`data:text/javascript;base64,${Buffer.from((await build({
    entryPoints: [new URL('../src/project/fxRenames.ts', import.meta.url).pathname], bundle: true, write: false, format: 'esm',
  })).outputFiles[0].text).toString('base64')}`);
  // Step 6b (owner 2026-12-15): LF / LOF and PM are retired, so their cells are removed (was LF -> LOF).
  assert.deepEqual(renameFxCells({ fx: 'DL', fxValue: 40, fx2: 'PS', fx2Value: -7, fx3: 'LF', fx3Value: 9 }),
    { fx: 'ECH', fxValue: 40, fx2: 'BND', fx2Value: -7 });
  assert.deepEqual(renameFxCells({ fx: 'VOL', fxValue: 3, fx2: 'PM', fx2Value: 9, fx3: 'LOF', fx3Value: 9 }), { fx: 'VOL', fxValue: 3 }, 'PM and LOF cells are removed');
  assert.deepEqual(renameFxCells({ fx: 'FL', fxValue: 100 }), { fx: 'LPF', fxValue: -100 }, 'FL darker = LPF down');
  assert.deepEqual(renameFxCells({ fx2: 'FL' }), { fx2: 'LPF', fx2Value: -64 }, 'a value-less FL takes the old default 64');
  const current = { fx: 'VOL', fxValue: 3 };
  assert.equal(renameFxCells(current), current, 'current names pass through untouched');
  // Edits and saved rows use the new names.
  projectController.updatePadTableStep('D5', 0, { fx: 'DL', fxValue: 30, fx2: 'FL', fx2Value: 50, fx3: 'LF', fx3Value: 70 });
  const saved = projectController.getPadInstrumentTable('D5').steps[0];
  assert.deepEqual([saved.fx, saved.fxValue, saved.fx2, saved.fx2Value, saved.fx3, saved.fx3Value], ['ECH', 30, 'LPF', -50, undefined, undefined]);
  projectController.updateStep(0, 7, { note: 'C-4', instrumentId: 0, fx: 'PS', fxValue: -12 }, 0);
  const step = projectController.getState().tracker.patterns[0].tracks[0].steps[7];
  assert.deepEqual([step.fx, step.fxValue], ['BND', -12]);
  // Playback reads new names and any old cell that slipped through.
  assert.deepEqual(toVoiceFxCommand('ECH', 30), { code: 'DL', value: 30 });
  assert.deepEqual(toVoiceFxCommand('BND', -12), { code: 'PS', value: -12 });
  assert.equal(toVoiceFxCommand('FL', 40), undefined, 'FL is no longer a throw');
  const change = tableRowToModulation({ pitch: null, volume: null, fx: 'FL', fxValue: 127, fx3: 'LOF', fx3Value: 9 }, 0, 0.01);
  assert.deepEqual(change.sound, { lowpassOctaves: -127 / 32 }, 'an old FL cell plays as LPF');
  assert.equal(change.punchIn, undefined, 'a retired LOF cell that slips through plays nothing (step 6b)');
});

test('variation rolls are seeded: repeatable, varied per loop, and kept in range (Stage 4.4e-6c)', () => {
  // M8 alignment (2026-12-12): NTH counts like the M8, RND's old job is RNL with XY digits, lanes gate by side.
  const { seededUnit, chancePasses, nthFires, applyRandomLeft, withoutLanes, trackSeed, defaultPatternSeed } = variation;
  assert.equal(seededUnit(7, 3, 1, 5), seededUnit(7, 3, 1, 5), 'same inputs, same roll');
  assert.notEqual(seededUnit(7, 3, 1, 5), seededUnit(7, 4, 1, 5), 'the next loop rolls differently');
  assert.deepEqual([chancePasses(0, 0), chancePasses(255, 0.9999), chancePasses(128, 0.49), chancePasses(128, 0.51)], [false, true, true, false]);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((pass) => nthFires(3, pass)), [false, false, false, true, false, false, false, true]);
  assert.ok(nthFires(0, 0) && nthFires(0, 3), '0 means every loop');
  assert.deepEqual(applyRandomLeft({ fx: 'PIT', fxValue: 40, fx2: 'RNL', fx2Value: 0x30 }, () => 1), { fx: 'PIT', fxValue: 48, fx2: 'RNL', fx2Value: 0x30 }, 'kept inside PIT ±48');
  assert.deepEqual(applyRandomLeft({ fx: 'RNL', fxValue: 0x30 }, () => 1), { fx: 'RNL', fxValue: 0x30 }, 'RNL in FX1 moves the hit, not a cell');
  assert.deepEqual(withoutLanes({ note: 'C-4', fx: 'ECH', fxValue: 4, fx2: 'NTH', fx2Value: 2, fx3: 'VOL', fx3Value: 9 }, [false, true, false]), { note: 'C-4', fx2: 'NTH', fx2Value: 2 });
  assert.notEqual(trackSeed([], 5, 0), trackSeed([], 5, 1), 'each track rolls on its own');
  assert.equal(trackSeed([{ fx2: 'SED', fx2Value: 9 }], 5, 0), trackSeed([{ fx: 'SED', fxValue: 9 }], 77, 3), 'SED fixes the seed whatever the phrase');
  assert.notEqual(defaultPatternSeed(0), defaultPatternSeed(1));
});

test('CHA, NTH and RND act on phrase steps, loop by loop; RE-ROLL changes the rolls (Stage 4.4e-6c)', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    getPadInstrument: projectController.getPadInstrument, getState: projectController.getState,
  };
  const plain = { volume: 1, fineTune: 0, pan: 0, lowpassHz: 20000, highpassHz: 20, resonance: 0, modSlots: [], tableTic: 1, table: null };
  // M8 alignment (2026-12-12): CHA X F gates the hit about half the time; NTH 01 in FX1 lets FX to
  // its right through every 2nd loop (skipping the first); RNL 08 is the old RND 8.
  const steps = [
    { note: 'C-4', instrumentId: 0, fx3: 'CHA', fx3Value: 0x8F },
    { note: 'C-4', instrumentId: 0, fx: 'NTH', fxValue: 0x01, fx2: 'ECH', fx2Value: 40 },
    { note: 'C-4', instrumentId: 0, fx: 'PIT', fxValue: 10, fx2: 'RNL', fx2Value: 8 },
  ];
  const pattern = { id: 0, name: 'P', length: 16, seed: 1234, tracks: [{ id: 0, steps }] };
  let hits = [];
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 100, sampleRate: 100, duration: 1 });
    audioEngine.triggerPad = (padId, options) => { hits.push(options); return 'voice'; };
    projectController.getPadInstrument = () => plain;
    projectController.getState = () => ({ settings: { bpm: 120, activePatternIndex: 0 }, sampler: { pads: { A1: {} } }, tracker: { patterns: [pattern], tables: [] } });
    trackerBridge.setPadSettingsProvider(() => ({}));
    const run = (stepIndex, passes) => Array.from({ length: passes }, (_, pass) => {
      hits = [];
      trackerBridge.scheduleStep(stepIndex, 1, 0.125, undefined, 0, false, new Set([0]), pass);
      return hits[0];
    });
    const chance = run(0, 64).map(Boolean);
    const played = chance.filter(Boolean).length;
    assert.ok(played > 16 && played < 48, `CHA 80 plays about half the loops (${played}/64)`);
    assert.deepEqual(run(0, 64).map(Boolean), chance, 'the same run plays the same way every time');
    assert.deepEqual(run(1, 4).map((hit) => hit.fx2?.code ?? null), [null, 'DL', null, 'DL'], 'NTH 01: the note always plays, ECH on loops 2 and 4');
    const pitches = run(2, 16).map((hit) => hit.semitoneOffset);
    assert.ok(pitches.every((p) => p >= 2 && p <= 18), 'PIT 10 wobbles by up to ±8');
    assert.ok(new Set(pitches).size > 3, 'and differs loop to loop');
    pattern.seed = 99;
    assert.notDeepEqual(run(0, 64).map(Boolean), chance, 'a new seed rolls a new run');
  } finally {
    Object.assign(audioEngine, { getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad });
    Object.assign(projectController, { getPadInstrument: originals.getPadInstrument, getState: originals.getState });
    trackerBridge.setPadSettingsProvider(null);
  }
});

test('RE-ROLL and SED are saved and validated (Stage 4.4e-6c)', () => {
  const seed = projectController.setPatternSeed(0);
  assert.equal(projectController.getState().tracker.patterns[0].seed, seed);
  projectController.setPatternSeed(0, 42);
  assert.equal(projectController.getState().tracker.patterns[0].seed, 42);
  assert.throws(() => projectController.setPatternSeed(0, -1), /seed/);
  projectController.updateStep(0, 8, { note: 'C-4', instrumentId: 0, fx: 'SED', fxValue: 300, fx2: 'RND', fx2Value: 12, fx3: 'CHA', fx3Value: 64 }, 0);
  const step = projectController.getState().tracker.patterns[0].tracks[0].steps[8];
  assert.deepEqual([step.fx, step.fxValue, step.fx2, step.fx2Value, step.fx3, step.fx3Value], ['SED', 255, 'RND', 12, 'CHA', 64]);
});

test('table RNL (was RND) wobbles the cell to its left on each visit; no rolls, no wobble (Stage 4.4e-6c)', () => {
  // M8 alignment (2026-12-12): the old RND is RNL; Y 12 wobbles the right digit (two rolls per visit: X, then Y).
  const steps = [row(null, null, { fx: 'PIT', fxValue: 0, fx2: 'RNL', fx2Value: 12 })];
  const table = { tableTic: 1, table: { start: 'trig', length: 1, steps } };
  let n = 0;
  const random = () => [0.5, 0, 0.5, 1, 0.5, 0.5][n++ % 6];
  const rolled = buildInstrumentTableModulation(table, 0.01, 0.03, random).filter((c) => c.sound).map((c) => c.sound.semitones);
  assert.deepEqual(rolled, [-12, 12, 0], 'each visit rolls again');
  const still = buildInstrumentTableModulation(table, 0.01, 0.03).filter((c) => c.sound).map((c) => c.sound.semitones);
  assert.deepEqual(still, [0, 0, 0]);
});

test('a phrase is 16 rows on every track (owner 2026-12-30; was up to 64 steps)', () => {
  const pattern = projectController.getState().tracker.patterns[0];
  assert.equal(pattern.length, 16);
  assert.ok(pattern.tracks.every((track) => track.steps.length === 16));
  projectController.updateStep(0, 15, { note: 'C-4', instrumentId: 0 }, 0);
  assert.equal(pattern.tracks[0].steps[15].note, 'C-4', 'the last step is editable');
  assert.throws(() => projectController.updateStep(0, 16, {}, 0), /step index/);
  projectController.clearTrackSteps(0, 0);
});

test('SLICE NOTES in phrases: notes pick slices at their own pitch; past the last slice is silent (Stage 4.5b)', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    getPadInstrument: projectController.getPadInstrument, getState: projectController.getState,
  };
  const plain = { volume: 1, fineTune: 0, pan: 0, lowpassHz: 20000, highpassHz: 20, resonance: 0, modSlots: [], tableTic: 1, table: null };
  const pad = { sliceNotes: true };
  const hits = [];
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 100, sampleRate: 100, duration: 1 });
    audioEngine.triggerPad = (padId, options) => { hits.push(options); return 'voice'; };
    projectController.getPadInstrument = () => plain;
    projectController.getState = () => ({ settings: { bpm: 120, activePatternIndex: 0 }, sampler: { pads: { A1: pad } }, tracker: { tables: [] } });
    trackerBridge.setPadSettingsProvider(() => ({ sliceMarkers: [0, 25, 50, 75, 100] }));
    const play = (step) => {
      hits.length = 0;
      trackerBridge.triggerEvent({ instrumentId: 0, ...step }, 1, 0, undefined, 0.125, false, 0);
      return hits[0] ? [hits[0].sliceStart, hits[0].semitoneOffset] : null;
    };
    assert.deepEqual(play({ note: 'C-1' }), [0, 0], 'C-1 plays slice 1 at its own pitch');
    assert.deepEqual(play({ note: 'D#1' }), [0.75, 0], 'D#1 plays slice 4');
    assert.equal(play({ note: 'E-1' }), null, 'past the last slice: silent');
    assert.equal(play({ note: 'B-0' }), null, 'below C-1: silent');
    assert.deepEqual(play({ note: 'G-4', sliceIndex: 2 }), [0.25, 7], "a step's own slice number wins, and its note still transposes as before");
    pad.sliceNotes = false;
    assert.deepEqual(play({ note: 'C-3' }), [0, -12], 'SLICE NOTES off: notes transpose as before');
  } finally {
    Object.assign(audioEngine, { getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad });
    Object.assign(projectController, { getPadInstrument: originals.getPadInstrument, getState: originals.getState });
    trackerBridge.setPadSettingsProvider(null);
  }
});

test('phrase SLI / STA / LEN / LOP / PLY shape the hit (Stage 4.5c)', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    getPadInstrument: projectController.getPadInstrument, getState: projectController.getState,
  };
  const plain = { volume: 1, fineTune: 0, pan: 0, lowpassHz: 20000, highpassHz: 20, resonance: 0, modSlots: [], tableTic: 1, table: null };
  const hits = [];
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 100, sampleRate: 100, duration: 1 });
    audioEngine.triggerPad = (padId, options) => { hits.push(options); return 'voice'; };
    projectController.getPadInstrument = () => plain;
    projectController.getState = () => ({ settings: { bpm: 120, activePatternIndex: 0 }, sampler: { pads: { A1: {} } }, tracker: { tables: [] } });
    trackerBridge.setPadSettingsProvider(() => ({ sliceMarkers: [0, 25, 50, 75, 100], plyMode: 'fwd' }));
    const play = (step) => {
      hits.length = 0;
      trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4', ...step }, 1, 0, undefined, 0.125, false, 0);
      return hits[0] ? { start: hits[0].sliceStart, end: hits[0].sliceEnd, ply: hits[0].plyMode, loop: hits[0].loopStartFrame } : null;
    };
    assert.deepEqual(play({ fx: 'SLI', fxValue: 3 }), { start: 0.5, end: 0.75, ply: 'fwd', loop: 50 }, 'SLI 3');
    assert.equal(play({ fx: 'SLI', fxValue: 5 }), null, 'SLI past the last slice is silent');
    assert.deepEqual(play({ fx: 'STA', fxValue: 128, fx2: 'PLY', fx2Value: 1 }), { start: 0.5, end: 1, ply: 'rev', loop: 50 }, 'STA halfway, reversed');
    assert.deepEqual(play({ fx: 'SLI', fxValue: 1, fx2: 'LEN', fx2Value: 102, fx3: 'LOP', fx3Value: 128 }), { start: 0, end: 0.1, ply: 'fwd', loop: 5 },
      'slice 1, 40% of it, loop point halfway');
  } finally {
    Object.assign(audioEngine, { getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad });
    Object.assign(projectController, { getPadInstrument: originals.getPadInstrument, getState: originals.getState });
    trackerBridge.setPadSettingsProvider(null);
  }
});

test('LINK shares the sound only; UNLINK copies it back; no chains; undoable (Stage 4.6a)', () => {
  projectController.setPadLowpass('A3', 900);
  projectController.setPadLowpass('B3', 5000);
  projectController.linkPad('B3', 'A3');
  assert.equal(projectController.getPadLinkOwner('B3'), 'A3');
  assert.equal(projectController.getPadInstrument('B3').lowpassHz, 900, 'B3 plays A3\'s sound');
  projectController.setPadLowpass('B3', 700);
  assert.equal(projectController.getPadInstrument('A3').lowpassHz, 700, 'an edit on either pad changes both');
  projectController.linkPad('C3', 'B3');
  assert.equal(projectController.getPadLinkOwner('C3'), 'A3', 'linking to a linked pad shares the same sound: no chains');
  assert.throws(() => projectController.linkPad('A3', 'D3'), /Unlink B3, C3 first/, "A3's sound is in use");
  assert.throws(() => projectController.linkPad('A3', 'A3'), /another pad/);
  projectController.undo();
  assert.equal(projectController.getPadLinkOwner('C3'), null, 'undo takes back the last link');
  projectController.unlinkPad('B3');
  assert.equal(projectController.getPadLinkOwner('B3'), null);
  assert.equal(projectController.getPadInstrument('B3').lowpassHz, 700, 'unlink starts from a copy: nothing jumps');
  projectController.setPadLowpass('B3', 2000);
  assert.equal(projectController.getPadInstrument('A3').lowpassHz, 700, 'and is its own again');
  projectController.linkPad('D3', 'A3');
  projectController.setPadAdsr('A3', { attackTime: 0.3 });
  projectController.resetPadAdsr('D3', 'sample-loaded');
  assert.equal(projectController.getPadAdsr('A3').attackTime, 0.3, 'loading a sample on a linked pad keeps the shared sound');
  projectController.resetPadAdsr('D3', 'pad-cleared');
  assert.equal(projectController.getPadLinkOwner('D3'), null, 'clearing a linked pad ends the link');
  assert.equal(projectController.getPadAdsr('A3').attackTime, 0.3, "and leaves A3's sound alone");
});

test('stack editing: each pad in a stack gets its own note, volume and FX; remove one (Stage 4.6c)', () => {
  const event = (padId, note) => ({
    id: `ev-${padId}-${note}`, note, instrumentId: padId, padId, velocity: 100, subTickOffset: 0,
    playMode: 'one-shot', sliceStartFrame: 0, sliceEndFrame: 10, isReversed: false,
  });
  projectController.setPadPolyphonic('A1', true);
  projectController.setPadPolyphonic('A2', true);
  projectController.setPadPolyphonic('A3', true);
  const track = projectController.getSelectedTrackIndex();
  // Stage 6 step 5d: a step holds 2 hits (was 3); the third recorded here swaps the second.
  for (const [padIndex, note] of [[0, 'C-4'], [1, 'E-4'], [2, 'G-4']]) projectController.recordPolyphonicHit(0, 9, track, event(padIndex, note));
  const stepAt = () => projectController.getState().tracker.patterns[0].tracks[track].steps[9];
  assert.equal(stepAt().events.length, 2);
  assert.deepEqual(stepAt().events.map((e) => e.padId), [0, 2], 'the primary stays; the newest hit takes the second place');
  projectController.updateStepEvent(0, 9, track, 1, { note: 'F-4', velocity: 40, fx2: 'PIT', fx2Value: 99, fx3: 'BC', fx3Value: 127 });
  const edited = stepAt().events[1];
  assert.deepEqual([edited.note, edited.velocity, edited.fx2, edited.fx2Value, edited.fx3, edited.fx3Value], ['F-4', 40, 'PIT', 48, 'BC', 127],
    'values go through the phrase-step checks (PIT clamps to 48)');
  projectController.updateStepEvent(0, 9, track, 1, { fx2: 'OFF' });
  assert.equal(stepAt().events[1].fx2, undefined, 'OFF clears the cell');
  assert.throws(() => projectController.updateStepEvent(0, 9, track, 7, { velocity: 1 }), /No such pad/);
  projectController.removeStepEvent(0, 9, track, 0);
  assert.deepEqual([stepAt().instrumentId, stepAt().note], [2, 'F-4'], 'the step follows the first pad left');
  assert.equal(stepAt().events, undefined, 'one pad left: a plain step again');
});

test('table identity: USED BY lists pads and steps; PLAYING VIA names the driver; linked pads share a playhead (Stage 4.6d)', () => {
  const { soundTableUsers, freeTableUsers } = tableUsage;
  const state = {
    sampler: { padInstruments: { A1: 0, A2: 1, B1: 0 } },
    tracker: { patterns: [{ length: 16, tracks: [{ steps: [
      { tbl: 0 }, { tbl: 16 }, { tableId: 2 }, { tbl: 129 }, {}, ...Array(11).fill({}),
    ] }] }] },
  };
  assert.deepEqual(soundTableUsers(state, 'B1'), { pads: ['A1', 'B1'], steps: ['P1 T1 S00 TBL', 'P1 T1 S01 TBL'] },
    'A1 owns it, B1 is linked; TBL 0 (A1) and TBL 16 (B1, which plays A1) both count');
  assert.deepEqual(freeTableUsers(state, 2), { pads: [], steps: ['P1 T1 S02 TBX', 'P1 T1 S03 TBL'] }, 'T129 = free table 2');
  assert.equal(playhead.soundTableKey('B1', 'A1'), playhead.padTableKey('A1'));
  const steps = [row(0, null), row(1, null)];
  playhead.recordTableRun('free:99', { start: 'trig', steps }, 1, 10, 0.01, 1, 'A1 · STEP 05 · TBX');
  assert.equal(playhead.tableRowsAt('free:99', 10.005).via, 'A1 · STEP 05 · TBX');
});

test('FX-only steps and note-only bends act on the note ringing on the track (Stage 4.7)', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    hasVoice: audioEngine.hasVoice, changeVoiceAt: audioEngine.changeVoiceAt, killVoiceAt: audioEngine.killVoiceAt,
    releaseVoiceAt: audioEngine.releaseVoiceAt,
    getPadInstrument: projectController.getPadInstrument, getState: projectController.getState,
  };
  const sound = { volume: 1, fineTune: 0, pan: 0, lowpassHz: 20000, highpassHz: 20, resonance: 0, modSlots: [], tableTic: 1, table: null };
  const log = [];
  let ringing = true;
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 100, sampleRate: 100, duration: 1 });
    audioEngine.triggerPad = (padId, options) => { log.push(['hit', padId, options.scheduledTime]); return `v${log.length}`; };
    audioEngine.hasVoice = () => ringing;
    audioEngine.changeVoiceAt = (id, time, change) => { log.push(['change', id, time, change]); return true; };
    audioEngine.killVoiceAt = (id, time) => log.push(['kil', id, time]);
    audioEngine.releaseVoiceAt = (id, time) => log.push(['off', id, time]);
    projectController.getPadInstrument = () => sound;
    projectController.getState = () => ({ settings: { bpm: 120, activePatternIndex: 0 }, sampler: { pads: { A1: {} } }, tracker: { tables: [] } });
    trackerBridge.setPadSettingsProvider(() => ({ pitch: 2 }));
    const tick = 0.125 / 6; // M8 ticks: 6 per step since Stage 6 step 3a (was 8)
    const step = (s, time = 1) => { log.length = 0; trackerBridge.triggerEvent({ note: '---', instrumentId: null, ...s }, time, 0, undefined, 0.125, false, 0); return [...log]; };
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4' }, 0, 0, undefined, 0.125, false, 0);
    const fxOnly = step({ fx: 'LPF', fxValue: -64, fx2: 'KIL', fx2Value: 4 });
    assert.equal(fxOnly[0][0], 'change');
    // Step 6b: 20 (hex) = one octave, so LPF -40 (hex, -64) is exactly 2 octaves.
    assert.ok(Math.abs(fxOnly[0][3].sound.lowpassOctaves + 2) < 1e-9, 'LPF -40 darkens the ringing note by 2 octaves');
    assert.deepEqual(fxOnly[1], ['kil', 'v1', 1 + 4 * tick], 'KIL 04 cuts it 4 ticks after the step');
    const fxBend = step({ fx: 'BND', fxValue: -12, fx2: 'BND', fx2Value: 12 });
    assert.deepEqual(fxBend[0][3].bendBy, { semitones: -12, glide: 0.0625 }, 'FX-only BND keeps FX1 priority and phrase timing');
    const bend = step({ note: 'G-4' });
    assert.deepEqual(bend[0][3].pitchTo, { semitones: 9, glide: 0 }, 'a bare note re-pitches it from the pad tuning (+2), instantly');
    const slide = step({ note: 'G-4', fx: 'PSL', fxValue: 8 });
    assert.ok(Math.abs(slide[0][3].pitchTo.glide - 8 * tick) < 1e-12, 'PSL 08 glides over 8 ticks');
    sound.table = { start: 'trig', steps: [{ pitch: null, volume: null, fx: 'PSL', fxValue: 4 }] };
    assert.ok(Math.abs(step({ note: 'A-4' })[0][3].pitchTo.glide - 4 * tick) < 1e-12, 'PSL in row 1 of the sound table: always glide');
    sound.table = null;
    assert.deepEqual(step({}), [], 'an empty step does nothing');
    ringing = false;
    assert.deepEqual(step({ fx: 'VOL', fxValue: -20 }), [], 'nothing ringing: nothing happens');
  } finally {
    Object.assign(audioEngine, {
      getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad, hasVoice: originals.hasVoice,
      changeVoiceAt: originals.changeVoiceAt, killVoiceAt: originals.killVoiceAt, releaseVoiceAt: originals.releaseVoiceAt,
    });
    Object.assign(projectController, { getPadInstrument: originals.getPadInstrument, getState: originals.getState });
    trackerBridge.setPadSettingsProvider(null);
  }
});

test('a phrase step can hold a note or FX with no pad (Stage 4.7 FX-only and note-only steps)', () => {
  projectController.updateStep(0, 11, { instrumentId: null, note: 'G-4', fx: 'LPF', fxValue: -40 }, 0);
  const step = projectController.getState().tracker.patterns[0].tracks[0].steps[11];
  assert.deepEqual([step.instrumentId, step.note, step.fx, step.fxValue], [null, 'G-4', 'LPF', -40]);
});

test('LEGATO: same pad glides the held note, a bare OFF releases it, another pad ends it (Stage 4.7b)', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    hasVoice: audioEngine.hasVoice, changeVoiceAt: audioEngine.changeVoiceAt, releaseVoiceAt: audioEngine.releaseVoiceAt,
    releaseGatedVoice: audioEngine.releaseGatedVoice,
    getPadInstrument: projectController.getPadInstrument, getState: projectController.getState,
  };
  const sound = { volume: 1, fineTune: 0, pan: 0, lowpassHz: 20000, highpassHz: 20, resonance: 0, modSlots: [], tableTic: 1,
    table: { start: 'trig', steps: [{ pitch: null, volume: null, fx: 'PSL', fxValue: 8 }] } };
  const log = [];
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 100, sampleRate: 100, duration: 1 });
    audioEngine.triggerPad = (padId, options) => { log.push(['hit', padId, options.gated]); return `v${log.length}`; };
    audioEngine.hasVoice = () => true;
    audioEngine.changeVoiceAt = (id, time, change) => { log.push(['glide', id, change.pitchTo]); return true; };
    audioEngine.releaseVoiceAt = (id, time) => log.push(['off', id, time]);
    audioEngine.releaseGatedVoice = (id, time) => log.push(['gate-off', id, time]);
    projectController.getPadInstrument = () => sound;
    projectController.getState = () => ({ settings: { bpm: 120, activePatternIndex: 0 }, sampler: { pads: { A1: {}, A2: {} } }, tracker: { tables: [] } });
    trackerBridge.setPadSettingsProvider(() => ({ triggerMode: 'legato' }));
    const tick = 0.125 / 6; // M8 ticks: 6 per step since Stage 6 step 3a (was 8)
    const play = (step, time) => trackerBridge.triggerEvent(step, time, 0, undefined, 0.125, false, 0);
    play({ instrumentId: 0, note: 'C-4' }, 0);
    play({ instrumentId: 0, note: 'E-4' }, 0.125);
    assert.deepEqual(log[0], ['hit', 'A1', true], 'LEGATO holds like GATE');
    assert.equal(log[1][0], 'glide', 'the second note does not re-hit');
    assert.equal(log[1][2].semitones, 4);
    assert.ok(Math.abs(log[1][2].glide - 8 * tick) < 1e-12, 'it glides by the table PSL');
    play({ instrumentId: 0, note: 'G-4', fx: 'PSL', fxValue: 0 }, 0.25);
    assert.deepEqual(log[2][2], { semitones: 7, glide: 0 }, "the step's PSL 00 makes it jump");
    play({ instrumentId: null, note: 'OFF' }, 0.375);
    assert.deepEqual(log.slice(3).map((entry) => entry[0]), ['gate-off', 'off'], 'a bare OFF releases the held note');
    log.length = 0;
    play({ instrumentId: 0, note: 'C-4' }, 1);
    play({ instrumentId: 1, note: 'C-4' }, 1.125);
    assert.deepEqual(log.map((entry) => entry[0]), ['hit', 'gate-off', 'off', 'hit'], 'another pad ends the LEGATO hold and plays fresh');
  } finally {
    Object.assign(audioEngine, {
      getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad, hasVoice: originals.hasVoice,
      changeVoiceAt: originals.changeVoiceAt, releaseVoiceAt: originals.releaseVoiceAt, releaseGatedVoice: originals.releaseGatedVoice,
    });
    Object.assign(projectController, { getPadInstrument: originals.getPadInstrument, getState: originals.getState });
    trackerBridge.setPadSettingsProvider(null);
  }
});

test('deleting a pad sample gives a fresh pad: sound reset, link ended, hits removed (2026-12-07)', () => {
  projectController.setPadLowpass('A5', 800);
  projectController.setPadModSlot('A5', 0, { amount: 50 });
  projectController.setPadTableTic('A5', 6);
  projectController.linkPad('B5', 'A5');
  projectController.updateStep(0, 0, { note: 'C-4', instrumentId: projectController.getPadInstrumentId('A5') });
  projectController.resetPadSound('A5');
  const fresh = projectController.getPadInstrument('A5');
  assert.equal(fresh.lowpassHz, 20000, 'filter back to open');
  assert.equal(fresh.modSlots[0].amount, 0, 'MOD slots back to default');
  assert.equal(fresh.tableTic, 1, 'table timing back to default');
  assert.equal(fresh.table, null, 'sound table cleared');
  assert.equal(projectController.getPadLinkOwner('B5'), null, 'a pad linked to it keeps the sound as its own');
  assert.equal(projectController.getPadInstrument('B5').lowpassHz, 800);
  assert.equal(projectController.getState().tracker.patterns[0].tracks[0].steps[0].instrumentId, null, 'its hits are gone');
});

test('stacking rules: typed and live hits stack in any order, the first stays primary (2026-12-08)', () => {
  const track = projectController.getSelectedTrackIndex();
  const hit = (padId, note = 'C-4', velocity = 100) => ({
    id: `e${padId}-${note}-${Math.random()}`, note, instrumentId: padId, padId, velocity, subTickOffset: 0,
    playMode: 'one-shot', sliceStartFrame: 0, sliceEndFrame: 100, isReversed: false,
  });
  const stepAt = (index) => projectController.getState().tracker.patterns[0].tracks[track].steps[index];

  // Typed first, then a live hit: the typed note becomes the stack's primary.
  projectController.updateStep(0, 20 % projectController.getState().tracker.patterns[0].length, { note: 'D-4', instrumentId: 1, velocity: 90 }, track);
  const s1 = 20 % projectController.getState().tracker.patterns[0].length;
  projectController.recordLiveHit(0, s1, track, { note: 'C-4', instrumentId: 2, velocity: 100 }, hit(2), hit(1, 'D-4', 90));
  assert.deepEqual(stepAt(s1).events.map((e) => e.padId), [1, 2], 'typed A2 stays first, the live A3 joins underneath');
  assert.deepEqual([stepAt(s1).instrumentId, stepAt(s1).note], [1, 'D-4'], 'the step row still shows the typed primary');

  // Live first, then a typed pad: it joins underneath; the live hit stays primary.
  const s2 = (s1 + 1) % projectController.getState().tracker.patterns[0].length;
  projectController.recordLiveHit(0, s2, track, { note: 'C-4', instrumentId: 3, velocity: 100 }, hit(3));
  projectController.addStepEvent(0, s2, track, hit(4, 'E-4'));
  assert.deepEqual(stepAt(s2).events.map((e) => e.padId), [3, 4]);
  assert.equal(stepAt(s2).instrumentId, 3, 'the recorded hit stays primary');

  // The same pad on the same note replaces its entry; a different note on that pad stacks (a chord).
  projectController.recordLiveHit(0, s2, track, { note: 'E-4', instrumentId: 4, velocity: 70 }, hit(4, 'E-4', 70));
  assert.deepEqual(stepAt(s2).events.map((e) => [e.padId, e.velocity]), [[3, 100], [4, 70]], 'same pad, same note: replaced, not doubled');
  // Stage 6 step 5d: 2 hits per step (was 3), so the stack is full here; a new note swaps the second hit.
  projectController.recordLiveHit(0, s2, track, { note: 'G-4', instrumentId: 4, velocity: 100 }, hit(4, 'G-4'));
  assert.deepEqual(stepAt(s2).events.map((e) => [e.padId, e.note]), [[3, 'C-4'], [4, 'G-4']], 'same pad, new note on a full step: swaps the second hit');
  projectController.updateStep(0, s2, { note: 'A-4' }, track);
  assert.deepEqual(stepAt(s2).events.map((e) => [e.padId, e.note]), [[3, 'A-4'], [4, 'G-4']], 'the primary note changes, the stack stays');

  // A full stack drops its non-primary hit, never the primary.
  projectController.addStepEvent(0, s2, track, hit(5));
  assert.deepEqual(stepAt(s2).events.map((e) => e.padId), [3, 5], 'the primary survives a full stack');

  // Each hit has its own offset; the primary's offset is also the step's SUB.
  projectController.updateStepEvent(0, s2, track, 1, { subTickOffset: 3 });
  assert.deepEqual(stepAt(s2).events.map((e) => e.subTickOffset), [0, 3], 'only the second hit moves');
  assert.equal(stepAt(s2).subTickOffset, 0, 'the step SUB follows the primary only');
  // MTT since 3c; since groove parity A2 (owner 2026-12-18) the saved range is -128 (80) to +127 (7F),
  // and playback limits it to one step of its row. Was -48..+47, and -8..+8 eighths before that.
  projectController.updateStepEvent(0, s2, track, 0, { subTickOffset: -160 });
  assert.equal(stepAt(s2).events[0].subTickOffset, -128, 'clamped to -128 (80)');
  assert.equal(stepAt(s2).subTickOffset, -128, 'the step MTT shows the primary offset');
  projectController.updateStep(0, s2, { subTickOffset: 2 }, track);
  assert.equal(stepAt(s2).events[0].subTickOffset, 2, 'the step SUB nudges the primary');
  projectController.removeStepEvent(0, s2, track, 0);
  assert.equal(stepAt(s2).subTickOffset, 3, 'the next hit becomes primary with its own offset');

  // Clearing the note still clears the step.
  projectController.updateStep(0, s2, { note: '---' }, track);
  assert.equal(stepAt(s2).events, undefined);
});
