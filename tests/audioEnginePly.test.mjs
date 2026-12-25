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
}

class NodeMock {
  connect(node) { return node; }
  disconnect() {}
}

class AudioContextMock {
  state = 'running';
  currentTime = 10;
  sampleRate = 44100;
  destination = new NodeMock();
  sources = [];
  createGain() { return Object.assign(new NodeMock(), { gain: new AudioParamMock() }); }
  createDelay() { return Object.assign(new NodeMock(), { delayTime: new AudioParamMock() }); }
  createBiquadFilter() {
    return Object.assign(new NodeMock(), { frequency: new AudioParamMock(), Q: new AudioParamMock() });
  }
  createWaveShaper() { return new NodeMock(); }
  createOscillator() {
    return Object.assign(new NodeMock(), { frequency: new AudioParamMock(), start() {} });
  }
  createDynamicsCompressor() {
    return Object.assign(new NodeMock(), {
      threshold: new AudioParamMock(), knee: new AudioParamMock(), ratio: new AudioParamMock(),
      attack: new AudioParamMock(), release: new AudioParamMock(),
    });
  }
  createChannelSplitter() { return new NodeMock(); }
  createAnalyser() {
    return Object.assign(new NodeMock(), { getFloatTimeDomainData(data) { data.fill(0); } });
  }
  createStereoPanner() { return Object.assign(new NodeMock(), { pan: new AudioParamMock() }); }
  createBufferSource() {
    const source = Object.assign(new NodeMock(), {
      playbackRate: new AudioParamMock(),
      start(...args) { this.startArgs = args; },
      stop(time) { this.stopTime = time; },
    });
    this.sources.push(source);
    return source;
  }
  createBuffer(channels, length, sampleRate) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      duration: length / sampleRate, length, sampleRate, numberOfChannels: channels,
      getChannelData(channel) { return data[channel]; },
    };
  }
}

test('PLY boundaries, intro loops, rate-aware position, and Gate ownership', async () => {
  globalThis.window = { AudioContext: AudioContextMock };
  try {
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
      .replace("'../fx/VoiceFxPool'", `'${poolUrl}'`)
      .replace("'../fx/fxEngine'", `'${fxUrl}'`)
      .replace("'../fx/sendDelay'", `'${asModuleUrl(await compile('../src/fx/sendDelay.ts'))}'`)
      .replace("'../fx/sidechain'", `'${asModuleUrl(withGrid(await compile('../src/fx/sidechain.ts')))}'`)
      .replace("'../fx/dspMath'", `'${dspUrl}'`)
      .replace("'../types'", `'${typesUrl}'`)
      .replace("'./normalize'", `'${normalizeUrl}'`)
      .replace("'./modulation'", `'${modulationUrl}'`)
      .replace("'./performanceMutes'", `'${asModuleUrl(await compile('../src/audio/performanceMutes.ts'))}'`)
      .replace("'./trackMeters'", `'${asModuleUrl(await compile('../src/audio/trackMeters.ts'))}'`)
      .replace("'./masterMeters'", `'${asModuleUrl((await compile('../src/audio/masterMeters.ts'))
        .replace("'./trackMeters'", `'${asModuleUrl(await compile('../src/audio/trackMeters.ts'))}'`))}'`)
      .replace("'./voiceColour'", `'${asModuleUrl(await compile('../src/audio/voiceColour.ts'))}'`);
    const { audioEngine } = await import(asModuleUrl(source));
    const context = await audioEngine.initialize();
    const buffer = context.createBuffer(1, 8, 8);
    buffer.getChannelData(0).set([0, 1, 2, 3, 4, 5, 6, 7]);
    for (const id of ['FWD', 'FWD_ONCE', 'CLAMP', 'REV', 'REV_LOOP', 'REV_LOOP_COPY', 'GATE_LOOP', 'FUTURE']) {
      audioEngine.setPadBuffer(id, buffer);
    }

    const forwardOnce = audioEngine.triggerPad('FWD_ONCE', {
      sliceStart: 2 / 8, sliceEnd: 6 / 8, plyMode: 'fwd',
    });
    assert.deepEqual(audioEngine.activeVoices.get(forwardOnce).source.startArgs, [10, 2 / 8, 0.5]);
    context.currentTime = 10.125;
    assert.equal(audioEngine.getPadPlaybackPosition('FWD_ONCE', buffer), 3 / 8);
    context.currentTime = 10.5;
    assert.equal(audioEngine.getPadPlaybackPosition('FWD_ONCE', buffer), null);

    const forwardLoop = audioEngine.triggerPad('FWD', {
      sliceStart: 2 / 8, sliceEnd: 6 / 8, plyMode: 'fwd-loop', loopStartFrame: 4,
      modulation: [{ offset: 0.1, fx: { code: 'PS', value: 12 } }],
    });
    const forwardSource = audioEngine.activeVoices.get(forwardLoop).source;
    assert.equal(forwardSource.loop, true);
    assert.equal(forwardSource.loopStart, 4 / 8);
    assert.equal(forwardSource.loopEnd, 6 / 8);
    assert.ok(forwardSource.playbackRate.events.some((event) => event[0] === 'linear'));
    context.currentTime = 10.65;
    assert.ok(Math.abs(audioEngine.getPadPlaybackPosition('FWD', buffer) - 0.41) < 1e-8,
      'playhead integrates the scheduled pitch-slide ramp during the intro');
    context.currentTime = 11.1;
    assert.ok(Math.abs(audioEngine.getPadPlaybackPosition('FWD', buffer) - 43 / 80) < 1e-8,
      'forward playback transitions from START-to-END to LOP-to-END');

    const clampedEnd = audioEngine.triggerPad('CLAMP', {
      sliceStart: 2 / 8, sliceEnd: 6 / 8, plyMode: 'fwd-loop', loopStartFrame: 99,
    });
    assert.equal(audioEngine.activeVoices.get(clampedEnd).source.loopStart, 5 / 8);
    const clampedStart = audioEngine.triggerPad('CLAMP', {
      sliceStart: 2 / 8, sliceEnd: 6 / 8, plyMode: 'fwd-loop', loopStartFrame: -1,
    });
    assert.equal(audioEngine.activeVoices.get(clampedStart).source.loopStart, 2 / 8);
    assert.equal(audioEngine.triggerPad('REV', {
      sliceStart: 0.75, sliceEnd: 0.25, plyMode: 'rev',
    }), null, 'invalid ranges do not create a source');

    const reverseOnce = audioEngine.triggerPad('REV', {
      sliceStart: 2 / 8, sliceEnd: 6 / 8, plyMode: 'rev',
    });
    assert.deepEqual(audioEngine.activeVoices.get(reverseOnce).source.startArgs, [11.1, 2 / 8, 0.5]);
    context.currentTime = 11.225;
    assert.equal(audioEngine.getPadPlaybackPosition('REV', buffer), 5 / 8);
    context.currentTime = 11.6;
    assert.equal(audioEngine.getPadPlaybackPosition('REV', buffer), null);

    const reverseOptions = {
      sliceStart: 2 / 8, sliceEnd: 6 / 8, plyMode: 'rev-loop', loopStartFrame: 4,
    };
    const reverseLoop = audioEngine.triggerPad('REV_LOOP', reverseOptions);
    const reverseVoice = audioEngine.activeVoices.get(reverseLoop);
    assert.deepEqual(Array.from(reverseVoice.source.buffer.getChannelData(0)), [5, 4, 3, 2, 5, 4]);
    assert.deepEqual(reverseVoice.source.startArgs, [11.6, 0]);
    assert.equal(reverseVoice.source.loopStart, 4 / 8);
    assert.equal(reverseVoice.source.loopEnd, 6 / 8);
    const reverseLoopCopy = audioEngine.triggerPad('REV_LOOP_COPY', reverseOptions);
    assert.equal(audioEngine.activeVoices.get(reverseLoopCopy).source.buffer, reverseVoice.source.buffer,
      'prepared reverse buffers are reused for matching ranges');
    context.currentTime = 12.4;
    assert.ok(Math.abs(audioEngine.getPadPlaybackPosition('REV_LOOP', buffer) - 0.7) < 1e-8,
      'reverse playhead maps through the intro and wraps END-to-LOP');
    audioEngine.stopVoice(reverseLoop);
    // Stage 4.1c: one envelope format, so the default release is the instrument default (30 ms).
    assert.ok(Math.abs(reverseVoice.source.stopTime - (context.currentTime + 0.03)) < 1e-8,
      'the logical reverse-loop voice owns its source stop after the default 30 ms release');

    const gateLoop = audioEngine.triggerPad('GATE_LOOP', {
      sliceStart: 2 / 8, sliceEnd: 6 / 8, plyMode: 'fwd-loop', loopStartFrame: 4, gated: true,
    });
    const gateSource = audioEngine.activeVoices.get(gateLoop).source;
    audioEngine.releaseGatedVoice(gateLoop, context.currentTime);
    assert.ok(Math.abs(gateSource.stopTime - (context.currentTime + 0.03)) < 1e-8,
      'Gate release stops a looping source after the default 30 ms instrument release');

    const future = audioEngine.triggerPad('FUTURE', {
      scheduledTime: 13, plyMode: 'fwd-loop', gated: true,
    });
    const futureSource = audioEngine.activeVoices.get(future).source;
    audioEngine.releaseGatedVoice(future, context.currentTime);
    assert.equal(futureSource.stopTime, context.currentTime,
      'releasing a future Gate voice cancels its scheduled source before it starts');
  } finally {
    delete globalThis.window;
  }
});
