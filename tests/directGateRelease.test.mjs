import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

test('Gate release follows the envelope release; the short fade stays available on request', async () => {
  const result = await build({
    entryPoints: ['src/audio/audioEngine.ts'], bundle: true, write: false, format: 'esm', platform: 'node',
  });
  const { audioEngine } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
  const makeVoice = () => {
    const calls = [];
    const gain = {
      value: 1,
      cancelAndHoldAtTime(time) { calls.push(['hold', time]); },
      cancelScheduledValues(time) { calls.push(['cancel', time]); },
      setValueAtTime(value, time) { calls.push(['set', value, time]); },
      linearRampToValueAtTime(value, time) { calls.push(['ramp', value, time]); },
    };
    const source = { stop(time) { calls.push(['stop', time]); } };
    return { gated: true, startTime: 1, generationId: 1, slot: { generationId: 1 }, gainNode: { gain }, source, envelope: { attackTime: 0.002, holdTime: 0, decayTime: 0.08, sustainLevel: 1, releaseTime: 2 }, calls };
  };
  audioEngine.ctx = { currentTime: 10 };
  const direct = makeVoice();
  const phrase = makeVoice();
  audioEngine.activeVoices.set('direct', direct);
  audioEngine.activeVoices.set('phrase', phrase);
  audioEngine.releaseGatedVoice('direct', 10);
  audioEngine.releaseGatedVoice('phrase', 10);
  // Since the release fix (2026-12-15) the level at the release is pinned (cancel + set) instead of
  // held, so the fade starts at the release and not at the end of the attack.
  assert.deepEqual(direct.calls, [['cancel', 10], ['set', 1, 10], ['ramp', 0, 12], ['stop', 12]], 'a live Gate tap releases over the instrument release (no 4 ms click)');
  assert.deepEqual(phrase.calls, [['cancel', 10], ['set', 1, 10], ['ramp', 0, 12], ['stop', 12]]);
  const short = makeVoice();
  audioEngine.activeVoices.set('short', short);
  audioEngine.releaseGatedVoice('short', 10, false);
  assert.deepEqual(short.calls, [['cancel', 10], ['set', 1, 10], ['ramp', 0, 10.004], ['stop', 10.004]], 'the explicit short fade is unchanged');
});
