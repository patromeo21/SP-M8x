import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { readFile } from 'node:fs/promises';

const compile = async (path) => ts.transpileModule(
  await readFile(new URL(path, import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;
const m = await import(`data:text/javascript;base64,${Buffer.from(await compile('../src/audio/performanceMutes.ts')).toString('base64')}`);

test('step 8: mutes and solos decide what is heard (MPC rules)', () => {
  let s = m.emptyPerformanceMutes();
  assert.equal(m.isHeard(s, 0, 'B5'), true, 'nothing set: all heard');
  s = m.withTrack(s, 'mute', 1, true);
  assert.equal(m.isHeard(s, 1, 'B5'), false, 'muted track');
  assert.equal(m.isHeard(s, 2, 'B6'), true, 'other tracks play');
  s = m.withTrack(s, 'solo', 3, true);
  assert.equal(m.isHeard(s, 3, 'B2'), true, 'soloed track plays');
  assert.equal(m.isHeard(s, 2, 'B6'), false, 'a track solo silences the rest');
  assert.equal(m.isTrackSoloedOut(s, 2), true);
  s = m.withTrack(m.withTrack(s, 'solo', 3, false), 'mute', 1, false);
  s = m.withPad(s, 'solo', 'B5', true);
  assert.equal(m.isHeard(s, 1, 'B5'), true, 'soloed pad plays');
  assert.equal(m.isHeard(s, 2, 'B6'), false, 'a pad solo silences other pads');
  assert.equal(m.isPadSoloedOut(s, 'B6'), true);
  s = m.withPad(s, 'mute', 'B5', true);
  assert.equal(m.isHeard(s, 1, 'B5'), false, 'mute still wins on a soloed pad');
  s = m.withPad(m.withPad(s, 'mute', 'B5', false), 'solo', 'B5', false);
  assert.deepEqual(s, m.emptyPerformanceMutes(), 'all cleared');
  assert.equal(m.withPad(m.withPad(s, 'mute', 'A1', true), 'mute', 'A1', true).padMute.length, 1, 'no duplicates');
  assert.equal(m.withTrack(s, 'mute', 9, true), s, 'out-of-range track ignored');
});

test('step 8: tap latches, hold is momentary', () => {
  let on = false;
  let clock = 0;
  const press = () => m.latchOrHold(() => on, (next) => { on = next; }, () => clock);
  let release = press();
  assert.equal(on, true, 'flips at once on press');
  clock += 120;
  release();
  assert.equal(on, true, 'quick tap: stays on (latch)');
  release = press();
  assert.equal(on, false, 'second tap flips off');
  clock += 50;
  release();
  assert.equal(on, false);
  release = press();
  clock += m.HOLD_MOMENTARY_MS;
  release();
  assert.equal(on, false, 'hold: back off on release (momentary)');
  release();
  assert.equal(on, false, 'a second release does nothing');
});

test('pad mode fix: long-press clears every pad mute or every pad solo, tracks untouched', () => {
  let s = m.withTrack(m.withPad(m.withPad(m.withPad(m.emptyPerformanceMutes(), 'mute', 'B5', true), 'mute', 'B6', true), 'solo', 'B2', true), 'mute', 3, true);
  const unmuted = m.clearPads(s, 'mute');
  assert.deepEqual(unmuted.padMute, [], 'all pad mutes gone');
  assert.deepEqual(unmuted.padSolo, ['B2'], 'pad solos kept');
  assert.equal(unmuted.trackMute[3], true, 'track mutes kept');
  assert.deepEqual(m.clearPads(s, 'solo').padSolo, [], 'all pad solos gone');
  assert.deepEqual(m.clearPads(s, 'solo').padMute, ['B5', 'B6'], 'pad mutes kept');
});
