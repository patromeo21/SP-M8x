
import test from 'node:test';
import assert from 'node:assert/strict';

import { build } from 'esbuild';

// The sources are TypeScript, so bundle one entry that re-exports the real
// singletons together. The tests patch audioEngine/projectController methods,
// so all three must come from the same bundle to share module instances.
globalThis.window ??= {};
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const bundle = await build({
  stdin: {
    contents: [
      "export { audioEngine } from './src/audio/audioEngine.ts';",
      "export { projectController } from './src/project/projectController.ts';",
      "export { TrackerBridge, noteToSemitoneOffset, trackerBridge } from './src/tracker/trackerBridge.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node',
});
const {
  audioEngine,
  projectController,
  TrackerBridge,
  noteToSemitoneOffset,
  trackerBridge,
} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

function createMockBuffer(length = 4410, sampleRate = 44100) {
  return {
    length,
    sampleRate,
    duration: length / sampleRate,
    numberOfChannels: 1,
    getChannelData: () => new Float32Array(length),
  };
}

test('noteToSemitoneOffset parses natural notes with hyphen placeholders and octaves relative to C4', () => {
  assert.equal(noteToSemitoneOffset('C-4'), 0);
  assert.equal(noteToSemitoneOffset('D-4'), 2);
  assert.equal(noteToSemitoneOffset('E-4'), 4);
  assert.equal(noteToSemitoneOffset('C-3'), -12);
  assert.equal(noteToSemitoneOffset('C-5'), 12);
});

test('noteToSemitoneOffset preserves sharps, flats in NOTE_SEMITONES, and sentinels', () => {
  assert.equal(noteToSemitoneOffset('C#4'), 1);
  assert.equal(noteToSemitoneOffset('F#4'), 6);
  assert.equal(noteToSemitoneOffset('Bb3'), -2);
  assert.equal(noteToSemitoneOffset('Eb4'), 3);
  assert.equal(noteToSemitoneOffset('---'), 0);
  assert.equal(noteToSemitoneOffset('OFF'), 0);
  assert.equal(noteToSemitoneOffset(''), 0);
});

test('noteToSemitoneOffset keeps negative relative semitone offsets negative and handles invalid strings safely', () => {
  assert.equal(noteToSemitoneOffset('-12'), -12);
  assert.equal(noteToSemitoneOffset('-5'), -5);
  assert.equal(noteToSemitoneOffset('-1'), -1);
  assert.equal(noteToSemitoneOffset('INVALID'), 0);
  assert.equal(noteToSemitoneOffset('H-4'), 0);
  assert.equal(noteToSemitoneOffset('C--2'), 0);
});

test('TrackerBridge.triggerEvent adds pad pitch to D-4 so D-4 + pad pitch +3 equals +5', () => {
  const originalGetContext = audioEngine.getContext;
  const originalGetPadBuffer = audioEngine.getPadBuffer;
  const originalTriggerPad = audioEngine.triggerPad;
  const originalGetState = projectController.getState;

  const calls = [];
  const buffer = createMockBuffer();

  audioEngine.getContext = () => ({
    currentTime: 10,
    sampleRate: 44100,
  });

  audioEngine.getPadBuffer = () => buffer;

  audioEngine.triggerPad = (padId, options) => {
    calls.push({ padId, options });
    return 'voice-1';
  };

  projectController.getState = () => ({
    sampler: {
      pads: {
        A2: {
          volume: 1,
          chokeGroup: null,
        },
      },
    },
    tracker: {
      patterns: [],
      tables: [],
    },
    settings: {
      activePatternIndex: 0,
    },
  });

  try {
    const bridge = new TrackerBridge();

    bridge.setPadSettingsProvider(() => ({
      buffer,
      startPct: 0,
      endPct: 100,
      pitch: 3,
      playbackMode: 'one-shot',
    }));

    bridge.triggerEvent(
      {
        note: 'D-4',
        instrumentId: 1,
        velocity: 127,
      },
      10.1,
      0,
      undefined,
      0.125,
      false,
      0,
    );

    assert.equal(calls.length, 1);
    assert.equal(calls[0].padId, 'A2');
    assert.equal(calls[0].options.semitoneOffset, 5);
  } finally {
    audioEngine.getContext = originalGetContext;
    audioEngine.getPadBuffer = originalGetPadBuffer;
    audioEngine.triggerPad = originalTriggerPad;
    projectController.getState = originalGetState;
  }
});

test('TrackerBridge schedules slice ranges, subTickOffset, overdue gating, table modulation, OFF/cancelPending gate release, and RMX scope', () => {
  const originalGetContext = audioEngine.getContext;
  const originalGetPadBuffer = audioEngine.getPadBuffer;
  const originalTriggerPad = audioEngine.triggerPad;
  const originalReleaseTrackGated = audioEngine.releaseTrackGatedVoicesAt;
  const originalReleaseGatedVoice = audioEngine.releaseGatedVoice;
  const originalGetState = projectController.getState;

  const context = {
    currentTime: 1,
    state: 'running',
    sampleRate: 100,
  };

  const triggered = [];
  const releases = [];
  const gatedVoiceReleases = [];
  const buffer = createMockBuffer(200, 100);

  // Track 0 steps:
  // Step 0: D-4 (+2 + pad pitch 3 = +5), subTickOffset -2.
  // Scheduled time: 1.2 + (-2 * 0.125) / 8 = 1.16875.
  // Table ID 1 -> voice-1.
  // Step 1: E-4 (+4 + pad pitch 3 = +7), FX DL (80) -> voice-3.
  // Step 2: C-4 (0 + pad pitch 3 = +3), sliceIndex 1.
  // Slice frames [10, 30] -> [0.1s, 0.3s].
  // Step 3: OFF -> releases gated voices on track 0 for A1 at 1.575.
  // Step 4: G#4 (+8 + pad pitch 3 = +11).

  const steps = Array.from(
    { length: 16 },
    () => ({ instrumentId: null, note: '---' }),
  );

  steps[0] = {
    instrumentId: 0,
    note: 'D-4',
    velocity: 64,
    tableId: 1,
    subTickOffset: -2,
  };

  steps[1] = {
    instrumentId: 0,
    note: 'E-4',
    fx: 'DL',
    fxValue: 80,
  };

  steps[2] = {
    instrumentId: 0,
    note: 'C-4',
    sliceIndex: 1,
  };

  steps[3] = {
    instrumentId: 0,
    note: 'OFF',
  };

  steps[4] = {
    instrumentId: 0,
    note: 'G#4',
  };

  // Track 1:
  // Step 0: C-4 (+3 after pad pitch) -> voice-2.
  // Step 2: D-4 (+5 after pad pitch).
  // Step 4: F#4 (+9 after pad pitch) -> voice-5.
  const otherSteps = Array.from(
    { length: 16 },
    () => ({ instrumentId: null, note: '---' }),
  );

  otherSteps[0] = {
    instrumentId: 0,
    note: 'C-4',
  };

  otherSteps[2] = {
    instrumentId: 0,
    note: 'D-4',
  };

  otherSteps[4] = {
    instrumentId: 0,
    note: 'F#4',
  };

  // Table 1 modulation across subticks 0..7 for stepIndex 0.
  // Step duration = 0.125; subtick duration = 0.015625.
  // Sub 0: offset 0, pitch +12, volume 64/127.
  // Sub 2: offset 0.0390625, pitch -2.
  const tableSteps = Array.from(
    { length: 128 },
    () => ({ pitch: null, volume: null }),
  );

  tableSteps[0] = {
    pitch: 12,
    volume: 64,
  };

  tableSteps[2] = {
    pitch: -2,
    volume: null,
    subTickOffset: 4,
  };

  audioEngine.getContext = () => context;
  audioEngine.getPadBuffer = () => buffer;

  audioEngine.triggerPad = (padId, options) => {
    triggered.push({ padId, options });
    return `voice-${triggered.length}`;
  };

  audioEngine.releaseTrackGatedVoicesAt = (...args) => {
    releases.push(args);
  };

  audioEngine.releaseGatedVoice = (...args) => {
    gatedVoiceReleases.push(args);
  };

  // Stage 4.1a: volume lives on the pad's instrument; choke group stays on the pad.
  projectController.getPadInstrument = () => ({ volume: 0.7, fineTune: 0, pan: 0 });
  projectController.getState = () => ({
    settings: {
      activePatternIndex: 0,
    },

    sampler: {
      pads: {
        A1: {
          chokeGroup: 2,
        },
      },
    },

    tracker: {
      patterns: [
        {
          length: 16,
          tracks: [
            {
              id: 0,
              steps,
            },
            {
              id: 1,
              steps: otherSteps,
            },
          ],
        },
      ],

      tables: [
        {
          id: 1,
          steps: tableSteps,
        },
      ],
    },
  });

  try {
    trackerBridge.setPadSettingsProvider(() => ({
      buffer,
      startPct: 25,
      endPct: 75,
      pitch: 3,
      playbackMode: 'gate',
      sliceMarkers: [10, 30, 60],
    }));

    // Overdue event:
    // shiftedTime = 0.5.
    // Current time - step duration = 0.875.
    // Event must be skipped.
    trackerBridge.scheduleStep(
      0,
      0.5,
      0.125,
      undefined,
      0,
      false,
      new Set([0]),
    );

    assert.equal(triggered.length, 0);

    // 1. Step 0 across tracks 0 and 1.
    // Produces voice-1 and voice-2.
    trackerBridge.scheduleStep(
      0,
      1.2,
      0.125,
      undefined,
      0,
      false,
      new Set([0, 1]),
    );

    // 2. Step 1 on track 0.
    // Produces voice-3 and replaces gate voice-1.
    trackerBridge.scheduleStep(
      1,
      1.325,
      0.125,
      undefined,
      0,
      false,
      new Set([0]),
    );

    // 3. Step 4 with RMX scope:
    // Track 0 uses RMX step 2 -> voice-4.
    // Track 1 remains on ordinary step 4 -> voice-5.
    trackerBridge.scheduleStep(
      4,
      1.45,
      0.125,
      {
        stepIndex: 2,
        firstTrack: 0,
        lastTrack: 0,
      },
      0,
      false,
      new Set([0, 1]),
    );

    // 4. Step 3 OFF releases track 0's gated voice.
    trackerBridge.scheduleStep(
      3,
      1.575,
      0.125,
      undefined,
      0,
      false,
      new Set([0]),
    );

    assert.equal(triggered.length, 5);

    // voice-1: track 0, step 0.
    // D-4 + pad pitch 3 = +5.
    // Subtick timing = 1.16875.
    // Sample range = 0.5..1.5 seconds.
    assert.equal(triggered[0].padId, 'A1');
    assert.equal(triggered[0].options.trackIndex, 0);
    assert.ok(
      Math.abs(triggered[0].options.scheduledTime - 1.16875) < 1e-8,
    );
    assert.equal(triggered[0].options.semitoneOffset, 5);
    assert.equal(triggered[0].options.volume, 64 / 127);
    assert.equal(triggered[0].options.sliceStart, 0.5);
    assert.equal(triggered[0].options.sliceEnd, 1.5);

    // Added Stage 1.2 assertions:
    // Confirm instrument volume and pad choke-group settings reach the audio engine.
    assert.equal(triggered[0].options.padVolume, 0.7);
    assert.equal(triggered[0].options.chokeGroup, 2);

    assert.deepEqual(
      triggered[0].options.modulation,
      [
        {
          offset: 0,
          semitoneOffset: 12,
          volume: 64 / 127,
        },
        {
          offset: 0.0390625,
          semitoneOffset: -2,
        },
      ],
    );

    // voice-2: track 1, step 0.
    // C-4 + pad pitch 3 = +3.
    assert.equal(triggered[1].padId, 'A1');
    assert.equal(triggered[1].options.trackIndex, 1);
    assert.equal(triggered[1].options.semitoneOffset, 3);

    // voice-3: track 0, step 1.
    // E-4 + pad pitch 3 = +7; FX DL 80.
    assert.equal(triggered[2].padId, 'A1');
    assert.equal(triggered[2].options.trackIndex, 0);
    assert.equal(triggered[2].options.semitoneOffset, 7);
    assert.deepEqual(
      triggered[2].options.fx,
      {
        code: 'DL',
        value: 80,
      },
    );

    // voice-4: track 0 inside RMX scope.
    // Uses RMX stepIndex 2.
    // C-4 + pad pitch 3 = +3.
    // Slice range = 0.1..0.3 seconds.
    assert.equal(triggered[3].padId, 'A1');
    assert.equal(triggered[3].options.trackIndex, 0);
    assert.equal(triggered[3].options.semitoneOffset, 3);
    assert.equal(triggered[3].options.sliceStart, 0.1);
    assert.equal(triggered[3].options.sliceEnd, 0.3);

    // voice-5: track 1 outside RMX scope.
    // Uses ordinary stepIndex 4.
    // F#4 + pad pitch 3 = +9.
    assert.equal(triggered[4].padId, 'A1');
    assert.equal(triggered[4].options.trackIndex, 1);
    assert.equal(triggered[4].options.semitoneOffset, 9);

    // Step 3 OFF releases gated voices on track 0 for A1 at 1.575.
    assert.deepEqual(
      releases,
      [
        ['A1', 0, 1.575],
      ],
    );

    // Gate voice replacements and OFF release the expected voices.
    assert.deepEqual(
      gatedVoiceReleases,
      [
        ['voice-1', 1],
        ['voice-3', 1],
        ['voice-2', 1],
        ['voice-4', 1],
      ],
    );

    // Current cancelPending() releases active gate voices.
    // It does not establish cancellation of every scheduled one-shot voice.
    // voice-5 remains active until cancelPending() is called.
    context.currentTime = 2.5;

    trackerBridge.cancelPending();

    assert.deepEqual(
      gatedVoiceReleases,
      [
        ['voice-1', 1],
        ['voice-3', 1],
        ['voice-2', 1],
        ['voice-4', 1],
        ['voice-5', 2.5],
      ],
    );

    // A subsequent OFF must not release voice-5 a second time.
    trackerBridge.scheduleStep(
      3,
      2.6,
      0.125,
      undefined,
      0,
      false,
      new Set([1]),
    );

    assert.equal(gatedVoiceReleases.length, 5);
  } finally {
    trackerBridge.setPadSettingsProvider(null);

    audioEngine.getContext = originalGetContext;
    audioEngine.getPadBuffer = originalGetPadBuffer;
    audioEngine.triggerPad = originalTriggerPad;
    audioEngine.releaseTrackGatedVoicesAt = originalReleaseTrackGated;
    audioEngine.releaseGatedVoice = originalReleaseGatedVoice;

    projectController.getState = originalGetState;
  }
});
