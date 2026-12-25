import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { withGrid } from './helpers/timingGridModule.mjs';

const compile = async (path) => ts.transpileModule(
  await readFile(new URL(path, import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;
const asModuleUrl = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;

class AudioParamMock {
  value = 0;
  events = [];
  setValueAtTime(value, time) { this.events.push(['set', value, time]); this.value = value; }
  cancelScheduledValues(time) { this.events.push(['cancel', time]); }
  setTargetAtTime(value, time, constant) { this.events.push(['target', value, time, constant]); this.value = value; }
  cancelAndHoldAtTime(time) { this.events.push(['hold', time]); }
  linearRampToValueAtTime(value, time) { this.events.push(['linear', value, time]); this.value = value; }
  exponentialRampToValueAtTime(value, time) { this.events.push(['exponential', value, time]); this.value = value; }
  setValueCurveAtTime(values, time, duration) { this.events.push(['curve', Array.from(values), time, duration]); }
}

class NodeMock {
  connections = [];
  disconnected = false;
  connect(node) { this.connections.push(node); return node; }
  disconnect() { this.disconnected = true; }
}

class AudioContextMock {
  state = 'suspended';
  currentTime = 10;
  sampleRate = 44100;
  destination = new NodeMock();
  sources = [];
  oscillators = [];
  gains = [];
  delays = [];
  filters = [];
  rejectResume = true;
  async resume() {
    if (this.rejectResume) throw new Error('resume blocked');
    this.state = 'running';
  }
  createGain() {
    const node = Object.assign(new NodeMock(), { gain: new AudioParamMock() });
    this.gains.push(node);
    return node;
  }
  createDelay() {
    const node = Object.assign(new NodeMock(), { delayTime: new AudioParamMock() });
    this.delays.push(node);
    return node;
  }
  createBiquadFilter() {
    const node = Object.assign(new NodeMock(), { frequency: new AudioParamMock(), Q: new AudioParamMock(), detune: new AudioParamMock() });
    this.filters.push(node);
    return node;
  }
  createWaveShaper() { return new NodeMock(); }
  createOscillator() {
    const oscillator = Object.assign(new NodeMock(), { frequency: new AudioParamMock(), start() {} });
    this.oscillators.push(oscillator);
    return oscillator;
  }
  createDynamicsCompressor() {
    return Object.assign(new NodeMock(), {
      threshold: new AudioParamMock(), knee: new AudioParamMock(), ratio: new AudioParamMock(),
      attack: new AudioParamMock(), release: new AudioParamMock(),
    });
  }
  createChannelSplitter() { return new NodeMock(); }
  createAnalyser() { return Object.assign(new NodeMock(), { getFloatTimeDomainData(data) { data.fill(0); } }); }
  createStereoPanner() { return Object.assign(new NodeMock(), { pan: new AudioParamMock() }); }
  createBufferSource() {
    const node = Object.assign(new NodeMock(), {
      playbackRate: new AudioParamMock(),
      detune: new AudioParamMock(),
      start(...args) { this.startArgs = args; },
      stop(time) { this.stopTime = time; },
    });
    this.sources.push(node);
    return node;
  }
  async decodeAudioData(data) { this.decodedInput = data; return { duration: 2 }; }
}

// Stage 3.3 gain ownership: the envelope owns voiceGain; velocity, Table V and
// punch-in multiply on eventGain, so none of them overwrites the envelope.
async function loadEngine() {
  globalThis.window = { AudioContext: AudioContextMock };
  const cacheUrl = asModuleUrl(await compile('../src/audio/audioCache.ts'));
  const poolUrl = asModuleUrl(withGrid(await compile('../src/fx/VoiceFxPool.ts')));
  const fxUrl = asModuleUrl(withGrid(await compile('../src/fx/fxEngine.ts')).replace("'./VoiceFxPool'", `'${poolUrl}'`));
  const dspUrl = asModuleUrl(await compile('../src/fx/dspMath.ts'));
  const ahdsrUrl = asModuleUrl(await compile('../src/audio/ahdsr.ts'));
  const typesUrl = asModuleUrl(await compile('../src/types.ts'));
  const normalizeUrl = asModuleUrl(await compile('../src/audio/normalize.ts'));
  const modulationUrl = asModuleUrl(await compile('../src/audio/modulation.ts'));
  const source = (await compile('../src/audio/audioEngine.ts'))
    .replace("'./audioCache'", `'${cacheUrl}'`)
    .replace("'./ahdsr'", `'${ahdsrUrl}'`)
    .replace("'../types'", `'${typesUrl}'`)
    .replace("'./normalize'", `'${normalizeUrl}'`)
    .replace("'./modulation'", `'${modulationUrl}'`)
    .replace("'./performanceMutes'", `'${asModuleUrl(await compile('../src/audio/performanceMutes.ts'))}'`)
    .replace("'./trackMeters'", `'${asModuleUrl(await compile('../src/audio/trackMeters.ts'))}'`)
    .replace("'./masterMeters'", `'${asModuleUrl((await compile('../src/audio/masterMeters.ts'))
      .replace("'./trackMeters'", `'${asModuleUrl(await compile('../src/audio/trackMeters.ts'))}'`))}'`)
    .replace("'./voiceColour'", `'${asModuleUrl(await compile('../src/audio/voiceColour.ts'))}'`)
    .replace("'../fx/VoiceFxPool'", `'${poolUrl}'`)
    .replace("'../fx/fxEngine'", `'${fxUrl}'`)
    .replace("'../fx/sendDelay'", `'${asModuleUrl(await compile('../src/fx/sendDelay.ts'))}'`)
    .replace("'../fx/sidechain'", `'${asModuleUrl(withGrid(await compile('../src/fx/sidechain.ts')))}'`)
    .replace("'../fx/dspMath'", `'${dspUrl}'`);
  const { audioEngine } = await import(asModuleUrl(`${source}\n// gain ownership`));
  await audioEngine.initialize().catch(() => {});
  audioEngine.getContext().rejectResume = false;
  await audioEngine.initialize();
  return audioEngine;
}

test('envelope, Table V and punch-in write separate gain stages and multiply', async () => {
  try {
    const audioEngine = await loadEngine();
    const context = audioEngine.getContext();
    audioEngine.setPadBuffer('A1', { duration: 2 });
    const t = context.currentTime;
    const id = audioEngine.triggerPad('A1', {
      volume: 0.8,
      envelope: { attackTime: 0, holdTime: 0, decayTime: 0.1, sustainLevel: 0.5, releaseTime: 0.1 },
      // Step 6b: PM (punch mute) is retired; a retired PM that slips through changes nothing.
      punchIn: { code: 'PM' },
      modulation: [
        { offset: 0.05, volume: 0.5 },
        { offset: 0.1, punchIn: { code: 'OFF' } },
      ],
    });
    assert.ok(id);
    const slot = audioEngine.activeVoices.get(id).slot;
    const envelopeWrites = slot.voiceGain.gain.events.filter((event) => event[0] === 'set' || event[0] === 'linear');
    const rounded = (events) => events.map(([kind, value, time]) => [kind, Math.round(value * 1e4) / 1e4, Math.round((time - t) * 1e6) / 1e6]);
    // One envelope format (AHDSR, Stage 4.1c): a 1 ms anti-click attack, then decay to sustain.
    assert.deepEqual(rounded(envelopeWrites), [['set', 0.0001, 0], ['linear', 1, 0.001], ['linear', 0.5, 0.101]],
      'only the envelope writes the envelope stage, peaking at 1');
    const eventWrites = slot.eventGain.gain.events.filter((event) => event[0] === 'set');
    assert.deepEqual(eventWrites.map(([, gain, time]) => [Math.round(gain * 1000) / 1000, time]), [
      [0.8, t],
      [0.4, t + 0.05],
      [0.4, t + 0.1],
    ], 'velocity x Table V x punch-in: PM no longer mutes; OFF keeps velocity x Table V, not full level');
  } finally {
    delete globalThis.window;
  }
});

test('a voice whose stop throws still releases its filters, slot and listeners (Stage 3.9)', async () => {
  try {
    const audioEngine = await loadEngine();
    audioEngine.setPadBuffer('A1', { duration: 2 });
    let changes = 0;
    audioEngine.subscribeVoiceChanges(() => { changes++; });
    const id = audioEngine.triggerPad('A1', { loop: true });
    const voice = audioEngine.activeVoices.get(id);
    const { hpf, lpf } = audioEngine.voiceFilters.get(id);
    voice.source.stop = () => { throw new Error('stop failed'); };
    const changesBefore = changes;
    audioEngine.stopVoice(id);
    assert.equal(audioEngine.activeVoices.has(id), false);
    assert.equal(audioEngine.voiceFilters.has(id), false, 'filters are not left in the lookup map');
    assert.ok(hpf.disconnected && lpf.disconnected, 'filters are disconnected');
    assert.equal(audioEngine.slotOwners.has(voice.slot), false, 'slot is free for reuse');
    assert.ok(changes > changesBefore, 'listeners hear the voice end');
  } finally {
    delete globalThis.window;
  }
});

test('master volume sits after the character stage and meters read the true output (Stage 3.6)', async () => {
  try {
    const audioEngine = await loadEngine();
    const context = audioEngine.getContext();
    const input = audioEngine.masterInput;
    const volume = audioEngine.masterGain;
    assert.equal(input.gain.value, 0.8, 'fixed trim keeps the character stage colour of the old default');
    assert.ok(input.connections.includes(audioEngine.tubeWarmthGain), 'buses enter the character stage first');
    assert.equal(volume.connections.length, 1);
    const safety = volume.connections[0];
    assert.equal(safety, audioEngine.masterOutput, 'master volume feeds the safety clamp, the true output');
    assert.ok(safety.connections.includes(context.destination));
    assert.equal(safety.connections.length, 2, 'the safety clamp feeds the speakers and the meters');
    assert.equal(volume.connections.includes(audioEngine.tubeWarmthGain), false);
    const inputEvents = input.gain.events.length;
    audioEngine.setMasterVolume(0.3);
    assert.equal(volume.gain.value, 0.3, 'master volume changes level after the character stage');
    assert.equal(input.gain.events.length, inputEvents, 'master volume never changes the character stage input');
  } finally {
    delete globalThis.window;
  }
});

test('import normalization: peak to -12 dBFS (owner 2026-12-15 headroom; was -1), bounded, applied at the pad gain stage (Stage 3.5)', async () => {
  const { computeNormalizeGain, sanitizeNormalizeGain } = await import(asModuleUrl(await compile('../src/audio/normalize.ts')));
  const mono = (values) => ({ numberOfChannels: 1, getChannelData: () => new Float32Array(values) });
  const target = 10 ** (-12 / 20);
  assert.ok(Math.abs(computeNormalizeGain(mono([0, 0.5, -0.25])) - target / 0.5) < 1e-6, 'quiet sample is raised');
  assert.ok(Math.abs(computeNormalizeGain(mono([0, -1.2, 0.3])) - target / 1.2) < 1e-6, 'hot sample is lowered');
  assert.equal(computeNormalizeGain(mono([0, 0, 0])), 1, 'silence is left alone');
  assert.equal(computeNormalizeGain(mono([0, 0.001])), 16, 'boost is capped at +24 dB');
  assert.equal(sanitizeNormalizeGain(undefined), 1);
  assert.equal(sanitizeNormalizeGain(Number.NaN), 1);
  assert.equal(sanitizeNormalizeGain(100), 16);

  try {
    const audioEngine = await loadEngine();
    audioEngine.setPadBuffer('A1', { duration: 2 }, 2);
    let id = audioEngine.triggerPad('A1', { padVolume: 0.5 });
    assert.equal(audioEngine.activeVoices.get(id).slot.padGain.gain.value, 1, 'pad volume x normalization');
    audioEngine.setPadVolume('A1', 0.25);
    const padGainEvents = audioEngine.activeVoices.get(id).slot.padGain.gain.events;
    assert.deepEqual(padGainEvents.at(-1).slice(0, 2), ['target', 0.5], 'live pad volume keeps the normalization');
    audioEngine.setPadBuffer('A1', { duration: 2 });
    assert.equal(audioEngine.getPadNormalization('A1'), 2, 'registering a buffer without a gain keeps the stored one');
    audioEngine.clearPadBuffer('A1');
    assert.equal(audioEngine.getPadNormalization('A1'), 1, 'clearing a pad resets its normalization');
    audioEngine.setPadBuffer('A1', { duration: 2 }, 1);
    id = audioEngine.triggerPad('A1', { padVolume: 0.5 });
    assert.equal(audioEngine.activeVoices.get(id).slot.padGain.gain.value, 0.5, 'unnormalized pads are unchanged');
  } finally {
    delete globalThis.window;
  }
});

test('instrument fine tune and pan reach each voice; live pan glides sounding voices (Stage 4.1a)', async () => {
  try {
    const audioEngine = await loadEngine();
    const context = audioEngine.getContext();
    audioEngine.setPadBuffer('A1', { duration: 2 });
    const id = audioEngine.triggerPad('A1', { semitoneOffset: 12, fineTuneCents: -50, pan: -0.5 });
    const voice = audioEngine.activeVoices.get(id);
    assert.ok(Math.abs(voice.source.playbackRate.value - 2 ** (11.5 / 12)) < 1e-12, 'cents add to the semitone pitch');
    assert.deepEqual(voice.slot.panner.pan.events.at(-1), ['set', -0.5, context.currentTime], 'pan is set when the voice starts');
    audioEngine.setPadPan('A1', 0.25);
    assert.deepEqual(voice.slot.panner.pan.events.at(-1).slice(0, 2), ['target', 0.25], 'live pan glides');
    const centred = audioEngine.triggerPad('A1');
    assert.deepEqual(audioEngine.activeVoices.get(centred).slot.panner.pan.events.at(-1).slice(0, 2), ['set', 0], 'default is centre');
  } finally {
    delete globalThis.window;
  }
});

test('each voice gets its own instrument filter; live changes only touch that pad (Stage 4.2)', async () => {
  try {
    const audioEngine = await loadEngine();
    audioEngine.setPadBuffer('A1', { duration: 2 });
    audioEngine.setPadBuffer('B1', { duration: 2 });
    const a = audioEngine.triggerPad('A1', { lowpassHz: 1000, highpassHz: 200 });
    const b = audioEngine.triggerPad('B1');
    const filters = (id) => audioEngine.voiceFilters.get(id);
    assert.equal(filters(a).lpf.frequency.events.find((event) => event[0] === 'set')[1], 1000);
    assert.equal(filters(a).hpf.frequency.events.find((event) => event[0] === 'set')[1], 200);
    assert.equal(filters(b).lpf.frequency.events.find((event) => event[0] === 'set')[1], 20000, 'B1 stays open');
    assert.equal(filters(b).hpf.frequency.events.find((event) => event[0] === 'set')[1], 20);
    audioEngine.setPadLowpass('A1', 500);
    assert.deepEqual(filters(a).lpf.frequency.events.at(-1).slice(0, 2), ['target', 500], 'live change glides on A1');
    assert.equal(filters(b).lpf.frequency.events.some((event) => event[0] === 'target'), false, 'B1 is untouched');
    const next = audioEngine.triggerPad('A1');
    assert.equal(filters(next).lpf.frequency.events.find((event) => event[0] === 'set')[1], 20000,
      'the engine keeps no hidden per-pad filter; new notes use what the caller passes');
  } finally {
    delete globalThis.window;
  }
});

test('instrument modulators become per-voice curves; resonance sets the low-pass Q (Stage 4.3a)', async () => {
  try {
    const audioEngine = await loadEngine();
    const context = audioEngine.getContext();
    audioEngine.setPadBuffer('A1', { duration: 2 });
    const t = context.currentTime;
    const id = audioEngine.triggerPad('A1', {
      pan: 0.2,
      resonance: 1,
      modulators: [
        { destination: 'volume', amount: 1, attack: 0, hold: 0, decay: 0.5 },
        { destination: 'pitch', amount: -0.5, attack: 0, hold: 0.1, decay: 0 },
        { destination: 'lowpass', amount: 1, attack: 0.2, hold: 0, decay: 0.2 },
        { destination: 'pan', amount: 1, attack: 0, hold: 0.1, decay: 0 },
      ],
    });
    const voice = audioEngine.activeVoices.get(id);
    const { hpf, lpf } = audioEngine.voiceFilters.get(id);
    const curveOn = (param) => param.events.find((event) => event[0] === 'curve');
    const volume = curveOn(voice.slot.modGain.gain);
    assert.ok(volume, 'volume modulation uses the voice modulation gain stage');
    assert.equal(volume[1][0], 1, 'a +100% AHD starts the note at full level');
    assert.equal(volume[1].at(-1), 0, 'and decays it to silence');
    assert.ok(Math.abs(volume[2] - (t + 0.0001)) < 1e-12 && volume[3] === 0.5, 'curve starts just after the note start');
    assert.equal(curveOn(voice.source.detune)[1][0], -600, 'pitch: -50% is -6 semitones in cents');
    assert.equal(Math.round(curveOn(lpf.detune)[1].at(-1)), 0, 'cutoff returns to the base after the envelope');
    assert.ok(Math.max(...curveOn(lpf.detune)[1]) > 5990, 'cutoff +100% peaks at +5 octaves');
    assert.equal(curveOn(hpf.detune), undefined, 'untouched destinations get no curve');
    assert.equal(curveOn(voice.slot.panner.pan)[1][0], 1, 'pan adds to the base pan and is clamped');
    assert.ok(Math.abs(lpf.Q.events.find((event) => event[0] === 'set')[1] - 18) < 1e-9, 'full resonance');
    const plain = audioEngine.triggerPad('A1');
    assert.equal(audioEngine.voiceFilters.get(plain).lpf.Q.events.find((event) => event[0] === 'set')[1], 0.707, 'no resonance by default');
    assert.equal(curveOn(audioEngine.activeVoices.get(plain).slot.modGain.gain), undefined, 'no modulators, no curves');
  } finally {
    delete globalThis.window;
  }
});

test('LFOs run for the note length, or up to the cap on loops and held gates (Stage 4.3b)', async () => {
  try {
    const audioEngine = await loadEngine();
    audioEngine.setPadBuffer('A1', { duration: 2 });
    const lfo = { kind: 'lfo', destination: 'volume', amount: 0.5, shape: 'sin', trigger: 'retrig', period: 0.5, seed: 1 };
    const curveOn = (id) => audioEngine.activeVoices.get(id).slot.modGain.gain.events.find((event) => event[0] === 'curve');
    const oneShot = audioEngine.triggerPad('A1', { modulators: [lfo] });
    assert.equal(curveOn(oneShot)[3], 2, 'a one-shot gets an LFO for its 2 s length');
    const gated = audioEngine.triggerPad('A1', { modulators: [lfo], gated: true });
    assert.equal(curveOn(gated)[3], 60, 'a held gate gets the 60 s cap');
    const faster = audioEngine.triggerPad('A1', { modulators: [lfo], semitoneOffset: 12 });
    assert.equal(curveOn(faster)[3], 1, 'playing an octave up halves the note length');
  } finally {
    delete globalThis.window;
  }
});

test('table sound commands stack on the pitch column and last until changed (Stage 4.4e-4)', async () => {
  try {
    const audioEngine = await loadEngine();
    const context = audioEngine.getContext();
    audioEngine.setPadBuffer('A1', { duration: 2 });
    const t = context.currentTime;
    const id = audioEngine.triggerPad('A1', {
      volume: 0.5,
      lowpassHz: 8000,
      modulation: [
        { offset: 0.1, semitoneOffset: 7 },
        { offset: 0.2, sound: { semitones: 12, volume: 0.25 } },
        { offset: 0.3, semitoneOffset: 0 },
        { offset: 0.4, sound: { lowpassOctaves: -1 } },
      ],
    });
    assert.ok(id);
    const voice = audioEngine.activeVoices.get(id);
    const rates = voice.source.playbackRate.events.filter((event) => event[0] === 'set' && event[2] > t)
      .map(([, rate, time]) => [Math.round(12 * Math.log2(rate) * 1000) / 1000, Math.round((time - t) * 1000) / 1000]);
    assert.deepEqual(rates, [[7, 0.1], [19, 0.2], [12, 0.3]], 'column +7, then +7 +12, then the PIT +12 stays when the column goes to 0');
    const gains = voice.slot.eventGain.gain.events.filter((event) => event[0] === 'set').map(([, gain]) => Math.round(gain * 1000) / 1000);
    assert.deepEqual(gains, [0.5, 0.75], 'VOL adds a quarter to the velocity');
    const cutoff = audioEngine.voiceFilters.get(id).lpf.frequency.events.filter((event) => event[0] === 'set').map(([, hz]) => Math.round(hz));
    assert.deepEqual(cutoff, [8000, 4000], 'LPF -1 octave, from the row onward');
  } finally {
    delete globalThis.window;
  }
});

test('note-start bend glides from the full pitch and yields only to table pitch changes', async () => {
  try {
    const audioEngine = await loadEngine();
    const context = audioEngine.getContext();
    audioEngine.setPadBuffer('A1', { duration: 2 });
    const time = context.currentTime;
    const play = (options) => {
      const id = audioEngine.triggerPad('A1', options);
      return audioEngine.activeVoices.get(id);
    };
    const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
    const rateEvents = (voice) => voice.source.playbackRate.events;
    for (const bend of [12, -12]) {
      const voice = play({ semitoneOffset: 7, fineTuneCents: -25, bend: { semitones: bend, glide: 0.0625 } });
      const events = rateEvents(voice);
      assert.deepEqual(events.map((event) => event[0]), ['set', 'linear']);
      near(events[0][1], 2 ** (6.75 / 12));
      near(events[1][1], 2 ** ((6.75 + bend) / 12));
      near(events[0][2], time);
      near(events[1][2], time + 0.0625);
      assert.deepEqual(voice.rateChanges, [
        { time, rate: events[0][1] },
        { time: time + 0.0625, rate: events[1][1], linear: true },
      ]);
    }
    const nonPitch = play({
      bend: { semitones: 12, glide: 0.1 },
      modulation: [{ offset: 0.025, sound: { volume: 0.2 } }],
    });
    near(rateEvents(nonPitch)[1][2], time + 0.1);
    near(rateEvents(nonPitch)[1][1], 2);

    for (const change of [{ semitoneOffset: 5 }, { sound: { semitones: 5 } }, { fx: { code: 'PS', value: -12 } }]) {
      const startCollision = play({ bend: { semitones: 12, glide: 0.1 }, modulation: [{ offset: 0, ...change }] });
      assert.notEqual(rateEvents(startCollision)[0]?.[0], 'linear');
      assert.equal(startCollision.rateChanges.filter((event) => event.linear && event.rate === 2).length, 0,
        'table pitch at zero suppresses the phrase bend');
      const later = play({ bend: { semitones: 12, glide: 0.1 }, modulation: [{ offset: 0.025, ...change }] });
      const [start, end] = rateEvents(later);
      assert.deepEqual([start[0], end[0]], ['set', 'linear']);
      near(end[2], time + 0.025);
      near(end[1], 1.25);
    }
    const tableBend = play({ modulation: [
      { offset: 0.1, fx: { code: 'PS', value: 12 } },
      { offset: 0.2, volume: 0.5 },
    ] });
    const [tableStart, tableEnd] = rateEvents(tableBend);
    assert.deepEqual([tableStart[0], tableEnd[0]], ['set', 'linear']);
    near(tableStart[1], 1);
    near(tableEnd[1], 2);
    near(tableStart[2], time + 0.1);
    near(tableEnd[2], time + 0.2);
    assert.throws(() => play({ bend: { semitones: 12, glide: 0 } }), /Invalid note-start bend/);
  } finally {
    delete globalThis.window;
  }
});

test('a sustaining mod envelope holds on a gate and releases over RE after let-go (Stage 4.4e-5)', async () => {
  try {
    const audioEngine = await loadEngine();
    const context = audioEngine.getContext();
    audioEngine.setPadBuffer('A1', { duration: 2 });
    const t = context.currentTime;
    const env = { slot: 0, destination: 'pitch', amount: 1, attack: 0, hold: 0, decay: 0.2, sustain: 0.5, release: 0.3 };
    const id = audioEngine.triggerPad('A1', {
      gated: true,
      modulators: [env],
      modulation: [{ offset: 0.1, mod: [{ slot: 0, kind: 'env', amount: -50 }] }],
    });
    const curves = () => audioEngine.activeVoices.get(id).source.detune.events.filter((event) => event[0] === 'curve');
    assert.equal(curves().length, 1, 'one curve until let-go');
    assert.equal(curves()[0][1].at(-1), 300, 'the table EA row (-50) lowers the sustain: 50% of 600 cents');
    audioEngine.releaseGatedVoice(id, t + 0.05);
    const [, release] = curves();
    assert.ok(release, 'let-go schedules the release');
    assert.ok(release[2] >= t + 0.2, 'let go before the sustain: the release waits for the decay to finish');
    assert.equal(release[3], 0.3);
    assert.deepEqual([release[1][0], release[1].at(-1)], [300, 0]);
    audioEngine.releaseGatedVoice(id, t + 0.5);
    assert.equal(curves().length, 2, 'the release is scheduled once');
    const killed = audioEngine.triggerPad('A1', { gated: true, modulators: [env] });
    audioEngine.killVoiceAt(killed, t + 0.5);
    assert.equal(audioEngine.activeVoices.get(killed).source.detune.events.filter((event) => event[0] === 'curve').length, 1,
      'KIL cuts the note without a mod release');
  } finally {
    delete globalThis.window;
  }
});

test('BC degrades the hit instead of dipping it; only hits that use it get the block (Stage 4.4e-6b; step 6b)', async () => {
  try {
    const audioEngine = await loadEngine();
    const context = audioEngine.getContext();
    audioEngine.setPadBuffer('A1', { duration: 2 });
    const t = context.currentTime;
    const plain = audioEngine.triggerPad('A1');
    assert.equal(audioEngine.voiceFilters.get(plain).colour, undefined, 'a plain hit costs nothing extra');
    // Step 6b (owner 2026-12-15): LOF is retired, so a LOF that slips through gets no block.
    const retired = audioEngine.triggerPad('A1', { punchIn: { code: 'LOF', value: 255 } });
    assert.equal(audioEngine.voiceFilters.get(retired).colour, undefined, 'a retired LOF does nothing');
    const id = audioEngine.triggerPad('A1', {
      // 00-FF stretch (owner decision 2026-12-13): FF is the old full value (was 127).
      punchIn: { code: 'BC', value: 255 },
      modulation: [{ offset: 0.1, punchIn: { code: 'BC', value: 128 } }, { offset: 0.2, punchIn: { code: 'OFF' } }],
    });
    const [darken, drive, , trim, crushPre, , crushPost] = audioEngine.voiceFilters.get(id).colour;
    const voice = audioEngine.activeVoices.get(id);
    assert.ok(voice.slot.eventGain.gain.events.every((event) => event[0] !== 'set' || event[1] === 1), 'BC no longer dips the volume');
    const at = (param, time) => param.events.filter((event) => Math.abs(event[2] - time) < 1e-9).at(-1)?.[1];
    assert.equal(at(crushPre.gain, t), 1 / 256, 'BC FF at the hit: 4-bit crunch');
    assert.equal(at(crushPost.gain, t), 256, 'the post-gain puts the level back');
    // Step 6b: BC is the whole degrade, so FF also darkens to 2.5 kHz and drives (was LOF's job).
    assert.equal(at(darken.frequency, t), 2500, 'BC FF darkens to 2.5 kHz');
    assert.equal(at(drive.gain, t), 4);
    assert.equal(at(trim.gain, t), 0.25);
    const half = (128 * 127 / 255) / 127;
    assert.ok(Math.abs(at(darken.frequency, t + 0.1) - 18000 * (2500 / 18000) ** half) < 1e-6, 'BC 80 row: about halfway darker');
    assert.ok(Math.abs(at(crushPre.gain, t + 0.1) - 2 ** (12 - 8 * half) / 4096) < 1e-12, 'BC 80 row: about 8 bits');
    assert.equal(at(crushPre.gain, t + 0.2), 1, 'OFF clears the degrade');
    assert.equal(at(darken.frequency, t + 0.2), 20000);
    audioEngine.stopAllVoices();
  } finally {
    delete globalThis.window;
  }
});

test('a later step can move a ringing note: glide, filter, volume (Stage 4.7)', async () => {
  try {
    const audioEngine = await loadEngine();
    const context = audioEngine.getContext();
    audioEngine.setPadBuffer('A1', { duration: 2 });
    const t = context.currentTime;
    const id = audioEngine.triggerPad('A1', { semitoneOffset: 0, lowpassHz: 8000, volume: 0.8 });
    const voice = audioEngine.activeVoices.get(id);
    assert.equal(audioEngine.changeVoiceAt(id, t + 0.5, { pitchTo: { semitones: 12, glide: 0.1 }, sound: { lowpassOctaves: -1, volume: -0.3 } }), true);
    const rate = voice.source.playbackRate.events.filter((event) => event[2] >= t + 0.5 - 1e-9);
    assert.deepEqual(rate.map((event) => [event[0], +event[1].toFixed(6)]), [['set', 1], ['linear', 2]], 'glides an octave up over 0.1 s');
    const lpf = audioEngine.voiceFilters.get(id).lpf.frequency.events.at(-1);
    assert.deepEqual([lpf[1], lpf[2]], [4000, t + 0.5], 'LPF -1 octave from where the note started');
    const gain = voice.slot.eventGain.gain.events.at(-1);
    assert.ok(Math.abs(gain[1] - 0.5) < 1e-9);
    audioEngine.changeVoiceAt(id, t + 0.7, { bendBy: { semitones: -12, glide: 0 } });
    assert.equal(+voice.source.playbackRate.events.at(-1)[1].toFixed(6), 1, 'a bend starts from where the last move left it');
    assert.equal(audioEngine.changeVoiceAt('nope', t, { sound: { volume: 0 } }), false);
    audioEngine.stopAllVoices();
  } finally {
    delete globalThis.window;
  }
});
