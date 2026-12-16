// S2 (2026-12-10): M8 order. When the same command sits in more than one FX lane of a phrase step
// or table row, FX1 wins, then FX2, then FX3. Different codes in different lanes all still apply.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const load = async (entry) => import(`data:text/javascript;base64,${Buffer.from((await build({
  entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node',
})).outputFiles[0].text).toString('base64')}`);

const { samplerCommands } = await load('src/tracker/samplerCommands.ts');
const { soundOffsets, modCommands, firstLaneOnly, toVoiceFxCommand, tableRowToModulation } = await load('src/tracker/tableModulation.ts');

const empty = [undefined, undefined];

test('sampler commands: the first lane holding a code wins', () => {
  assert.equal(samplerCommands([['SLI', 3], empty, ['SLI', 7]]).sli, 3, 'SLI in FX1 and FX3: FX1');
  assert.equal(samplerCommands([empty, ['STA', 0x40], ['STA', 0xC0]]).sta, 0x40, 'STA in FX2 and FX3: FX2');
  assert.deepEqual(samplerCommands([['PLY', 1], ['PLY', 2], ['PLY', 3]]), { ply: 'rev' }, 'PLY in all three: FX1');
  assert.deepEqual(samplerCommands([['SLI', 2], ['STA', 0x10], ['LEN', 0x80]]), { sli: 2, sta: 0x10, len: 0x80 }, 'different codes all apply');
  assert.equal(samplerCommands([empty, empty, ['SLI', 5]]).sli, 5, 'a single lane is unchanged');
});

test('sound offsets: a repeated code is ignored, not added (option A)', () => {
  assert.deepEqual(soundOffsets([['VOL', 10], ['VOL', 10], ['VOL', 10]]), soundOffsets([['VOL', 10], empty, empty]), 'VOL x3 = FX1 VOL only');
  assert.deepEqual(soundOffsets([['FL', -127], ['LPF', 20], empty]), soundOffsets([['FL', -127], empty, empty]), 'old FL counts as LPF, so the FX2 LPF is ignored');
  const mixed = soundOffsets([['PIT', 7], ['LPF', -127], ['PIT', 5]]);
  assert.equal(mixed.semitones, 7, 'PIT in FX1 and FX3: FX1');
  // Step 6b: filter steps are 1/32 octave (20 = one octave), so -7F is just under 4 octaves.
  assert.equal(mixed.lowpassOctaves, -127 / 32, 'a different code in between still applies');
});

test('mod commands: the first lane holding a code wins', () => {
  const commands = modCommands([['EA2', -30], ['LT4', 8], ['EA2', 10]], 0.01);
  assert.deepEqual(commands.map((c) => [c.slot, c.kind, c.amount ?? null]), [[1, 'env', -30], [3, 'lfo', null]]);
});

test('voice FX: the same code in FX1 and FX2 plays FX1 only', () => {
  const a = toVoiceFxCommand('ECH', 4);
  const b = toVoiceFxCommand('ECH', 9);
  assert.equal(firstLaneOnly(a, b), undefined, 'duplicate dropped');
  const other = toVoiceFxCommand('BND', 2);
  assert.deepEqual(firstLaneOnly(a, other), other, 'a different code is kept');
  assert.deepEqual(firstLaneOnly(undefined, b), b, 'nothing in FX1: FX2 plays');
  const row = tableRowToModulation({ pitch: null, volume: null, fx: 'ECH', fxValue: 4, fx2: 'ECH', fx2Value: 9 }, 0.1, 0.01);
  assert.equal(row.fx2, undefined, 'table row: FX2 duplicate dropped');
  assert.equal(row.fx?.value, 4, 'table row: FX1 kept');
});
