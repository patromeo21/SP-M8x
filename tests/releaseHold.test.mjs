// Fix 2026-12-15 (owner report: a GATE one-shot went quiet about half a step before its OFF / KIL):
// a release fade must start at the OFF, at the envelope's level there. This checks it against a model
// of the Web Audio automation timeline (spec rules for setValue, linear ramps, cancelScheduledValues and
// cancelAndHoldAtTime: a hold point is only inserted while a ramp is running).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = ts.transpileModule(await readFile(new URL('../src/audio/ahdsr.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const m = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

/** A spec-style AudioParam timeline (setValue and linear ramps are all the envelope uses). */
class ModelParam {
  constructor() { this.events = []; this.defaultValue = 1; }
  insert(event) { this.events.push(event); this.events.sort((a, b) => a.time - b.time); }
  setValueAtTime(value, time) { this.insert({ type: 'set', value, time }); }
  linearRampToValueAtTime(value, time) { this.insert({ type: 'linear', value, time }); }
  cancelScheduledValues(time) { this.events = this.events.filter((e) => e.time < time); }
  cancelAndHoldAtTime(time) {
    const after = this.events.find((e) => e.time > time);
    const held = this.valueAt(time);
    this.events = this.events.filter((e) => e.time <= time);
    // Spec: only a ramp running through `time` leaves a hold point; a set event or nothing leaves none.
    if (after && after.type === 'linear') this.insert({ type: 'linear', value: held, time });
  }
  valueAt(t) {
    let value = this.defaultValue;
    let previous = { time: 0, value: this.defaultValue };
    for (const e of this.events) {
      if (e.time <= t) {
        value = e.value;
        previous = e;
        continue;
      }
      if (e.type === 'linear') return previous.value + (e.value - previous.value) * ((t - previous.time) / (e.time - previous.time));
      return value;
    }
    return value;
  }
}

const envelope = { attackTime: 0.002, holdTime: 0, decayTime: 0.08, sustainLevel: 1, releaseTime: 0.03 };
const start = 10;
const off = start + 1.44; // OFF 30 at 83.4 BPM: 8 steps

function release(pin) {
  const gain = new ModelParam();
  m.scheduleAHDSR(gain, start, 1, envelope);
  pin(gain);
  gain.linearRampToValueAtTime(0, off + envelope.releaseTime);
  return gain;
}

test('the old hold let a note at full level fade across its whole length (the reported bug)', () => {
  const old = release((gain) => gain.cancelAndHoldAtTime(off));
  assert.ok(old.valueAt(off - 0.18) < 0.2, 'a step before the OFF the note was down to about a sixth (-16 dB)');
  assert.ok(old.valueAt(off - 0.09) < 0.1, 'half a step before it was under a tenth (-20 dB): it sounded cut');
});

test('pinning the level keeps the note at full volume right up to the OFF, then fades over RELEASE', () => {
  const fixed = release((gain) => m.pinEnvelopeLevel(gain, envelope, start, off));
  assert.equal(fixed.valueAt(off - 0.18), 1, 'full level half a step before');
  assert.equal(fixed.valueAt(off - 0.001), 1, 'full level right before the OFF');
  assert.ok(Math.abs(fixed.valueAt(off + 0.015) - 0.5) < 1e-9, 'half way through the 30 ms release');
  assert.equal(fixed.valueAt(off + 0.03), 0);
});

test('HOLD at max: the OFF during the hold still releases from full level', () => {
  const longHold = { ...envelope, holdTime: 2 };
  const gain = new ModelParam();
  m.scheduleAHDSR(gain, start, 1, longHold);
  m.pinEnvelopeLevel(gain, longHold, start, off);
  gain.linearRampToValueAtTime(0, off + 0.03);
  assert.equal(gain.valueAt(off - 0.18), 1);
  assert.equal(gain.valueAt(start + 2.5), 0, 'the old hold point and decay after the OFF are gone');
});

test('DECAY on: an OFF during the fade releases from the level it has reached', () => {
  const fading = { ...envelope, decayTime: 2, sustainLevel: 0 };
  const gain = new ModelParam();
  m.scheduleAHDSR(gain, start, 1, fading);
  m.pinEnvelopeLevel(gain, fading, start, start + 1.002);
  const expected = m.envelopeAt(fading, start, 1, start + 1.002).level;
  assert.ok(Math.abs(expected - 0.5) < 0.001, 'half way down a 2 s decay');
  assert.ok(Math.abs(gain.valueAt(start + 1.002) - expected) < 1e-9);
  assert.ok(Math.abs(gain.valueAt(start + 0.5) - m.envelopeAt(fading, start, 1, start + 0.5).level) < 1e-9, 'the decay before the OFF is untouched');
});
