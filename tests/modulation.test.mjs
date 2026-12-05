import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const compiled = ts.transpileModule(await readFile(new URL('../src/audio/modulation.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { ahdValue, volumeFactor, buildModCurves, resonanceToQ, lfoShapeValue, lfoValue, MAX_LFO_WINDOW_SECONDS, applyModRowCommands, buildModReleaseCurves, amountAt, MIN_MOD_RELEASE_SECONDS } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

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


test('envelope SU holds while the note is held and RE falls on let-go (Stage 4.4e-5)', () => {
  assert.equal(ahdValue(0.3, 0.1, 0.1, 0.2, 0.5), 0.75, 'decay falls toward the sustain level');
  assert.equal(ahdValue(5, 0.1, 0.1, 0.2, 0.5), 0.5, 'then holds at sustain');
  assert.equal(ahdValue(5, 0.1, 0.1, 0.2), 0, 'SU 0 is the old AHD');
  const env = { destination: 'pitch', amount: 1, attack: 0, hold: 0, decay: 0.2, sustain: 0.5, release: 0.3 };
  const curves = buildModCurves([env]);
  assert.equal(curves[0].duration, 0.2, 'the main curve ends where the sustain starts');
  assert.equal(curves[0].values.at(-1), 600, 'it ends on the sustain (half of 1200 cents)');
  const [release] = buildModReleaseCurves([env], curves);
  assert.equal(release.notBefore, 0.2, 'the release waits for the main curve (Safari cannot cut a curve)');
  assert.equal(release.duration, 0.3);
  assert.deepEqual([release.values[0], release.values.at(-1)], [600, 0], 'from sustain to nothing over RE');
  assert.equal(buildModReleaseCurves([{ ...env, release: 0 }], curves)[0].duration, MIN_MOD_RELEASE_SECONDS, 'RE 0 still fades without a click');
  assert.equal(buildModReleaseCurves([{ ...env, sustain: 0 }], buildModCurves([{ ...env, sustain: 0 }])).length, 0, 'no sustain, no release');
  const lfo = { kind: 'lfo', destination: 'pitch', amount: 0.2, shape: 'sin', trigger: 'retrig', period: 0.5, seed: 1 };
  const mixed = [env, lfo];
  assert.equal(buildModReleaseCurves(mixed, buildModCurves(mixed, 0, { noteStart: 0, lfoWindow: 2 })).length, 0,
    'a destination with an LFO keeps its LFO curve and gets no release');
});

test('table EA/LA rows change amounts and ET/LT rows restart, inside the one curve (Stage 4.4e-5)', () => {
  const env = { slot: 0, destination: 'pitch', amount: 0.5, attack: 0, hold: 0.1, decay: 0 };
  const lfo = { kind: 'lfo', slot: 1, destination: 'pan', amount: 0, shape: 'square-up', trigger: 'free', period: 1, seed: 1 };
  const rows = [
    { offset: 0.2, mod: [{ slot: 0, kind: 'env', amount: 25 }, { slot: 0, kind: 'env', amount: 25 }, { slot: 1, kind: 'lfo', amount: 40 }] },
    { offset: 0.3, mod: [{ slot: 0, kind: 'env', restartAfter: 0.05 }, { slot: 1, kind: 'lfo', restartAfter: 0 }] },
    { offset: 0.4, mod: [{ slot: 1, kind: 'env', amount: 100 }] },
  ];
  const [e, l] = applyModRowCommands([env, lfo], rows);
  assert.deepEqual(e.amountChanges, [{ at: 0.2, amount: 1 }], 'two EAs in one row add (Stack) on top of the slot amount');
  assert.deepEqual(e.restarts, [0.35], 'ET restarts XX after the row');
  assert.deepEqual(l.amountChanges, [{ at: 0.2, amount: 0.4 }], 'LA raises a 0% LFO; an EA aimed at an LFO slot does nothing');
  assert.equal(amountAt(e, 0.1), 0.5);
  assert.equal(amountAt(e, 0.25), 1);
  const pitch = buildModCurves([e]).find((curve) => curve.destination === 'pitch');
  assert.ok(Math.abs(pitch.duration - 0.45) < 1e-9, 'the curve runs to the end of the restarted envelope');
  const at = (t) => pitch.values[Math.round((t / pitch.duration) * (pitch.values.length - 1))];
  assert.equal(at(0.05), 600, 'first pluck at the slot amount');
  assert.equal(at(0.25), 0, 'the envelope has ended before the restart');
  assert.equal(at(0.4), 1200, 'ET re-plucks it at the new EA amount');
  const pan = buildModCurves([l], 0, { noteStart: 0, lfoWindow: 1 }).find((curve) => curve.destination === 'pan');
  assert.ok(pan, 'a 0% LFO raised by LA makes a curve');
  assert.deepEqual(applyModRowCommands([env], []), [env], 'no mod rows changes nothing');
});

test('LOF and BC settings: darker, driven and crushed as the values rise (Stage 4.4e-6b)', async () => {
  const code = ts.transpileModule(await readFile(new URL('../src/audio/voiceColour.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const { colourParams, getQuantizerCurve, getSaturationCurve } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  assert.deepEqual(colourParams(0, 0), { cutoffHz: 20000, drive: 1, bits: 12, crushGain: 1 }, 'both off: clean');
  assert.deepEqual(colourParams(0, 127), { cutoffHz: 20000, drive: 1, bits: 4, crushGain: 1 / 256 }, 'BC 127 is 4 bits');
  const lof = colourParams(127, 0);
  assert.deepEqual([Math.round(lof.cutoffHz), lof.drive, lof.bits], [2500, 4, 8], 'LOF 127: 2.5 kHz, driven, 8 bits');
  assert.ok(colourParams(64, 0).cutoffHz < 18000 && colourParams(64, 0).cutoffHz > 2500);
  assert.equal(colourParams(127, 32).bits, 8, 'the rougher one wins');
  assert.equal(colourParams(-5, 999).bits, 4, 'values clamp to 0-127');
  const q = getQuantizerCurve();
  assert.equal(q[0], -1);
  assert.equal(q.at(-1), 1);
  assert.equal(new Set(Array.from(q)).size, 4097, '12-bit staircase');
  const s = getSaturationCurve();
  const mid = (s.length - 1) / 2;
  assert.ok(Math.abs(s[mid + 256] - 0.25) < 1e-6, 'clean below the knee');
  assert.ok(s.at(-1) < 1 && s.at(-1) > 0.85, 'soft above it');
});
