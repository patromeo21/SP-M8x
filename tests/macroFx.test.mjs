import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const compile = async (path) => ts.transpileModule(
  await readFile(new URL(path, import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;
const moduleUrl = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;

class AudioParamMock {
  value = 0;
  events = [];
  setValueAtTime(value, time) { this.events.push(['set', value, time]); this.value = value; }
  setTargetAtTime(value, time, constant) { this.events.push(['target', value, time, constant]); this.value = value; }
  cancelAndHoldAtTime(time) { this.events.push(['hold', time]); }
  linearRampToValueAtTime(value, time) { this.events.push(['linear', value, time]); this.value = value; }
  exponentialRampToValueAtTime(value, time) { this.events.push(['exponential', value, time]); this.value = value; }
}

class NodeMock {
  connections = [];
  disconnectCount = 0;
  connect(node) { this.connections.push(node); return node; }
  disconnect() { this.disconnectCount++; }
}

class AudioContextMock {
  currentTime = 3;
  nodes = [];
  track(node) { this.nodes.push(node); return node; }
  createGain() {
    const gain = new AudioParamMock();
    gain.value = 1;
    return this.track(Object.assign(new NodeMock(), { gain }));
  }
  createBiquadFilter() {
    return this.track(Object.assign(new NodeMock(), {
      frequency: new AudioParamMock(), Q: new AudioParamMock(), type: 'lowpass',
    }));
  }
  createWaveShaper() { return this.track(Object.assign(new NodeMock(), { curve: null, oversample: 'none' })); }
  createDelay() { return this.track(Object.assign(new NodeMock(), { delayTime: new AudioParamMock() })); }
  createOscillator() {
    return this.track(Object.assign(new NodeMock(), { frequency: new AudioParamMock(), start() {} }));
  }
  createStereoPanner() { return this.track(Object.assign(new NodeMock(), { pan: new AudioParamMock() })); }
}

const loadFxModule = async () => {
  const pool = moduleUrl(await compile('../src/fx/VoiceFxPool.ts'));
  const source = (await compile('../src/fx/fxEngine.ts')).replace("'./VoiceFxPool'", `'${pool}'`);
  return import(moduleUrl(source));
};

test('macro FX curves, drive trim and touch mapping are bounded and calibrated', async () => {
  const {
    createMacroFxFrameScheduler,
    latestMacroFxPointer,
    mapMacroFxAmount,
    macroDriveK,
    macroDriveTrim,
    macroFilterCutoff,
    macroFilterQ,
    macroLofiBits,
    moveMacroFxPointers,
  } = await loadFxModule();

  assert.equal(macroFilterCutoff(0, 0), 20000);
  assert.equal(macroFilterCutoff(255, 0), 200);
  assert.equal(macroFilterCutoff(0, 1), 20);
  assert.equal(macroFilterCutoff(255, 1), 2000);
  assert.equal(macroFilterQ(0), 0.7);
  assert.equal(macroFilterQ(1), 6);
  assert.equal(macroDriveK(0, 0.5), 0.5);
  assert.equal(macroDriveK(255, 0.5), 15);
  assert.deepEqual([0, 0.25, 0.5, 0.75, 1].map(macroLofiBits), [4, 6, 8, 8, 12]);
  assert.equal(mapMacroFxAmount(40, 40, 100), 0);
  assert.equal(mapMacroFxAmount(90, 40, 100), 128);
  assert.equal(mapMacroFxAmount(200, 40, 100), 255);
  assert.equal(mapMacroFxAmount(10, 40, 100), 0);
  assert.equal(mapMacroFxAmount(20, 0, 0), 0);
  const first = { order: 2, amount: 80 };
  const second = { order: 3, amount: 160 };
  assert.equal(latestMacroFxPointer([first, second]), second);
  assert.equal(latestMacroFxPointer([first]), first, 'releasing the latest pointer falls back to the remaining one');
  assert.equal(latestMacroFxPointer([]), undefined);
  const held = [{ bus: 'A', effect: 'lofi' }, { bus: 'A', effect: 'rmx' }];
  moveMacroFxPointers(held, 'MST');
  assert.deepEqual(held.map(({ bus }) => bus), ['MST', 'A'], 'RMX keeps its original bus');

  const callbacks = [];
  const cancelledFrames = [];
  const appliedDurations = [];
  const scheduler = createMacroFxFrameScheduler(
    (callback) => { callbacks.push(callback); return callbacks.length; },
    (frame) => cancelledFrames.push(frame),
    (duration) => appliedDurations.push(duration),
  );
  scheduler.schedule(0.01);
  scheduler.schedule(0.05);
  assert.equal(callbacks.length, 1, 'multiple pointer updates coalesce into one animation frame');
  callbacks[0]();
  assert.deepEqual(appliedDurations, [0.05], 'the latest ramp duration is applied');
  scheduler.schedule(0.01);
  scheduler.cancel();
  callbacks[1]();
  assert.deepEqual(cancelledFrames, [2]);
  assert.deepEqual(appliedDurations, [0.05], 'cancelled frame does not write stale state');

  const peak = 10 ** (-12 / 20);
  const dryRms = peak / Math.SQRT2;
  for (let amount = 0; amount <= 255; amount += 5) {
    const k = macroDriveK(amount, 0.5);
    let sum = 0;
    for (let i = 0; i < 4096; i++) {
      const sample = peak * Math.sin((2 * Math.PI * i) / 4096);
      const shaped = Math.tanh(k * sample) * macroDriveTrim(k);
      sum += shaped * shaped;
    }
    const outputRms = Math.sqrt(sum / 4096);
    const differenceDb = 20 * Math.log10(outputRms / dryRms);
    assert.ok(Math.abs(differenceDb) <= 0.5, `drive RMS mismatch ${differenceDb.toFixed(3)} dB at amount ${amount}`);
  }
});

test('macro FX graph is serial, neutral by default and connection-stable during playback', async () => {
  const { MacroFxBus } = await loadFxModule();
  const context = new AudioContextMock();
  const output = context.createGain();
  const bus = new MacroFxBus(context, output);
  const nextBus = new MacroFxBus(context, output);

  assert.equal(bus.filterWetGain.gain.value, 0);
  assert.equal(bus.filterHighGain.gain.value, 0);
  assert.equal(bus.driveWetGain.gain.value, 0);
  assert.deepEqual(bus.lofiWetGains.map((gain) => gain.gain.value), [0, 0]);
  assert.deepEqual(bus.chorusWetGains.map((gain) => gain.gain.value), [0, 0]);
  assert.equal(bus.liveDelayWet.gain.value, 0);
  assert.equal(bus.subsonicWet.gain.value, 0);
  assert.equal(bus.filterDryGain.gain.value, 1);
  assert.equal(bus.driveDryGain.gain.value, 1);
  assert.equal(bus.lofiDryGain.gain.value, 1);
  assert.equal(bus.chorusDryGain.gain.value, 1);
  assert.equal(bus.liveLayerGain.gain.value, 1);
  assert.equal(bus.muteGain.gain.value, 1);

  assert.equal(bus.filterDryGain.gain.value, 1);
  assert.equal(bus.filterWetGain.gain.value, 0);
  assert.equal(bus.filterLow.frequency.value, 20000);
  assert.equal(bus.filterLowGain.gain.value, 1);
  assert.equal(bus.filterHighGain.gain.value, 0);
  assert.equal(bus.driveDryGain.gain.value, 1);
  assert.equal(bus.driveWetGain.gain.value, 0);
  assert.equal(bus.lofiDryGain.gain.value, 1);
  assert.deepEqual(bus.lofiWetGains.map((gain) => gain.gain.value), [0, 0]);
  assert.equal(bus.chorusDryGain.gain.value, 1);
  assert.deepEqual(bus.chorusWetGains.map((gain) => gain.gain.value), [0, 0]);
  assert.equal(bus.liveLayerGain.gain.value, 1);
  assert.equal(bus.muteGain.gain.value, 1);
  assert.equal(bus.driveShaper.oversample, '2x');

  assert.ok(bus.filterSum.connections.includes(bus.driveDryGain));
  assert.ok(bus.filterSum.connections.includes(bus.drivePreGain));
  assert.ok(bus.driveSum.connections.includes(bus.lofiDryGain));
  assert.ok(bus.lofiSum.connections.includes(bus.chorusDryGain));
  assert.ok(bus.lofiSum.connections.includes(bus.chorusDelays[0]));
  assert.ok(bus.chorusSum.connections.includes(bus.liveLayerGain));
  assert.ok(bus.liveSum.connections.includes(bus.muteGain));
  assert.deepEqual(bus.muteGain.connections, [output]);
  assert.ok(context.nodes.filter((node) => node !== output).every((node) => node.connections.length > 0),
    'every created processing node is connected during initialization');

  const before = context.nodes.map((node) => [node, [...node.connections], node.disconnectCount]);
  bus.setEffects({ filterDrive: 210, lofi: 160, chorus: 190, mute: 255 });
  bus.setControl('filterDrive', 3, 0.7);
  bus.setControl('lofi', 1, 0);
  bus.setEffects({}, 0.01, 0.05);
  for (const [node, connections, disconnectCount] of before) {
    assert.deepEqual(node.connections, connections, 'processing must not change graph connections');
    assert.equal(node.disconnectCount, disconnectCount, 'processing must not disconnect graph nodes');
  }

  assert.deepEqual(bus.filterDryGain.gain.events.at(-1), ['linear', 1, context.currentTime + 0.05]);
  assert.deepEqual(bus.filterWetGain.gain.events.at(-1), ['linear', 0, context.currentTime + 0.05]);
  assert.deepEqual(bus.driveDryGain.gain.events.at(-1), ['linear', 1, context.currentTime + 0.05]);
  assert.deepEqual(bus.driveWetGain.gain.events.at(-1), ['linear', 0, context.currentTime + 0.05]);
  assert.deepEqual(bus.lofiDryGain.gain.events.at(-1), ['linear', 1, context.currentTime + 0.05]);
  assert.deepEqual(bus.chorusDryGain.gain.events.at(-1), ['linear', 1, context.currentTime + 0.05]);
  assert.deepEqual(bus.muteGain.gain.events.at(-1), ['linear', 1, context.currentTime + 0.05]);

  const transferTime = context.currentTime + 1;
  bus.setEffects({ filterDrive: 180 }, 0.05, 0.05, transferTime);
  bus.setEffects({}, 0.05, 0.05, transferTime);
  nextBus.setEffects({ filterDrive: 180 }, 0.05, 0.05, transferTime);
  assert.equal(bus.filterDryGain.gain.events.at(-1)[2], transferTime + 0.05);
  assert.equal(nextBus.filterDryGain.gain.events.at(-1)[2], transferTime + 0.05,
    'old and new buses crossfade over the same interval');

  const existingCurves = new Set([bus.lofiCurves[4], bus.lofiCurves[6], bus.lofiCurves[8], bus.lofiCurves[12]]);
  bus.setEffects({ lofi: 150 });
  bus.setControl('lofi', 1, 1);
  assert.ok(existingCurves.has(bus.lofiShapers[bus.activeLofiShaper].curve), 'bit changes reuse init-time curves');
});

test('live-only delay parameter formulas remain available in the serial bus', async () => {
  const { MacroFxBus } = await loadFxModule();
  const context = new AudioContextMock();
  const bus = new MacroFxBus(context, context.createGain());
  bus.engageLiveFx('syncDelay', 0.5);
  assert.equal(bus.liveDelay.delayTime.events.at(-1)[1], 0.3125);
  assert.ok(Math.abs(bus.liveDelayFeedback.gain.events.at(-1)[1] - 0.46) < 1e-12);
  assert.equal(bus.liveDelayWet.gain.events.at(-1)[1], 0.525);
  bus.releaseLiveFx();
  assert.equal(bus.getActiveLiveFx(), null);
});
