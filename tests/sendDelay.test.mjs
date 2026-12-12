// Stage 5 T3 (2026-12-11): one shared delay send, M8 style, fed per pad (DEL send 00-FF).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { build } from 'esbuild';
import { inlineProjectModules } from './helpers/inlineProjectModules.mjs';

const STORAGE_KEY = 'SP_M8X_PROJECT_STATE_V1';
const bundle = async (entry) => import(`data:text/javascript;base64,${Buffer.from((await build({
  entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node',
})).outputFiles[0].text).toString('base64')}`);
const send = await bundle('src/fx/sendDelay.ts');
const { VoiceFxPool } = await bundle('src/fx/VoiceFxPool.ts');

async function loadController(saved = new Map()) {
  globalThis.window = {};
  globalThis.localStorage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
  const compiled = ts.transpileModule(
    await readFile(new URL('../src/project/projectController.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  const source = inlineProjectModules(compiled);
  const url = `data:text/javascript;base64,${Buffer.from(`${source}\n// ${Math.random()}`).toString('base64')}`;
  return { controller: (await import(url)).projectController, saved };
}

// A minimal Web Audio fake that records connections.
function fakeContext() {
  const edges = [];
  const param = (value = 0) => ({
    value,
    setValueAtTime(v) { this.value = v; }, setTargetAtTime(v) { this.value = v; },
    cancelAndHoldAtTime() {}, linearRampToValueAtTime(v) { this.value = v; }, exponentialRampToValueAtTime(v) { this.value = v; },
  });
  const node = (kind, extra = {}) => {
    const n = { kind, ...extra, connect(target) { edges.push([n, target]); return target; }, disconnect() {} };
    return n;
  };
  return {
    edges,
    currentTime: 0,
    createGain: () => node('gain', { gain: param(1) }),
    createDelay: (max) => node('delay', { max, delayTime: param(0) }),
    createBiquadFilter: () => node('filter', { type: 'lowpass', frequency: param(350), Q: param(1) }),
    createStereoPanner: () => node('panner', { pan: param(0) }),
    createWaveShaper: () => node('shaper', { curve: null }),
  };
}

test('M8 TIME format, feedback, return and send math', () => {
  assert.equal(send.sendDelayBeats(0x40), 4, '40 = 4 beats');
  assert.equal(send.sendDelayBeats(0x08), 0.5, '08 = half a beat');
  assert.equal(send.sendDelayBeats(0x0C), 0.75, '0C = dotted eighth');
  assert.equal(send.sendDelayBeats(0x00), 1 / 16, '00 plays as one sixteenth');
  assert.equal(send.sendDelaySeconds(0x10, 120), 0.5, 'one beat at 120 BPM');
  assert.equal(send.sendDelaySeconds(0xFF, 40), 3.99, 'kept inside the 4 s line');
  assert.equal(send.sendDelaySeconds(0x10, Number.NaN), 0.5, 'a bad tempo falls back to 120');
  assert.equal(send.sendDelayFeedbackGain(0xFF), 0.9, 'feedback never reaches 1');
  assert.equal(send.sendDelayFeedbackGain(0), 0);
  assert.equal(send.sendDelayReturnGain(0xFF), 1);
  assert.equal(send.sendLevelGain(0), 0, 'DEL 00 = no echo');
  assert.equal(send.sendLevelGain(300), 1, 'clamped');
  assert.deepEqual(send.normalizeSendDelay({ timeL: -4, timeR: 12.6, feedback: 999, ret: 0x80 }), { timeL: 0, timeR: 13, feedback: 255, ret: 0x80 });
  assert.equal(send.isSendDelaySettings({ timeL: 1, timeR: 2, feedback: 3 }), false);
  assert.equal(send.isSendDelaySettings({ ...send.DEFAULT_SEND_DELAY }), true);
});

test('the delay is a stable cross-feedback line that returns only to its destination', () => {
  const context = fakeContext();
  const destination = { kind: 'mst-input' };
  const delay = new send.SendDelay(context, destination);
  assert.equal(delay.input.channelCount, 1, 'mono send input');
  const into = (target) => context.edges.filter(([, to]) => to === target).map(([from]) => from.kind);
  assert.deepEqual(into(destination), ['gain'], 'only the return gain reaches MST');
  const delays = context.edges.filter(([from]) => from.kind === 'delay').map(([from]) => from);
  assert.equal(new Set(delays).size, 2, 'left and right lines');
  delay.apply({ timeL: 0x10, timeR: 0x08, feedback: 0xFF, ret: 0x80 }, 120, 1);
  const [left, right] = [...new Set(delays)];
  assert.equal(left.delayTime.value, 0.5);
  assert.equal(right.delayTime.value, 0.25);
  const feedbacks = context.edges
    .filter(([from, to]) => from.kind === 'gain' && from !== delay.input && to.kind === 'delay')
    .map(([from]) => from.gain.value);
  assert.ok(feedbacks.length === 2 && feedbacks.every((g) => g <= 0.9), 'loop gain stays below 1');
});

test('each voice slot sends after track volume and the T5 duck, starting silent; no send without a destination', () => {
  const withSend = fakeContext();
  const sendInput = { kind: 'send-input' };
  const pool = new VoiceFxPool(withSend, [{ kind: 'busA' }, { kind: 'busB' }], sendInput);
  const slot = pool.slots[0];
  assert.equal(slot.sendGain.gain.value, 0, 'old projects stay dry');
  assert.ok(withSend.edges.some(([from, to]) => from === slot.trackGain && to === slot.duckGain), 'track volume feeds the duck');
  assert.ok(withSend.edges.some(([from, to]) => from === slot.duckGain && to === slot.sendGain), 'the send sits after the duck (T5: the delay captures the pump)');
  assert.ok(withSend.edges.some(([from, to]) => from === slot.sendGain && to === sendInput));
  const without = fakeContext();
  const plain = new VoiceFxPool(without, [{ kind: 'busA' }, { kind: 'busB' }]);
  assert.ok(!without.edges.some(([from]) => from === plain.slots[0].sendGain), 'not connected anywhere');
});

test('projects: delay settings load with defaults, clamp, and edits skip undo; DEL send lives on the instrument', async () => {
  const { controller, saved } = await loadController();
  assert.deepEqual(controller.getSendDelay(), send.DEFAULT_SEND_DELAY, 'new projects get the defaults');
  const legacy = structuredClone(controller.getState());
  delete legacy.settings.sendDelay;
  for (const instrument of Object.values(legacy.sampler.instruments)) delete instrument.delaySend;
  controller.importProjectJson(legacy);
  assert.deepEqual(controller.getSendDelay(), send.DEFAULT_SEND_DELAY, 'missing: defaults');
  assert.equal(controller.getPadInstrument('A1').delaySend, 0, 'old pads stay dry');

  const malformed = structuredClone(controller.getState());
  malformed.settings.sendDelay = { timeL: 'x' };
  controller.importProjectJson(malformed);
  assert.deepEqual(controller.getSendDelay(), send.DEFAULT_SEND_DELAY, 'malformed: defaults, project still loads');

  const outOfRange = structuredClone(controller.getState());
  outOfRange.settings.sendDelay = { timeL: 300, timeR: -1, feedback: 12.4, ret: 0x40 };
  controller.importProjectJson(outOfRange);
  assert.deepEqual(controller.getSendDelay(), { timeL: 255, timeR: 0, feedback: 12, ret: 0x40 }, 'clamped and rounded');

  controller.setSendDelay('feedback', 0x90);
  controller.setPadDelaySend('A1', 0x40);
  assert.equal(controller.getSendDelay().feedback, 0x90);
  assert.equal(controller.getPadInstrument('A1').delaySend, 0x40);
  assert.equal(JSON.parse(saved.get(STORAGE_KEY)).settings.sendDelay.feedback, 0x90, 'saved with the project');
  assert.throws(() => controller.setPadDelaySend('A1', 256));
  assert.throws(() => controller.setSendDelay('timeL', 1.5));
  controller.undo();
  assert.equal(controller.getSendDelay().feedback, 0x90, 'delay settings are not undone');
  assert.equal(controller.getPadInstrument('A1').delaySend, 0x40, 'sound settings are not undone');

  const badSend = structuredClone(controller.getState());
  badSend.sampler.instruments[controller.getPadInstrumentId('A1')].delaySend = 999;
  assert.throws(() => controller.importProjectJson(badSend), 'an invalid DEL send is rejected like other instrument values');
});

test('T3b: delay commands save in every FX lane of phrases and tables with full 00-FF values', async () => {
  const { controller } = await loadController();
  controller.updateStep(0, 0, { fx: 'XDL', fxValue: 0x0C, fx2: 'XDR', fx2Value: 0x0B, fx3: 'VDE', fx3Value: 0xC0 }, 0);
  const step = controller.getState().tracker.patterns[0].tracks[0].steps[0];
  assert.deepEqual([step.fx, step.fxValue, step.fx2, step.fx2Value, step.fx3, step.fx3Value], ['XDL', 0x0C, 'XDR', 0x0B, 'VDE', 0xC0], 'XDL and XDR on one step');
  controller.updateStep(0, 1, { fx: 'XDF', fxValue: 0xF0, fx2: 'XDT', fx2Value: 0x21 }, 0);
  const second = controller.getState().tracker.patterns[0].tracks[0].steps[1];
  assert.equal(second.fxValue, 0xF0, 'F0 is not clamped to 7F');
  assert.equal(second.fx2Value, 0x21);
  const tableId = controller.createTable(0);
  controller.updateTableStep(tableId, 0, { fx: 'XDF', fxValue: 0x10, fx2: 'XDF', fx2Value: 0xE0, fx3: 'XDR', fx3Value: 0x30 }, 0);
  const row = controller.getTables(0).find((item) => item.id === tableId).steps[0];
  assert.deepEqual([row.fx, row.fxValue, row.fx2, row.fx2Value, row.fx3, row.fx3Value], ['XDF', 0x10, 'XDF', 0xE0, 'XDR', 0x30], 'free table rows take them');
  controller.updatePadTableStep('A1', 4, { fx: 'XDF', fxValue: 0x80, fx2: 'VDE', fx2Value: 0x40 });
  const padRow = controller.getPadInstrumentTable('A1').steps[4];
  assert.deepEqual([padRow.fx, padRow.fxValue, padRow.fx2, padRow.fx2Value], ['XDF', 0x80, 'VDE', 0x40], 'the pad\'s own table takes them');
  const reloaded = structuredClone(controller.getState());
  controller.importProjectJson(reloaded);
  assert.equal(controller.getState().tracker.patterns[0].tracks[0].steps[0].fx2, 'XDR', 'a saved project with them loads');
});
