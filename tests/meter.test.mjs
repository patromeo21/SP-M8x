// METER (owner 2026-12-27): odd bars at their true length, their click, and phrases taking over on the bar line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const saved = new Map();
let interval;
globalThis.window = { setInterval(callback) { interval = callback; return 1; }, clearInterval() { interval = undefined; }, addEventListener() {}, removeEventListener() {} };
globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' };
globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k) };
const bundle = await build({
  stdin: {
    contents: [
      "export { trackerBridge } from './src/tracker/trackerBridge.ts';",
      "export { audioEngine } from './src/audio/audioEngine.ts';",
      "export { projectController as pc } from './src/project/projectController.ts';",
      "export { TrackerEngine } from './src/tracker/trackerEngine.ts';",
      "export { barSteps, barsFrom, beatAt, closingBar, evenCuts, layGroove, METER_SIGS, oddBars, phraseBeats, phrasePages } from './src/tracker/meter.ts';",
      "export { euclidPlan } from './src/tracker/euclidPattern.ts';",
      "export { bounceFrameCount } from './src/sampler/bounceAudio.ts';",
      "export { feelOffset, SWINGS, POCKET_GUARD } from './src/tracker/pocket.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
});
const { trackerBridge, audioEngine, pc, TrackerEngine, feelOffset, SWINGS, POCKET_GUARD, barSteps, barsFrom, beatAt, closingBar, evenCuts, layGroove, METER_SIGS, oddBars, phraseBeats, phrasePages, euclidPlan, bounceFrameCount } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const context = { currentTime: 10, state: 'running', sampleRate: 48000 };
let hits = [];
let clicks = [];
let voices = 0;
Object.assign(audioEngine, {
  initialize: async () => context, getContext: () => context, stopAllVoices() {}, 
  scheduleMetronomeClick(time, volume, downbeat) { clicks.push({ time, downbeat, volume }); },
  cancelMetronomeClicks(from = 0) { clicks = clicks.filter(({ time }) => time <= context.currentTime || time < from); },
  getPadBuffer: () => ({ length: 48000, sampleRate: 48000, duration: 1 }), hasVoice: () => true,
  // A planned hit taken back before it sounds was never heard.
  stopVoice(id) { hits = hits.filter((hit) => hit.id !== id || hit.time <= context.currentTime); }, killVoiceAt() {}, releaseVoiceAt() {},
  stopVoiceAt() {}, changeVoiceAt() {}, releaseTrackGatedVoicesAt() {},
  triggerPad(pad, options) { const id = `v${++voices}`; hits.push({ id, pad, time: options.scheduledTime }); return id; },
});
trackerBridge.setPadSettingsProvider(() => ({}));
const BPM = 90;
const START = 10.08;

const STEP = 60 / BPM / 4;

/** Phrase `index` with these bars; T1 (A1) and T2 (B1) hit on `on(step)`. */
const phrase = (index, bars, on = () => true) => {
  while (pc.getState().tracker.patterns.length <= index) pc.createPattern();
  pc.setActivePattern(0);
  pc.setPatternLength(index, 64);
  for (let track = 0; track < 8; track++) for (let step = 0; step < 64; step++) {
    const plays = track < 2 && on(step);
    pc.updateStep(index, step, { note: plays ? 'C-4' : '---', instrumentId: plays ? track * 16 + index : null, velocity: 100, fx: '', fxValue: 0, subTickOffset: 0 }, track);
  }
  for (let track = 0; track < 2; track++) { pc.setTrackPocket(index, track, null); pc.setTrackLoop(index, track, null); }
  pc.setPatternMeter(index, bars.map((sig) => (typeof sig === 'string' ? { sig } : sig)));
};
async function play(seconds, { at = [], click = false, bpm = BPM } = {}) {
  hits = [];
  clicks = [];
  context.currentTime = 10;
  const engine = new TrackerEngine(bpm);
  if (click) engine.setMetronome(true);
  await engine.start(bpm);
  const wait = [...at];
  for (let elapsed = 0.025; elapsed <= seconds; elapsed += 0.025) {
    while (wait.length && wait[0][0] <= elapsed) { const [when, run] = wait.shift(); context.currentTime = 10 + when; run(engine); }
    context.currentTime = 10 + elapsed;
    interval?.();
  }
  engine.stop();
  return (pad) => hits.filter((hit) => hit.pad === pad).map((hit) => +((hit.time - START) / STEP).toFixed(4));
}

test('a phrase loops on its true length in every meter, all tracks together', async () => {
  for (const sig of METER_SIGS) {
    const steps = barSteps(sig);
    phrase(0, [sig], (step) => step === 0);
    const of = await play((steps * 3 + 2) * STEP);
    const wanted = [0, steps, steps * 2, steps * 3];
    assert.deepEqual(of('A1').slice(0, 4), wanted, sig);
    assert.deepEqual(of('B1').slice(0, 4), wanted, sig);
  }
});

test('a LOOP of 14 against 4/4 meets the bar again after seven bars, without drift', async () => {
  phrase(0, ['4/4'], (step) => step === 0);
  pc.setTrackLoop(0, 1, 14);
  const of = await play(114 * STEP);
  assert.deepEqual(of('A1').slice(0, 8), [0, 16, 32, 48, 64, 80, 96, 112]);
  assert.deepEqual(of('B1').slice(0, 9), [0, 14, 28, 42, 56, 70, 84, 98, 112]);
});

test('SWING on 8ths starts again on every odd bar, so both rounds of a 7/8 feel the same', async () => {
  phrase(0, ['7/8'], (step) => step % 2 === 0);
  pc.setTrackPocket(0, 1, { swing: 62, eighths: true, lean: 6 });
  const late = (await play(30 * STEP))('B1').slice(0, 14).map((at, hit) => +(at - hit * 2).toFixed(3));
  assert.deepEqual(late.slice(7), late.slice(0, 7));
  assert.equal(late[0], 0.125);
});

test('the click follows the bars and the chosen count', async () => {
  phrase(0, ['7/8', { sig: '5/8', count: 1 }]);
  await play(23 * STEP, { click: true });
  const heard = clicks.filter(({ time }) => time < START + 24 * STEP - 0.01).map(({ time, downbeat }) => [Math.round((time - START) / STEP), downbeat]);
  assert.deepEqual(heard, [[0, true], [4, false], [8, false], [14, true], [18, false]]);
});

test('a phrase queued just before the bar plays its first hits with its own POCKET', async () => {
  phrase(0, ['4/4']);
  phrase(1, ['4/4']);
  pc.setTrackPocket(0, 0, { push: -15 }); // The engine plans further ahead for early hits.
  pc.setTrackPocket(1, 1, { lean: 13, push: 15 });
  for (const before of [0.4, 0.22, 0.2, 0.19]) {
    const bar = 0.08 + 16 * STEP;
    const of = await play(bar + 1, { at: [[bar - before, (engine) => engine.queuePattern(1)]] });
    assert.equal(of('B2')[0], +(16 + 28 / 48).toFixed(4), `${before * 1000} ms before`);
  }
});

test('planning again for a queued phrase never plans a click twice', async () => {
  // On a hard swung groove a press during a short step plans less far ahead than the tick before it did.
  phrase(0, ['7/8', '7/4', '9/8']);
  phrase(1, ['4/4']);
  pc.setGrooveRows(1, [9, 3]);
  pc.setPhraseGroove(0, 1);
  pc.setTrackPocket(0, 1, { swing: 54, lean: 10, push: -15 });
  for (let when = 1.2; when < 1.8; when += 0.01) {
    await play(2.4, { bpm: 200, click: true, at: [[when, (engine) => engine.queuePattern(1)]] });
    const times = clicks.map(({ time }) => time.toFixed(5));
    assert.equal(new Set(times).size, times.length, `queued after ${when.toFixed(2)} s`);
  }
  pc.setPhraseGroove(0, null);
});

test('no SWING, LEAN and PUSH together put a step past the next one, in any meter', () => {
  for (const rows of [[6, 6], [7, 5], [8, 4], [10, 2]]) for (const sig of METER_SIGS) {
    const meter = [{ sig }];
    const metered = { length: barSteps(sig), meter };
    const [bars, laid] = [oddBars(metered), layGroove(rows, metered)];
    for (const swing of [undefined, ...SWINGS]) for (const eighths of [false, true]) for (const lean of [0, 8, 15]) for (const push of [-15, 0, 15]) {
      let grid = 0;
      let before = -Infinity;
      for (let step = 0; step <= laid.length; step++) {
        const at = grid + feelOffset({ swing, eighths, lean, push }, step % laid.length, laid, 1, step % laid.length, bars);
        assert.ok(at - before >= POCKET_GUARD, JSON.stringify({ rows, sig, swing, eighths, lean, push, step }));
        before = at;
        grid += laid[step % laid.length] * 8;
      }
    }
  }
});

test('every count of every meter fills its bar', () => {
  for (const sig of METER_SIGS) for (const count of [0, 1, 2]) {
    const { starts, beats } = phraseBeats({ length: barSteps(sig), meter: [{ sig, count }] });
    assert.deepEqual([starts, beats.length, beats[0]], [[0], barSteps(sig), 'bar'], sig);
  }
});

const metered = (...sigs) => { const meter = sigs.map((sig) => ({ sig })); return { meter, length: meter.reduce((sum, { sig }) => sum + barSteps(sig), 0) }; };

test('AUTO adds the bar that lands with 4/4, and only when one meter is that long', () => {
  const auto = (...sigs) => { const found = closingBar(metered(...sigs).meter); return found && [found.sig, found.lands]; };
  assert.deepEqual([auto('7/8'), auto('5/8'), auto('3/4'), auto('9/8'), auto('5/4'), auto('11/8'), auto('12/8'), auto('7/4')],
    [['9/8', 32], ['11/8', 32], ['5/4', 32], ['7/8', 32], ['3/4', 32], ['5/8', 32], ['12/8', 48], ['5/4', 48]]);
  assert.equal(auto('4/4'), null);
  assert.equal(auto('7/8', '9/8'), null);
  assert.equal(auto('5/4', '5/4', '5/4'), null, '60 steps: no meter is 4 long');
});

test('pages, beats and EUCLID end where an odd phrase ends', () => {
  assert.deepEqual([10, 14, 16, 18, 42, 64].map(phrasePages), [1, 1, 1, 2, 3, 4]);
  const plan = (page, length) => { const { start, hits } = euclidPlan('page', 4, 1, 0, page, length); return [start, hits.length]; };
  assert.deepEqual([plan(0, 10), plan(1, 18), plan(2, 42), plan(1, 32), plan(3, 18)], [[0, 10], [16, 2], [32, 10], [16, 16], [16, 2]]);
  assert.equal(euclidPlan('phrase', 4, 1, 0, 0, 14).hits.length, 14);
  const bars = oddBars(metered('7/8', '5/8'));
  assert.deepEqual([0, 5, 9, 13, 15, 21].map((step) => Object.values(beatAt(bars, step))), [[0, 4], [4, 8], [8, 14], [8, 14], [14, 20], [20, 24]]);
  assert.deepEqual(beatAt(undefined, 6), { start: 4, end: 8 });
});

test('RESAMPLE records whole bars of the phrase, and cuts only where the cuts land', () => {
  assert.equal(bounceFrameCount(48000, 90, 2), bounceFrameCount(48000, 90, 2, 32));
  assert.equal(bounceFrameCount(48000, 90, 1, 14), 48000 * 14 * 60 / 90 / 4);
  const { steps, bars, beats } = barsFrom(phraseBeats(metered('7/8', '9/8')), 14, 3);
  assert.deepEqual([steps, bars, beats], [50, [0, 18, 32], [0, 6, 12, 18, 22, 26, 32, 38, 44]]);
  assert.deepEqual([evenCuts(bars, steps), evenCuts(beats, steps), evenCuts([0, 4, 8, 12], 16), evenCuts([0, 6], 12)], [0, 0, 4, 2]);
});

test('RESAMPLE knows which phrase plays its bars when one is queued', async () => {
  phrase(0, ['7/8']);
  phrase(1, ['5/8']);
  const ask = async (queueAt, askAt) => {
    let got = null;
    await play(4, { at: [[queueAt, (engine) => engine.queuePattern(1)], [askAt, (engine) => { got = engine.barsAhead(context.currentTime + 0.1, 2); }]] });
    return got;
  };
  const early = await ask(1, 1.5);
  assert.deepEqual([Math.round((early.time - START) / STEP), early.steps], [14, 20], 'the new phrase comes in on the line');
  const late = await ask(0.08 + 13.2 * STEP, 0.08 + 13.3 * STEP);
  assert.deepEqual([Math.round((late.time - START) / STEP), late.steps], [14, 24], 'too late for that line: one more bar of the old one');
});
