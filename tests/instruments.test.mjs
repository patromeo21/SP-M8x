import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { inlineProjectModules } from './helpers/inlineProjectModules.mjs';

const compileFile = async (path) => ts.transpileModule(await readFile(new URL(path, import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const asModuleUrl = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;

async function loadInstruments() {
  const ahdsr = asModuleUrl(await compileFile('../src/audio/ahdsr.ts'));
  const modulation = asModuleUrl(await compileFile('../src/audio/modulation.ts'));
  return import(asModuleUrl((await compileFile('../src/project/instruments.ts'))
    .replace("'../audio/ahdsr'", `'${ahdsr}'`)
    .replace("'../audio/modulation'", `'${modulation}'`)));
}

test('instrument labels run iA1-iH16 and values are validated (Stage 4.1a)', async () => {
  const { instrumentLabel, createInstrument, sanitizeInstrument, fineTuneRate, INSTRUMENT_COUNT, resolveModulators, validateModSlot, tickSeconds } = await loadInstruments();
  assert.equal(INSTRUMENT_COUNT, 128);
  assert.deepEqual([0, 15, 16, 63, 64, 127].map(instrumentLabel), ['iA1', 'iA16', 'iB1', 'iD16', 'iE1', 'iH16']);
  assert.throws(() => instrumentLabel(128), /instrument/i);
  const fresh = createInstrument(64);
  assert.deepEqual([fresh.name, fresh.volume, fresh.fineTune, fresh.pan], ['EMPTY iE1', 1, 0, 0]);
  assert.deepEqual([fresh.lowpassHz, fresh.highpassHz], [20000, 20], 'the instrument filter starts open (Stage 4.2)');
  const older = sanitizeInstrument({ id: 3, name: 'kick', volume: 0.5 }, 3);
  assert.deepEqual([older.lowpassHz, older.highpassHz], [20000, 20], 'instruments saved before 4.2 get an open filter');
  assert.throws(() => sanitizeInstrument({ id: 3, name: 'kick', lowpassHz: 50 }, 3), /Low-pass/);
  assert.throws(() => sanitizeInstrument({ id: 3, name: 'kick', highpassHz: 9000 }, 3), /High-pass/);
  assert.deepEqual(sanitizeInstrument({ id: 3, name: 'kick' }, 3).fineTune, 0, 'missing new fields get defaults');
  assert.throws(() => sanitizeInstrument({ id: 3, name: 'kick', fineTune: 101 }, 3), /Fine tune/);
  assert.throws(() => sanitizeInstrument({ id: 3, name: 'kick', pan: -1.5 }, 3), /Pan/);
  assert.throws(() => sanitizeInstrument({ id: 4, name: 'kick' }, 3), /wrong ID/);
  assert.ok(Math.abs(fineTuneRate(100) - 2 ** (1 / 12)) < 1e-12);

  // Stage 4.3a: resonance and four modulation slots, tempo-synced in ticks.
  assert.equal(fresh.resonance, 0);
  assert.deepEqual(fresh.modSlots.map((slot) => slot.type), ['off', 'off', 'off', 'off']);
  const savedBefore43 = sanitizeInstrument({ id: 5, name: 'snare', lowpassHz: 900 }, 5);
  assert.deepEqual([savedBefore43.resonance, savedBefore43.modSlots.length], [0, 4], 'older instruments get defaults');
  assert.throws(() => validateModSlot({ type: 'drum', destination: 'volume', amount: 0, attackTicks: 0, holdTicks: 0, decayTicks: 0 }), /type/);
  assert.throws(() => validateModSlot({ type: 'ahd', destination: 'res', amount: 0, attackTicks: 0, holdTicks: 0, decayTicks: 0 }), /destination/);
  assert.throws(() => validateModSlot({ type: 'ahd', destination: 'pan', amount: 101, attackTicks: 0, holdTicks: 0, decayTicks: 0 }), /amount/);
  assert.throws(() => validateModSlot({ type: 'ahd', destination: 'pan', amount: 10, attackTicks: 256, holdTicks: 0, decayTicks: 0 }), /ticks/);
  assert.throws(() => sanitizeInstrument({ id: 5, name: 'snare', resonance: 2 }, 5), /Resonance/);
  assert.equal(tickSeconds(120), 0.015625, '120 BPM: a 16th is 0.125 s, 8 ticks per step');
  const withMods = { modSlots: [
    { type: 'ahd', destination: 'pitch', amount: -25, attackTicks: 8, holdTicks: 0, decayTicks: 16 },
    { type: 'off', destination: 'volume', amount: 100, attackTicks: 0, holdTicks: 0, decayTicks: 8 },
    { type: 'ahd', destination: 'volume', amount: 0, attackTicks: 0, holdTicks: 0, decayTicks: 8 },
    { type: 'ahd', destination: 'pan', amount: 100, attackTicks: 0, holdTicks: 4, decayTicks: 0 },
  ] };
  assert.deepEqual(resolveModulators(withMods, 120), [
    { destination: 'pitch', amount: -0.25, attack: 0.125, hold: 0, decay: 0.25 },
    { destination: 'pan', amount: 1, attack: 0, hold: 0.0625, decay: 0 },
  ]);
  assert.deepEqual(resolveModulators(withMods, 60)[0].attack, 0.25, 'times follow the tempo');
  assert.deepEqual(resolveModulators(fresh, Number.NaN), [], 'no active slots needs no tempo');
  // Stage 4.3b: LFO slots. Slots saved by 4.3a (no LFO fields) get LFO defaults.
  const saved43a = validateModSlot({ type: 'ahd', destination: 'pan', amount: 10, attackTicks: 0, holdTicks: 0, decayTicks: 4 });
  assert.deepEqual([saved43a.lfoShape, saved43a.lfoTrigger, saved43a.lfoPeriodTicks], ['tri', 'retrig', 32]);
  const lfoSlot = { type: 'lfo', destination: 'lowpass', amount: -40, attackTicks: 0, holdTicks: 0, decayTicks: 16,
    lfoShape: 'square-down', lfoTrigger: 'free', lfoPeriodTicks: 64 };
  assert.deepEqual(validateModSlot(lfoSlot), lfoSlot);
  assert.throws(() => validateModSlot({ ...lfoSlot, lfoShape: 'drunk' }), /LFO shape/);
  assert.throws(() => validateModSlot({ ...lfoSlot, lfoTrigger: 'sync' }), /LFO trigger/);
  assert.throws(() => validateModSlot({ ...lfoSlot, lfoPeriodTicks: 0 }), /LFO rate/);
  assert.deepEqual(resolveModulators({ modSlots: [lfoSlot] }, 120, 7), [{
    kind: 'lfo', destination: 'lowpass', amount: -0.4, shape: 'square-down', trigger: 'free', period: 1, seed: 7,
  }], '64 ticks at 120 BPM is a two-beat cycle (1 s)');
});

test('old projects move pad volume and envelope into instruments once, with a backup (Stage 4.1a)', async () => {
  const envelope = { attackTime: 0.01, holdTime: 0, decayTime: 0.2, sustainLevel: 0.5, releaseTime: 0.3 };
  const legacy = {
    settings: { activePatternIndex: 0, bpm: 120, masterVolume: 0.8 },
    sampler: { pads: {
      A1: { id: 'A1', bank: 'A', name: 'kick', isPolyphonic: true, fileName: null, targetTrack: 2, volume: 0.6, chokeGroup: 3, sliActive: false, adsr: envelope },
      D16: { id: 'D16', bank: 'D', name: 'hat', isPolyphonic: false, fileName: null, targetTrack: 0, volume: 0.25, chokeGroup: null, sliActive: false },
    } },
    tracker: { patterns: [{ id: 1, name: 'Old', steps: [{ note: 'C-4', sampleId: 'A1' }] }] },
  };
  const initial = JSON.stringify(legacy);
  const store = new Map([['SP_M8X_PROJECT_STATE_V1', initial]]);
  globalThis.window = {};
  globalThis.localStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  try {
    const source = inlineProjectModules(await compileFile('../src/project/projectController.ts'));
    const { projectController } = await import(asModuleUrl(source));
    const state = projectController.getState();
    assert.equal(state.sampler.instruments.length, 128);
    assert.equal(projectController.getPadInstrumentId('A1'), 0, 'pad A1 plays iA1');
    assert.equal(projectController.getPadInstrumentId('D16'), 63, 'pad D16 plays iD16');
    const kick = projectController.getPadInstrument('A1');
    assert.deepEqual([kick.name, kick.volume, kick.fineTune, kick.pan], ['kick', 0.6, 0, 0]);
    assert.deepEqual(kick.adsr, envelope, 'the envelope moves with the sound');
    assert.equal(projectController.getPadInstrument('D16').volume, 0.25);
    assert.equal(state.sampler.instruments[64].name, 'EMPTY iE1', 'extra slots start empty');
    assert.equal('volume' in state.sampler.pads.A1, false, 'the pad no longer holds volume');
    assert.equal('adsr' in state.sampler.pads.A1, false, 'the pad no longer holds the envelope');
    assert.deepEqual([state.sampler.pads.A1.chokeGroup, state.sampler.pads.A1.targetTrack], [3, 2], 'pad fields stay on the pad');
    assert.equal(store.get('SP_M8X_PROJECT_STATE_BEFORE_8_TRACKS'), initial, 'the original project is backed up');

    projectController.setPadFineTune('A1', -25);
    projectController.setPadPan('A1', 0.5);
    projectController.setPadVolume('A1', 0.9);
    assert.throws(() => projectController.setPadFineTune('A1', 150), /Fine tune/);
    assert.throws(() => projectController.setPadPan('A1', 2), /Pan/);
    projectController.setPadLowpass('A1', 1200);
    projectController.setPadHighpass('B1', 300);
    assert.deepEqual([projectController.getPadInstrument('A1').lowpassHz, projectController.getPadInstrument('A1').highpassHz], [1200, 20]);
    assert.deepEqual([projectController.getPadInstrument('B1').lowpassHz, projectController.getPadInstrument('B1').highpassHz], [20000, 300],
      'each instrument keeps its own filter; editing A1 does not touch B1 (Stage 4.2)');
    assert.throws(() => projectController.setPadLowpass('A1', 30000), /Low-pass/);
    projectController.setPadResonance('A1', 0.4);
    projectController.setPadModSlot('A1', 2, { type: 'ahd', destination: 'lowpass', amount: 60, decayTicks: 32 });
    assert.throws(() => projectController.setPadModSlot('A1', 4, { type: 'ahd' }), /slot/);
    assert.throws(() => projectController.setPadModSlot('A1', 0, { amount: 500 }), /amount/);
    assert.deepEqual(projectController.getPadInstrument('A1').modSlots[2],
      { type: 'ahd', destination: 'lowpass', amount: 60, attackTicks: 0, holdTicks: 0, decayTicks: 32, lfoShape: 'tri', lfoTrigger: 'retrig', lfoPeriodTicks: 32 });
    assert.equal(projectController.getPadInstrument('B1').modSlots[2].type, 'off', 'slots belong to one instrument');
    const saved = JSON.parse(store.get('SP_M8X_PROJECT_STATE_V1'));
    assert.deepEqual([saved.sampler.instruments[0].fineTune, saved.sampler.instruments[0].pan, saved.sampler.instruments[0].volume], [-25, 0.5, 0.9]);

    const { projectController: reloaded } = await import(asModuleUrl(`${source}\n// reload`));
    assert.deepEqual(reloaded.getState().sampler, projectController.getState().sampler, 'a reload keeps instruments unchanged');
    assert.equal(store.get('SP_M8X_PROJECT_STATE_BEFORE_8_TRACKS'), initial, 'no second backup on reload');
  } finally {
    delete globalThis.window;
    delete globalThis.localStorage;
  }
});
