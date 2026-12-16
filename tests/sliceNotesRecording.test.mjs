import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

globalThis.window ??= {};
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const bundle = await build({
  stdin: {
    contents: [
      "export * from './src/sampler/sliceMapping.ts';",
      "export { chromaticNote } from './src/sampler/chromatic.ts';",
      "export { projectController } from './src/project/projectController.ts';",
      "export { audioEngine } from './src/audio/audioEngine.ts';",
      "export { trackerBridge } from './src/tracker/trackerBridge.ts';",
      "export { PhraseTableEditor } from './src/tracker/PhraseTableEditor.tsx';",
      "export { createElement } from 'react';",
      "export { renderToString } from 'react-dom/server.browser';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node',
});
const {
  liveSliceCapture, shouldEnableSliceNotesByDefault, plannedSlice, chromaticNote,
  projectController: controller, audioEngine, trackerBridge,
  PhraseTableEditor, createElement, renderToString,
} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const event = (id, slice, offset = 0) => ({
  id, note: 'C-4', instrumentId: 0, padId: 0, velocity: 127, subTickOffset: offset,
  playMode: 'one-shot', sliceStartFrame: 0, sliceEndFrame: 100, isReversed: false,
  fx: 'SLI', fxValue: slice, recordedSliceLane: 1,
});
const stepAt = (index) => controller.getState().tracker.patterns[0].tracks[0].steps[index];

test('capture maps NOTES through slice 72 and chooses only genuinely empty FX cells', () => {
  assert.equal(chromaticNote(liveSliceCapture(1, true, []).semitoneOffset), 'C-1');
  assert.equal(chromaticNote(liveSliceCapture(72, true, []).semitoneOffset), 'B-6');
  assert.deepEqual(liveSliceCapture(73, true, []), { kind: 'command', lane: 1, slice: 73 });
  assert.deepEqual(liveSliceCapture(3, false, ['VOL', '', '---']), { kind: 'command', lane: 2, slice: 3 });
  assert.deepEqual(liveSliceCapture(3, false, ['OFF', 'PIT', '---']), { kind: 'command', lane: 3, slice: 3 });
  assert.deepEqual(liveSliceCapture(3, false, ['OFF', 'PIT', 'VOL']), { kind: 'stored', slice: 3 });
  assert.throws(() => liveSliceCapture(129, true, []), /Invalid slice/);
});

test('the first-cut default preserves existing choices and readout follows precedence', () => {
  assert.equal(shouldEnableSliceNotesByDefault(0, 3, undefined), true);
  assert.equal(shouldEnableSliceNotesByDefault(3, 5, undefined), false);
  assert.equal(shouldEnableSliceNotesByDefault(0, 3, false), false);
  assert.equal(shouldEnableSliceNotesByDefault(0, 3, true), false);
  assert.equal(plannedSlice({ commandSlice: 2, storedSlice: 3, sliceNotes: true, noteOffset: -36, sliceCount: 4 }), 2);
  assert.equal(plannedSlice({ storedSlice: 3, sliceNotes: true, noteOffset: -36, sliceCount: 4 }), 3);
  assert.equal(plannedSlice({ sliceNotes: true, noteOffset: 0, sliceCount: 4 }), null);
  controller.updatePadMetadata('A2', { sliceNotes: false });
  controller.resetPadSound('A2');
  assert.equal(controller.getState().sampler.pads.A2.sliceNotes, undefined, 'a fresh pad can default on when first sliced');
});

test('recorded slice hits preserve GATE and LEGATO release recording', () => {
  for (const [mode, index] of [['gate', 7], ['legato', 9]]) {
    controller.recordPadHit(0, index, 0, { ...event(mode, 1), triggerMode: mode });
    assert.equal(controller.recordRelease(0, index + 1, 0, 0, 0), true);
    assert.equal(stepAt(index + 1).note, 'OFF');
    assert.equal(stepAt(index).events[0].triggerMode, mode);
  }
});

test('same-pad slice hits survive stack removal, erase and undo', () => {
  controller.recordPadHit(0, 1, 0, event('one', 1, 0));
  controller.recordPadHit(0, 1, 0, event('two', 2, 6)); // one eighth late: MTT 06 since 3c (was SUB 1)
  assert.deepEqual(stepAt(1).events.map((hit) => hit.fxValue), [1, 2]);
  controller.removeStepEvent(0, 1, 0, 0);
  assert.equal(stepAt(1).events[0].fxValue, 2);
  assert.equal(stepAt(1).fxValue, 2);
  assert.equal(controller.undo(), true);
  assert.deepEqual(stepAt(1).events.map((hit) => hit.fxValue), [1, 2]);
  controller.setLiveEraseHold(true, 'A1');
  controller.setLiveErasePadHold(true, 'A1');
  assert.equal(controller.erasePadAtStep(0, 1, 'A1', 0, 0), true);
  assert.equal(stepAt(1).events[0].fxValue, 2);
  assert.equal(stepAt(1).fxValue, 2);
  assert.equal(controller.undo(), true);
  assert.deepEqual(stepAt(1).events.map((hit) => hit.fxValue), [1, 2]);
  assert.equal(controller.redo(), true);
  assert.equal(stepAt(1).events[0].fxValue, 2);
});

test('recording preserves occupied lanes and user edits to the primary SLI', () => {
  controller.updateStep(0, 2, { fx: 'OFF' }, 0);
  const secondLane = { ...event('lane-two', 3), fx: undefined, fxValue: undefined, fx2: 'SLI', fx2Value: 3, recordedSliceLane: 2 };
  controller.recordPadHit(0, 2, 0, secondLane);
  assert.equal(stepAt(2).fx, 'OFF');
  assert.deepEqual([stepAt(2).fx2, stepAt(2).fx2Value], ['SLI', 3]);
  controller.updateStep(0, 2, { fx2Value: 4 }, 0);
  assert.equal(stepAt(2).events[0].fx2, undefined);
  assert.equal(stepAt(2).fx2Value, 4);

  // Step 6b: PM retired; BC holds FX3 here.
  controller.updateStep(0, 3, { fx: 'OFF', fx2: 'VOL', fx2Value: 80, fx3: 'BC', fx3Value: 10 }, 0);
  const fallback = { ...event('fallback', 5), fx: undefined, fxValue: undefined, recordedSliceLane: undefined, sliceIndex: 5 };
  controller.recordLiveHit(0, 3, 0, { note: 'C-4', instrumentId: 0, sliceIndex: 5 }, fallback);
  assert.deepEqual([stepAt(3).fx, stepAt(3).fx2, stepAt(3).fx3, stepAt(3).events[0].sliceIndex],
    ['OFF', 'VOL', 'BC', 5]);
});

test('phrase readout exposes hidden slices and same-pad stacks', () => {
  const first = { ...event('readout-one', 1), fx: undefined, fxValue: undefined, recordedSliceLane: undefined, sliceIndex: 1 };
  const second = { ...event('readout-two', 2), fx: undefined, fxValue: undefined, recordedSliceLane: undefined, sliceIndex: 2 };
  controller.recordPadHit(0, 4, 0, first);
  controller.recordPadHit(0, 4, 0, second);
  const html = renderToString(createElement(PhraseTableEditor, {
    slots: { A1: { id: 'A1', name: 'test', sampleKey: 'sample', sliceMarkers: [0, 25, 50, 75, 100] } },
    activeStep: -1, groovePreset: '8-8', transportPlaying: false, transportPaused: false,
    transportBusy: false, mode: 'phrase', queuedPatternIndex: null, onSelectPattern: () => {},
  }));
  assert.match(html, /Step 5 plays slice 1/);
  assert.match(html, /Edit each pad in the stack on step 5/);
  assert.match(html, /data-poly-stack="A1\/A1"/);
});

test('playback uses per-hit SLI before hidden slices and snapshots', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer,
    triggerPad: audioEngine.triggerPad, getPadInstrument: controller.getPadInstrument,
    getState: controller.getState,
  };
  const hits = [];
  try {
    audioEngine.getContext = () => ({ currentTime: 0, sampleRate: 100 });
    audioEngine.getPadBuffer = () => ({ length: 100, sampleRate: 100, duration: 1 });
    audioEngine.triggerPad = (_pad, options) => { hits.push(options); return 'voice'; };
    controller.getPadInstrument = () => ({
      volume: 1, fineTune: 0, pan: 0, lowpassHz: 20000, highpassHz: 20,
      resonance: 0, modSlots: [], tableTic: 1, table: null,
    });
    controller.getState = () => ({
      settings: { bpm: 120, activePatternIndex: 0 },
      sampler: { pads: { A1: { sliceNotes: true } } }, tracker: { tables: [] },
    });
    trackerBridge.setPadSettingsProvider(() => ({ sliceMarkers: [0, 25, 50, 75, 100] }));
    const first = { ...event('one', 2), sliceIndex: 3 };
    const second = { ...event('two', 4), fx: undefined, fxValue: undefined, sliceIndex: 4 };
    const step = { instrumentId: 0, note: 'C-1', sliceIndex: 1, events: [first, second] };
    trackerBridge.triggerEvent(step, 1, 0, first);
    trackerBridge.triggerEvent(step, 1, 0, second);
    assert.deepEqual(hits.map((hit) => hit.sliceStart), [0.25, 0.75]);
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-4' }, 1);
    assert.equal(hits.length, 2, 'C-4 points past four slices');
    trackerBridge.triggerEvent({ instrumentId: 0, note: 'C-1', fx: 'PIT', fxValue: 5 }, 1);
    assert.equal(hits.at(-1).semitoneOffset, 5, 'PIT controls pitch instead of the slice note');
  } finally {
    Object.assign(audioEngine, {
      getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad,
    });
    Object.assign(controller, { getPadInstrument: originals.getPadInstrument, getState: originals.getState });
    trackerBridge.setPadSettingsProvider(null);
  }
});
