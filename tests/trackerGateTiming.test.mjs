import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

let bridgeModuleSequence = 0;

async function createBridge(engine, controller) {
  globalThis.__trackerGateTest = { engine, controller };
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
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}#bridge-${bridgeModuleSequence++}`;
  const { TrackerBridge } = await import(moduleUrl);
  return new TrackerBridge();
}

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
  const envelope = { attackTime: 0.01, holdTime: 0, decayTime: 0.2, sustainLevel: 0.5, releaseTime: 0.4 };
  const controller = {
    getState: () => ({ settings: { bpm: 120 }, sampler: { pads: {} }, tracker: { tables: [] } }),
    getPadLinkOwner: () => null,
    getPadInstrument: () => ({
      volume: 0.9, fineTune: 12, pan: -0.25, adsr: envelope, lowpassHz: 900, highpassHz: 120, resonance: 0.5,
      // M8 ticks since Stage 6 step 3a (6 per step): the same seconds as the old 8 and 16 ticks.
      modSlots: [
        { type: 'ahd', destination: 'lowpass', amount: 50, attackTicks: 0, holdTicks: 6, decayTicks: 12 },
        { type: 'off', destination: 'volume', amount: 100, attackTicks: 0, holdTicks: 0, decayTicks: 12 },
        { type: 'ahd', destination: 'pitch', amount: 0, attackTicks: 0, holdTicks: 0, decayTicks: 12 },
        { type: 'off', destination: 'volume', amount: 0, attackTicks: 0, holdTicks: 0, decayTicks: 12 },
      ],
    }),
  };
  try {
    const bridge = await createBridge(engine, controller);
    bridge.setPadSettingsProvider(() => ({
      buffer, playbackMode: 'gate', startPct: 25, endPct: 75, sliceMarkers: [10, 50, 100],
    }));
    const note = { note: 'C-4', instrumentId: 0 };
    const off = { note: 'OFF', instrumentId: 0 };
    bridge.triggerEvent(note, 10.1, 0);
    // Stage 4.1c: phrase notes carry the instrument's envelope, volume, fine tune and pan,
    // even for a pad that was never selected or tapped.
    assert.deepEqual(
      [calls[0][3].envelope, calls[0][3].padVolume, calls[0][3].fineTuneCents, calls[0][3].pan,
        calls[0][3].lowpassHz, calls[0][3].highpassHz, calls[0][3].resonance],
      [envelope, 0.9, 12, -0.25, 900, 120, 0.5],
    );
    // Stage 4.3: active slots become tempo-synced seconds (120 BPM: 6 M8 ticks = one 16th = 0.125 s).
    assert.deepEqual(calls[0][3].modulators,
      [
        { slot: 0, destination: 'lowpass', amount: 0.5, attack: 0, hold: 0.125, decay: 0.25, sustain: 0, release: 0 },
        { slot: 2, destination: 'pitch', amount: 0, attack: 0, hold: 0, decay: 0.25, sustain: 0, release: 0 },
      ],
      'OFF slots are skipped; a 0% slot stays so a table EA row can raise it (Stage 4.4e-5)',
    );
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

    bridge.triggerEvent(
      { note: 'C-4', instrumentId: 0 },
      10.6,
      0,
      { playMode: 'loop', isReversed: true },
    );
    assert.equal(calls.at(-1)[3].loop, true, 'historical Phrase LOOP remains looping');
    assert.equal(calls.at(-1)[3].reverse, true, 'historical reversed LOOP remains reversed');
    assert.equal(calls.at(-1)[3].gated, false, 'historical LOOP remains one-shot triggered');
    assert.equal(calls.at(-1)[3].loopStartFrame, undefined,
      'historical Phrase LOOP keeps its full captured range instead of adopting pad LOP');

    bridge.triggerEvent({ note: 'C-4', instrumentId: 0 }, 10.7, 0, {
      playMode: 'gate', triggerMode: 'gate', plyMode: 'rev-loop', loopStartFrame: 120,
    });
    assert.equal(calls.at(-1)[3].gated, true);
    assert.equal(calls.at(-1)[3].loop, true);
    assert.equal(calls.at(-1)[3].reverse, true);
    assert.equal(calls.at(-1)[3].loopStartFrame, 120,
      'new Phrase events retain their captured trigger, PLY and LOP settings');

    bridge.triggerEvent({ note: 'C-4', instrumentId: 0 }, 10.8, 0, {
      playMode: 'one-shot', triggerMode: 'one-shot',
      plyMode: 'fwd-loop', loopStartFrame: 120, sliceIndex: 1,
    });
    assert.equal(calls.at(-1)[3].loopStartFrame, 10,
      'sliced Phrase events loop inside the selected slice, not the pad LOP');
  } finally {
    delete globalThis.__trackerGateTest;
  }
});

test('legacy loop events follow the current pad range, preserved from base', async () => {
  const calls = [];
  const context = { currentTime: 10, sampleRate: 100 };
  const buffer = { length: 200, sampleRate: 100, duration: 2 };
  const engine = {
    getContext: () => context,
    getPadBuffer: () => buffer,
    triggerPad: (pad, options) => {
      calls.push({ pad, options });
      return 'legacy-loop-voice';
    },
  };
  const controller = {
    getState: () => ({ settings: { bpm: 120 }, sampler: { pads: {} }, tracker: { tables: [] } }),
    getPadLinkOwner: () => null,
    getPadInstrument: () => ({ volume: 1, fineTune: 0, pan: 0, modSlots: [] }),
  };

  try {
    const bridge = await createBridge(engine, controller);
    bridge.setPadSettingsProvider(() => ({
      buffer, startPct: 25, endPct: 75, playbackMode: 'one-shot',
    }));
    bridge.triggerEvent({ note: 'C-4', instrumentId: 0 }, 10.1, 0, {
      playMode: 'loop', sliceStartFrame: 5, sliceEndFrame: 20,
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.sliceStart, 0.5);
    assert.equal(calls[0].options.sliceEnd, 1.5);
    assert.equal(calls[0].options.loop, true);
  } finally {
    delete globalThis.__trackerGateTest;
  }
});
