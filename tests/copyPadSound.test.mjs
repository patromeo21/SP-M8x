import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const load = async (entry) => import(`data:text/javascript;base64,${Buffer.from((await build({
  entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node',
})).outputFiles[0].text).toString('base64')}`);

test('COPY gives the new pad the whole sound as its own, and leaves its track alone', async () => {
  const store = new Map();
  globalThis.window = {};
  globalThis.localStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  try {
    const { projectController: c } = await load('src/project/projectController.ts');
    c.setPadVolume('B5', 0.5);
    c.setPadLowpass('B5', 900);
    c.updatePadTableStep('B5', 0, { pitch: 7 });
    c.setPadTargetTrack('B5', 1);
    const name = c.getPadInstrument('B7').name;
    c.copyPadSound('B5', 'B7');
    const copy = c.getPadInstrument('B7');
    assert.equal(copy.volume, 0.5);
    assert.equal(copy.lowpassHz, 900);
    assert.deepEqual(copy.table, c.getPadInstrument('B5').table);
    assert.equal(copy.name, name, 'the instrument keeps its own number and name');
    assert.equal(c.assignedPadTrack('B7'), null, 'the track is not copied');
    c.setPadVolume('B7', 1);
    c.updatePadTableStep('B7', 0, { pitch: 3 });
    assert.equal(c.getPadInstrument('B5').volume, 0.5, 'changing the copy leaves the source');
    assert.notDeepEqual(c.getPadInstrument('B7').table, c.getPadInstrument('B5').table);
    // A linked source gives its shared sound, but the copy is not linked.
    c.linkPad('B6', 'B5');
    c.copyPadSound('B6', 'B8');
    assert.equal(c.getPadInstrument('B8').lowpassHz, 900);
    assert.equal(c.getPadLinkOwner('B8'), null);
    assert.throws(() => c.copyPadSound('B5', 'Z1'), /Invalid pad/);
  } finally {
    delete globalThis.window;
    delete globalThis.localStorage;
  }
});
