import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { readFile } from 'node:fs/promises';

const compile = async (path) => ts.transpileModule(
  await readFile(new URL(path, import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;
const load = async (path) => import(`data:text/javascript;base64,${Buffer.from(await compile(path)).toString('base64')}`);

test('step 6b: COND % becomes CHA at the same odds in the last empty lane', async () => {
  const { condPercentToCha, chanceDigitFromPercent } = await load('../src/project/condToCha.ts');
  assert.equal(chanceDigitFromPercent(50), 8);
  assert.equal(chanceDigitFromPercent(0), 0);
  assert.equal(chanceDigitFromPercent(100), 15);
  assert.deepEqual(condPercentToCha({ note: 'C-4', trig: { probability: 50 } }), { note: 'C-4', fx3: 'CHA', fx3Value: 0x88 }, '50% -> CHA 88 in FX3');
  assert.deepEqual(condPercentToCha({ note: 'C-4', fx3: 'VOL', fx3Value: 3, trig: { probability: 0, cycleCondition: '1:2' } }),
    { note: 'C-4', fx3: 'VOL', fx3Value: 3, fx2: 'CHA', fx2Value: 0x00, trig: { cycleCondition: '1:2' } }, 'FX3 busy: FX2; A:B stays');
  assert.deepEqual(condPercentToCha({ note: 'C-4', trig: { probability: 100, fillOnly: true } }), { note: 'C-4', trig: { fillOnly: true } }, '100% needs no CHA');
  assert.deepEqual(condPercentToCha({ note: 'C-4', fx: 'CHA', fxValue: 0x4f, trig: { probability: 25 } }), { note: 'C-4', fx: 'CHA', fxValue: 0x4f }, 'an existing CHA wins');
  assert.deepEqual(condPercentToCha({ fx: 'VOL', fx2: 'PIT', fx3: 'PAN', trig: { probability: 25 } }), { fx: 'VOL', fx2: 'PIT', fx3: 'PAN' }, 'no empty lane: the % is dropped');
  const plain = { note: 'C-4', trig: { cycleCondition: '2:4' } };
  assert.equal(condPercentToCha(plain), plain, 'no %: unchanged');
});

test('step 6b: BC degrade moves darkening, drive and crush together', async () => {
  const { degradeParams, colourParams } = await load('../src/audio/voiceColour.ts');
  assert.deepEqual(degradeParams(0), colourParams(0, 0), '00 is clean');
  const full = degradeParams(127);
  assert.deepEqual([full.cutoffHz, full.drive, full.bits], [2500, 4, 4], 'FF: 2.5 kHz, driven, 4-bit');
  const light = degradeParams(16);
  assert.ok(light.cutoffHz > 10000 && light.bits > 10, 'a low BC is light grit');
});
