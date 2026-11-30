import test from 'node:test';
import assert from 'node:assert/strict';

import { audioEngine } from '../src/audio/audioEngine.js';
import { projectController } from '../src/project/projectController.js';
import { TrackerBridge, noteToSemitoneOffset, trackerBridge } from '../src/tracker/trackerBridge.js';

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

  audioEngine.getContext = () => ({ currentTime: 10, sampleRate: 44100 });
  audioEngine.getPadBuffer = () => buffer;
  audioEngine.triggerPad = (padId, options) => {
    calls.push({ padId, options });
    return 'voice-1';
  };
  projectController.getState = () => ({
    sampler: { pads: { A2: { volume: 1, chokeGroup: null } } },
    tracker: { patterns: [], tables: [] },
    settings: { activePatternIndex: 0 },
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
      { note: 'D-4', instrumentId: 1, velocity: 127 },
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

test('TrackerBridge schedules slice ranges, subTickOffset, table modulation, OFF release, and RMX scope', () => {
  const originalGetContext = audioEngine.getContext;
  const originalGetPadBuffer = audioEngine.getPadBuffer;
  const originalTriggerPad = audioEngine.triggerPad;
  const originalReleaseTrackGated = audioEngine.releaseTrackGatedVoicesAt;
  const originalReleaseGatedVoice = audioEngine.releaseGatedVoice;
  const originalGetState = projectController.getState;

  const triggered = [];
  const releases = [];
  const gatedVoiceReleases = [];
  const buffer = createMockBuffer(200, 100);

  // Track 0 steps:
  // step 0: D-4 (+2 + pad pitch 3 = +5), subTickOffset -2 -> 1.2 + (-2 * 0.125)/8 = 1.16875, tableId 1 -> voice-1
  // step 1: E-4 (+4 + pad pitch 3 = +7), fx DL (80) -> voice-3
  // step 2: C-4 (0 + pad pitch 3 = +3), sliceIndex 1 -> frames [10, 30] -> [0.1s, 0.3s] at sampleRate 100 -> voice-4
  // step 3: OFF -> releases gated voices on track 0 for A1 at 1.575 and stops active gate voice on 0:A1
  // step 4: G#4 (+8 + pad pitch 3 = +11) -> ordinary step 4 when RMX scope overrides to step 2
  const steps = Array.from({ length: 16 }, () => ({ instrumentId: null, note: '---' }));
  steps[0] = { instrumentId: 0, note: 'D-4', velocity: 64, tableId: 1, subTickOffset: -2 };
  steps[1] = { instrumentId: 0, note: 'E-4', fx: 'DL', fxValue: 80 };
  steps[2] = { instrumentId: 0, note: 'C-4', sliceIndex: 1 };
  steps[3] = { instrumentId: 0, note: 'OFF' };
  steps[4] = { instrumentId: 0, note: 'G#4' };

  // Track 1 steps:
  // step 0: C-4 (0 + pad pitch 3 = +3) -> voice-2 on track 1 during scheduleStep(0, ...)
  // step 2: D-4 (+2 + pad pitch 3 = +5) -> RMX-scoped step index 2 for track 0
  // step 4: F#4 (+6 + pad pitch 3 = +9) -> voice-5 on track 1 (outside RMX scope)
  const otherSteps = Array.from({ length: 16 }, () => ({ instrumentId: null, note: '---' }));
  otherSteps[0] = { instrumentId: 0, note: 'C-4' };
  otherSteps[2] = { instrumentId: 0, note: 'D-4' };
  otherSteps[4] = { instrumentId: 0, note: 'F#4' };

  // Table 1 modulation across subticks 0..7 for stepIndex 0 (stepDuration = 0.125 -> subTickSec = 0.015625):
  // sub 0: offset = 0, pitch: 12, volume: 64 (64 / 127)
  // sub 2: subTickOffset = 4 -> offset = 2 * 0.015625 + (4 * 0.015625)/8 = 0.03125 + 0.0078125 = 0.0390625, pitch: -2
  const tableSteps = Array.from({ length: 128 }, () => ({ pitch: null, volume: null }));
  tableSteps[0] = { pitch: 12, volume: 64 };
  tableSteps[2] = { pitch: -2, volume: null, subTickOffset: 4 };

  audioEngine.getContext = () => ({ currentTime: 1, state: 'running', sampleRate: 100 });
  audioEngine.getPadBuffer = () => buffer;
  audioEngine.triggerPad = (padId, options) => {
    triggered.push({ padId, options });
    return `voice-${triggered.length}`;
  };
  audioEngine.releaseTrackGatedVoicesAt = (...args) => releases.push(args);
  audioEngine.releaseGatedVoice = (...args) => gatedVoiceReleases.push(args);
  projectController.getState = () => ({
    settings: { activePatternIndex: 0 },
    sampler: { pads: { A1: { volume: 0.7, chokeGroup: 2 } } },
    tracker: {
      patterns: [
        {
          length: 16,
          tracks: [
            { id: 0, steps },
            { id: 1, steps: otherSteps },
          ],
        },
      ],
      tables: [{ id: 1, steps: tableSteps }],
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

    // 1. Step 0 across tracks 0 and 1 -> 2 triggers (voice-1 on track 0, voice-2 on track 1)
    trackerBridge.scheduleStep(0, 1.2, 0.125, undefined, 0, false, new Set([0, 1]));
    // 2. Step 1 on track 0 -> 1 trigger (voice-3 on track 0, fx DL 80); replaces gate voice-1 on 0:A1
    trackerBridge.scheduleStep(1, 1.325, 0.125, undefined, 0, false, new Set([0]));
    // 3. Step 4 with RMX scope { stepIndex: 2, firstTrack: 0, lastTrack: 0 } across tracks 0 and 1:
    //    - Track 0 inside RMX scope -> resolves steps[2] ('C-4' + pitch 3 = +3, slice 1 -> [0.1, 0.3]) -> voice-4, replacing voice-3 on 0:A1
    //    - Track 1 outside RMX scope -> resolves ordinary step 4 otherSteps[4] ('F#4' + pitch 3 = +9) -> voice-5, replacing voice-2 on 1:A1
    trackerBridge.scheduleStep(4, 1.45, 0.125, { stepIndex: 2, firstTrack: 0, lastTrack: 0 }, 0, false, new Set([0, 1]));
    // 4. Step 3 on track 0 -> 'OFF' release at 1.575; releases track gated voices and stops gate voice-4 on 0:A1
    trackerBridge.scheduleStep(3, 1.575, 0.125, undefined, 0, false, new Set([0]));

    assert.equal(triggered.length, 5);

    // triggered[0]: track 0, step 0 (D-4 + pitch 3 = +5, subTickOffset -2 -> 1.16875, startPct 25..endPct 75 -> 0.5..1.5)
    assert.equal(triggered[0].padId, 'A1');
    assert.equal(triggered[0].options.trackIndex, 0);
    assert.ok(Math.abs(triggered[0].options.scheduledTime - 1.16875) < 1e-8);
    assert.equal(triggered[0].options.semitoneOffset, 5);
    assert.equal(triggered[0].options.volume, 64 / 127);
    assert.equal(triggered[0].options.sliceStart, 0.5);
    assert.equal(triggered[0].options.sliceEnd, 1.5);
    assert.deepEqual(triggered[0].options.modulation, [
      { offset: 0, semitoneOffset: 12, volume: 64 / 127 },
      { offset: 0.0390625, semitoneOffset: -2 },
    ]);

    // triggered[1]: track 1, step 0 (C-4 + pitch 3 = +3)
    assert.equal(triggered[1].padId, 'A1');
    assert.equal(triggered[1].options.trackIndex, 1);
    assert.equal(triggered[1].options.semitoneOffset, 3);

    // triggered[2]: track 0, step 1 (E-4 + pitch 3 = +7, fx DL 80)
    assert.equal(triggered[2].padId, 'A1');
    assert.equal(triggered[2].options.trackIndex, 0);
    assert.equal(triggered[2].options.semitoneOffset, 7);
    assert.deepEqual(triggered[2].options.fx, { code: 'DL', value: 80 });

    // triggered[3]: track 0 inside RMX scope -> RMX stepIndex 2 (C-4 + pitch 3 = +3, slice 1 -> 0.1..0.3)
    assert.equal(triggered[3].padId, 'A1');
    assert.equal(triggered[3].options.trackIndex, 0);
    assert.equal(triggered[3].options.semitoneOffset, 3);
    assert.equal(triggered[3].options.sliceStart, 0.1);
    assert.equal(triggered[3].options.sliceEnd, 0.3);

    // triggered[4]: track 1 outside RMX scope -> ordinary stepIndex 4 (F#4 + pitch 3 = +9)
    assert.equal(triggered[4].padId, 'A1');
    assert.equal(triggered[4].options.trackIndex, 1);
    assert.equal(triggered[4].options.semitoneOffset, 9);

    // Step 3 'OFF' releases gated voices on track 0 for A1 at 1.575
    assert.deepEqual(releases, [['A1', 0, 1.575]]);

    // Gate voice replacements and 'OFF' release call releaseGatedVoice(voiceId, context.currentTime)
    assert.deepEqual(gatedVoiceReleases, [
      ['voice-1', 1],
      ['voice-3', 1],
      ['voice-2', 1],
      ['voice-4', 1],
    ]);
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