// Pause, resume and tempo changes: steps are scheduled up to a fifth of a second early, so the
// transport goes back to the first step not fully heard. Nothing repeats, goes missing or moves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const saved = new Map();
let interval;
globalThis.window = {
  setInterval(callback) { interval = callback; return 1; },
  clearInterval() { interval = undefined; },
  addEventListener() {}, removeEventListener() {},
};
globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' };
globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k) };

const bundle = await build({
  stdin: {
    contents: [
      "export { trackerBridge } from './src/tracker/trackerBridge.ts';",
      "export { audioEngine } from './src/audio/audioEngine.ts';",
      "export { projectController } from './src/project/projectController.ts';",
      "export { TrackerEngine } from './src/tracker/trackerEngine.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
});
const { trackerBridge, audioEngine, projectController, TrackerEngine } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const context = { currentTime: 10, state: 'running', sampleRate: 48000 };
let hits = [];
let clicks = [];
let nextVoice = 0;
const cancelled = (list) => { for (const item of list) if (item.time > context.currentTime) item.live = false; };
Object.assign(audioEngine, {
  initialize: async () => context,
  getContext: () => context,
  getPadBuffer: () => ({ length: 48000, sampleRate: 48000, duration: 1 }),
  triggerPad(pad, options) {
    const hit = { id: `v${nextVoice++}`, pad, time: options.scheduledTime, live: true };
    hits.push(hit);
    return hit.id;
  },
  stopVoice(id) {
    const hit = hits.find((item) => item.id === id);
    if (hit && hit.time > context.currentTime) hit.live = false;
  },
  stopAllVoices() { cancelled(hits); },
  scheduleMetronomeClick(time) { clicks.push({ time, live: true }); },
  cancelMetronomeClicks() { cancelled(clicks); },
  hasVoice: () => true,
  killVoiceAt() {}, releaseVoiceAt() {}, stopVoiceAt() {}, changeVoiceAt() {}, releaseTrackGatedVoicesAt() {},
});
trackerBridge.setPadSettingsProvider(() => ({}));
const index = projectController.getState().settings.activePatternIndex;
projectController.setPatternLength(index, 16);
projectController.setGrooveRows(1, [8, 4]);

function write(tracks) {
  for (let track = 0; track < 8; track++) {
    for (let step = 0; step < 16; step++) {
      const cell = tracks[track]?.(step);
      projectController.updateStep(index, step, {
        note: '---', instrumentId: null, fx: '', fxValue: 0, fx2: '', fx2Value: 0, subTickOffset: 0,
        ...(cell ? { note: 'C-4', instrumentId: track, ...cell } : {}),
      }, track);
    }
  }
}

/** Plays `seconds` at `bpm`; `events` are [seconds in, action]. Returns the hits and clicks heard. */
async function play(bpm, seconds, events = [], from = 10) {
  hits = [];
  clicks = [];
  context.currentTime = from;
  const engine = new TrackerEngine(bpm);
  engine.setMetronome(true);
  await engine.start(bpm);
  const waiting = [...events];
  for (let tick = 1; tick * 0.025 <= seconds; tick++) {
    const until = from + tick * 0.025;
    while (waiting.length && from + waiting[0][0] <= until) {
      const [at, action] = waiting.shift();
      context.currentTime = from + at;
      await action(engine);
    }
    context.currentTime = until;
    interval?.();
  }
  engine.stop();
  const heard = (list) => list.filter((item) => item.live && item.time < from + seconds - 0.3);
  return { hits: heard(hits).map((hit) => [hit.pad, hit.time]), clicks: heard(clicks).map((click) => ['click', click.time]) };
}

function sameHits(got, want, message) {
  const order = (list) => list.map(([pad, time]) => `${time.toFixed(5)} ${pad}`).sort();
  assert.deepEqual(order(got), order(want), message);
}

const ROWS = {
  0: (step) => ({ subTickOffset: step % 3 === 0 ? -40 : 0 }),
  1: (step) => (step % 2 ? { subTickOffset: 40 } : null),
  2: (step) => (step === 1 ? { fx: 'GRV', fxValue: 1 } : {}),
  3: (step) => (step === 6 ? { fx: 'HOP', fxValue: 3 } : {}),
  4: (step) => ({ fx: 'DEL', fxValue: step % 5 }),
  5: (step) => (step === 9 ? { fx: 'RMX', fxValue: 0x02 } : step === 0 ? { fx2: 'NTH', fx2Value: 0x02 } : null),
};

test('pause and resume: every hit after the pause plays once, exactly as if time had stopped', async () => {
  write(ROWS);
  const whole = await play(140, 8);
  for (let moment = 0; moment < 40; moment++) {
    const at = 1 + moment * 0.0537;
    const gap = 0.6;
    const paused = await play(140, 8 + gap, [[at, (engine) => engine.pause()], [at + gap, (engine) => engine.resume()]]);
    const moved = (list) => list.map(([pad, time]) => [pad, time <= 10 + at ? time : time + gap]).filter(([, time]) => time < 10 + 7.7);
    const early = (list) => list.filter(([, time]) => time < 10 + 7.7);
    sameHits(early(paused.hits), moved(whole.hits), `paused at ${at.toFixed(3)}`);
    sameHits(early(paused.clicks), moved(whole.clicks), `clicks, paused at ${at.toFixed(3)}`);
  }
});

test('a tempo change keeps the place: planned hits move to the new tempo and none play twice', async () => {
  write(ROWS);
  const whole = await play(140, 12);
  for (let moment = 0; moment < 40; moment++) {
    const at = 1 + moment * 0.0537;
    const changed = await play(140, 7, [[at, (engine) => engine.setBpm(168)]]);
    const moved = (list) => list.map(([pad, time]) => [pad, time <= 10 + at ? time : 10 + at + (time - 10 - at) * 140 / 168]).filter(([, time]) => time < 16.6);
    const early = (list) => list.filter(([, time]) => time < 16.6);
    sameHits(early(changed.hits), moved(whole.hits), `changed at ${at.toFixed(3)}`);
    sameHits(early(changed.clicks), moved(whole.clicks), `clicks, changed at ${at.toFixed(3)}`);
  }
});

test('RET re-hits of a note already playing are not cut by a tempo change', async () => {
  write({ 0: (step) => (step === 8 ? { fx: 'RET', fxValue: 0x01 } : null) });
  const at = 0.08 + 8 * 0.125 + 0.05; // 120 BPM, inside step 8
  const { hits: heard } = await play(120, 3, [[at, (engine) => engine.setBpm(125)]]);
  assert.equal(heard.filter(([, time]) => time < 10 + 1.5).length, 6);
});

test('a step edited while paused plays as edited', async () => {
  write({ 0: () => ({}) });
  const paused = await play(120, 3, [
    [1.1, (engine) => engine.pause()],
    [1.2, () => { for (let step = 0; step < 16; step++) projectController.updateStep(index, step, { note: '---', instrumentId: null }, 0); }],
    [1.3, (engine) => engine.resume()],
  ]);
  assert.ok(paused.hits.every(([, time]) => time <= 11.1));
});

test('GRV with RMX and GGR plays the same on every PLAY, whatever the audio clock says', async () => {
  // Two clocks reach the same moment by different sums, so rounding must not pick whose command acts first.
  write({
    0: (step) => (step === 0 ? { fx: 'GRV', fxValue: 1 } : {}),
    1: (step) => (step === 3 ? { fx: 'GRV', fxValue: 1 } : {}),
    2: (step) => (step === 15 ? { fx: 'RMX', fxValue: 0x10 } : step === 6 ? { fx: 'GGR', fxValue: 1 } : step === 10 ? { fx: 'GGR', fxValue: 0 } : null),
    3: () => ({}),
  });
  for (const bpm of [90, 133, 174]) {
    const first = (await play(bpm, 6)).hits;
    for (let turn = 1; turn < 25; turn++) {
      const from = 10 + turn * 1.7131;
      const again = (await play(bpm, 6, [], from)).hits;
      assert.equal(again.length, first.length, `${bpm} BPM, play ${turn}`);
      again.forEach(([pad, time], index) => {
        assert.equal(pad, first[index][0]);
        assert.ok(Math.abs(time - from - (first[index][1] - 10)) < 1e-6, `${bpm} BPM, play ${turn}, hit ${index}`);
      });
    }
  }
});

test('RMX re-syncs a GRV track on the step after it, once the steps of that moment have played', async () => {
  write({
    0: (step) => (step === 0 ? { fx: 'GRV', fxValue: 2 } : {}),
    2: (step) => (step === 3 ? { fx: 'RMX', fxValue: 0x10 } : null),
  });
  projectController.setGrooveRows(2, [6, 6]);
  const { hits: heard } = await play(120, 1.5);
  const track = heard.filter(([pad]) => pad === 'A1').map(([, time]) => Math.round((time - 10.08) / 0.125));
  assert.deepEqual(track.slice(0, 8), [0, 1, 2, 3, 4, 5, 6, 7], 'the hit on the RMX step itself still plays');
});
