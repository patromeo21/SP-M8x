import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const compiled = ts.transpileModule(await readFile(new URL('../src/audio/modulation.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { ahdValue, volumeFactor, buildModCurves, resonanceToQ } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

test('AHD envelope shape and destination maths (Stage 4.3a)', () => {
  assert.deepEqual([0, 0.05, 0.1, 0.2, 0.3, 0.35, 0.4, 1].map((t) => Math.round(ahdValue(t, 0.1, 0.1, 0.2) * 1000) / 1000),
    [0, 0.5, 1, 1, 0.5, 0.25, 0, 0]);
  assert.equal(ahdValue(0, 0, 0, 0.1), 1, 'zero attack starts at the peak');
  assert.equal(ahdValue(-1, 0, 0, 0.1), 0);
  assert.deepEqual([volumeFactor(1, 0), volumeFactor(1, 1), volumeFactor(0.5, 0), volumeFactor(-1, 1), volumeFactor(-0.25, 1)],
    [0, 1, 0.5, 0, 0.75], '+ shapes the note, - ducks it at the peak');

  const curves = buildModCurves([
    { destination: 'volume', amount: 1, attack: 0, hold: 0, decay: 1 },
    { destination: 'volume', amount: -0.5, attack: 0, hold: 0.5, decay: 0 },
    { destination: 'pan', amount: -1, attack: 0, hold: 0.2, decay: 0 },
    { destination: 'pitch', amount: 0, attack: 0, hold: 1, decay: 0 },
  ], -0.5);
  assert.deepEqual(curves.map((curve) => curve.destination), ['volume', 'pan'], 'zero-amount modulators make no curve');
  const volume = curves[0];
  assert.equal(volume.duration, 1, 'a destination curve lasts as long as its longest modulator');
  assert.equal(volume.values[0], 0.5, 'volume modulators multiply: 1 x (1 - 0.5)');
  assert.equal(volume.values.at(-1), 0);
  assert.equal(curves[1].values[0], -1, 'pan is the base pan plus the envelope, clamped to -1');
  assert.ok(volume.values.length >= 8 && volume.values.length <= 1024);
  assert.equal(resonanceToQ(0), 0.707);
  assert.ok(Math.abs(resonanceToQ(1) - 18) < 1e-9);
  assert.ok(resonanceToQ(0.5) > 0.707 && resonanceToQ(0.5) < 18);
});
