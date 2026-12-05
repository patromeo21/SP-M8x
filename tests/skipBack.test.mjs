import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = (await readFile(new URL('../src/sampler/skipBack.ts', import.meta.url), 'utf8'))
  .replace("import { audioEngine } from '../audio/audioEngine';", 'const audioEngine = {};');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { skipBackWindow, skipBackCapacity, SKIP_BACK_BARS } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

test('SKIP grabs the 4 bars that ended at the last bar line while playing (Stage 4.5d)', () => {
  // 120 BPM: a bar is 2 s.
  assert.deepEqual(skipBackWindow(11, 120, 12), { start: 2, end: 10 }, 'mid-bar: the 4 bars before the last bar line');
  assert.deepEqual(skipBackWindow(12, 120, 12), { start: 4, end: 12 }, 'on the bar line: up to it');
  const stopped = skipBackWindow(11, 120, null);
  assert.ok(Math.abs(stopped.end - 10.95) < 1e-9 && Math.abs(stopped.end - stopped.start - 8) < 1e-9, 'stopped: 4 bars of time up to now');
  assert.equal(SKIP_BACK_BARS, 4);
  assert.equal(skipBackCapacity(48000, 120), 480000, '4 bars plus a bar of slack: 10 s at 120 BPM');
});

test('the skip-back recorder keeps a ring and copies a window out (Stage 4.5d)', async () => {
  let processor = null;
  const sent = [];
  globalThis.AudioWorkletProcessor = class { constructor() { this.port = { postMessage: (m) => sent.push(m) }; } };
  globalThis.registerProcessor = (name, Cls) => { processor = new Cls(); };
  globalThis.currentFrame = 0;
  await import(`data:text/javascript;base64,${Buffer.from(await readFile(new URL('../src/sampler/skipBackWorklet.js', import.meta.url))).toString('base64')}`);
  processor.port.onmessage({ data: { type: 'init', capacity: 8 } });
  const block = (start) => [[Float32Array.from({ length: 4 }, (_, i) => start + i), Float32Array.from({ length: 4 }, (_, i) => -(start + i))]];
  for (let frame = 0; frame < 12; frame += 4) {
    globalThis.currentFrame = frame;
    processor.process(block(frame), [[new Float32Array(4), new Float32Array(4)]]);
  }
  processor.port.onmessage({ data: { type: 'grab', endFrame: 10, length: 6 } });
  assert.deepEqual(Array.from(sent.at(-1).left), [4, 5, 6, 7, 8, 9], 'frames 4-9 from the ring');
  assert.deepEqual(Array.from(sent.at(-1).right), [-4, -5, -6, -7, -8, -9]);
  processor.port.onmessage({ data: { type: 'grab', endFrame: 10, length: 8 } });
  assert.equal(sent.at(-1).type, 'short', 'older than the ring holds');
  processor.port.onmessage({ data: { type: 'grab', endFrame: 13, length: 2 } });
  assert.equal(sent.at(-1).type, 'short', 'not recorded yet');
  delete globalThis.AudioWorkletProcessor;
  delete globalThis.registerProcessor;
  delete globalThis.currentFrame;
});
