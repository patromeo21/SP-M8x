import test from 'node:test';
import assert from 'node:assert/strict';

import { audioEngine } from '../src/audio/audioEngine.js';
import { projectController } from '../src/project/projectController.js';
import { TrackerBridge, noteToSemitoneOffset } from '../src/tracker/trackerBridge.js';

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
  assert.equal(noteToSemitoneOffset('C-999999999999999999999999999999999999999999999999999999999999'), 0);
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
    sampler: { pads: { PAD_1: { volume: 1, chokeGroup: null } } },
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
    assert.equal(calls[0].padId, 'PAD_1');
    assert.equal(calls[0].options.semitoneOffset, 5);
  } finally {
    audioEngine.getContext = originalGetContext;
    audioEngine.getPadBuffer = originalGetPadBuffer;
    audioEngine.triggerPad = originalTriggerPad;
    projectController.getState = originalGetState;
  }
});