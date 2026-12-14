// Stage 5 T5 (2026-12-11): deterministic sidechain, bus 1 (MPC AIR Pumper-style controls).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { build } from 'esbuild';
import { inlineProjectModules } from './helpers/inlineProjectModules.mjs';

globalThis.window ??= {};
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const bundle = await build({
  stdin: {
    contents: ["export { audioEngine } from './src/audio/audioEngine.ts';", "export * from './src/fx/sidechain.ts';"].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node',
});
const sc = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const { audioEngine } = sc;

const settings = (changes = {}) => ({ ...sc.freshSidechain(), ...changes });

test('timing follows tempo; depth scales with velocity; shape bends the release', () => {
  const tick = sc.sidechainTickSeconds(120);
  assert.equal(tick, 0.125 / 6, '6 M8 ticks per 16th step at 120 BPM (Stage 6 step 3a; was 8)');
  const timing = sc.sidechainTiming(settings({ attack: 255, hold: 6, release: 12, offset: -2 }), 120);
  assert.equal(timing.attack, 0.05);
  assert.equal(timing.hold, 0.125, 'HOLD 06 = 1 step');
  assert.equal(timing.release, 0.25, 'RELEASE 0C = 2 steps');
  assert.equal(timing.offset, -2 * tick, 'OFFSET -2 dips two ticks early');
  assert.equal(sc.sidechainAmount(settings({ depth: 255 }), 0.5), 0.5, 'VEL on: half velocity, half depth');
  assert.equal(sc.sidechainAmount(settings({ depth: 255, vel: false }), 0.5), 1, 'VEL off: full depth');
  assert.equal(sc.sidechainShape(0.5, 0x80), 0.5, '80 = straight');
  assert.ok(sc.sidechainShape(0.5, 0) > 0.8, '00 = snappy (most of the way back early)');
  assert.ok(sc.sidechainShape(0.5, 255) < 0.1, 'FF = swell (slow start)');
});

test('one hit: down over ATTACK, held for HOLD, back over RELEASE', () => {
  const timing = { attack: 0.01, hold: 0.1, release: 0.2, offset: 0 };
  const hit = { time: 1, amount: 0.75 };
  assert.equal(sc.duckValueAt(hit, timing, 0x80, 0.9), 1, 'before the hit');
  assert.ok(Math.abs(sc.duckValueAt(hit, timing, 0x80, 1.005) - 0.625) < 1e-9, 'halfway down the attack');
  assert.equal(sc.duckValueAt(hit, timing, 0x80, 1.05), 0.25, 'at the bottom during HOLD');
  assert.ok(Math.abs(sc.duckValueAt(hit, timing, 0x80, 1.21) - 0.625) < 1e-9, 'halfway up a straight release');
  assert.equal(sc.duckValueAt(hit, timing, 0x80, 1.4), 1, 'fully back');
  assert.ok(Math.abs(sc.duckEnd(hit, timing) - 1.31) < 1e-9);
  const curve = sc.fillReleaseCurve(new Float32Array(5), 0.25, 0x80);
  assert.deepEqual([...curve], [0.25, 0.4375, 0.625, 0.8125, 1]);
});

test('source and targets: pad or track; the source track is never ducked', () => {
  const padMode = settings({ sourceKind: 'pad', sourcePad: 'A1', targets: [true, true, false, false, false, false, false, false] });
  assert.equal(sc.isSidechainSource(padMode, 'A1', 3), true, 'the pad, wherever it plays');
  assert.equal(sc.isSidechainSource(padMode, 'A2', 0), false);
  const trackMode = settings({ sourceKind: 'track', sourceTrack: 0 });
  assert.equal(sc.isSidechainSource(trackMode, 'B7', 0), true, 'any hit on the source track');
  assert.equal(sc.isSidechainTarget(padMode, 1, 0), true);
  assert.equal(sc.isSidechainTarget(padMode, 0, 0), false, 'the source track is never a target');
  assert.equal(sc.isSidechainTarget(padMode, 2, 0), false, 'not toggled');
  assert.equal(sc.isSidechainTarget(settings({ targets: padMode.targets }), 1, 0), false, 'OFF ducks nothing');
});

function recordingParam() {
  const calls = [];
  const param = {
    value: 1, calls,
    cancelAndHoldAtTime: (t) => calls.push(['hold', t]),
    setValueAtTime: (v, t) => calls.push(['set', v, t]),
    linearRampToValueAtTime: (v, t) => calls.push(['ramp', v, t]),
    setValueCurveAtTime: (curve, t, d) => calls.push(['curve', curve[0], curve[curve.length - 1], t, d]),
  };
  return param;
}
const fakeVoice = (padId, trackIndex, startTime) => ({
  padId, trackIndex, startTime, generationId: 1, slot: { generationId: 1, duckGain: { gain: recordingParam() } },
});

test('the engine dips target voices at the hit, starts late notes ducked, and skips the source track', () => {
  const saved = { ctx: audioEngine.ctx, voices: audioEngine.activeVoices };
  try {
    audioEngine.ctx = { currentTime: 0 };
    const bass = fakeVoice('A5', 1, 0);
    const hat = fakeVoice('A3', 0, 0);
    audioEngine.activeVoices = new Map([['bass', bass], ['hat', hat]]);
    audioEngine.setSidechain(settings({
      sourceKind: 'pad', sourcePad: 'A1', depth: 255, attack: 0, hold: 8, release: 8, shape: 0x80, offset: 0, vel: true,
      targets: [true, true, false, false, false, false, false, false],
    }), 120);
    const kick = fakeVoice('A1', 0, 1);
    audioEngine.activeVoices.set('kick', kick);
    audioEngine.sidechainOnTrigger('kick', kick, 0.8);
    const calls = bass.slot.duckGain.gain.calls;
    assert.deepEqual(calls[0], ['hold', 1], 'the bass dips exactly at the kick');
    assert.ok(Math.abs(calls[1][1] - 0.2) < 1e-6 && calls[1][0] === 'ramp', 'down to 1 - depth x velocity (0.2)');
    assert.equal(calls.at(-1)[0], 'curve', 'released along the SHAPE curve');
    assert.equal(hat.slot.duckGain.gain.calls.length, 0, 'T1 is the source track: never ducked');
    assert.equal(kick.slot.duckGain.gain.calls.length, 0, 'the kick never ducks itself');

    // A target note starting during the hold starts ducked.
    const chord = fakeVoice('A7', 1, 1.05);
    audioEngine.activeVoices.set('chord', chord);
    audioEngine.sidechainOnTrigger('chord', chord, 1);
    const chordCalls = chord.slot.duckGain.gain.calls;
    assert.ok(chordCalls.some(([kind, value]) => kind === 'set' && Math.abs(value - 0.2) < 1e-6), 'starts at the ducked level');
    assert.ok(chordCalls.some(([kind, value]) => kind === 'ramp' && value === 1), 'then comes back up');

    audioEngine.setSidechain(settings(), 120);
    const late = fakeVoice('A5', 1, 2);
    audioEngine.sidechainOnTrigger('late', late, 1);
    assert.equal(late.slot.duckGain.gain.calls.length, 0, 'source OFF: nothing ducks');
  } finally {
    audioEngine.ctx = saved.ctx;
    audioEngine.activeVoices = saved.voices;
    audioEngine.setSidechain(settings(), 120);
  }
});

test('projects: sidechain loads off by default, clamps, and edits skip undo', async () => {
  const saved = new Map();
  globalThis.window = {};
  globalThis.localStorage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
  const source = inlineProjectModules(ts.transpileModule(
    await readFile(new URL('../src/project/projectController.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
  ).outputText);
  const { projectController } = await import(`data:text/javascript;base64,${Buffer.from(`${source}\n// t5`).toString('base64')}`);
  assert.equal(projectController.getSidechain().sourceKind, 'off', 'new projects: off');
  const legacy = structuredClone(projectController.getState());
  delete legacy.settings.sidechain;
  projectController.importProjectJson(legacy);
  assert.deepEqual(projectController.getSidechain(), sc.freshSidechain(), 'old projects: defaults, nothing ducks');
  const odd = structuredClone(projectController.getState());
  odd.settings.sidechain = { ...sc.freshSidechain(), depth: 999, offset: -20, release: 0, sourcePad: 'Z9' };
  projectController.importProjectJson(odd);
  const fixed = projectController.getSidechain();
  assert.deepEqual([fixed.depth, fixed.offset, fixed.release, fixed.sourcePad], [255, -6, 1, 'A1'], 'clamped (OFFSET reaches one step either way: 6 M8 ticks)');
  const broken = structuredClone(projectController.getState());
  broken.settings.sidechain = { sourceKind: 'pad' };
  projectController.importProjectJson(broken);
  assert.equal(projectController.getSidechain().sourceKind, 'off', 'malformed: defaults, project still loads');
  projectController.setSidechain({ sourceKind: 'track', sourceTrack: 0, targets: [false, true, true, false, false, false, false, false], depth: 0xC0 });
  assert.equal(JSON.parse(saved.get('SP_M8X_PROJECT_STATE_V1')).settings.sidechain.depth, 0xC0, 'saved with the project');
  assert.throws(() => projectController.setSidechain({ sourceKind: 'loud' }));
  projectController.undo();
  assert.equal(projectController.getSidechain().depth, 0xC0, 'not undone, like other sound settings');
});
