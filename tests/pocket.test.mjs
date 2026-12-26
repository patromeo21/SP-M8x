// POCKET (owner 2026-12-26): SWING, LEAN and PUSH per track, saved with the phrase; a groove per phrase; and edits
// that wait for the next bar (EUCLID's APPLY while playing).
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
      "export { cleanPocket, feelOffset, SWINGS } from './src/tracker/pocket.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
});
const { trackerBridge, audioEngine, pc, TrackerEngine, cleanPocket, feelOffset, SWINGS } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const context = { currentTime: 10, state: 'running', sampleRate: 48000 };
let hits = [];
Object.assign(audioEngine, {
  initialize: async () => context, getContext: () => context, stopAllVoices() {}, scheduleMetronomeClick() {}, cancelMetronomeClicks() {},
  getPadBuffer: () => ({ length: 48000, sampleRate: 48000, duration: 1 }), hasVoice: () => true, stopVoice() {}, killVoiceAt() {}, releaseVoiceAt() {},
  stopVoiceAt() {}, changeVoiceAt() {}, releaseTrackGatedVoicesAt() {},
  triggerPad(pad, options) { hits.push({ pad, time: options.scheduledTime }); return `v${hits.length}`; },
});
trackerBridge.setPadSettingsProvider(() => ({}));
const BPM = 90;
const UNIT = 60 / BPM / 4 / 48;
const START = 10.08;

/** T1 (A1) and T2 (B1) hit every step of phrase `index`. */
const fill = (index = 0) => {
  pc.setPatternLength(index, 16);
  for (let track = 0; track < 8; track++) for (let step = 0; step < 16; step++) {
    pc.updateStep(index, step, { note: track < 2 ? 'C-4' : '---', instrumentId: track < 2 ? track * 16 : null, velocity: 100, fx: '', fxValue: 0, subTickOffset: 0 }, track);
  }
  for (let track = 0; track < 2; track++) pc.setTrackPocket(index, track, null);
};
/** Plays and returns each pad's hit times in units from PLAY. */
async function play(seconds, { bpm = BPM, unit = UNIT, at = [] } = {}) {
  hits = [];
  context.currentTime = 10;
  const engine = new TrackerEngine(bpm);
  await engine.start(bpm);
  const wait = [...at];
  for (let elapsed = 0.025; elapsed <= seconds; elapsed += 0.025) {
    context.currentTime = 10 + elapsed;
    while (wait.length && wait[0][0] <= elapsed) wait.shift()[1](engine);
    interval?.();
  }
  engine.stop();
  const of = (pad) => hits.filter((hit) => hit.pad === pad).map((hit) => +((hit.time - START) / unit).toFixed(2));
  return { kick: of('A1'), hats: of('B1') };
}
const BEAT = [0, 48, 96, 144, 192, 240, 288, 336, 384];

test('SWING, LEAN and PUSH move only their own track, by exact amounts, and the bar stays put', async () => {
  const cases = [
    [null, BEAT],
    [{ swing: 58 }, [0, 56, 96, 152, 192, 248, 288, 344, 384]],
    [{ swing: 67 }, [0, 64, 96, 160, 192, 256, 288, 352, 384]],
    [{ swing: 58, eighths: true }, [0, 56, 112, 152, 192, 248, 304, 344, 384]],
    [{ lean: 8 }, [8, 48, 104, 144, 200, 240, 296, 336, 392]],
    [{ lean: 8, eighths: true }, [8, 48, 96, 144, 200, 240, 288, 336, 392]],
    [{ push: 15 }, BEAT.map((at) => at + 15)],
    [{ swing: 62, lean: 8, push: 4 }, [12, 64, 108, 160, 204, 256, 300, 352, 396]],
  ];
  fill();
  for (const [pocket, wanted] of cases) {
    pc.setTrackPocket(0, 1, pocket);
    const { kick, hats } = await play(2);
    assert.deepEqual(kick.slice(0, 9), BEAT, `T1 never moves (${JSON.stringify(pocket)})`);
    assert.deepEqual(hats.slice(0, 9), wanted, JSON.stringify(pocket));
  }
});

test('SWING takes the groove\'s place on its track; LEAN and PUSH go on top of a groove', async () => {
  fill();
  pc.setGrooveRows(1, [8, 4]);
  pc.setDefaultGroove(1);
  const swung = [0, 64, 96, 160, 192, 256, 288, 352, 384];
  for (const [pocket, wanted] of [[{ swing: 50 }, BEAT], [{ swing: 58 }, [0, 56, 96, 152, 192, 248, 288, 344, 384]], [{ push: 8 }, swung.map((at) => at + 8)]]) {
    pc.setTrackPocket(0, 1, pocket);
    const { kick, hats } = await play(2);
    assert.deepEqual([kick.slice(0, 9), hats.slice(0, 9)], [swung, wanted], JSON.stringify(pocket));
  }
  // A track groove (GRV) starts on its own row; SWING ignores it and PUSH rides on it.
  pc.setDefaultGroove(0);
  pc.setGrooveRows(2, [7, 5]);
  pc.updateStep(0, 0, { fx: 'GRV', fxValue: 2 }, 1);
  pc.setTrackPocket(0, 1, { push: 8 });
  assert.deepEqual((await play(2)).hats.slice(0, 5), [8, 64, 104, 160, 200]);
  pc.setTrackPocket(0, 1, { swing: 67 });
  assert.deepEqual((await play(2)).hats.slice(0, 5), [0, 64, 96, 160, 192]);
  fill();
});

test('HALF doubles the clock and leaves the POCKET where it was', async () => {
  fill();
  pc.setTrackPocket(0, 1, { swing: 62, lean: 5, push: 7 });
  pc.setBpm(BPM);
  const before = await play(3);
  pc.setHalfTime(true);
  const after = await play(3, { bpm: 2 * BPM });
  pc.setHalfTime(false);
  assert.ok(before.hats.length > 15);
  assert.deepEqual(after, before);
});

test('the DJFX LOOPER repeats a track with its feel', async () => {
  fill();
  pc.setTrackPocket(0, 1, { swing: 58, push: 4 });
  const { kick, hats } = await play(4, { at: [[0.5, (engine) => engine.startRmx('MST', 2)], [2, (engine) => engine.stopRmx()]] });
  assert.equal(kick.length, hats.length);
  for (let step = 0; step < kick.length; step++) assert.equal(+(hats[step] - kick[step]).toFixed(1), step % 2 ? 12 : 4, `step ${step}`);
});

test('a live hit on a track with a POCKET is saved so it plays back where it was played', async () => {
  for (const [pocket, tap] of [[{ swing: 67 }, 0.42], [{ swing: 71, eighths: true, lean: 15 }, 0.61], [{ push: 15 }, 1.013], [{ swing: 54, lean: 9, push: 12 }, 1.7]]) {
    fill();
    pc.setTrackPocket(0, 1, pocket);
    let taken;
    await play(tap + 0.5, { at: [[tap, (engine) => { taken = engine.recordPosition(START + tap, 1); }]] });
    pc.clearTrackSteps(0, 1);
    pc.setTrackPocket(0, 1, pocket);
    pc.updateStep(0, taken.step, { note: 'C-4', instrumentId: 16, velocity: 100, subTickOffset: taken.subTickOffset }, 1);
    const { hats } = await play(tap + 0.5);
    assert.ok(Math.abs(hats[0] - tap / UNIT) <= 0.51, `${JSON.stringify(pocket)}: ${hats[0]} for ${tap / UNIT}`);
  }
  fill();
});

test('a phrase can have its own groove, and the song groove comes back after it', async () => {
  while (pc.getState().tracker.patterns.length < 2) pc.createPattern();
  pc.setActivePattern(0);
  fill(0);
  fill(1);
  pc.setDefaultGroove(0);
  pc.setGrooveRows(3, [8, 4]);
  pc.setPhraseGroove(1, 3);
  assert.equal(pc.getPhraseGroove(0), 0);
  assert.equal(pc.getPhraseGroove(1), 3);
  const bar = 16 * 48;
  const { kick } = await play(8.6, { at: [[0.3, (engine) => engine.queuePattern(1)], [3.2, (engine) => engine.queuePattern(0)]] });
  assert.deepEqual(kick.slice(0, 3), [0, 48, 96], 'phrase 01 on the song groove');
  assert.deepEqual(kick.slice(16, 19), [bar, bar + 64, bar + 96], 'phrase 02 on its own');
  assert.deepEqual(kick.slice(32, 35), [2 * bar, 2 * bar + 48, 2 * bar + 96], 'and back');
  // Undone while it plays, a groove change is heard at once; a groove a GGR brought in stays.
  const step = (engine, id) => () => { pc.setPhraseGroove(0, id); engine().refreshGroove(); };
  let playing;
  const undone = await play(3, { at: [[0.05, (engine) => { playing = engine; step(() => playing, 3)(); }], [1.2, () => { pc.undo(); playing.refreshGroove(); }]] });
  assert.equal(undone.kick[3] - undone.kick[2], 64);
  assert.equal(undone.kick[13] - undone.kick[12], 48);
  pc.updateStep(0, 0, { fx: 'GGR', fxValue: 3 }, 0);
  const held = await play(3, { at: [[1.2, (engine) => engine.refreshGroove()]] });
  assert.equal(held.kick[13] - held.kick[12], 64);
  pc.updateStep(0, 0, { fx: '', fxValue: 0 }, 0);
  pc.setPhraseGroove(1, null);
  assert.equal('groove' in pc.getState().tracker.patterns[1], false);
});

test('an edit for the next bar is heard from that bar on; the latest one per key counts; STOP brings it in', async () => {
  fill();
  pc.clearTrackSteps(0, 1);
  const put = (step) => () => pc.updateStep(0, step, { note: 'C-4', instrumentId: 16, velocity: 100 }, 1);
  const bar = 16 * 48;
  const { hats } = await play(6, { at: [[0.7, (engine) => { engine.atNextBar('T2', put(3)); engine.atNextBar('T2', put(6)); }]] });
  assert.deepEqual(hats.slice(0, 2), [bar + 6 * 48, 2 * bar + 6 * 48].slice(0, hats.length > 1 ? 2 : 1), 'nothing before the bar line');
  assert.equal(pc.getState().tracker.patterns[0].tracks[1].steps[3].instrumentId, null, 'the first one was replaced');
  let done = 0;
  const engine = new TrackerEngine(BPM);
  engine.atNextBar('T2', () => { done += 1; });
  assert.equal(done, 1, 'stopped: at once');
  context.currentTime = 10;
  await engine.start(BPM);
  engine.atNextBar('T2', () => { done += 1; });
  assert.equal(done, 1);
  engine.stop();
  assert.equal(done, 2, 'STOP: at once');
});

test('POCKET is one undo step per slide, saves with the project, and drops values it cannot use', () => {
  fill();
  const now = () => pc.getState().tracker.patterns[0].tracks[1].pocket;
  for (const swing of [50, 52, 54]) pc.setTrackPocket(0, 1, { swing }, false);
  pc.setTrackPocket(0, 1, { swing: 56 });
  assert.deepEqual(now(), { swing: 56 });
  pc.undo();
  assert.equal(now(), undefined, 'one undo takes the whole slide back');
  pc.redo();
  assert.deepEqual(now(), { swing: 56 });
  const project = structuredClone(pc.getState());
  project.tracker.patterns[0].tracks[1].pocket = { swing: 57, lean: 99, push: 'x', eighths: 1 };
  project.tracker.patterns[0].groove = 77;
  pc.importProjectJson(project);
  assert.deepEqual(now(), { lean: 15 });
  assert.equal(pc.getState().tracker.patterns[0].groove, undefined);
  assert.equal(cleanPocket({ lean: 0, push: 0 }), undefined);
});

test('no step ever lands on or past the next one, on any groove', () => {
  for (const rows of [[6, 6], [9, 3], [11, 1], [8, 8, 8, 0], [5, 5, 5, 5, 4], [24, 0]]) for (const swing of [undefined, ...SWINGS]) for (const eighths of [false, true]) {
    const pocket = { swing, eighths, lean: 15, push: 15 };
    let at = 0;
    let last = -Infinity;
    for (let step = 0; step < 32; step++) {
      const row = rows[step % rows.length];
      const plays = at + feelOffset(pocket, step, rows, 1);
      if (row > 0) {
        assert.ok(plays > last, `${rows} ${swing} step ${step}`);
        last = plays;
      }
      at += row * 8;
    }
  }
});

test('a table keeps its speed on a track with a POCKET', async () => {
  fill();
  pc.updatePadTableStep('B1', 0, { fx: 'PIT', fxValue: 0 });
  pc.updatePadTableStep('B1', 1, { fx: 'PIT', fxValue: 12 });
  const plain = audioEngine.triggerPad;
  const speeds = async (pocket) => {
    pc.setTrackPocket(0, 1, pocket);
    const seen = new Set();
    audioEngine.triggerPad = (pad, options) => { if (pad === 'B1') seen.add(JSON.stringify(options.modulation?.slice(0, 2).map(({ offset }) => +offset.toFixed(5)))); return plain.call(audioEngine, pad, options); };
    await play(2);
    audioEngine.triggerPad = plain;
    return [...seen];
  };
  const straight = await speeds(null);
  assert.equal(straight.length, 1);
  assert.match(straight[0], /\d/);
  for (const pocket of [{ lean: 15 }, { swing: 67 }, { swing: 71, eighths: true, push: 9 }]) assert.deepEqual(await speeds(pocket), straight, JSON.stringify(pocket));
});
