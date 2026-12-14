import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { withGrid } from './helpers/timingGridModule.mjs';

class AudioParamMock {
  value = 0;
  setValueAtTime(value) { this.value = value; }
  setTargetAtTime(value) { this.value = value; }
  cancelAndHoldAtTime() {}
  linearRampToValueAtTime(value) { this.value = value; }
  exponentialRampToValueAtTime(value) { this.value = value; }
}

class NodeMock {
  connections = [];
  connect(node) { this.connections.push(node); return node; }
}

class AudioContextMock {
  currentTime = 0;
  createGain() { return Object.assign(new NodeMock(), { gain: Object.assign(new AudioParamMock(), { value: 1 }) }); }
  createBiquadFilter() {
    return Object.assign(new NodeMock(), { frequency: new AudioParamMock(), Q: new AudioParamMock(), type: 'lowpass' });
  }
  createWaveShaper() { return Object.assign(new NodeMock(), { curve: null, oversample: '2x' }); }
  createDelay() { return Object.assign(new NodeMock(), { delayTime: new AudioParamMock() }); }
  createOscillator() { return Object.assign(new NodeMock(), { frequency: new AudioParamMock(), start() {} }); }
  createStereoPanner() { return Object.assign(new NodeMock(), { pan: new AudioParamMock() }); }
}

const compile = async (path) => ts.transpileModule(
  await readFile(new URL(path, import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;
const dataUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;

async function loadMacroFxBus() {
  const voiceFx = withGrid(await compile('../src/fx/VoiceFxPool.ts'));
  const fxEngine = withGrid(await compile('../src/fx/fxEngine.ts')).replace(
    "'./VoiceFxPool'",
    `'${dataUrl(voiceFx)}'`,
  );
  return (await import(dataUrl(fxEngine))).MacroFxBus;
}

test('LO-FI uses four fixed non-oversampled shaper branches and stays neutral at zero', async () => {
  const MacroFxBus = await loadMacroFxBus();
  const context = new AudioContextMock();
  const output = new NodeMock();
  const bus = new MacroFxBus(context, output);
  const curves = bus.lofiShapers.map((shaper) => shaper.curve);
  const connectionCount = [
    ...bus.lofiShapers,
    ...bus.lofiWetBranches,
  ].reduce((total, node) => total + node.connections.length, 0);

  assert.equal(bus.lofiShapers.length, 4);
  assert.deepEqual(bus.lofiShapers.map((shaper) => shaper.oversample), ['none', 'none', 'none', 'none']);
  assert.equal(bus.lofiDryGain.gain.value, 1);
  assert.deepEqual(bus.lofiWetBranches.map((gain) => gain.gain.value), [0, 0, 0, 0]);

  bus.setEffects({ lofi: 0 });
  assert.equal(bus.lofiDryGain.gain.value, 1);
  assert.deepEqual(bus.lofiWetBranches.map((gain) => gain.gain.value), [0, 0, 0, 0]);

  bus.setControl('lofi', 1, 0);
  bus.setEffects({ lofi: 255 });
  assert.deepEqual(bus.lofiWetBranches.map((gain) => gain.gain.value), [1, 0, 0, 0]);
  bus.setControl('lofi', 1, 1);
  assert.deepEqual(bus.lofiWetBranches.map((gain) => gain.gain.value), [0, 0, 0, 1]);
  assert.deepEqual(bus.lofiShapers.map((shaper) => shaper.curve), curves);
  assert.equal(
    [...bus.lofiShapers, ...bus.lofiWetBranches].reduce((total, node) => total + node.connections.length, 0),
    connectionCount,
  );

  bus.setEffects({}, 0.01, 0.05);
  assert.equal(bus.lofiDryGain.gain.value, 1);
  assert.deepEqual(bus.lofiWetBranches.map((gain) => gain.gain.value), [0, 0, 0, 0]);
});
