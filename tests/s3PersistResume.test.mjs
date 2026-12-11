// S3 (2026-12-10): keep stored data, and wake the audio after the app returns from the background.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const load = async (entry) => import(`data:text/javascript;base64,${Buffer.from((await build({
  entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node',
})).outputFiles[0].text).toString('base64')}`);

const { installAudioWake } = await load('src/audio/audioWake.ts');
const { requestStorageKeep, startStorageKeep, getStorageKeep } = await load('src/storage/persistentStorage.ts');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function target(extra = {}) {
  const handlers = new Map();
  return {
    ...extra,
    handlers,
    addEventListener(type, fn) { handlers.set(type, [...(handlers.get(type) ?? []), fn]); },
    removeEventListener(type, fn) { handlers.set(type, (handlers.get(type) ?? []).filter((h) => h !== fn)); },
    fire(type) { (handlers.get(type) ?? []).forEach((fn) => fn()); },
    count(type) { return (handlers.get(type) ?? []).length; },
  };
}

function fakeContext({ state = 'running', resumeWorks = true } = {}) {
  const ctx = target({ state, resumes: 0 });
  ctx.resumeWorks = resumeWorks;
  ctx.resume = async () => {
    ctx.resumes++;
    if (!ctx.resumeWorks) throw new Error('needs a gesture');
    ctx.state = 'running';
  };
  return ctx;
}

test('coming back into view resumes a suspended or interrupted context', async () => {
  for (const sleeping of ['suspended', 'interrupted']) {
    const ctx = fakeContext({ state: sleeping });
    const doc = target({ visibilityState: 'visible' });
    const win = target();
    installAudioWake(ctx, { doc, win });
    doc.fire('visibilitychange');
    await flush();
    assert.equal(ctx.state, 'running', `${sleeping} -> running`);
    assert.equal(win.count('pointerdown'), 0, 'no touch needed');
  }
});

test('a running context is left alone, and a hidden page does not try', async () => {
  const ctx = fakeContext({ state: 'running' });
  const doc = target({ visibilityState: 'visible' });
  installAudioWake(ctx, { doc, win: target() });
  doc.fire('visibilitychange');
  await flush();
  assert.equal(ctx.resumes, 0);
  const hidden = fakeContext({ state: 'suspended' });
  const hiddenDoc = target({ visibilityState: 'hidden' });
  installAudioWake(hidden, { doc: hiddenDoc, win: target() });
  hiddenDoc.fire('visibilitychange');
  await flush();
  assert.equal(hidden.resumes, 0);
});

test('if Safari refuses, the next touch resumes it once', async () => {
  const ctx = fakeContext({ state: 'suspended', resumeWorks: false });
  const doc = target({ visibilityState: 'visible' });
  const win = target();
  installAudioWake(ctx, { doc, win });
  win.fire('pageshow');
  await flush();
  assert.equal(ctx.state, 'suspended');
  assert.equal(win.count('pointerdown'), 1, 'touch listener armed once');
  win.fire('pageshow');
  await flush();
  assert.equal(win.count('pointerdown'), 1, 'not armed twice');
  ctx.resumeWorks = true;
  win.fire('pointerdown');
  await flush();
  assert.equal(ctx.state, 'running');
  assert.equal(win.count('pointerdown'), 0, 'touch listener removed');
  assert.equal(win.count('touchend'), 0);
});

test('storage keep: granted, refused with one retry on touch, unsupported', async () => {
  assert.equal(await requestStorageKeep({ persisted: async () => true, persist: async () => false }), 'kept', 'already kept');
  assert.equal(await requestStorageKeep(undefined), 'unsupported');
  assert.equal(await requestStorageKeep({ persist: async () => { throw new Error('x'); } }), 'may-clear', 'errors never throw');

  let answers = [false, true];
  const api = { persisted: async () => false, persist: async () => answers.shift() };
  const win = target();
  startStorageKeep(api, win);
  await flush(); await flush();
  assert.equal(getStorageKeep(), 'may-clear');
  assert.equal(win.count('pointerdown'), 1, 'one retry armed');
  win.fire('pointerdown');
  await flush(); await flush();
  assert.equal(getStorageKeep(), 'kept', 'granted after a touch');
  assert.equal(win.count('pointerdown'), 0, 'retry removed');
});
