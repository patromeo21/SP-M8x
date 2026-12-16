import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

test('restored slices share a single decode and each receives the buffer', async () => {
  const states = [];
  let cursor = 0;
  const effects = [];
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
      return [states[index], (value) => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
    },
    useRef(value) {
      const index = cursor++;
      if (!(index in states)) states[index] = { current: value };
      return states[index];
    },
    useCallback(value) { cursor++; return value; },
    useEffect(effect) {
      const index = cursor++;
      if (!(index in states)) { states[index] = true; effects.push(effect); }
    },
  };
  const pad = (id) => ({ id, sampleKey: 'shared', name: id, startPct: 0, endPct: 100, pitch: 0, loop: false });
  let decodeCount = 0;
  let releaseDecode;
  const buffer = { length: 100, sampleRate: 100, duration: 1 };
  const registered = new Map();
  const normalizeGains = new Map();
  let failAssignment = false;
  let failDeletion = false;
  let holdDeletion = false;
  let finishDeletion;
  let holdAssignment = false;
  let finishAssignment;
  const stopped = [];
  const ended = new Set();
  const gateReleases = [];
  let nextVoice = 0;
  const triggered = [];
  const savedSettings = [];
  const engine = {
    initialize: async () => {},
    decodeAudioData: () => { decodeCount++; return new Promise((resolve) => { releaseDecode = () => resolve(buffer); }); },
    setPadBuffer: (id, value, gain) => { registered.set(id, value); normalizeGains.set(id, gain); },
    clearPadBuffer: (id) => registered.delete(id),
    triggerPad: (id, options) => { const voice = `voice${++nextVoice}`; triggered.push({ id, options, voice }); return voice; },
    getContext: () => ({ currentTime: 10 }),
    releaseGatedVoice: (id, time, useAdsrRelease) => { stopped.push(id); gateReleases.push({ id, time, useAdsrRelease }); },
    stopVoice: (id) => stopped.push(id), stopAllVoices: () => {},
    hasVoice: (id) => !stopped.includes(id) && !ended.has(id),
  };
  const storage = {
    readStoredPads: async () => [pad('A1'), pad('A2'), pad('A3')],
    migrateStoredPad: (item) => ({
      ...item,
      triggerMode: item.triggerMode ?? (item.playbackMode === 'gate' ? 'gate' : 'one-shot'),
      plyMode: item.plyMode ?? (item.playbackMode === 'loop' || (!item.playbackMode && item.loop) ? 'fwd-loop' : 'fwd'),
    }),
    readStoredAudio: async () => new Blob(['audio']),
    legacyPlaybackMode: (mode) => (mode === 'legato' ? 'gate' : mode),
    savePadSettings: async (pad) => { savedSettings.push(pad); }, saveSample: async () => {},
    deletePads: async () => {
      if (failDeletion) throw new Error('Deletion failed');
      if (holdDeletion) await new Promise((resolve) => { finishDeletion = resolve; });
    },
    saveSlices: async () => {
      if (failAssignment) throw new Error('Storage full');
      if (holdAssignment) await new Promise((resolve) => { finishAssignment = resolve; });
    },
  };
  globalThis.__padTest = { react, engine, storage };
  try {
    const result = await build({
      stdin: {
        contents: "export { usePadBank } from './src/sampler/usePadBank.ts'; export { projectController } from './src/project/projectController.ts';",
        resolveDir: process.cwd(), loader: 'ts',
      },
      bundle: true, write: false, format: 'esm', platform: 'node',
      plugins: [{
        name: 'hook-mocks',
        setup(build) {
          build.onResolve({ filter: /^(react|\.\.\/audio\/audioEngine|\.\/padStorage)$/ }, (args) => ({ path: args.path, namespace: 'mock' }));
          build.onLoad({ filter: /.*/, namespace: 'mock' }, (args) => ({
            contents: args.path === 'react'
              ? 'export const {useState,useRef,useCallback,useEffect} = globalThis.__padTest.react;'
              : args.path.endsWith('audioEngine')
                ? 'export const audioEngine = globalThis.__padTest.engine;'
                : 'export const {readStoredPads,migrateStoredPad,legacyPlaybackMode,readStoredAudio,savePadSettings,saveSample,saveSlices,deletePads} = globalThis.__padTest.storage;',
            loader: 'js',
          }));
        },
      }],
    });
    const { usePadBank, projectController } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
    const render = () => { cursor = 0; return usePadBank(); };
    const flush = async () => { for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve)); };
    render();
    effects.forEach((effect) => effect());
    await flush();
    let api = render();
    api.triggerPad('A1');
    api.triggerPad('A2');
    await flush();
    assert.equal(decodeCount, 1);
    releaseDecode();
    await flush();
    api = render();
    api.updatePad('A1', { triggerMode: 'gate' });
    assert.deepEqual(stopped, [], 'changing to gate must not stop existing one-shot voices');
    const releaseGate = api.triggerPad('A1');
    await flush();
    const gateVoice = triggered.at(-1).voice;
    assert.equal(triggered.at(-1).options.gated, true, 'Gate remains enabled for polyphonic pads');
    releaseGate();
    assert.deepEqual(stopped, [gateVoice], 'only the newly triggered gate voice stops on release');
    assert.notEqual(gateReleases.at(-1).useAdsrRelease, false, 'direct Gate release follows the envelope release');
    const firstGateRelease = api.triggerPad('A1');
    await flush();
    const firstGateVoice = triggered.at(-1).voice;
    const secondGateRelease = api.triggerPad('A1');
    await flush();
    const secondGateVoice = triggered.at(-1).voice;
    firstGateRelease();
    assert.equal(stopped.at(-1), firstGateVoice, 'same-pad pointers release their own voices');
    assert.notEqual(stopped.at(-1), secondGateVoice, 'a stale release cannot stop a newer voice');
    secondGateRelease();
    assert.equal(stopped.at(-1), secondGateVoice);
    api.updatePad('A1', { plyMode: 'rev-loop' });
    const gateLoopRelease = api.triggerPad('A1');
    await flush();
    assert.equal(triggered.at(-1).options.gated, true);
    assert.equal(triggered.at(-1).options.loop, true);
    assert.equal(triggered.at(-1).options.reverse, true);
    gateLoopRelease();
    assert.equal(gateReleases.at(-1).id, triggered.at(-1).voice, 'Gate + LOOP releases only its own voice');
    api.triggerPad('A1', undefined, -7);
    await flush();
    assert.equal(triggered.at(-1).options.semitoneOffset, -7, 'chromatic offset is applied to playback');
    api.updatePad('A1', { triggerMode: 'one-shot', plyMode: 'fwd-loop' });
    api.triggerPad('A1', undefined, -7);
    await flush();
    const lowLoop = triggered.at(-1).voice;
    api.triggerPad('A1', undefined, 8);
    await flush();
    const highLoop = triggered.at(-1).voice;
    assert.notEqual(lowLoop, highLoop);
    api.triggerPad('A1', undefined, -7);
    assert.equal(stopped.at(-1), lowLoop, 'retriggering a chromatic loop stops only that pitch');
    api.updatePad('A1', { plyMode: 'fwd' });
    assert.equal(stopped.at(-1), highLoop, 'changing mode releases remaining loops');
    api.updatePad('A1', { plyMode: 'fwd-loop' });
    api.triggerPad('A1');
    await flush();
    const endedLoop = triggered.at(-1).voice;
    ended.add(endedLoop); // the loop voice ends elsewhere: stolen, choked or stopped by a phrase
    const triggeredBefore = triggered.length;
    const stoppedBefore = stopped.length;
    api.triggerPad('A1');
    await flush();
    assert.equal(triggered.length, triggeredBefore + 1, 'a tap after an externally ended loop starts a new loop');
    assert.equal(stopped.length, stoppedBefore, 'an already ended loop voice is not stopped again');
    const restartedLoop = triggered.at(-1).voice;
    api.triggerPad('A1');
    assert.equal(stopped.at(-1), restartedLoop, 'the next tap still stops the live loop');
    api.updatePad('A1', { plyMode: 'fwd' });
    assert.equal(api.slots.A1.buffer, buffer);
    assert.equal(api.slots.A2.buffer, buffer);
    assert.equal(registered.get('A1'), buffer);
    await render().generateSliceMarkers('A1', 4);
    assert.deepEqual(render().slots.A1.sliceMarkers, [0, 25, 50, 75, 100]);
    assert.deepEqual(savedSettings.at(-1).sliceMarkers, [0, 25, 50, 75, 100]);
    api = render();
    api.triggerPad('A1', undefined, 0, undefined, 10);
    await flush();
    assert.equal(triggered.at(-1).options.sliceStart, 0.75);
    assert.equal(triggered.at(-1).options.sliceEnd, 1);
    api.triggerPad('A1', undefined, 0, undefined, 3, true);
    await flush();
    assert.equal(triggered.at(-1).options.sliceStart, 0.5);
    assert.equal(triggered.at(-1).options.sliceEnd, 1, 'SLI play-through continues from the selected marker to sample end');
    assert.equal(render().slots.A4.sampleKey, null, 'SLI markers do not occupy another pad');
    holdAssignment = false;
    const many = await render().chopToBank('A1', 'C', 32);
    assert.deepEqual(many.slice(0, 3), ['C1', 'C2', 'C3']);
    assert.deepEqual(many.slice(15, 18), ['C16', 'D1', 'D2']);
    assert.equal(many.at(-1), 'D16');
    assert.equal(registered.get('A2'), buffer);
    api.triggerPad('A3');
    await flush();
    assert.equal(decodeCount, 1);
    assert.equal(registered.get('A3'), buffer);

    api = render();
    await assert.rejects(api.chopToBank('A1', 'A', 16), /13 available/);
    failAssignment = true;
    await assert.rejects(api.chopToBank('A1', 'A', 2), /Storage full/);
    assert.equal(render().slots.A4.sampleKey, null);
    failAssignment = false;
    const ids = await api.chopToBank('A1', 'A', 2);
    assert.deepEqual(ids, ['A4', 'A5']);
    api = render();
    assert.equal(api.slots.A1.endPct, 100);
    assert.equal(api.slots.A2.name, 'A2');
    assert.equal(api.slots.A4.buffer, buffer);
    assert.equal(api.slots.A5.buffer, buffer);
    api.updatePad('A1', { startPct: 20, endPct: 80 });
    const croppedIds = await render().chopToBank('A1', 'A', 2);
    assert.deepEqual(croppedIds, ['A6', 'A7']);
    api = render();
    assert.deepEqual([api.slots.A6.startPct, api.slots.A6.endPct], [20, 50]);
    assert.deepEqual([api.slots.A7.startPct, api.slots.A7.endPct], [50, 80]);
    api.updatePad('A4', { endPct: 20, plyMode: 'fwd-loop' });
    api = render();
    assert.equal(api.slots.A5.startPct, 50);
    assert.equal(api.slots.A5.triggerMode, 'one-shot');
    holdAssignment = true;
    const assignment = api.chopToBank('A1', 'B', 2);
    await flush();
    api.loadSample('B1', buffer, 'replacement', new Blob(['replacement']));
    finishAssignment();
    await assignment;
    assert.equal(render().slots.B1.sampleKey, 'shared');
    failDeletion = true;
    await assert.rejects(render().deletePads(['A4', 'A5']), /Deletion failed/);
    assert.equal(render().slots.A4.sampleKey, 'shared');
    assert.equal(registered.get('A4'), buffer);
    failDeletion = false;
    holdDeletion = true;
    const deletion = render().deletePads(['A4', 'A5']);
    await flush();
    render().loadSample('A4', buffer, 'conflicting', new Blob(['conflict']));
    finishDeletion();
    await deletion;
    assert.equal(render().slots.A4.sampleKey, null);
    assert.equal(render().slots.A5.sampleKey, null);
    assert.equal(render().slots.A1.sampleKey, 'shared');
    assert.equal(registered.has('A4'), false);
    assert.equal(registered.get('A1'), buffer);
    holdAssignment = false;
    await render().copyPad('A1', 'A4');
    assert.equal(render().slots.A4.buffer, buffer);
    await assert.rejects(render().copyPad('A1', 'A4'), /occupied/);
    await render().copyPad('A1', 'B16');
    assert.equal(render().slots.B16.buffer, buffer, 'copy supports a destination in another bank');
    // Stage 3.5: file imports are peak-normalized (to -12 dBFS since the owner's 2026-12-15 headroom step; was -1); other sources keep their level.
    const peakBuffer = {
      length: 4, sampleRate: 100, duration: 0.04, numberOfChannels: 1,
      getChannelData: () => new Float32Array([0, 0.5, -0.25, 0]),
    };
    const expectedGain = 10 ** (-12 / 20) / 0.5;
    render().loadSample('C1', peakBuffer, 'imported', new Blob(['imported']), { normalize: true });
    assert.ok(Math.abs(render().slots.C1.normalizeGain - expectedGain) < 1e-9, 'an imported file stores its gain');
    assert.ok(Math.abs(normalizeGains.get('C1') - expectedGain) < 1e-9, 'the engine receives the import gain');
    render().loadSample('C2', peakBuffer, 'recorded', new Blob(['recorded']));
    assert.equal(render().slots.C2.normalizeGain, undefined, 'recordings and resamples are not normalized');
    assert.equal(normalizeGains.get('C2'), 1);
    render().loadSample('C1', peakBuffer, 'cropped', new Blob(['cropped']), { keepNormalization: true });
    assert.ok(Math.abs(render().slots.C1.normalizeGain - expectedGain) < 1e-9, 'a crop keeps the import gain');
    await render().copyPad('C1', 'B15');
    assert.ok(Math.abs(normalizeGains.get('B15') - expectedGain) < 1e-9, 'a copy keeps the import gain');
    assert.equal(render().slots.A1.sampleKey, 'shared');
    // Stage 4.4b: a live hit runs the instrument's own table from row 0.
    api = render();
    api.updatePad('A1', { triggerMode: 'one-shot', plyMode: 'fwd' });
    api.triggerPad('A1');
    await flush();
    assert.equal(triggered.at(-1).options.modulation, undefined, 'no instrument table: no table changes');
    projectController.updatePadTableStep('A1', 0, { pitch: 7 });
    projectController.updatePadTableStep('A1', 2, { pitch: -3 });
    projectController.setPadTableTic('A1', 4);
    api.triggerPad('A1');
    await flush();
    const tableChanges = triggered.at(-1).options.modulation;
    const tick = 60 / projectController.getState().settings.bpm / 4 / 6; // 6 M8 ticks per step since Stage 6 step 3a (was 8)
    assert.deepEqual(tableChanges.slice(0, 2).map((c) => [Math.round(c.offset / tick), c.semitoneOffset]), [[0, 7], [8, -3]],
      'rows advance every 4 ticks from row 0');
  } finally {
    delete globalThis.__padTest;
  }
});
