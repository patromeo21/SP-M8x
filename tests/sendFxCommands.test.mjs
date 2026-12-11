// Stage 5 T3b (2026-12-11): VDE / XDF / XDT / XDL / XDR move the shared delay at their row;
// STOP returns it to the MIXER values.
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
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node',
});
const {
  audioEngine, projectController, trackerBridge, tableRowToModulation,
  sendFxCommands, mergeSendFx, DEFAULT_SEND_DELAY,
} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const empty = [undefined, undefined];

test('each delay command sets its setting; FX1 wins per setting', () => {
  assert.deepEqual(sendFxCommands([['VDE', 0x40], empty, empty]), { ret: 0x40 });
  assert.deepEqual(sendFxCommands([empty, ['XDF', 0xF0], empty]), { feedback: 0xF0 });
  assert.deepEqual(sendFxCommands([['XDT', 0x21], empty, empty]), { timeL: 0x20, timeR: 0x10 }, 'XDT 21 = 2 beats left, 1 beat right');
  assert.deepEqual(sendFxCommands([['XDL', 0x0C], ['XDR', 0x0B], empty]), { timeL: 0x0C, timeR: 0x0B }, 'fine times on two lanes, same step');
  assert.deepEqual(sendFxCommands([['XDL', 0x03], ['XDT', 0x24], empty]), { timeL: 0x03, timeR: 0x40 }, 'XDL in FX1 keeps the left; XDT only sets the right');
  assert.deepEqual(sendFxCommands([['XDF', 0x10], ['XDF', 0x90], ['VOL', 5]]), { feedback: 0x10 }, 'repeated code: FX1 wins; other commands ignored');
  assert.equal(sendFxCommands([['VOL', 5], ['PIT', 2], empty]), undefined, 'no delay command, no change');
  const into = { feedback: 0x20 };
  mergeSendFx(into, { feedback: 0x90, ret: 0x40 });
  assert.deepEqual(into, { feedback: 0x20, ret: 0x40 }, 'across tracks the first track wins per setting');
});

test('a table row carries its delay change at that row', () => {
  const change = tableRowToModulation({ pitch: null, volume: null, fx: 'XDF', fxValue: 0xC0, fx2: 'VOL', fx2Value: 3, subTickOffset: 0 }, 0.25, 0.01);
  assert.deepEqual(change.sendFx, { feedback: 0xC0 });
  assert.equal(change.offset, 0.25);
  assert.equal(tableRowToModulation({ pitch: null, volume: null, fx: 'XDT', fxValue: 0x12 }, 0, 0.01).sendFx.timeR, 0x20);
});

test('a phrase step schedules one delay change at the step, first track winning', () => {
  const originals = {
    getContext: audioEngine.getContext, getPadBuffer: audioEngine.getPadBuffer, triggerPad: audioEngine.triggerPad,
    schedule: audioEngine.scheduleSendDelayChange, getState: projectController.getState, getPadInstrument: projectController.getPadInstrument,
  };
  const scheduled = [];
  const blank = () => Array.from({ length: 16 }, () => ({ instrumentId: null, note: '---' }));
  const t1 = blank();
  const t2 = blank();
  t1[3] = { instrumentId: null, note: '---', fx: 'XDF', fxValue: 0x20 };
  t2[3] = { instrumentId: null, note: '---', fx: 'XDF', fxValue: 0x90, fx2: 'VDE', fx2Value: 0x40 };
  try {
    audioEngine.getContext = () => ({ currentTime: 0, state: 'running', sampleRate: 100 });
    audioEngine.getPadBuffer = () => null;
    audioEngine.triggerPad = () => null;
    audioEngine.scheduleSendDelayChange = (change, time) => scheduled.push([change, time]);
    projectController.getPadInstrument = () => ({ volume: 1, fineTune: 0, pan: 0, modSlots: [], tableTic: 1, table: null, delaySend: 0 });
    projectController.getState = () => ({
      settings: { activePatternIndex: 0, bpm: 120 },
      sampler: { pads: {} },
      tracker: { tables: [], patterns: [{ length: 16, tracks: [{ id: 0, steps: t1 }, { id: 1, steps: t2 }] }] },
    });
    trackerBridge.scheduleStep(3, 2, 0.125, undefined, 0, false, new Set([0, 1]));
    assert.deepEqual(scheduled, [[{ feedback: 0x20, ret: 0x40 }, 2]], 'works on a step with no note; T1 wins XDF, T2 adds VDE');
    trackerBridge.scheduleStep(4, 2.125, 0.125, undefined, 0, false, new Set([0, 1]));
    assert.equal(scheduled.length, 1, 'steps without delay commands change nothing');
    trackerBridge.scheduleStep(3, 2.25, 0.125, undefined, 0, false, new Set([1]));
    assert.deepEqual(scheduled[1], [{ feedback: 0x90, ret: 0x40 }, 2.25], 'a track that is not playing sends nothing');
  } finally {
    Object.assign(audioEngine, { getContext: originals.getContext, getPadBuffer: originals.getPadBuffer, triggerPad: originals.triggerPad, scheduleSendDelayChange: originals.schedule });
    Object.assign(projectController, { getState: originals.getState, getPadInstrument: originals.getPadInstrument });
  }
});

test('commands last until changed; STOP and MIXER edits behave as decided', () => {
  const live = () => ({ ...audioEngine.liveSendDelay });
  audioEngine.setSendDelay({ ...DEFAULT_SEND_DELAY }, 120);
  audioEngine.resetSendDelay();
  audioEngine.scheduleSendDelayChange({ feedback: 0xF0, timeL: 0x20 }, 1);
  assert.equal(live().feedback, 0xF0, 'XDF F0 stays in force');
  audioEngine.scheduleSendDelayChange({ ret: 0x10 }, 2);
  assert.deepEqual(live(), { ...DEFAULT_SEND_DELAY, feedback: 0xF0, timeL: 0x20, ret: 0x10 }, 'later commands add to it');
  audioEngine.setSendDelay({ ...DEFAULT_SEND_DELAY, timeR: 0x30 }, 120);
  assert.equal(live().timeR, 0x30, 'a MIXER edit moves its own setting now');
  assert.equal(live().feedback, 0xF0, 'and leaves command changes alone until STOP');
  audioEngine.resetSendDelay();
  assert.deepEqual(live(), { ...DEFAULT_SEND_DELAY, timeR: 0x30 }, 'STOP: back to the MIXER values');
  audioEngine.setSendDelay({ ...DEFAULT_SEND_DELAY }, 120);
});
