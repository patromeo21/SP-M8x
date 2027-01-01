// 16-step phrases (owner 2026-12-30): every track plays its own 16 rows, HOP and grooves with rows of 00 make the
// odd meters, a groove starts over in every phrase, and older projects are converted once.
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
      "export { TrackerEngine, passesTrig } from './src/tracker/trackerEngine.ts';",
      "export { laneHits, lanePass } from './src/tracker/lanePass.ts';",
      "export { rowsPlayed } from './src/tracker/phraseFlow.ts';",
      "export { bounceFrameCount } from './src/sampler/bounceAudio.ts';",
      "export { grooveBar, GROOVE_PRESETS, presetRows, phraseRows } from './src/tracker/grooves.ts';",
      "export { feelOffset, SWINGS, POCKET_GUARD } from './src/tracker/pocket.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic', logLevel: 'error',
});
const { trackerBridge, audioEngine, pc, TrackerEngine, passesTrig, laneHits, lanePass, rowsPlayed, bounceFrameCount, grooveBar, GROOVE_PRESETS, presetRows, phraseRows, feelOffset, SWINGS, POCKET_GUARD } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const context = { currentTime: 10, state: 'running', sampleRate: 48000 };
let hits = [];
let clicks = [];
let voices = 0;
Object.assign(audioEngine, {
  initialize: async () => context, getContext: () => context, stopAllVoices() { hits = hits.filter((hit) => hit.time <= context.currentTime); },
  scheduleMetronomeClick(time, volume, downbeat) { clicks.push({ time, downbeat }); },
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
const TICK = 60 / BPM / 24;
const STEP = 6 * TICK;
const PADS = ['A1', 'B1', 'C1', 'D1'];

const cell = (index, track, row, values) => pc.updateStep(index, row, values, track);
/** Phrase `index`, empty but for hits on the first `tracks` tracks where `on(row, track)`. */
function phrase(index, on = () => false, tracks = 2) {
  while (pc.getState().tracker.patterns.length <= index) pc.createPattern();
  pc.setActivePattern(0);
  pc.setPhraseGroove(index, null);
  for (let track = 0; track < 8; track++) {
    pc.setTrackPocket(index, track, null);
    for (let row = 0; row < 16; row++) {
      const plays = track < tracks && on(row, track);
      cell(index, track, row, { note: plays ? 'C-4' : '---', instrumentId: plays ? track * 16 + index : null, velocity: 100, events: undefined, trig: undefined, subTickOffset: 0, fx: '', fxValue: 0, fx2: '', fx2Value: 0, fx3: '', fx3Value: 0 });
    }
  }
}
function song(rows) { pc.setGrooveRows(1, rows); pc.setDefaultGroove(1); }
/** Plays `seconds`; returns a pad's hits in ticks from PLAY. */
async function play(seconds, { at = [], click = false, bpm = BPM, passes } = {}) {
  hits = [];
  clicks = [];
  context.currentTime = 10;
  const engine = new TrackerEngine(bpm);
  if (click) engine.setMetronome(true);
  if (passes) engine.subscribePasses(() => PADS.forEach((_, track) => { const heard = engine.heardPass(track); if (heard && heard !== passes[track].at(-1)) passes[track].push(heard); }));
  await engine.start(bpm);
  const wait = [...at];
  for (let elapsed = 0.025; elapsed <= seconds; elapsed += 0.025) {
    while (wait.length && wait[0][0] <= elapsed) { const [when, run] = wait.shift(); context.currentTime = 10 + when; await run(engine); }
    context.currentTime = 10 + elapsed;
    interval?.();
  }
  engine.stop();
  const tick = 60 / bpm / 24;
  return (pad) => hits.filter((hit) => hit.pad === pad && hit.time < 10 + seconds).map((hit) => +((hit.time - START) / tick).toFixed(3)).sort((a, b) => a - b);
}

test('a 7/8 made with rows of 00: every track wraps after 14 steps, at 90 and 170 BPM, straight and swung', async () => {
  phrase(0, (row) => row === 0 || row === 13 || row === 14);
  for (const rows of [[...Array(14).fill(6), 0, 0], [7, 5, 7, 5, 7, 5, 7, 5, 7, 5, 7, 5, 7, 5, 0, 0]]) {
    song(rows);
    for (const bpm of [90, 170]) {
      const of = await play((60 / bpm / 24) * 84 * 6, { bpm });
      const last = 84 - rows[13];
      for (const pad of ['A1', 'B1']) assert.deepEqual(of(pad).slice(0, 8), [0, last, 84, 84 + last, 168, 168 + last, 252, 252 + last], `${rows} at ${bpm}`);
    }
  }
});

test('a groove starts over in every phrase, whatever its length', async () => {
  phrase(0, () => true, 1);
  song([0x0a, 9, 0x0a, 9, 0x0a]);
  const heard = (await play(17))('A1');
  const rows = phraseRows([0x0a, 9, 0x0a, 9, 0x0a]);
  const phraseTicks = rows.reduce((sum, ticks) => sum + ticks, 0);
  for (let pass = 0; pass < 4; pass++) {
    let at = pass * phraseTicks;
    rows.forEach((ticks, row) => { assert.equal(heard[pass * 16 + row], at, `pass ${pass} row ${row}`); at += ticks; });
  }
});

test('HOP FF stops a track until PLAY; HOP to a row goes in there; HOPs that lead nowhere stop the track', async () => {
  song([6, 6]);
  phrase(0, () => true, 3);
  cell(0, 0, 3, { fx: 'HOP', fxValue: 0xff });
  cell(0, 1, 4, { fx: 'HOP', fxValue: 0x0c });
  cell(0, 2, 2, { fx: 'HOP', fxValue: 5 });
  cell(0, 2, 5, { fx: 'HOP', fxValue: 2 });
  const of = await play(6);
  assert.deepEqual(of('A1'), [0, 6, 12]);
  // Rows 0-3, then 0C-0F, then round.
  assert.deepEqual(of('B1').slice(0, 12), Array.from({ length: 12 }, (_, hit) => hit * 6));
  assert.deepEqual(of('C1'), [0, 6]);
  assert.deepEqual((await play(1))('A1'), [0, 6, 12], 'PLAY brings it back');
});

test('COND, CHA and NTH decide whether a HOP hops; a HOP that sits out lets its row play', async () => {
  song([6, 6]);
  phrase(0, () => true, 2);
  cell(0, 0, 4, { fx: 'NTH', fxValue: 0x01, fx2: 'HOP', fx2Value: 0 });
  cell(0, 1, 4, { fx: 'HOP', fxValue: 0, trig: { cycleCondition: '1:2' } });
  const of = await play(5);
  // NTH 01: the second pass hops, after 16 rows; then every other one. T1 has no gap: 16 rows, 4 rows, 16 rows...
  assert.deepEqual(of('A1').slice(0, 24), Array.from({ length: 24 }, (_, hit) => hit * 6));
  // COND 1:2 hops on the first pass; on the second it sits out, and its row is silent as a row with COND is.
  assert.deepEqual(of('B1').slice(0, 20), Array.from({ length: 21 }, (_, hit) => hit * 6).filter((at) => at !== 48));
});

/** Independent of the engine: one track's hits in ticks, row by row, from the rules as agreed. */
function walk(cells, songRows, grooves, until) {
  const heard = [];
  let [time, row, idle] = [0, 0, 0];
  let [groove, from] = [songRows, 0];
  const lasts = () => groove[(row - from) % groove.length];
  while (time < until && idle < 256) {
    const { hop, grv, note } = cells[row];
    if (lasts() > 0) {
      if (hop !== undefined) {
        if (hop === 0xff) break;
        row = hop % 16;
        from = 0;
        idle++;
        continue;
      }
      if (grv !== undefined) { groove = grooves[grv]; from = row; }
      if (lasts() > 0) { idle = 0; if (note) heard.push(time); } else idle++;
      time += lasts();
    } else idle++;
    if (++row === 16) { row = 0; from = 0; }
  }
  return heard;
}

function dice(seed) {
  let state = seed;
  return (below) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return Math.floor((state / 2 ** 32) * below); };
}

test('random phrases: every hit of every track lands where the rules put it, and the nudge lane shows the same', async () => {
  for (let seed = 1; seed <= 40; seed++) {
    const roll = dice(seed * 7919);
    const groove = () => { const rows = Array.from({ length: 1 + roll(16) }, () => (roll(4) === 0 ? 0 : 1 + roll(11))); return rows.some((ticks) => ticks > 0) ? rows : [6]; };
    const grooves = [[6], roll(4) === 0 ? [6, 6] : groove(), groove(), groove()];
    phrase(0);
    grooves.forEach((rows, id) => pc.setGrooveRows(id, rows));
    pc.setDefaultGroove(1);
    const tracks = PADS.map(() => Array.from({ length: 16 }, () => ({
      note: roll(3) > 0, hop: roll(14) === 0 ? (roll(9) === 0 ? 0xff : roll(16)) : undefined, grv: roll(24) === 0 ? 2 + roll(2) : undefined,
    })));
    tracks.forEach((cells, track) => cells.forEach(({ note, hop, grv }, row) => cell(0, track, row, {
      note: note ? 'C-4' : '---', instrumentId: note ? track * 16 : null,
      ...(hop === undefined ? {} : { fx: 'HOP', fxValue: hop }), ...(grv === undefined ? {} : { fx2: 'GRV', fx2Value: grv }),
    })));
    const passes = PADS.map(() => []);
    const seconds = 8;
    const of = await play(seconds, { passes });
    const until = (seconds - 0.4) / TICK;
    tracks.forEach((cells, track) => {
      const wanted = walk(cells, grooves[1], grooves, until);
      const heard = of(PADS[track]).filter((at) => at < until - 0.01);
      assert.equal(heard.length, wanted.length, `song ${seed}, track ${track + 1}: ${heard.length} hits, wanted ${wanted.length}`);
      heard.forEach((at, index) => assert.ok(Math.abs(at - wanted[index]) < 0.01, `song ${seed}, track ${track + 1}, hit ${index}: ${at}, wanted ${wanted[index]}`));
      // The lane: each pass as the engine noted it, laid end to end.
      const pattern = pc.getState().tracker.patterns[0];
      const shown = passes[track].slice(0, 12).flatMap((start) => {
        const view = lanePass({ start, trackIndex: track, pattern, grooves: pc.getState().settings.grooves, songGroove: { id: 1, rows: grooves[1] }, scale: 1,
          playsTrig: (trig, count) => passesTrig(trig, count, false), peek: (at, row, count) => trackerBridge.peekRow(0, at, row, count) });
        const begins = -start.play / 8;
        const zero = start.clocks[track] ? start.clocks[track].origin / 8 + ticksTo(start.clocks[track].rows, start.clocks[track].count) : 0;
        return pattern.tracks[track].steps.flatMap((step, row) => (view.rows[row] && laneHits(view, row, step).hits.some(({ silent }) => !silent) ? [begins + zero + view.rows[row].at / 8] : []));
      }).sort((a, b) => a - b);
      shown.filter((at) => at < until).forEach((at, index) => assert.ok(Math.abs(at - wanted[index]) < 0.02, `lane, song ${seed}, track ${track + 1}, hit ${index}: ${at}, wanted ${wanted[index]}`));
    });
  }
  [[6, 6], [6, 6], [6, 6], [6, 6]].forEach((rows, id) => pc.setGrooveRows(id, rows));
});
function ticksTo(rows, count) {
  let ticks = 0;
  for (let at = 0; at < count; at++) ticks += rows[at % rows.length];
  return ticks;
}

test('SWING saved on a track does not pull a 7/8 GRV back to the bar: it returns with the track\'s own phrase', async () => {
  // JD Beck, 7/8 over 4/4 (owner found it on the iPad, 2026-12-30: "Bar 1 repeats without the drift").
  phrase(0, (row, track) => (track === 0 ? row % 4 === 0 : row === 0));
  song([6, 6]);
  pc.setGrooveRows(2, [...Array(14).fill(6), 0, 0]);
  pc.setTrackPocket(0, 1, { swing: 62 });
  cell(0, 1, 0, { fx: 'GRV', fxValue: 2 });
  assert.deepEqual((await play(18))('B1').slice(0, 7), [0, 84, 168, 252, 336, 420, 504]);
  // The GRV on row 4, triplets from there on: rows 0-3 swing again in every pass, wherever the pass begins.
  phrase(0, () => true);
  pc.setTrackPocket(0, 1, { swing: 62 });
  pc.setGrooveRows(2, [8, 4]);
  cell(0, 1, 4, { fx: 'GRV', fxValue: 2 });
  const swung = (await play(9))('B1');
  assert.deepEqual([swung[0], swung[2], swung[4], swung[5], swung[6], swung[16], swung[18], swung[21]], [0, 12, 24, 32, 36, 96, 108, 128]);
  assert.ok(swung[1] > 7 && swung[1] < 8 && Math.abs(swung[17] - 96 - swung[1]) < 0.01, `${swung.slice(0, 4)}`);
  pc.setGrooveRows(2, [6, 6]);
});

test('groove presets are whole grooves that fit a phrase, also under HALF', () => {
  const sum = (rows) => rows.reduce((total, ticks) => total + ticks, 0);
  const long = Object.fromEntries(GROOVE_PRESETS.map(({ name, rows }) => [name, sum(phraseRows(rows)) / 6]));
  assert.deepEqual(long, {
    STRAIGHT: 16, 'SWING 58%': 16, 'SWING 67%': 16, '3 PER BEAT': 16, '5 OVER 2 BEATS': 16, '7 OVER 2 BEATS': 16,
    '7/8': 14, '7/8 SWING 58%': 14, '5/8': 10, '3/4': 12,
  });
  for (const { name, rows } of GROOVE_PRESETS) {
    pc.setGrooveRows(3, presetRows(rows, 12));
    assert.equal(sum(pc.getState().settings.grooves[3]), sum(rows) * 2, name);
  }
  assert.equal(new Set(GROOVE_PRESETS.map(({ rows }) => rows.join())).size, GROOVE_PRESETS.length);
  pc.setGrooveRows(3, [6, 6]);
});

test('GGR and RMX reach tracks a HOP moved: the groove goes with their own rows, and RMX puts them on its row', async () => {
  phrase(0, () => true, 1);
  pc.setGrooveRows(2, [8, 4]);
  song([6, 6]);
  cell(0, 0, 5, { fx: 'HOP', fxValue: 0 });
  cell(0, 3, 8, { fx: 'GGR', fxValue: 2 });
  // Rows 0-4 from step 0 and 5; step 8 is its row 3, a 04 row of the new groove.
  const swung = (await play(3))('A1');
  assert.deepEqual(swung.slice(0, 14), [0, 6, 12, 18, 24, 30, 36, 42, 48, 52, 60, 68, 72, 80]);
  cell(0, 3, 8, { fx: 'RMX', fxValue: 0x02 });
  song([8, 4]);
  // From the step after 08 on it plays row 2.
  const again = (await play(3))('A1');
  const five = [8, 4, 8, 4, 8];
  let at = 0;
  const wanted = [];
  // Its next row would begin inside step 08, which the RMX cuts short.
  for (let row = 0; at < 52; row = (row + 1) % 5) { wanted.push(at); at += five[row]; }
  assert.deepEqual(again.slice(0, wanted.length), wanted);
  assert.ok(again.includes(56) && again.includes(64) && again.includes(68), `${again.slice(0, 16)}`);
  pc.setGrooveRows(2, [6, 6]);
});

test('a shorter track on a swung groove: pause, a new tempo, a groove edit and the DJFX LOOPER leave it on its rows', async () => {
  phrase(0, (row) => row === 0, 1);
  song([8, 4]);
  cell(0, 0, 5, { fx: 'HOP', fxValue: 0 });
  const plain = (await play(6))('A1');
  assert.deepEqual(plain.slice(0, 5), [0, 32, 64, 96, 128]);
  const paused = (await play(6, { at: [[1.03, (engine) => engine.pause()], [1.53, (engine) => engine.resume()]] }))('A1');
  const gap = paused[2] - 64;
  assert.ok(gap > 0);
  paused.slice(2).forEach((hit, index) => assert.ok(Math.abs(hit - gap - 32 * (index + 2)) < 0.01, `${paused}`));
  // 08 04 becomes 09 03 on step 0A or so: from then on a pass is 9 + 3 + 9 + 3 + 9 ticks.
  const edited = (await play(6, { at: [[2, () => { pc.setGrooveRows(1, [9, 3]); }], [2.001, (engine) => engine.refreshGroove()]] }))('A1');
  const steps = edited.slice(1).map((hit, index) => +(hit - edited[index]).toFixed(3));
  assert.equal(steps[0], 32);
  assert.deepEqual([...new Set(steps.slice(3))], [33]);
  song([8, 4]);
  // Four steps grabbed at step 5 (its row 0): repeated on the song's steps, then on where it would have been.
  const looped = (await play(6, { at: [[0.08 + 61 * TICK, (engine) => engine.startRmx('A', 4)], [0.08 + 157 * TICK, (engine) => engine.stopRmx()]] }))('A1');
  assert.deepEqual(looped.filter((hit) => hit < 60), [0, 32]);
  assert.equal(looped.filter((hit) => hit > 60 && hit < 160).length, 4, `${looped}`);
  plain.filter((hit) => hit > 170 && hit < 280).forEach((hit) => assert.ok(looped.some((other) => Math.abs(other - hit) < 0.01), `${hit} in ${looped}`));
});

test('SWING stays on the beat in a phrase with rows of 00, and the click falls on every fourth row', async () => {
  phrase(0, () => true, 2);
  song([...Array(14).fill(6), 0, 0]);
  pc.setTrackPocket(0, 1, { swing: 62, eighths: true, lean: 6 });
  const late = (await play(30 * STEP, { click: true }))('B1');
  const first = late.slice(0, 14);
  late.slice(14, 28).forEach((at, hit) => assert.ok(Math.abs(at - 84 - first[hit]) < 0.01, `${hit}`));
  assert.ok(first.every((at, hit) => at >= hit * 6 && at < (hit + 1) * 6));
  assert.deepEqual(clicks.slice(0, 6).map(({ time, downbeat }) => [Math.round((time - START) / STEP), downbeat]), [[0, true], [4, false], [8, false], [12, false], [14, true], [18, false]]);
});

test('no SWING, LEAN and PUSH together put a row past the next one, in any groove', () => {
  for (const rows of [[6, 6], [7, 5], [8, 4], [10, 2], [...Array(14).fill(6), 0, 0], [7, 5, 0, 7, 5, 0, 0, 9], [0, 6, 6]]) {
    const laid = phraseRows(rows);
    for (const swing of [undefined, ...SWINGS]) for (const eighths of [false, true]) for (const lean of [0, 8, 15]) for (const push of [-15, 0, 15]) {
      let grid = 0;
      let before = -Infinity;
      for (let step = 0; step <= 32; step++) {
        const ticks = laid[step % 16];
        if (ticks > 0) {
          const at = grid + feelOffset({ swing, eighths, lean, push }, step, laid, 1);
          assert.ok(at - before >= POCKET_GUARD, JSON.stringify({ rows, swing, eighths, lean, push, step }));
          before = at;
        }
        grid += ticks * 8;
      }
    }
  }
});

test('a phrase queued just before the bar plays its first hits with its own POCKET, and no click is planned twice', async () => {
  phrase(0, () => true);
  phrase(1, () => true);
  song([6, 6]);
  pc.setTrackPocket(0, 0, { push: -15 }); // The engine plans further ahead for early hits.
  pc.setTrackPocket(1, 1, { lean: 13, push: 15 });
  for (const before of [0.4, 0.22, 0.2, 0.19]) {
    const bar = 0.08 + 16 * STEP;
    const of = await play(bar + 1, { at: [[bar - before, (engine) => engine.queuePattern(1)]] });
    assert.ok(Math.abs(of('B2')[0] - (96 + 28 / 8)) < 0.01, `${before * 1000} ms before`);
  }
  song([9, 3, 9, 3, 9, 0, 0]);
  pc.setTrackPocket(0, 1, { swing: 54, lean: 10, push: -15 });
  for (let when = 1.2; when < 1.8; when += 0.02) {
    await play(2.4, { bpm: 200, click: true, at: [[when, (engine) => engine.queuePattern(1)]] });
    const times = clicks.map(({ time }) => time.toFixed(5));
    assert.equal(new Set(times).size, times.length, `queued after ${when.toFixed(2)} s`);
  }
});

test('RESAMPLE records whole phrases: rows of 00 make them shorter, an even groove leaves them 16 steps', async () => {
  assert.deepEqual(grooveBar([6, 6], 6), { steps: 16, beats: [0, 4, 8, 12] });
  assert.deepEqual(grooveBar([3], 6), { steps: 16, beats: [0, 4, 8, 12] });
  assert.equal(grooveBar([7, 5], 6).steps, 16);
  assert.deepEqual(grooveBar([...Array(14).fill(6), 0, 0], 6), { steps: 14, beats: [0, 4, 8, 12] });
  assert.deepEqual(grooveBar([...Array(12).fill(6), 0, 0, 0, 0], 6), { steps: 12, beats: [0, 4, 8] });
  assert.equal(bounceFrameCount(48000, 90, 1, 14), 48000 * 14 * 60 / 90 / 4);
  phrase(0, () => true);
  phrase(1, () => true);
  pc.setGrooveRows(2, [...Array(10).fill(6), 0, 0, 0, 0, 0, 0]);
  pc.setPhraseGroove(1, 2);
  song([...Array(14).fill(6), 0, 0]);
  const ask = async (queueAt, askAt) => {
    let got = null;
    await play(4, { at: [[queueAt, (engine) => engine.queuePattern(1)], [askAt, (engine) => { got = engine.barsAhead(context.currentTime + 0.1, 2); }]] });
    return got;
  };
  const early = await ask(1, 1.5);
  assert.deepEqual([Math.round((early.time - START) / STEP), early.steps], [14, 20], 'the new phrase comes in on the line');
  const late = await ask(0.08 + 13.2 * STEP, 0.08 + 13.3 * STEP);
  assert.deepEqual([Math.round((late.time - START) / STEP), late.steps], [14, 24], 'too late for that line: one more bar of the old one');
  pc.setPhraseGroove(1, null);
  pc.setGrooveRows(2, [6, 6]);
  song([6, 6]);
});

test('the screens know how many rows a track plays before a HOP sends it round', () => {
  const rows = (...hops) => { const steps = Array.from({ length: 16 }, () => ({ note: '---', instrumentId: null })); hops.forEach(([row, value, extra]) => Object.assign(steps[row], { fx: 'HOP', fxValue: value }, extra)); return rowsPlayed(steps); };
  assert.equal(rows(), 16);
  assert.equal(rows([12, 0]), 12);
  assert.equal(rows([12, 0xff]), 12);
  assert.equal(rows([12, 0, { trig: { cycleCondition: '1:2' } }]), 16, 'it hops only sometimes');
  assert.equal(rows([4, 12]), 16, 'it leads past itself');
  assert.equal(rows([4, 12], [8, 0]), 16);
});

// ---- Older projects.
const step = (values = {}) => ({ note: '---', instrumentId: null, ...values });
const hit = (instrumentId, values = {}) => step({ note: 'C-4', instrumentId, velocity: 100, ...values });
function older(length, build, extra = {}) {
  const project = structuredClone(pc.getState());
  project.settings.commandSet = 'm8-v5';
  const stored = Math.ceil(length / 16) * 16;
  project.tracker.patterns = [{
    id: 4, name: 'Old', length, ...extra,
    tracks: Array.from({ length: 8 }, (_, id) => ({ id, steps: Array.from({ length: stored }, (_, row) => build(id, row) ?? step()) })),
  }];
  project.settings.activePatternIndex = 0;
  return project;
}
const rowOf = (pattern, track, row) => Object.fromEntries(Object.entries(pattern.tracks[track].steps[row]).filter(([, value]) => value !== undefined && value !== ''));

test('older projects: a 64-step phrase becomes four, in order, with its groove, seed and POCKET', () => {
  const project = older(64, (track, row) => (track === 2 ? hit(32 + (row % 16), { velocity: 1 + row }) : undefined), { groove: 3 });
  project.tracker.patterns[0].tracks[2].pocket = { swing: 58 };
  project.tracker.patterns.push({ ...structuredClone(project.tracker.patterns[0]), id: 9, name: 'Second', length: 16, tracks: project.tracker.patterns[0].tracks.map(({ id, steps }) => ({ id, steps: structuredClone(steps.slice(0, 16)) })) });
  pc.importProjectJson(project);
  const { patterns } = pc.getState().tracker;
  assert.deepEqual(patterns.map(({ id, name, length, groove }) => [id, name, length, groove]), [[4, 'Old', 16, 3], [9, 'Second', 16, 3], [10, 'Old (part 2)', 16, 3], [11, 'Old (part 3)', 16, 3], [12, 'Old (part 4)', 16, 3]]);
  [0, 2, 3, 4].forEach((index, page) => {
    assert.deepEqual(patterns[index].tracks[2].steps.map(({ velocity }) => velocity), Array.from({ length: 16 }, (_, row) => page * 16 + row + 1));
    assert.deepEqual(patterns[index].tracks[2].pocket, { swing: 58 });
  });
  assert.equal(pc.getState().settings.commandSet, 'm8-v7');
  const once = structuredClone(pc.getState());
  pc.importProjectJson(structuredClone(once));
  assert.deepEqual(pc.getState().tracker, once.tracker, 'converted once');
});

test('older projects: a METER and a LOOP become HOP 00, and play as they did', async () => {
  const project = older(14, (track, row) => (track < 2 && row === 0 ? hit(track * 16) : undefined), { meter: [{ sig: '7/8' }] });
  project.tracker.patterns[0].tracks[1].loop = 5;
  project.settings.defaultGroove = 0;
  project.settings.grooves = undefined;
  pc.importProjectJson(project);
  const [pattern] = pc.getState().tracker.patterns;
  assert.deepEqual(rowOf(pattern, 0, 14), { note: '---', instrumentId: null, fx: 'HOP', fxValue: 0 });
  assert.deepEqual(rowOf(pattern, 1, 5), { note: '---', instrumentId: null, fx: 'HOP', fxValue: 0 });
  assert.equal('meter' in pattern || 'loop' in pattern.tracks[1], false);
  const of = await play(8);
  assert.deepEqual(of('A1').slice(0, 4), [0, 84, 168, 252]);
  assert.deepEqual(of('B1').slice(0, 4), [0, 30, 60, 90]);
  // A LOOP in a longer phrase goes round in each of its parts.
  const long = older(32, (track, row) => (track === 0 ? hit(0, { velocity: 1 + row }) : undefined));
  long.tracker.patterns[0].tracks[0].loop = 12;
  long.tracker.patterns[0].tracks[1].loop = 20;
  pc.importProjectJson(long);
  const parts = pc.getState().tracker.patterns;
  assert.deepEqual(parts.map((part) => [rowOf(part, 0, 12).fx, rowOf(part, 0, 11).velocity]), [['HOP', 12], ['HOP', 12]]);
  assert.deepEqual(parts.map((part) => part.tracks[1].steps.findIndex(({ fx }) => fx === 'HOP')), [-1, 4]);
});

test('older projects: a HOP that played its own row first moves a row down, so the beat stays', async () => {
  const project = older(16, (track, row) => {
    if (track === 0) return hit(0, row === 11 ? { fx: 'BND', fxValue: 3, fx2: 'HOP', fx2Value: 0 } : row === 12 ? { fx2: 'RET', fx2Value: 3, fx3: 'CHA', fx3Value: 8 } : {});
    if (track === 1) return row === 15 ? hit(16, { fx: 'HOP', fxValue: 0 }) : undefined;
    if (track === 2) return row === 15 ? hit(32, { fx: 'HOP', fxValue: 0xff }) : undefined;
    if (track === 3) return row === 3 ? hit(48, { fx: 'NTH', fxValue: 1, fx2: 'HOP', fx2Value: 0 }) : undefined;
    return undefined;
  });
  pc.importProjectJson(project);
  const [pattern] = pc.getState().tracker.patterns;
  assert.deepEqual([rowOf(pattern, 0, 11).fx, rowOf(pattern, 0, 11).fx2], ['BND', undefined]);
  assert.deepEqual([rowOf(pattern, 0, 12).fx, rowOf(pattern, 0, 12).fx2, rowOf(pattern, 0, 12).fx3], ['HOP', 'RET', undefined], 'a free FX, and no CHA to hold it back');
  assert.equal(rowOf(pattern, 1, 15).fx, undefined, 'HOP 00 on the last row does what the end does');
  assert.equal(rowOf(pattern, 2, 15).fxValue, 0xff);
  assert.equal(rowOf(pattern, 3, 3).fx2, 'HOP', 'one that hops only sometimes stays');
  const of = await play(5);
  assert.deepEqual(of('A1').slice(0, 26), Array.from({ length: 26 }, (_, at) => at * 6));
});
