// The nudge lane's pass (owner 2026-12-26): what it draws is what the engine plays, on every pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

let interval;
globalThis.window = { setInterval(callback) { interval = callback; return 1; }, clearInterval() { interval = undefined; }, addEventListener() {}, removeEventListener() {} };
globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' };
const saved = new Map();
globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k) };
const bundle = await build({
  stdin: {
    contents: [
      "export { trackerBridge } from './src/tracker/trackerBridge.ts';",
      "export { audioEngine } from './src/audio/audioEngine.ts';",
      "export { projectController as pc } from './src/project/projectController.ts';",
      "export { TrackerEngine, passesTrig } from './src/tracker/trackerEngine.ts';",
      "export { firstPass, laneHits, laneMarks, lanePass } from './src/tracker/lanePass.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic', logLevel: 'error',
});
const { trackerBridge, audioEngine, pc, TrackerEngine, passesTrig, firstPass, laneHits, laneMarks, lanePass } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const context = { currentTime: 10, state: 'running', sampleRate: 48000 };
let hits = [];
Object.assign(audioEngine, {
  initialize: async () => context, getContext: () => context, stopAllVoices() {}, scheduleMetronomeClick() {}, cancelMetronomeClicks() {},
  getPadBuffer: () => ({ length: 48000, sampleRate: 48000, duration: 1 }), hasVoice: () => true, stopVoice() {}, killVoiceAt() {}, releaseVoiceAt() {},
  stopVoiceAt() {}, changeVoiceAt() {}, releaseTrackGatedVoicesAt() {},
  triggerPad(pad, options) { hits.push({ pad, time: options.scheduledTime }); return `v${hits.length}`; },
});
trackerBridge.setPadSettingsProvider(() => ({}));
const BPM = 120;
const UNIT = 60 / BPM / 4 / 48;

const clear = () => {
  pc.setPatternLength(0, 16);
  pc.setDefaultGroove(0);
  pc.setPhraseGroove(0, null);
  [[6, 6], [8, 4], [6, 5], [9, 3]].forEach((rows, id) => pc.setGrooveRows(id, rows));
  for (let track = 0; track < 8; track++) {
    pc.setTrackPocket(0, track, null);
    pc.setTrackLoop(0, track, null);
    for (let step = 0; step < 16; step++) {
      pc.updateStep(0, step, { note: track === 0 ? 'C-4' : '---', instrumentId: track === 0 ? 0 : null, velocity: 100, events: undefined, trig: undefined, subTickOffset: 0,
        fx: '', fxValue: 0, fx2: '', fx2Value: 0, fx3: '', fx3Value: 0 }, track);
    }
  }
};
/** Track 1's pass from `start`, as the page works it out. */
const view = (start, fill = false) => {
  const { tracker, settings } = pc.getState();
  const pattern = tracker.patterns[0];
  const id = pattern.groove ?? settings.defaultGroove ?? 0;
  const pass = lanePass({ start: start ?? firstPass(0, { id, rows: settings.grooves[id] }), trackIndex: 0, pattern, grooves: settings.grooves, songGroove: { id, rows: settings.grooves[id] },
    scale: 1, playsTrig: (trig, count) => passesTrig(trig, count, fill), peek: (track, row, count) => trackerBridge.peekRow(0, track, row, count) });
  const rows = pattern.tracks[0].steps.slice(0, 16).map((step, index) => ({ step: index, at: pass.columnAt(index), ...laneHits(pass, index, step) }));
  return { pass, rows, marks: laneMarks(pass, pattern.tracks[0].steps, 16, Boolean(start), new Map()),
    times: rows.flatMap(({ at, hits: blocks, repeats }) => [...blocks.filter(({ silent }) => !silent).map(({ feel, offset }) => at + feel + offset), ...repeats.map((repeat) => at + repeat)]).sort((a, b) => a - b) };
};
/** Plays, and returns the hits and each pass of track 1 as the engine noted it. */
async function play(seconds) {
  hits = [];
  context.currentTime = 10;
  const engine = new TrackerEngine(BPM);
  const passes = [];
  engine.subscribePasses(() => { const heard = engine.heardPass(0); if (heard && heard !== passes.at(-1)) passes.push(heard); });
  await engine.start(BPM);
  for (let elapsed = 0.025; elapsed <= seconds; elapsed += 0.025) { context.currentTime = 10 + elapsed; interval?.(); }
  engine.stop();
  return { heard: hits.filter(({ pad }) => pad === 'A1').map(({ time }) => time).sort((a, b) => a - b), passes };
}

test('the first pass: GRV, RET, DEL and HOP put the hits where they are heard', async () => {
  clear();
  pc.setTrackPocket(0, 0, { swing: 58 });
  pc.updateStep(0, 4, { fx: 'GRV', fxValue: 1 }, 0);
  pc.updateStep(0, 6, { fx2: 'RET', fx2Value: 2 }, 0);
  pc.updateStep(0, 9, { fx2: 'DEL', fx2Value: 3 }, 0);
  pc.updateStep(0, 13, { fx: 'HOP', fxValue: 0 }, 0);
  const { times, marks, pass, rows } = view();
  assert.deepEqual(times.map((at) => Math.round(at)), [0, 56, 96, 152, 192, 256, 288, 304, 320, 336, 352, 384, 472, 480, 544, 576, 640]);
  assert.deepEqual([...marks.silent], [14, 15]);
  assert.deepEqual(marks.lines, [{ from: 4, to: 14, sure: true }]);
  assert.deepEqual([...marks.commands].map(([row, { tone }]) => `${row} ${tone}`), ['4 flow', '6 note', '9 note', '13 flow']);
  assert.deepEqual([pass.charge.code, pass.charge.id, rows[9].hits[0].delayed], ['GRV', 1, true]);
  const { heard } = await play(1.6);
  times.filter((at) => at < 600).forEach((at) => assert.ok(heard.some((time) => Math.abs(time - 10.08 - at * UNIT) < UNIT / 2), `${at}`));
});

test('a command that sits passes out is marked as such while stopped, and only where it plays while playing', async () => {
  clear();
  pc.setTrackPocket(0, 0, { swing: 50 });
  // NTH 01: the hit always, the lanes right of it every second pass.
  pc.updateStep(0, 8, { fx: 'NTH', fxValue: 0x01, fx2: 'GRV', fx2Value: 1 }, 0);
  assert.deepEqual(view().marks.lines, [{ from: 8, to: 16, sure: false }]);
  assert.equal(view().pass.rows[9].at, 9 * 48);
  const { passes } = await play(9);
  assert.deepEqual(passes.slice(0, 4).map((start) => view(start).marks.lines.length), [0, 1, 0, 1]);
  assert.equal(view(passes[1]).pass.rows[9].at, 9 * 48 + 16);
  // FILL is known only once it is held.
  clear();
  pc.updateStep(0, 8, { fx: 'GRV', fxValue: 1, trig: { fillOnly: true } }, 0);
  assert.deepEqual([view(firstPass(0, { id: 0, rows: [6, 6] })).marks.lines.length, view(firstPass(0, { id: 0, rows: [6, 6] }), true).marks.lines.length], [0, 1]);
});

test('a drifting groove: each pass starts 1.33 steps earlier in the bar, and every pass matches what is heard', async () => {
  clear();
  pc.updateStep(0, 4, { fx: 'GRV', fxValue: 2, trig: { cycleCondition: '1:99' } }, 0);
  const { heard, passes } = await play(15);
  const starts = passes.slice(1, 5).map((start) => view(start).pass.drift);
  starts.forEach(({ perStep }) => assert.ok(Math.abs(perStep - 12 / 11) < 1e-9));
  const shift = starts.map((drift) => drift.shift / drift.perStep);
  for (let at = 1; at < shift.length; at++) assert.ok(Math.abs(shift[at - 1] - shift[at] - 4 / 3) < 0.01, `${shift}`);
  let from = 10.08;
  for (const start of passes.slice(0, 6)) {
    const { times, pass } = view(start);
    times.forEach((at) => assert.ok(heard.some((time) => Math.abs(time - from - at * UNIT) < UNIT / 2), `${at}`));
    const last = pass.rows[15];
    from += (last.at + last.length) * UNIT;
  }
});

test('an RMX on another track shows where it cuts the pass', () => {
  clear();
  pc.updateStep(0, 10, { fx: 'RMX', fxValue: 0 }, 5);
  const { pass, marks } = view();
  assert.deepEqual(pass.cut, { row: 11, track: 5 });
  assert.deepEqual([...marks.silent], [11, 12, 13, 14, 15]);
});

test('a row heard just before its SWING comes back is not played again by a GRV on it', async () => {
  clear();
  pc.setDefaultGroove(1);
  pc.setTrackPocket(0, 0, { swing: 67, push: -6 });
  pc.setTrackLoop(0, 0, 5);
  pc.updateStep(0, 0, { fx: 'GRV', fxValue: 0 }, 0);
  const { heard } = await play(9);
  assert.ok(heard.length > 60);
  for (let at = 1; at < heard.length; at++) assert.ok(heard[at] - heard[at - 1] > 0.06, `${heard[at - 1]} ${heard[at]}`);
});
