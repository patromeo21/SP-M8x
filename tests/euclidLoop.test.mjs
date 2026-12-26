// EUCLID's PAGE / PHRASE / LOOP, clean hits and a track's own length (owner 2026-12-26).
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const saved = new Map();
let interval;
globalThis.window ??= {};
Object.assign(globalThis.window, { setInterval(callback) { interval = callback; return 1; }, clearInterval() { interval = undefined; }, addEventListener() {}, removeEventListener() {} });
globalThis.document ??= { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' };
globalThis.localStorage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: (key) => saved.delete(key) };

const bundle = await build({
  stdin: {
    contents: [
      "export { euclidPlan } from './src/tracker/euclidPattern.ts';",
      "export { REC_QUANT_OPTIONS, quantizeLoopPosition, quantizeRecordPosition } from './src/tracker/recordQuantize.ts';",
      "export { trackerBridge } from './src/tracker/trackerBridge.ts';",
      "export { TrackerEngine } from './src/tracker/trackerEngine.ts';",
      "export { audioEngine } from './src/audio/audioEngine.ts';",
      "export { projectController } from './src/project/projectController.ts';",
    ].join('\n'),
    resolveDir: process.cwd(), loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic', logLevel: 'error',
});
const m = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const { projectController: pc, audioEngine, trackerBridge, TrackerEngine, euclidPlan } = m;
const HAT = 21;
const KICK = 20;
const event = (padId, extra = {}) => ({
  id: `e${padId}`, note: 'C-4', instrumentId: padId, padId, velocity: 90, subTickOffset: 0,
  playMode: 'one-shot', sliceStartFrame: 0, sliceEndFrame: 100, isReversed: false, ...extra,
});
const stacker = (_index, step) => ({ added: event(HAT, { velocity: 127 }), ...(step.events ? {} : { seed: event(step.instrumentId, { velocity: step.velocity }) }) });
const track = (index = 0) => pc.getState().tracker.patterns[0].tracks[index];
const cells = (step) => Object.fromEntries(Object.entries(step).filter(([, value]) => value !== undefined));
const EMPTY = { note: '---', instrumentId: null };

function blank(length = 32) {
  pc.setPatternLength(0, length);
  for (let index = 0; index < 8; index++) pc.clearTrackSteps(0, index);
}

test('PAGE fills the 16 steps in view, PHRASE repeats to the end, LOOP writes the pattern once', () => {
  const row = (plan) => `${plan.start}:${plan.hits.map((hit) => (hit ? 'x' : '.')).join('')}`;
  assert.equal(row(euclidPlan('page', 16, 4, 0, 1, 32)), '16:x...x...x...x...');
  assert.equal(row(euclidPlan('page', 6, 1, 0, 0, 32)), '0:x.....x.....x...', 'a short one repeats, and the page cuts it');
  assert.equal(row(euclidPlan('phrase', 20, 4, 0, 1, 32)), `0:${'x....x....x....x....'}${'x....x....x.'}`);
  assert.equal(row(euclidPlan('loop', 12, 5, 0, 1, 32)), '0:x..x.x..x.x.');
});

test('APPLY on a page leaves the other page alone; the whole APPLY is one UNDO, loop included', () => {
  blank();
  pc.updateStep(0, 3, { note: 'C-4', instrumentId: HAT, velocity: 60 }, 0);
  const page = euclidPlan('page', 16, 4, 0, 1, 32);
  assert.deepEqual(pc.applyEuclideanPattern(0, 0, page.hits, HAT, stacker, { start: page.start }), { placed: 4, full: 0 });
  assert.deepEqual(track().steps.flatMap((step, at) => (step.instrumentId === HAT ? [at] : [])), [3, 16, 20, 24, 28]);
  const before = structuredClone(track());
  const loop = euclidPlan('loop', 12, 5, 0, 0, 32);
  pc.applyEuclideanPattern(0, 0, loop.hits, HAT, stacker, { start: loop.start, loop: 12 });
  assert.equal(track().loop, 12);
  pc.undo();
  assert.deepEqual(track(), before);
});

test('a loop as long as the phrase is no loop; END, CLR and a shorter LEN free the track', () => {
  blank();
  pc.setTrackLoop(0, 0, 32);
  assert.equal('loop' in track(), false);
  pc.setTrackLoop(0, 0, 12);
  assert.equal(track().loop, 12);
  pc.setTrackLoop(0, 0, null);
  assert.equal('loop' in track(), false);
  pc.setTrackLoop(0, 0, 12);
  pc.clearTrackSteps(0, 0);
  assert.equal('loop' in track(), false);
  assert.throws(() => pc.setTrackLoop(0, 0, 0));
  assert.throws(() => pc.setTrackLoop(0, 0, 2.5));
});

test('clean hits: a new hit takes nothing over from its row, a removed one leaves nothing behind', () => {
  blank(16);
  const left = { velocity: 40, subTickOffset: 9, fx: 'BND', fxValue: 5, tableRef: { mode: 'free', table: 3 }, trig: { cycleCondition: '1:2' } };
  pc.updateStep(0, 0, { note: '---', instrumentId: null, ...left }, 0);
  pc.updateStep(0, 1, { note: 'D-4', instrumentId: HAT, ...left }, 0);
  pc.applyEuclideanPattern(0, 0, [true, false], HAT, stacker);
  assert.deepEqual(cells(track().steps[0]), { note: 'C-4', instrumentId: HAT, velocity: 127 });
  assert.deepEqual(cells(track().steps[1]), EMPTY);
});

test('commands that steer the track stay, and COND with them while the row still does something', () => {
  blank(16);
  pc.updateStep(0, 0, { note: 'C-4', instrumentId: HAT, velocity: 90, fx: 'HOP', fxValue: 4, fx2: 'RET', fx2Value: 3, fx3: 'CHA', fx3Value: 8, trig: { cycleCondition: '1:2' } }, 0);
  pc.applyEuclideanPattern(0, 0, [false], HAT, stacker);
  assert.deepEqual(cells(track().steps[0]), { ...EMPTY, trig: { cycleCondition: '1:2' }, fx: 'HOP', fxValue: 4, fx3: 'CHA', fx3Value: 8 });
});

test('a hit already there keeps its VOL, MTT and FX; another pad gets a stack, a full step is left', () => {
  blank(16);
  pc.updateStep(0, 0, { note: 'C-4', instrumentId: HAT, velocity: 55, subTickOffset: -7, fx: 'RET', fxValue: 3 }, 0);
  pc.updateStep(0, 1, { note: 'C-4', instrumentId: KICK, velocity: 100 }, 0);
  pc.updateStep(0, 2, { note: 'C-4', instrumentId: KICK, velocity: 100, events: [event(KICK), event(17)] }, 0);
  const own = structuredClone(track().steps[0]);
  const full = structuredClone(track().steps[2]);
  assert.deepEqual(pc.applyEuclideanPattern(0, 0, [true, true, true], HAT, stacker), { placed: 1, full: 1 });
  assert.deepEqual(track().steps[0], own);
  assert.deepEqual(track().steps[1].events.map((item) => item.padId), [KICK, HAT]);
  assert.deepEqual(track().steps[2], full);
});

test('when the first pad of a stack goes, the next one names the row; old saves with the wrong name are put right', () => {
  blank(16);
  const stack = { note: 'C-4', instrumentId: HAT, velocity: 60, subTickOffset: 4, fx: 'BND', fxValue: 5, events: [event(HAT, { velocity: 60, subTickOffset: 4, fx: 'BND', fxValue: 5 }), event(KICK, { velocity: 101, subTickOffset: -3 })] };
  pc.updateStep(0, 0, structuredClone(stack), 0);
  pc.updateStep(0, 1, structuredClone(stack), 0);
  pc.applyEuclideanPattern(0, 0, [false], HAT, stacker);
  const named = (step) => [step.instrumentId, step.velocity, step.subTickOffset, step.events.length];
  assert.deepEqual(named(track().steps[0]), [KICK, 101, -3, 1]);
  assert.equal(track().steps[0].fx || undefined, undefined, 'the hat takes its BND along');
  // CLR ONLY had the same fault.
  pc.removePadSteps(0, 'B6', 0);
  assert.deepEqual(named(track().steps[1]), [KICK, 101, -3, 1]);
  const old = structuredClone(pc.getState());
  Object.assign(old.tracker.patterns[0].tracks[0].steps[0], { instrumentId: HAT, velocity: 60 });
  old.tracker.patterns[0].tracks[1].loop = 'x';
  pc.importProjectJson(old);
  assert.deepEqual(named(track().steps[0]), [KICK, 101, -3, 1]);
  assert.equal('loop' in track(1), false);
});

test('a drag in the nudge lane moves the hits it holds, in one UNDO', () => {
  blank(16);
  pc.updateStep(0, 4, { note: 'C-4', instrumentId: HAT, velocity: 90, events: [event(HAT), event(KICK)] }, 0);
  pc.setHitMtt(0, 4, 0, [1], 12);
  assert.deepEqual([track().steps[4].subTickOffset ?? 0, ...track().steps[4].events.map((item) => item.subTickOffset)], [0, 0, 12]);
  pc.undo();
  pc.setHitMtt(0, 4, 0, [0, 1], -200);
  assert.deepEqual([track().steps[4].subTickOffset, ...track().steps[4].events.map((item) => item.subTickOffset)], [-128, -128, -128], 'inside the MTT range');
  pc.undo();
  assert.deepEqual(track().steps[4].events.map((item) => item.subTickOffset), [0, 0]);
  pc.updateStep(0, 5, { note: 'C-4', instrumentId: HAT, velocity: 90 }, 0);
  pc.setHitMtt(0, 5, 0, [0], -9);
  assert.equal(track().steps[5].subTickOffset, -9);
});

// ---- The sequencer.
const context = { currentTime: 10, state: 'running', sampleRate: 48000 };
let hits = [];
Object.assign(audioEngine, {
  initialize: async () => context, getContext: () => context,
  getPadBuffer: () => ({ length: 48000, sampleRate: 48000, duration: 1 }),
  triggerPad(pad, { scheduledTime }) { hits.push({ id: `v${hits.length}`, pad, time: scheduledTime, live: true }); return hits.at(-1).id; },
  stopVoice(id) { const hit = hits.find((item) => item.id === id); if (hit && hit.time > context.currentTime) hit.live = false; },
  stopAllVoices() { hits.forEach((hit) => { if (hit.time > context.currentTime) hit.live = false; }); },
  scheduleMetronomeClick() {}, cancelMetronomeClicks() {}, hasVoice: () => true, killVoiceAt() {}, releaseVoiceAt() {}, changeVoiceAt() {}, releaseTrackGatedVoicesAt() {},
});
trackerBridge.setPadSettingsProvider(() => ({}));

/** Plays for `steps` straight 16ths at 120 (0.125 s each) with `events` [step, do] on the way; returns the steps heard. */
async function heard(steps, events = []) {
  hits = [];
  context.currentTime = 10;
  const engine = new TrackerEngine(120);
  await engine.start(120);
  const waiting = [...events];
  for (let k = 1; k * 0.025 <= steps * 0.125; k++) {
    context.currentTime = 10 + k * 0.025;
    while (waiting.length && 10.08 + waiting[0][0] * 0.125 <= context.currentTime) await waiting.shift()[1](engine);
    interval?.();
  }
  engine.stop();
  return hits.filter((hit) => hit.live && hit.time < 10 + steps * 0.125 - 0.2).map((hit) => Math.round(((hit.time - 10.08) / 0.125) * 100) / 100);
}
const every = (count, until) => Array.from({ length: until }, (_, at) => at).filter((at) => at % count === 0);
const put = (at) => pc.updateStep(0, at, { note: 'C-4', instrumentId: HAT, velocity: 100 }, 0);

test('LOOP: the track repeats at its own length against the phrase; hits past it are silent', async () => {
  blank();
  put(0);
  put(20);
  pc.setTrackLoop(0, 0, 12);
  assert.deepEqual(await heard(50), every(12, 48));
  pc.setTrackLoop(0, 0, null);
  assert.deepEqual(await heard(50), [0, 20, 32]);
});

test('END while it plays puts the track back in line with the phrase, and UNDO brings the loop back', async () => {
  blank();
  put(0);
  put(30);
  pc.setTrackLoop(0, 0, 12);
  assert.deepEqual(await heard(50, [[20.4, () => pc.setTrackLoop(0, 0, null)]]), [0, 12, 30, 32]);
  assert.deepEqual(await heard(50, [[13.4, () => pc.undo()]]), [0, 24, 36], 'from there on as if it had always looped');
});

test('pause and resume keep the loop where it was', async () => {
  blank();
  put(0);
  pc.setTrackLoop(0, 0, 12);
  assert.deepEqual(await heard(50, [[15.5, (engine) => engine.pause()], [19.5, (engine) => engine.resume()]]), [0, 12, 28, 40]);
});

test('DJFX LOOPER repeats what a looping track was playing', async () => {
  blank();
  put(0);
  pc.setTrackLoop(0, 0, 5);
  // Grabbed on steps 20-21 (rows 0 and 1 of the loop), let go at 27.
  const during = await heard(34, [[20.2, (engine) => engine.startRmx('A', 2)], [27.2, (engine) => engine.stopRmx()]]);
  assert.deepEqual(during.filter((at) => at < 20), [0, 5, 10, 15]);
  assert.ok([22, 24, 26].every((at) => during.includes(at)), `${during}`);
});

test('a hit recorded on a looping track lands on the row that was playing, on the grid of the phrase', async () => {
  blank();
  pc.setTrackLoop(0, 0, 7);
  const taps = [];
  await heard(40, [3.1, 9.4, 17.8, 25.3].map((at) => [at + 0.3, (engine) => taps.push([at, engine.recordPosition(10.08 + at * 0.125, 0), engine.recordPosition(10.08 + at * 0.125, 1)])]));
  assert.equal(taps.length, 4);
  for (const [at, looped, plain] of taps) {
    const song = Math.round(at);
    assert.deepEqual([looped.step, looped.loop], [song % 7, { songStep: song, length: 7 }]);
    assert.deepEqual([plain.step, plain.loop], [song % 32, undefined]);
    assert.equal(looped.subTickOffset, plain.subTickOffset);
    for (const grid of m.REC_QUANT_OPTIONS) {
      const onLoop = m.quantizeLoopPosition(looped.step, looped.subTickOffset, looped.loop, grid, looped.rowUnits);
      const onPhrase = m.quantizeRecordPosition(song + 64, plain.subTickOffset, 256, grid, plain.rowUnits);
      assert.deepEqual([onLoop.step, onLoop.subTickOffset], [(onPhrase.step - 64 + 70) % 7, onPhrase.subTickOffset], `${grid} at ${at}`);
    }
  }
});

test('X on a stack and CLR HITS take the removed hit\'s FX along; the hit that stays keeps its own', () => {
  blank(16);
  const both = () => ({ note: 'C-4', instrumentId: HAT, velocity: 60, fx: 'BND', fxValue: 5, events: [event(HAT, { velocity: 60, fx: 'BND', fxValue: 5 }), event(KICK, { velocity: 101, fx: 'RET', fxValue: 3 })] });
  pc.updateStep(0, 0, both(), 0);
  pc.updateStep(0, 1, both(), 0);
  pc.removeStepEvent(0, 0, 0, 0);
  const kick = { note: 'C-4', instrumentId: KICK, velocity: 101, subTickOffset: 0, fx: 'RET', fxValue: 3 };
  assert.deepEqual(cells(track().steps[0]), kick);
  pc.removeStepEvent(0, 1, 0, 1);
  assert.deepEqual([track().steps[1].instrumentId, track().steps[1].fx, track().steps[1].events], [HAT, 'BND', undefined]);
  pc.updateStep(0, 2, { note: 'C-4', instrumentId: HAT, velocity: 60, fx: 'BND', fxValue: 5, fx2: 'HOP', fx2Value: 0 }, 0);
  pc.clearPadSteps(0, 'B6', 0);
  assert.deepEqual(cells(track().steps[1]), EMPTY);
  assert.deepEqual(cells(track().steps[2]), { ...EMPTY, fx2: 'HOP', fx2Value: 0 });
});

test('live ERASE takes the hit\'s own FX along, on a plain step and on a stack', () => {
  blank(16);
  pc.updateStep(0, 0, { note: 'C-4', instrumentId: HAT, velocity: 60, fx: 'BND', fxValue: 5, fx2: 'HOP', fx2Value: 0 }, 0);
  pc.updateStep(0, 1, { note: 'C-4', instrumentId: HAT, velocity: 60, fx: 'BND', fxValue: 5, events: [event(HAT, { fx: 'BND', fxValue: 5 }), event(KICK, { velocity: 101, fx: 'RET', fxValue: 3 })] }, 0);
  pc.updateStep(0, 2, structuredClone(track().steps[1]), 0);
  const hold = (pad) => { pc.setLiveEraseHold(true, pad); pc.setLiveErasePadHold(true, pad); };
  hold('B6');
  for (const step of [0, 1]) assert.equal(pc.erasePadAtStep(0, step, 'B6', undefined, 0), true);
  assert.deepEqual(cells(track().steps[0]), { ...EMPTY, fx2: 'HOP', fx2Value: 0 });
  const next = track().steps[1];
  assert.deepEqual([next.instrumentId, next.velocity, next.fx, next.fxValue, next.events.length], [KICK, 101, 'RET', 3, 1]);
  hold('B5');
  assert.equal(pc.erasePadAtStep(0, 2, 'B5', undefined, 0), true);
  assert.deepEqual([track().steps[2].instrumentId, track().steps[2].fx], [HAT, 'BND']);
  pc.setLiveEraseHold(false);
});
