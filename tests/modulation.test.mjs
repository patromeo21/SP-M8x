import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const compiled = ts.transpileModule(await readFile(new URL('../src/audio/modulation.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { ahdValue, volumeFactor, buildModCurves, resonanceToQ, lfoShapeValue, lfoValue, MAX_LFO_WINDOW_SECONDS } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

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

test('LFO shapes, triggers and curves (Stage 4.3b)', () => {
  const at = (shape, cycles) => Math.round(lfoShapeValue(shape, cycles) * 1000) / 1000;
  assert.deepEqual([0, 0.25, 0.5, 0.75].map((p) => at('tri', p)), [0, 1, 0, -1], 'TRI starts at 0 and rises');
  assert.deepEqual([0, 0.25, 0.75].map((p) => at('sin', p)), [0, 1, -1]);
  assert.deepEqual([0, 0.5].map((p) => at('ramp-up', p)), [-1, 0]);
  assert.deepEqual([0, 0.5].map((p) => at('ramp-down', p)), [1, 0]);
  assert.deepEqual([0.1, 0.6].map((p) => at('square-up', p)), [1, -1]);
  assert.deepEqual([0.1, 0.6].map((p) => at('square-down', p)), [-1, 1]);
  const steps = [0.1, 0.9, 1.1, 2.5].map((c) => lfoShapeValue('random', c, 42));
  assert.equal(steps[0], steps[1], 'RANDOM holds one value per cycle');
  assert.notEqual(steps[1], steps[2], 'and steps to a new one each cycle');
  assert.ok(steps.every((v) => v >= -1 && v <= 1));
  assert.equal(lfoShapeValue('random', 3.2, 42), lfoShapeValue('random', 3.7, 42), 'deterministic for a seed');

  const lfo = (trigger) => ({ kind: 'lfo', destination: 'pitch', amount: 1, shape: 'ramp-up', trigger, period: 1, seed: 1 });
  assert.equal(lfoValue(lfo('retrig'), 0, 10.25), -1, 'RETRIG restarts at the note start');
  assert.equal(lfoValue(lfo('free'), 0, 10.25), -0.5, 'FREE keeps running on the audio clock');
  assert.equal(lfoValue(lfo('hold'), 0.6, 10.25), -0.5, 'HOLD keeps the value it had at the note start');
  assert.ok(lfoValue(lfo('once'), 5, 0) > 0.99, 'ONCE stops at the end of its single cycle');

  const [curve] = buildModCurves([lfo('retrig')], 0, { noteStart: 0, lfoWindow: 2 });
  assert.equal(curve.destination, 'pitch');
  assert.equal(curve.duration, 2, 'LFO curves last for the note window');
  assert.equal(curve.values[0], -1200, 'ramp-up from -1 octave');
  assert.ok(curve.values.length >= 32, 'at least 16 points per cycle');
  const [long] = buildModCurves([lfo('retrig')], 0, { noteStart: 0, lfoWindow: 999 });
  assert.ok(long.duration <= MAX_LFO_WINDOW_SECONDS, 'held notes are capped');
  const [tremolo] = buildModCurves([{ ...lfo('retrig'), destination: 'volume', shape: 'square-up' }], 0, { noteStart: 0, lfoWindow: 1 });
  assert.equal(tremolo.values[1], 1, 'tremolo: the top of the wave is full level');
  assert.equal(tremolo.values.at(-2), 0, 'and +100% reaches silence at the bottom');
  const mixed = buildModCurves([
    { destination: 'lowpass', amount: 1, attack: 0, hold: 0, decay: 0.5 },
    { ...lfo('retrig'), destination: 'lowpass', amount: 0.5, shape: 'square-up' },
  ], 0, { noteStart: 0, lfoWindow: 1 });
  assert.equal(mixed[0].duration, 1, 'an envelope and an LFO on one destination share one curve');
  assert.equal(mixed[0].values[0], 9000, 'and add: (1 + 0.5) x 5 octaves');
});

