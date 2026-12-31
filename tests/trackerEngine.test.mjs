import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { GRID_URL, GROOVES_URL, HALF_TIME_URL, POCKET_URL, SONG_GRID_URL } from './helpers/timingGridModule.mjs';
import { withGrid } from './helpers/timingGridModule.mjs';

const moduleUrl = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;

// The groove presets test went with the presets (Stage 6 step 3b-1, owner: no groove presets of any kind);
// M8 grooves are covered in tests/grooves.test.mjs.

test('lookahead schedules on the audio clock, records microtiming and cancels future notes', async () => {
  const calls = [];
  const metronomeCalls = [];
  const context = { currentTime: 12.5, state: 'running' };
  let interval;
  let cancelled = 0;
  let resolveStart;
  globalThis.window = {
    setInterval(callback, delay) { interval = { callback, delay }; return 1; },
    clearInterval() { interval = undefined; },
  };
  globalThis.trackerTestAudio = {
    initialize: () => Promise.resolve(context),
    getContext: () => context,
    stopAllVoices() {},
    scheduleMetronomeClick: (...args) => metronomeCalls.push(args),
    cancelMetronomeClicks() {},
  };
  globalThis.trackerTestBridge = {
    scheduleStep: (...args) => calls.push(args),
    getStepCount: () => 2,
    cancelPending: () => { cancelled++; },
  };
  globalThis.trackerTestProject = {
    getState: () => ({
      settings: { activePatternIndex: 0 },
      tracker: {
        patterns: [16, 16].map((length) => ({
          length,
          tracks: Array.from({ length: 8 }, (_, id) => ({
            id,
            steps: Array.from({ length }, () => ({})),
          })),
        })),
      },
    }),
  };

  try {
    const poolSource = withGrid(ts.transpileModule(
      await readFile(new URL('../src/fx/VoiceFxPool.ts', import.meta.url), 'utf8'),
      { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
    ).outputText);
    const fxSource = ts.transpileModule(
      await readFile(new URL('../src/fx/fxEngine.ts', import.meta.url), 'utf8'),
      { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
    ).outputText.replace("'./VoiceFxPool'", `'${moduleUrl(poolSource)}'`).replace("'../tracker/timingGrid'", `'${GRID_URL}'`);
    const { rmxStepIndex } = await import(moduleUrl(fxSource));
    assert.deepEqual([15, 16, 17, 18, 19].map((step) => rmxStepIndex(step, 15, 16, 4)), [15, 0, 1, 2, 15]);
    assert.deepEqual([31, 32, 33].map((step) => rmxStepIndex(step, 31, 32, 2)), [31, 0, 31]);
    const stepTypesSource = ts.transpileModule(
      await readFile(new URL('../src/tracker/stepTypes.ts', import.meta.url), 'utf8'),
      { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
    ).outputText;
    const trigSource = ts.transpileModule(
      await readFile(new URL('../src/tracker/trigEvaluator.ts', import.meta.url), 'utf8'),
      { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
    ).outputText.replace("'./stepTypes'", `'${moduleUrl(stepTypesSource)}'`);
    const source = ts.transpileModule(
      await readFile(new URL('../src/tracker/trackerEngine.ts', import.meta.url), 'utf8'),
      { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
    ).outputText
      .replace("'./trackerBridge'", `'${moduleUrl('export const trackerBridge = globalThis.trackerTestBridge;')}'`)
      .replace("'./grooves'", `'${GROOVES_URL}'`)
      .replace("'./halfTime'", `'${HALF_TIME_URL}'`)
      .replace("'./songGrid'", `'${SONG_GRID_URL}'`)
      .replace("'./pocket'", `'${POCKET_URL}'`)
      .replace("'./timingGrid'", `'${GRID_URL}'`)
      .replace("'./trigEvaluator'", `'${moduleUrl(trigSource)}'`)
      .replace("'../audio/audioEngine'", `'${moduleUrl('export const audioEngine = globalThis.trackerTestAudio;')}'`)
      .replace("'../fx/fxEngine'", `'${moduleUrl(fxSource)}'`)
      .replace("'../project/projectController'", `'${moduleUrl('export const projectController = globalThis.trackerTestProject;')}'`);
    const { TrackerEngine } = await import(moduleUrl(source));
    const tracker = new TrackerEngine(120);
    const steps = [];
    const patterns = [];
    tracker.setMetronome(true);
    tracker.setCallbacks((step) => steps.push(step), () => {}, (index) => patterns.push(index));
    await tracker.start();
    assert.equal(interval.delay, 25);
    assert.deepEqual(calls.map(([step]) => step), [0]);
    assert.ok(Math.abs(calls[0][1] - 12.58) < 1e-8);
    assert.equal(calls[0][2], 0.125);
    assert.deepEqual(metronomeCalls, [[12.58, 0.15, true]]);
    assert.equal(tracker.recordPosition(12.55), null);
    assert.deepEqual(tracker.recordPosition(12.58 + 0.125 * 0.7), { step: 1, subTickOffset: -14, patternIndex: 0, rowUnits: [48, 48, 48], gridStep: 1, near: [14, 15, 0, 1, 2, 3, 4] }); // MTT since 3c (was -2 eighths): -0.3 step; 1/8 ticks since groove parity A2 (same on a straight row)
    context.currentTime = 12.56;
    interval.callback();
    assert.deepEqual(calls.map(([step]) => step), [0, 1]);
    context.currentTime = 12.71;
    interval.callback();
    assert.equal(steps.at(-1), 1);
    assert.deepEqual(calls.map(([step]) => step), [0, 1, 2]);
    assert.equal(tracker.startRmx('B', 1), true);
    context.currentTime = 12.84;
    interval.callback();
    assert.deepEqual(calls.at(-1)[3], { stepIndex: 1, firstTrack: 4, lastTrack: 7, trackSteps: [3, 3, 3, 3, 1, 1, 1, 1] }, 'tracks 5-8 repeat step 1');
    tracker.stopRmx();
    context.currentTime = 12.96;
    interval.callback();
    assert.equal(calls.at(-1)[3], undefined, 'release resumes the unscheduled forward playhead');
    tracker.queuePattern(1);
    context.currentTime = 14.45;
    interval.callback();
    const boundary = calls.find((call) => call[4] === 1);
    assert.equal(boundary[0], 0);
    assert.ok(Math.abs(boundary[1] - 14.58) < 1e-8);
    assert.equal(boundary[5], true);
    assert.deepEqual(patterns, [], 'project changes only when the boundary is heard');
    context.currentTime = 14.581;
    interval.callback();
    assert.deepEqual(patterns, [1]);
    assert.deepEqual(tracker.recordPosition(14.581), { step: 0, subTickOffset: 0, patternIndex: 1, rowUnits: [48, 48, 48], gridStep: 0, near: [13, 14, 15, 0, 1, 2, 3] });
    const beforeJump = calls.length;
    context.currentTime = 20;
    interval.callback();
    assert.ok(calls.length - beforeJump < 4, 'missed steps must not be replayed as a burst');
    tracker.stop();
    assert.equal(interval, undefined);
    assert.equal(cancelled, 1);
    assert.equal(tracker.recordPosition(20), null);

    // M8 grooves (Stage 6 step 3b-1) replace the presets: the song groove 01 = 07 05 (58% swing) stands
    // in for the old 9-7 preset (8 eighths a step can't be written in M8 ticks).
    const plainState = globalThis.trackerTestProject.getState;
    const withGroove = (rows) => () => {
      const state = plainState();
      return { ...state, settings: { ...state.settings, defaultGroove: 1, grooves: [[6, 6], rows] } };
    };
    globalThis.trackerTestProject.getState = withGroove([7, 5]);
    const grooveTracker = new TrackerEngine(120);
    await grooveTracker.start();
    const longStepDuration = 7 * 60 / 120 / 24;
    assert.deepEqual(
      grooveTracker.recordPosition(grooveTracker.startTime + longStepDuration * 0.7),
      // Groove parity A2 (owner 2026-12-18): MTT counts fixed 1/8 ticks, so 2.1 ticks early is -17 (2.1 x 8) on
      // any row (was -20, 48ths of the 5-tick step). Row lengths: the 07 row before, this 05 row, the next 07.
      { step: 1, subTickOffset: -17, patternIndex: 0, rowUnits: [56, 40, 56], gridStep: 1, near: [14, 15, 0, 1, 2, 3, 4] },
    );
    grooveTracker.setMetronome(true);
    context.currentTime = grooveTracker.startTime + 0.36;
    grooveTracker.tick();
    assert.deepEqual(metronomeCalls.at(-1), [grooveTracker.startTime + 0.5, 0.15, false]);
    grooveTracker.stop();

    globalThis.trackerTestProject.getState = () => ({
      settings: { activePatternIndex: 0 },
      tracker: { patterns: [{ length: 16, tracks: Array.from({ length: 8 }, (_, id) => ({
        id, steps: Array.from({ length: 16 }, () => ({})),
      })) }] },
    });
    const longState = globalThis.trackerTestProject.getState;
    for (const rows of [[6, 6], [7, 5], [8, 4], [9, 3], [7, 7, 5, 5]]) {
      const preset = rows.map((value) => value.toString(16).padStart(2, '0')).join(' ');
      globalThis.trackerTestProject.getState = () => {
        const state = longState();
        return { ...state, settings: { ...state.settings, defaultGroove: 1, grooves: [[6, 6], rows] } };
      };
      const positions = [];
      const clock = new TrackerEngine(120);
      clock.setCallbacks(() => {}, () => {}, undefined, (step, subtick) => positions.push([step, subtick]));
      context.currentTime = 100;
      await clock.start();
      const start = clock.startTime;
      let elapsed = 0;
      for (let step = 0; step < 64; step++) {
        const duration = rows[step % rows.length] / 24 * 0.5;
        context.currentTime = start + elapsed + duration * 0.3;
        clock.tick();
        assert.deepEqual(positions.at(-1), [step % 16, 2], `${preset} step ${step}`);
        if (step % 16 === 0) assert.ok(Math.abs(elapsed - step / 16 * 2) < 1e-8);
        elapsed += duration;
      }
      assert.ok(Math.abs(elapsed - 8) < 1e-8, `${preset} four bars`);
      context.currentTime = start + elapsed + 0.001;
      clock.tick();
      assert.deepEqual(positions.at(-1), [0, 0], `${preset} phrase wrap`);
      clock.pause();
      await clock.resume();
      clock.stop();
    }

    globalThis.trackerTestAudio.initialize = () => new Promise((resolve) => { resolveStart = resolve; });
    const pending = tracker.start();
    tracker.stop();
    resolveStart(context);
    await pending;
    assert.equal(interval, undefined);
  } finally {
    delete globalThis.trackerTestAudio;
    delete globalThis.trackerTestBridge;
    delete globalThis.trackerTestProject;
    delete globalThis.window;
  }
});
