// Stage 6 step 4 (owner 2026-12-14): MTT works on OFF, bare-note and FX-only rows, not only rows
// with a pad (playback already used their MTT; the box was locked).
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const saved = new Map();
globalThis.window ??= {};
globalThis.localStorage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: (key) => saved.delete(key) };
const bundle = await build({
  stdin: {
    contents: [
      "export { projectController } from './src/project/projectController.ts';",
      "export { PhraseTableEditor } from './src/tracker/PhraseTableEditor.tsx';",
      "export { createElement } from 'react';",
      "export { renderToString } from 'react-dom/server.browser';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
});
const m = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const { projectController } = m;

test('an OFF row keeps its MTT; an FX-only row too', () => {
  const index = projectController.getState().settings.activePatternIndex;
  const track = projectController.getSelectedTrackIndex();
  projectController.updateStep(index, 6, { note: 'OFF', instrumentId: null }, track);
  projectController.updateStep(index, 6, { subTickOffset: 0x18 }, track);
  projectController.updateStep(index, 7, { fx: 'BND', fxValue: 2 }, track);
  projectController.updateStep(index, 7, { subTickOffset: -6 }, track);
  const steps = projectController.getState().tracker.patterns[index].tracks[track].steps;
  assert.deepEqual([steps[6].note, steps[6].subTickOffset], ['OFF', 24]);
  assert.equal(steps[7].subTickOffset, -6);
});

test('the MTT box is unlocked on OFF and FX-only rows and locked on empty rows', () => {
  const html = m.renderToString(m.createElement(m.PhraseTableEditor, {
    slots: {}, activeStep: -1, transportPlaying: false, transportPaused: false,
    transportBusy: false, mode: 'phrase', queuedPatternIndex: null, onSelectPattern: () => {},
  }));
  const box = (row) => {
    const at = html.indexOf(`aria-label="Phrase MTT step ${row}"`);
    assert.ok(at >= 0, `row ${row} has an MTT box`);
    return html.slice(at, html.indexOf('</div>', at));
  };
  // A locked value box renders data-disabled="true" (NudgeValue).
  assert.doesNotMatch(box(7), /data-disabled="true"/, 'OFF row (07): MTT unlocked');
  assert.doesNotMatch(box(8), /data-disabled="true"/, 'FX-only row (08): MTT unlocked');
  assert.match(box(10), /data-disabled="true"/, 'an empty row stays locked');
});
