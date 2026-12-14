import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { withGrid } from './helpers/timingGridModule.mjs';

const compile = async (path) => ts.transpileModule(
  await readFile(new URL(path, import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;
const asModuleUrl = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;

class AudioParamMock {
  value = 0;
  events = [];
  setValueAtTime(value, time) { this.events.push(['set', value, time]); this.value = value; }
  setTargetAtTime(value, time) { this.events.push(['target', value, time]); this.value = value; }
  cancelAndHoldAtTime(time) { this.events.push(['hold', time]); }
}
class NodeMock {
  connections = [];
  disconnected = false;
  connect(node) { this.connections.push(node); return node; }
  disconnect() { this.disconnected = true; }
}
class ContextMock {
  currentTime = 5;
  delays = [];
  createGain() { return Object.assign(new NodeMock(), { gain: new AudioParamMock() }); }
  createDelay() { const node = Object.assign(new NodeMock(), { delayTime: new AudioParamMock() }); this.delays.push(node); return node; }
  createBiquadFilter() { return Object.assign(new NodeMock(), { frequency: new AudioParamMock(), Q: new AudioParamMock() }); }
  createWaveShaper() { return new NodeMock(); }
  createStereoPanner() { return Object.assign(new NodeMock(), { pan: new AudioParamMock() }); }
}

const { VoiceFxPool } = await import(asModuleUrl(withGrid(await compile('../src/fx/VoiceFxPool.ts'))));

test('a slot that held echoes gets a fresh, silent delay line for its next voice', async () => {
  const context = new ContextMock();
  const pool = new VoiceFxPool(context, [new NodeMock(), new NodeMock()]);
  const slot = pool.slots[0];
  pool.prepare(slot, 5, 'A1');
  const firstDelay = slot.delay;
  pool.prepare(slot, 5.1, 'A2');
  assert.equal(slot.delay, firstDelay, 'a slot never used for DL or FL keeps its line');
  pool.applyTableOpcode(slot, { code: 'DL', value: 100 }, 5.1);
  const echoing = slot.delay;
  const echoingOut = slot.delayOut;
  pool.prepare(slot, 5.5, 'B1');
  assert.notEqual(slot.delay, echoing, 'the next voice gets a new delay line');
  assert.deepEqual(echoingOut.gain.events.at(-1), ['target', 0, 5.5], 'the old echoes fade out when the new voice starts');
  assert.ok(slot.shaper.connections.includes(slot.delay), 'the new line is fed by the voice');
  assert.ok(slot.delayOut.connections.includes(slot.wetGain), 'and returns through the wet path');
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.ok(echoing.disconnected && echoingOut.disconnected, 'the old line is detached after its fade');
});

test('FL does not send the filtered sound through as a late echo', () => {
  const context = new ContextMock();
  const pool = new VoiceFxPool(context, [new NodeMock(), new NodeMock()]);
  const slot = pool.slots[1];
  pool.prepare(slot, 5, 'A1');
  pool.applyTableOpcode(slot, { code: 'FL', value: 64 }, 5);
  assert.equal(slot.delay.delayTime.value, 0, 'the filtered path has no delay');
});
