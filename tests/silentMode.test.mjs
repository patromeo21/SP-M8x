// Stage 5 (2026-12-13): SILENT: PLAY / MIX — heard on the iPad's Silent setting, or mixing with other apps.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

globalThis.btoa ??= (text) => Buffer.from(text, 'binary').toString('base64');
const source = ts.transpileModule(await readFile(new URL('../src/audio/silentMode.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
let copy = 0;
const load = async () => import(`data:text/javascript;base64,${Buffer.from(`${source}\n// ${copy++}`).toString('base64')}`);

function fakes({ session = true, saved = null } = {}) {
  const store = new Map(saved ? [['spm8x.silentMode', saved]] : []);
  const listeners = new Map();
  const clips = [];
  return {
    store, clips,
    gesture: () => [...(listeners.get('pointerdown') ?? [])].forEach((listener) => listener()),
    targets: {
      nav: session ? { audioSession: { type: 'auto' } } : {},
      storage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) },
      win: {
        addEventListener: (type, listener) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(listener); },
        removeEventListener: (type, listener) => listeners.get(type)?.delete(listener),
      },
      makeClip: () => {
        const clip = { loop: false, src: '', plays: 0, pauses: 0, play() { this.plays++; return Promise.resolve(); }, pause() { this.pauses++; } };
        clips.push(clip);
        return clip;
      },
    },
  };
}

test('Safari audio session: PLAY by default, MIX on request, saved per device', async () => {
  const { silentMode } = await load();
  const fake = fakes();
  silentMode.install(fake.targets);
  assert.equal(silentMode.getMode(), 'play');
  assert.equal(fake.targets.nav.audioSession.type, 'playback', 'heard on Silent');
  const heard = [];
  silentMode.subscribe((mode) => heard.push(mode));
  silentMode.setMode('mix');
  assert.equal(fake.targets.nav.audioSession.type, 'ambient', 'other apps keep playing');
  assert.equal(fake.store.get('spm8x.silentMode'), 'mix');
  assert.deepEqual(heard, ['mix'], 'the header toggle hears the change');
  fake.gesture();
  assert.equal(fake.clips.length, 0, 'no fallback clip when the session setting exists');
  assert.throws(() => silentMode.setMode('loud'));
});

test('a saved MIX comes back on the next visit', async () => {
  const { silentMode } = await load();
  const fake = fakes({ saved: 'mix' });
  silentMode.install(fake.targets);
  assert.equal(silentMode.getMode(), 'mix');
  assert.equal(fake.targets.nav.audioSession.type, 'ambient');
});

test('older Safari: a silent looping clip starts on the first touch while PLAY is on; MIX pauses it', async () => {
  const { silentMode } = await load();
  const fake = fakes({ session: false });
  silentMode.install(fake.targets);
  assert.equal(fake.clips.length, 0, 'nothing plays before a touch');
  fake.gesture();
  assert.equal(fake.clips.length, 1);
  assert.equal(fake.clips[0].loop, true);
  assert.match(fake.clips[0].src, /^data:audio\/wav;base64,UklGR/, 'a real WAV');
  assert.equal(fake.clips[0].plays, 1);
  fake.gesture();
  assert.equal(fake.clips[0].plays, 1, 'only the first touch');
  silentMode.setMode('mix');
  assert.equal(fake.clips[0].pauses, 1);
  silentMode.setMode('play');
  assert.equal(fake.clips[0].plays, 2, 'PLAY again restarts the same clip');
});
