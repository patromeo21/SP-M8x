import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

test('phrase Gate OFF and retrigger release voices at the scheduled event time', async () => {
  const calls = [];
  let nextVoice = 0;
  const context = { currentTime: 10, sampleRate: 100 };
  const buffer = { length: 200, sampleRate: 100, duration: 2 };
  const engine = {
    getContext: () => context,
    getPadBuffer: () => buffer,
    triggerPad: (pad, options) => {
      const id = `voice${++nextVoice}`;
      calls.push(['trigger', id, pad, options]);
      return id;
    },
    releaseGatedVoice: (id, time) => calls.push(['release', id, time]),
    releaseTrackGatedVoicesAt: (pad, track, time) => calls.push(['off', pad, track, time]),
  };
  const controller = {
    getState: () => ({ sampler: { pads: {} }, tracker: { tables: [] } }),
  };
  globalThis.__trackerGateTest = { engine, controller };
  try {
    const result = await build({
      entryPoints: ['src/tracker/trackerBridge.ts'], bundle: true, write: false, format: 'esm', platform: 'node',
      plugins: [{
        name: 'tracker-gate-mocks',
        setup(build) {
          build.onResolve({ filter: /^(..\/audio\/audioEngine|..\/project\/projectController)$/ }, (args) => ({ path: args.path, namespace: 'mock' }));
          build.onLoad({ filter: /.*/, namespace: 'mock' }, (args) => ({
            contents: args.path.endsWith('audioEngine')
              ? 'export const audioEngine = globalThis.__trackerGateTest.engine;'
              : 'export const projectController = globalThis.__trackerGateTest.controller;',
            loader: 'js',
          }));
        },
      }],
    });
    const { TrackerBridge } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
    const bridge = new TrackerBridge();
    bridge.setPadSettingsProvider(() => ({ buffer, playbackMode: 'gate', startPct: 25, endPct: 75 }));
    const note = { note: 'C-4', instrumentId: 0 };
    const off = { note: 'OFF', instrumentId: 0 };
    bridge.triggerEvent(note, 10.1, 0);
    assert.equal(calls[0][3].gated, true);
    assert.equal(calls[0][3].loop, false);
    assert.equal(calls[0][3].sliceStart, 0.5);
    assert.equal(calls[0][3].sliceEnd, 1.5);
    bridge.triggerEvent(off, 10.2, 0);
    assert.deepEqual(calls.slice(1), [['off', 'A1', 0, 10.2], ['release', 'voice1', 10.2]]);
    bridge.triggerEvent(note, 10.3, 0);
    bridge.triggerEvent(note, 10.4, 0);
    assert.deepEqual(calls.at(-2), ['release', 'voice2', 10.4]);
    bridge.stopAllGateVoices();
    assert.deepEqual(calls.at(-1), ['release', 'voice3', 10]);
    bridge.triggerEvent({ note: 'C-4', instrumentId: 0 }, 10.5, 0, { playMode: 'one-shot' });
    assert.equal(calls.at(-1)[3].gated, false);
  } finally {
    delete globalThis.__trackerGateTest;
  }
});
