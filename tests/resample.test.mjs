// Stage 6 step 10 RESAMPLE (owner 2026-12-07 / 2026-12-20): where SAVE puts a capture, and which
// tracks a source captures under the live mutes / solos.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({
  stdin: {
    contents: [
      "export * from './src/sampler/resampleTargets.ts';",
      "export { emptyPerformanceMutes, withTrack, withPad } from './src/audio/performanceMutes.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
});
const m = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const pads = (filled) => (id) => ({ sampleKey: filled[id] ? `k-${id}` : null, name: filled[id] ?? '' });

test('SAVE TO: selected pad, next free pad A1-D16, a bank\'s first free pad; full banks have none', () => {
  const filled = { A6: 'CLAP' };
  for (let n = 1; n <= 16; n++) filled[`A${n}`] ??= `A${n}`;
  filled.B1 = 'DUB'; filled.B2 = 'SPRING'; filled.B3 = 'MELODICA';
  const get = pads(filled);
  assert.equal(m.resolveTarget({ kind: 'selected' }, 'A6', get), 'A6');
  assert.equal(m.replacedName('A6', get), 'CLAP', 'the selected pad warns REPLACES CLAP');
  assert.equal(m.resolveTarget({ kind: 'free' }, 'A6', get), 'B4', 'next free pad skips full bank A');
  assert.equal(m.resolveTarget({ kind: 'bank', bank: 'A' }, 'A6', get), null, 'bank A is full');
  assert.equal(m.resolveTarget({ kind: 'bank', bank: 'C' }, 'A6', get), 'C1');
  assert.equal(m.replacedName('B4', get), null, 'an empty pad replaces nothing');
  assert.equal(m.resolveTarget({ kind: 'selected' }, 'Z9', () => undefined), null);
});

test('SOURCE: MST takes every heard track, bus A T1-T4, bus B T5-T8; track mutes and solos leave tracks out', () => {
  let mutes = m.emptyPerformanceMutes();
  assert.deepEqual(m.tracksInCapture('MST', mutes), [true, true, true, true, true, true, true, true]);
  assert.deepEqual(m.tracksInCapture('A', mutes), [true, true, true, true, false, false, false, false]);
  assert.deepEqual(m.tracksInCapture('B', mutes), [false, false, false, false, true, true, true, true]);
  mutes = m.withTrack(mutes, 'mute', 2, true);
  assert.deepEqual(m.tracksInCapture('A', mutes), [true, true, false, true, false, false, false, false], 'muted hats (T3) are left out');
  mutes = m.withTrack(m.emptyPerformanceMutes(), 'solo', 1, true);
  assert.deepEqual(m.tracksInCapture('MST', mutes), [false, true, false, false, false, false, false, false], 'solo the kick (T2): only T2');
  mutes = m.withPad(m.emptyPerformanceMutes(), 'mute', 'B6', true);
  assert.deepEqual(m.tracksInCapture('A', mutes).slice(0, 4), [true, true, true, true], 'a pad mute silences that pad, not its whole track');
});

test('SEND SLICES TO BANK carries on into the next banks past 16 slices, up to 64 pads, counting empty pads only', () => {
  const filled = { C1: 'TAKE', D3: 'RIM' };
  const get = (id) => ({ sampleKey: filled[id] ? 'k' : null, name: filled[id] ?? '' });
  assert.deepEqual(m.sliceBanks('C', 16), ['C']);
  assert.deepEqual(m.sliceBanks('C', 32), ['C', 'D', 'A', 'B'], 'C then D, wrapping to A and B');
  assert.equal(m.emptyPadsFor(get, 'C', 16, 'C1'), 15, 'bank C less the SAVE TO pad');
  assert.equal(m.emptyPadsFor(get, 'C', 32, 'C1'), 15 + 15 + 32, 'C, D (D3 taken), A, B');
});
