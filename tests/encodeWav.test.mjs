import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../src/sampler/encodeWav.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { encodePcm16WavBytes, encodePcm16Wav } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

const audio = (channels, sampleRate = 48000) => ({
  numberOfChannels: channels.length,
  sampleRate,
  length: channels[0].length,
  getChannelData: (index) => Float32Array.from(channels[index]),
});
const text = (view, offset, length) => String.fromCharCode(...Array.from({ length }, (_, i) => view.getUint8(offset + i)));

test('cropped audio is stored as a real WAV that round-trips (mono and stereo)', async () => {
  const mono = new DataView(encodePcm16WavBytes(audio([[0, 0.5, -1, 1.5]])));
  assert.equal(text(mono, 0, 4), 'RIFF');
  assert.equal(text(mono, 8, 4), 'WAVE');
  assert.equal(mono.getUint16(20, true), 1, 'PCM');
  assert.equal(mono.getUint16(22, true), 1, 'mono stays mono');
  assert.equal(mono.getUint32(24, true), 48000);
  assert.equal(mono.getUint16(34, true), 16);
  assert.equal(mono.getUint32(40, true), 8);
  assert.equal(mono.getUint32(4, true), mono.byteLength - 8);
  assert.deepEqual([0, 1, 2, 3].map((i) => mono.getInt16(44 + i * 2, true)), [0, 16384, -32768, 32767], 'values survive, clipped to range');

  const stereo = new DataView(encodePcm16WavBytes(audio([[0.25, -0.25], [-0.5, 0.5]], 44100)));
  assert.equal(stereo.getUint16(22, true), 2);
  assert.equal(stereo.getUint16(32, true), 4, 'block align');
  assert.equal(stereo.getUint32(28, true), 44100 * 4, 'byte rate');
  assert.deepEqual([0, 1, 2, 3].map((i) => stereo.getInt16(44 + i * 2, true)), [8192, -16384, -8192, 16384], 'channels interleave L R');

  const blob = encodePcm16Wav(audio([[0, 0.1]]));
  assert.equal(blob.type, 'audio/wav');
  assert.equal(blob.size, 48);
  assert.throws(() => encodePcm16WavBytes({ numberOfChannels: 0, sampleRate: 48000, length: 0, getChannelData: () => new Float32Array() }), /channel/);
});
