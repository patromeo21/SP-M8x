// 2026-12-13: F+D becomes the DJ FILTER (drive parked), MIXER commands DJC / DJR / DJT / VT1-VT8,
// and the live-only TAPE STOP / BACK SPIN punch-in.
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
      "export { tableRowToModulation } from './src/tracker/tableModulation.ts';",
      "export * from './src/fx/sendDelay.ts';",
      "export { MacroFxBus, moveMacroFxPointers, tapeDelayCurve, tapeGesture } from './src/fx/fxEngine.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node',
});
const {
  audioEngine, projectController, trackerBridge, tableRowToModulation, mixerFxCommands, mergeMixerFx,
  MacroFxBus, moveMacroFxPointers, tapeDelayCurve, tapeGesture,
} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

class ParamMock {
  value = 0;
  events = [];
  setValueAtTime(value, time) { this.events.push(['set', value, time]); this.value = value; }
  setTargetAtTime(value, time, constant) { this.events.push(['target', value, time, constant]); this.value = value; }
  cancelAndHoldAtTime(time) { this.events.push(['hold', time]); }
  cancelScheduledValues(time) { this.events.push(['cancel', time]); }
  linearRampToValueAtTime(value, time) { this.events.push(['linear', value, time]); this.value = value; }
  exponentialRampToValueAtTime(value, time) { this.events.push(['exponential', value, time]); this.value = value; }
  setValueCurveAtTime(curve, time, duration) { this.events.push(['curve', Array.from(curve), time, duration]); }
}
class NodeMock {
  connections = [];
  connect(node) { this.connections.push(node); return node; }
}
class ContextMock {
  currentTime = 2;
  createGain() { const gain = new ParamMock(); gain.value = 1; return Object.assign(new NodeMock(), { gain }); }
  createBiquadFilter() { return Object.assign(new NodeMock(), { frequency: new ParamMock(), Q: new ParamMock(), type: 'lowpass' }); }
  createWaveShaper() { return Object.assign(new NodeMock(), { curve: null, oversample: 'none' }); }
  createDelay() { return Object.assign(new NodeMock(), { delayTime: new ParamMock() }); }
  createOscillator() { return Object.assign(new NodeMock(), { frequency: new ParamMock(), start() {} }); }
  createStereoPanner() { return Object.assign(new NodeMock(), { pan: new ParamMock() }); }
}
const last = (param) => param.events.at(-1);
const empty = [undefined, undefined];

test('MIXER commands: FX1 wins per setting, DJT past 02 plays as 02, first track wins', () => {
  assert.deepEqual(mixerFxCommands([['DJC', 0x40], ['DJC', 0xC0], empty]), { djCut: 0x40 });
  assert.deepEqual(mixerFxCommands([['DJR', 0xA0], ['DJT', 7], ['VT3', 0x80]]), { djRes: 0xA0, djType: 2, tracks: { 2: 0x80 } });
  assert.deepEqual(mixerFxCommands([['VT1', 0x10], ['VT8', 0xFF], ['VT1', 0x90]]), { tracks: { 0: 0x10, 7: 0xFF } });
  assert.equal(mixerFxCommands([['VDE', 0x40], ['VOL', 3], empty]), undefined, 'delay and sound commands are not MIXER commands');
  const into = { djCut: 0x20, tracks: { 1: 0x40 } };
  mergeMixerFx(into, { djCut: 0x90, djType: 1, tracks: { 1: 0xFF, 4: 0x33 } });
  assert.deepEqual(into, { djCut: 0x20, djType: 1, tracks: { 1: 0x40, 4: 0x33 } });
  const row = tableRowToModulation({ pitch: null, volume: null, fx: 'VT2', fxValue: 0x60, fx3: 'DJC', fx3Value: 0x30 }, 0.5, 0.01);
  assert.deepEqual(row.mixerFx, { djCut: 0x30, tracks: { 1: 0x60 } }, 'a table row carries its MIXER change at that row');
  assert.equal(row.offset, 0.5);
});

test('a phrase step schedules its MIXER change once, on steps with or without a note', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    schedule: audioEngine.scheduleMixerChange, getState: projectController.getState, getPadInstrument: projectController.getPadInstrument,
  };
  const scheduled = [];
  const blank = () => Array.from({ length: 16 }, () => ({ instrumentId: null, note: '---' }));
  const t1 = blank();
  const t2 = blank();
  t1[5] = { instrumentId: null, note: '---', fx: 'DJC', fxValue: 0x30 };
  t2[5] = { instrumentId: null, note: '---', fx: 'DJC', fxValue: 0xD0, fx2: 'VT2', fx2Value: 0x40 };
  try {
    audioEngine.getContext = () => ({ currentTime: 0, state: 'running', sampleRate: 100 });
    audioEngine.getPadBuffer = () => null;
    audioEngine.triggerPad = () => null;
    audioEngine.scheduleMixerChange = (change, time) => scheduled.push([change, time]);
    projectController.getPadInstrument = () => ({ volume: 1, fineTune: 0, pan: 0, modSlots: [], tableTic: 1, table: null, delaySend: 0 });
    projectController.getState = () => ({
      settings: { activePatternIndex: 0, bpm: 120 },
      sampler: { pads: {} },
      tracker: { tables: [], patterns: [{ length: 16, tracks: [{ id: 0, steps: t1 }, { id: 1, steps: t2 }] }] },
    });
    trackerBridge.scheduleStep(5, 3, 0.125, undefined, 0, false, new Set([0, 1]));
    assert.deepEqual(scheduled, [[{ djCut: 0x30, tracks: { 1: 0x40 } }, 3]], 'T1 wins DJC, T2 adds VT2');
    trackerBridge.scheduleStep(6, 3.125, 0.125, undefined, 0, false, new Set([0, 1]));
    assert.equal(scheduled.length, 1, 'no MIXER command, no change');
  } finally {
    Object.assign(audioEngine, { getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad, scheduleMixerChange: originals.schedule });
    Object.assign(projectController, { getState: originals.getState, getPadInstrument: originals.getPadInstrument });
  }
});

test('VT and DJC last until changed; MIXER edits move them now; STOP returns to the MIXER', () => {
  const seen = [];
  const unsubscribe = audioEngine.subscribeLiveTrackVolumes((volumes) => seen.push(volumes[2]));
  try {
    audioEngine.setTrackVolume(2, 0.5);
    audioEngine.setDjFilterCut(0x80);
    audioEngine.scheduleMixerChange({ tracks: { 2: 0xFF }, djCut: 0x20 }, 1);
    assert.equal(audioEngine.getLiveTrackVolumes()[2], 1, 'VT3 FF = full');
    assert.equal(audioEngine.getLiveDjFilterCut(), 0x20, 'DJC 20 stays in force');
    assert.equal(seen.at(-1), 1, 'the MIXER fader hears the VT move');
    audioEngine.resetMixerCommands();
    assert.equal(audioEngine.getLiveTrackVolumes()[2], 0.5, 'STOP: back to the MIXER fader');
    assert.equal(audioEngine.getLiveDjFilterCut(), 0x80, 'STOP: back to the MIXER CUT');
    audioEngine.scheduleMixerChange({ tracks: { 2: 0x00 } }, 2);
    audioEngine.setTrackVolume(2, 0.75);
    assert.equal(audioEngine.getLiveTrackVolumes()[2], 0.75, 'a fader move sets the track now');
  } finally {
    unsubscribe();
    audioEngine.setTrackVolume(2, 1);
  }
});

test('DJ filter rests at 80 (dry); a rest or a held punch-in engages it; release goes back to the rest', () => {
  const context = new ContextMock();
  const bus = new MacroFxBus(context, context.createGain());
  assert.equal(bus.filterDryGain.gain.value, 1, 'off at rest');
  bus.setFilterRest(0x40);
  assert.equal(last(bus.filterLowGain.gain)[1], 1, 'below 80: low side');
  assert.equal(last(bus.filterDryGain.gain)[1], 0);
  bus.setEffects({ filterDrive: 0xE0 });
  assert.equal(last(bus.filterHighGain.gain)[1], 1, 'a held throw to E0 takes the high side');
  assert.equal(last(bus.filterLowGain.gain)[1], 0);
  bus.setEffects({});
  assert.equal(last(bus.filterLowGain.gain)[1], 1, 'release: back to the rest at 40');
  bus.setControl('filterDrive', 3, 0.5);
  assert.equal(bus.filterHigh.type, 'notch', 'TYPE 01: LP / band-stop');
  assert.equal(bus.filterLow.type, 'lowpass');
  bus.setControl('filterDrive', 3, 1);
  assert.equal(bus.filterLow.type, 'notch', 'TYPE 02: band-stop / HP');
  bus.setControl('filterDrive', 2, 1);
  bus.setFilterRest(0x80);
  assert.equal(last(bus.filterDryGain.gain)[2], context.currentTime + 1, 'GLIDE FF takes 1 s');
});

test('tape stop slows to a halt; back spin runs backwards; release brings the bus back', () => {
  const stop = tapeGesture(0);
  assert.deepEqual(stop, { kind: 'stop', seconds: 2 });
  const stopCurve = tapeDelayCurve(stop);
  const n = stopCurve.curve.length;
  const dt = stopCurve.seconds / (n - 1);
  assert.equal(stopCurve.curve[0], 0, 'starts in time');
  assert.ok(Math.abs((stopCurve.curve[n - 1] - stopCurve.curve[n - 2]) / dt - 1) < 0.02, 'ends at rate 0 (delay rises 1 s per s)');
  const spin = tapeDelayCurve(tapeGesture(1));
  assert.equal(tapeGesture(1).reverseRate, 3);
  const sn = spin.curve.length;
  const sdt = spin.seconds / (sn - 1);
  assert.ok(Math.abs((spin.curve[sn - 1] - spin.curve[sn - 2]) / sdt - 4) < 0.01, 'back spin: rate -3');
  assert.ok(Math.max(...spin.curve) < 3, 'fits the 3 s live delay');

  const context = new ContextMock();
  const bus = new MacroFxBus(context, context.createGain());
  bus.engageLiveFx('tapeStop', 0.2);
  const curve = bus.liveDelay.delayTime.events.find((event) => event[0] === 'curve');
  assert.ok(curve && curve[2] === context.currentTime, 'the delay time follows the tape curve from now');
  assert.equal(last(bus.liveDelayWet.gain)[0], 'linear');
  assert.equal(last(bus.liveDelayWet.gain)[1], 0, 'fades to silence at the end of the stop');
  assert.equal(last(bus.liveLayerGain.gain)[1], 0, 'the dry bus hands over to the tape layer');
  bus.releaseLiveFx();
  assert.equal(last(bus.liveLayerGain.gain)[1], 1, 'release: the bus is back');
  assert.equal(last(bus.liveDelayWet.gain)[1], 0);
  assert.equal(last(bus.liveDelay.delayTime)[0], 'set', 'the delay resets once the tape layer is silent');

  const pointers = [{ bus: 'A', effect: 'tape' }, { bus: 'A', effect: 'lofi' }, { bus: 'A', effect: 'rmx' }];
  moveMacroFxPointers(pointers, 'B');
  assert.deepEqual(pointers.map((p) => p.bus), ['A', 'B', 'A'], 'a running tape stop stays on its bus');
});

test('project cells accept the MIXER commands; the DJ filter CUT saves 00-FF', () => {
  const state = projectController.getState();
  const index = state.settings.activePatternIndex;
  projectController.updateStep(index, 0, { fx: 'DJC', fxValue: 0x20, fx2: 'VT8', fx2Value: 0xFF, fx3: 'DJT', fx3Value: 1 }, 0);
  const step = projectController.getState().tracker.patterns[index].tracks[0].steps[0];
  assert.deepEqual([step.fx, step.fxValue, step.fx2, step.fx2Value, step.fx3, step.fx3Value], ['DJC', 0x20, 'VT8', 0xFF, 'DJT', 1]);
  assert.equal(projectController.getDjFilterCut(), 0x80, 'missing = off');
  projectController.setDjFilterCut(0x30);
  assert.equal(projectController.getDjFilterCut(), 0x30);
  assert.throws(() => projectController.setDjFilterCut(256));
  projectController.setDjFilterCut(0x80);
});
