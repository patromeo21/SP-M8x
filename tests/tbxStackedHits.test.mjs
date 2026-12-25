// TBX reaches both hits of a stacked step (owner 2026-12-24); TBL stays on the first one.
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const saved = new Map();
globalThis.window ??= {};
globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, String(v)), removeItem: (k) => saved.delete(k) };
const bundle = await build({
  stdin: {
    contents: "export { projectController } from './src/project/projectController.ts'; export { trackerBridge } from './src/tracker/trackerBridge.ts'; export { audioEngine } from './src/audio/audioEngine.ts'; export { freeTableNumber } from './src/project/projectController.ts';",
    resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
});
const { projectController: pc, trackerBridge, audioEngine, freeTableNumber } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const index = pc.getState().settings.activePatternIndex;
let hits = [];
Object.assign(audioEngine, {
  getContext: () => ({ currentTime: 0, state: 'running', sampleRate: 48000 }),
  getPadBuffer: () => ({ length: 48000, sampleRate: 48000, duration: 1 }),
  triggerPad: (pad, options) => { hits.push([pad, Boolean(options.modulation?.length)]); return `v${hits.length}`; },
  hasVoice: () => true, stopVoice() {}, killVoiceAt() {}, releaseVoiceAt() {}, releaseGatedVoice() {}, releaseTrackGatedVoicesAt() {},
});
trackerBridge.setPadSettingsProvider(() => ({}));
const play = (step) => { hits = []; trackerBridge.scheduleStep(step, 1, 0.125, undefined, index, false, new Set([2])); return hits; };
const hit = (padId, mtt) => ({
  id: `e${padId}-${mtt}`, note: 'C-4', instrumentId: padId, padId, velocity: 100, subTickOffset: mtt,
  playMode: 'one-shot', triggerMode: 'one-shot', plyMode: 'fwd', sliceStartFrame: 0, sliceEndFrame: 48000, isReversed: false,
});
const stack = (step, cells = {}) => {
  pc.updateStep(index, step, { note: 'C-4', instrumentId: 17, ...cells }, 2);
  pc.recordPadHit(index, step, 2, hit(18, 12), hit(17, 0));
};
const table = pc.createTable(2);
pc.updateTableStep(table, 0, { pitch: 7 });

test('a TBX on a stacked step runs on both hits, and stays on until TBX 00', () => {
  stack(0, { tableId: table });
  stack(2);
  stack(4, { tableId: 0 });
  assert.deepEqual(play(0), [['B2', true], ['B3', true]], 'the throw');
  assert.deepEqual(play(2), [['B2', true], ['B3', true]], 'held');
  assert.deepEqual(play(4), [['B2', false], ['B3', false]], 'TBX 00 stops it for both');
});

test('TBL still belongs to the first hit only', () => {
  stack(6, { tbl: freeTableNumber(table) });
  assert.deepEqual(play(6), [['B2', true], ['B3', false]]);
});
