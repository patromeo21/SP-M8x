// T2c (2026-12-10): RMX tick repeats (T4 / T3 / T2 / 5+3) with a short-tail cut.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

globalThis.window ??= {};
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const bundle = await build({
  stdin: {
    contents: [
      "export { audioEngine } from './src/audio/audioEngine.ts';",
      "export { projectController } from './src/project/projectController.ts';",
      "export { trackerBridge } from './src/tracker/trackerBridge.ts';",
      "export * from './src/fx/fxEngine.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node',
});
const {
  audioEngine, projectController, trackerBridge,
  rmxHitTicks, rmxTailSeconds, rmxLoopLength, isRmxTickMode, RMX_MODES,
} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

test('hit ticks per mode; T3 flows across steps', () => {
  assert.deepEqual(RMX_MODES, [1, 2, 4, 'T4', 'T3', 'T2', '5+3']);
  assert.deepEqual(rmxHitTicks('T4', 0).ticks, [0, 4]);
  assert.deepEqual(rmxHitTicks('T2', 5).ticks, [0, 2, 4, 6]);
  assert.deepEqual(rmxHitTicks('5+3', 3), { ticks: [0, 5], gaps: [5, 3] });
  assert.deepEqual(rmxHitTicks(1, 0).ticks, [0], 'step modes fire once on the step');
  // T3: every absolute tick from the grab that is a multiple of 3, over 6 steps.
  const absolute = [];
  for (let step = 0; step < 6; step++) for (const tick of rmxHitTicks('T3', step).ticks) absolute.push(step * 8 + tick);
  assert.deepEqual(absolute, Array.from({ length: 16 }, (_, i) => i * 3), 'T3 = one hit every 3 ticks, no gaps or doubles');
  assert.deepEqual(rmxHitTicks('T3', -1).ticks, [2, 5], 'a step before the grab still lines up');
  for (const mode of ['T4', 'T3', 'T2', '5+3']) {
    for (let step = 0; step < 3; step++) {
      const { ticks, gaps } = rmxHitTicks(mode, step);
      assert.equal(ticks.length, gaps.length);
      const next = rmxHitTicks(mode, step + 1).ticks;
      ticks.forEach((tick, i) => {
        const following = i + 1 < ticks.length ? ticks[i + 1] : 8 + next[0];
        assert.equal(tick + gaps[i], following, `${mode} step ${step} hit ${i}: gap reaches the next hit`);
      });
    }
  }
  assert.equal(rmxHitTicks('T4', 0), rmxHitTicks('T4', 9), 'the same list is reused: nothing allocated while playing');
});

test('loop length and tick-mode check', () => {
  assert.deepEqual([1, 2, 4, 'T4', 'T3', 'T2', '5+3'].map(rmxLoopLength), [1, 2, 4, 1, 1, 1, 1]);
  assert.deepEqual(RMX_MODES.map(isRmxTickMode), [false, false, false, true, true, true, true]);
});

test('tail is half the gap to the next hit, kept within 6-40 ms', () => {
  const tick = 0.1666 / 8; // a step at 90 BPM
  assert.ok(Math.abs(rmxTailSeconds(2, tick) - tick) < 1e-9, 'T2: 21 ms');
  assert.ok(Math.abs(rmxTailSeconds(3, tick) - 1.5 * tick) < 1e-9, 'T3: 31 ms');
  assert.equal(rmxTailSeconds(4, tick), 0.04, 'T4: capped at 40 ms');
  assert.equal(rmxTailSeconds(1, 0.001), 0.006, 'never below 6 ms');
  assert.equal(rmxTailSeconds(Number.NaN, tick), 0.006);
});

test('a tick-mode step re-fires on its ticks, cuts the previous repeat with a tail, and only on RMX tracks', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    stopVoiceAt: audioEngine.stopVoiceAt, getState: projectController.getState, getPadInstrument: projectController.getPadInstrument,
  };
  const triggered = [];
  const stops = [];
  const steps = Array.from({ length: 16 }, () => ({ instrumentId: null, note: '---' }));
  steps[2] = { instrumentId: 0, note: 'C-4', subTickOffset: 3 };
  const other = Array.from({ length: 16 }, () => ({ instrumentId: null, note: '---' }));
  other[4] = { instrumentId: 0, note: 'C-4' };
  try {
    audioEngine.getContext = () => ({ currentTime: 0, state: 'running', sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 100, sampleRate: 100, duration: 1, numberOfChannels: 1, getChannelData: () => new Float32Array(100) });
    audioEngine.triggerPad = (padId, options) => { triggered.push({ padId, time: options.scheduledTime }); return `v${triggered.length}`; };
    audioEngine.stopVoiceAt = (...args) => { stops.push(args); };
    projectController.getPadInstrument = () => ({ volume: 1, fineTune: 0, pan: 0, modSlots: [], tableTic: 1, table: null });
    projectController.getState = () => ({
      settings: { activePatternIndex: 0, bpm: 120 },
      sampler: { pads: { A1: {} } },
      tracker: { tables: [], patterns: [{ length: 16, tracks: [{ id: 0, steps }, { id: 4, steps: other }] }] },
    });
    trackerBridge.setPadSettingsProvider(() => ({}));
    const duration = 0.16;
    const tails = [0.01, 0.01, 0.01, 0.01];
    // T2 on bus A (tracks 0-3): grabbed step 2 fires 4 times; track 4 plays its own step 4 once.
    trackerBridge.scheduleStep(4, 1, duration, { stepIndex: 2, firstTrack: 0, lastTrack: 3, hitTicks: [0, 2, 4, 6], hitTails: tails }, 0, false, new Set([0, 4]));
    const times = triggered.map((hit) => +hit.time.toFixed(4));
    assert.equal(times.length, 5, 'four repeats plus track 4');
    assert.deepEqual(times.filter((t, i) => i < 4), [1, 1.04, 1.08, 1.12], 'repeats land on ticks 0, 2, 4, 6 (SUB +3 ignored)');
    assert.equal(times[4], 1, 'track 4 is outside bus A and plays once on the step');
    assert.deepEqual(stops.map(([voice, time, fade, exp, adsr]) => [voice, +time.toFixed(4), fade, exp, adsr]), [
      ['v1', 1.04, 0.01, false, false], ['v2', 1.08, 0.01, false, false], ['v3', 1.12, 0.01, false, false],
    ], 'each repeat fades the previous one over its tail; at most two sound');
    // Next step keeps cutting across the step line.
    trackerBridge.scheduleStep(5, 1.16, duration, { stepIndex: 2, firstTrack: 0, lastTrack: 3, hitTicks: [0, 4], hitTails: tails }, 0, false, new Set([0]));
    assert.deepEqual(stops[3].slice(0, 2).map((v) => (typeof v === 'number' ? +v.toFixed(4) : v)), ['v4', 1.16]);
    // Letting go: an ordinary step clears the repeat voices, so nothing is cut later.
    const before = stops.length;
    trackerBridge.scheduleStep(6, 1.32, duration, undefined, 0, false, new Set([0]));
    trackerBridge.scheduleStep(2, 1.48, duration, { stepIndex: 2, firstTrack: 0, lastTrack: 3, hitTicks: [0, 4], hitTails: tails }, 0, false, new Set([0]));
    assert.equal(stops.length - before, 1, 'after a fresh grab only the new repeat is cut, not old voices');
  } finally {
    Object.assign(audioEngine, { getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad, stopVoiceAt: originals.stopVoiceAt });
    Object.assign(projectController, { getState: originals.getState, getPadInstrument: originals.getPadInstrument });
    trackerBridge.setPadSettingsProvider(null);
  }
});
