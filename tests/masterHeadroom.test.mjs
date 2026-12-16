import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { readFile } from 'node:fs/promises';

const compile = async (path) => ts.transpileModule(
  await readFile(new URL(path, import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;
const dataUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const db = (x) => 20 * Math.log10(x);

test('master headroom: uploads normalize to -12 dBFS; old -1 dBFS gains drop 11 dB on load', async () => {
  const n = await import(dataUrl(await compile('../src/audio/normalize.ts')));
  const mono = (values) => ({ numberOfChannels: 1, getChannelData: () => new Float32Array(values) });
  assert.ok(Math.abs(db(n.computeNormalizeGain(mono([0, 1])) * 1) - -12) < 1e-9, 'a full-scale upload lands at -12');
  assert.ok(Math.abs(db(n.migrateNormalizeGain(1, undefined)) - -11) < 1e-9, 'legacy gain: -11 dB');
  assert.equal(n.migrateNormalizeGain(0.5, -12), 0.5, 'already at -12: unchanged');
  assert.equal(n.migrateNormalizeGain(undefined, undefined), undefined, 'never normalized: stays at file level');
  assert.equal(n.migrateNormalizeGain(100, undefined), n.sanitizeNormalizeGain(16 * 10 ** (-11 / 20)), 'still bounded');
});

test('master headroom: glue makeup is cancelled and the light tape is unity below -6 dBFS', async () => {
  const d = await import(dataUrl(await compile('../src/fx/dspMath.ts')));
  assert.ok(Math.abs(d.compressorMakeupDb(-12, 4) - 5.4) < 1e-9, 'Web Audio makeup at -12 / 4:1 is +5.4 dB');
  assert.equal(d.compressorMakeupDb(0, 4), 0);
  assert.equal(d.compressorMakeupDb(-12, 1), 0);
  const curve = d.makeTapePeakCurve();
  assert.equal(curve, d.makeTapePeakCurve(), 'cached');
  const at = (x) => curve[Math.round(((x + 1) / 2) * (curve.length - 1))];
  for (const x of [0.01, 0.1, 0.25, 0.45, -0.3]) assert.ok(Math.abs(at(x) - x) < 2e-3, `unity at ${x}`);
  for (const x of [0.75, 1]) assert.ok(at(x) < x && at(x) > 0.5, `peak ${x} is rounded, not crushed`);
  let peak = 0;
  for (const v of curve) peak = Math.max(peak, Math.abs(v));
  assert.ok(peak < 0.9, `ceiling ${peak} stays under the safety clamp knee`);
  for (let i = 1; i < curve.length; i++) assert.ok(curve[i] >= curve[i - 1], 'monotonic');
});
