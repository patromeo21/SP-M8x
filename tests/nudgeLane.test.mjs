// The nudge lane's zoom (owner 2026-12-26): where BAR, BEAT and STEP put the steps and the hits.
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const bundle = await build({
  stdin: {
    contents: [
      "export { NudgeLane } from './src/tracker/NudgeLane.tsx';",
      "export { createElement } from 'react';",
      "export { renderToStaticMarkup } from 'react-dom/server.browser';",
    ].join('\n'),
    resolveDir: process.cwd(), loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic', logLevel: 'error', define: { 'process.env.NODE_ENV': '"production"' },
});
const { NudgeLane, createElement, renderToStaticMarkup } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

/** The lane as drawn: its steps, and per hit the block's place, all in steps from the left edge. */
function lane({ span, ...props }) {
  const html = renderToStaticMarkup(createElement(NudgeLane, {
    length: 16, loop: 16, hits: [], rowTicks: () => 6, reachAt: () => 48, cursorStep: -1, playing: false, zoom: 'bar', at: 0, unitMs: 3.4722,
    onZoom() {}, onMove() {}, onPick() {}, onNudge() {}, ...props,
  }));
  const steps = (percent) => Math.round((parseFloat(percent) / 100) * span * 1000) / 1000;
  return {
    html,
    steps: [...html.matchAll(/class="nl-step ([^"]*)" style="left:([-\d.]+)%[^>]*>([^<]*)/g)].map(([, marks, left, name]) => ({ name, left: steps(left), marks })),
    blocks: [...html.matchAll(/data-step="(\d+)" data-offset="(-?\d+)".*?<b style="left:([-\d.]+)%"/g)].map(([, step, offset, left]) => [Number(step), Number(offset), steps(left)]),
    labels: [...html.matchAll(/<em[^>]*>([^<]*)</g)].map(([, text]) => text),
  };
}
const hit = (step, offset = 0, events = [0], feel = 0) => ({ step, offset, events, feel });

test('BAR shows 16 steps and the edge of the ones around them; BEAT four, STEP one', () => {
  const bar = lane({ span: 18 });
  assert.deepEqual(bar.steps.map(({ name }) => name).join(' '), 'F 00 1 2 3 4 5 6 7 8 9 A B C D E F 00');
  assert.equal(bar.steps[1].left, 1);
  const beat = lane({ span: 5, zoom: 'beat', at: 6 });
  assert.deepEqual(beat.steps.map(({ name, left }) => `${name}@${left}`), ['3@-0.5', '4@0.5', '5@1.5', '6@2.5', '7@3.5', '8@4.5']);
  assert.ok(beat.steps[3].marks.includes('is-at'));
  const step = lane({ span: 2, zoom: 'step', at: 7 });
  assert.deepEqual(step.steps.map(({ name, left }) => `${name}@${left}`), ['6@-0.5', '7@0.5', '8@1.5']);
});

test('a hit is drawn where it plays: early in the row before, late in its own, whatever the groove', () => {
  const at = (rowTicks, offset) => lane({ span: 2, zoom: 'step', at: 5, rowTicks, hits: [hit(5, offset)] }).blocks[0][2];
  assert.equal(at(() => 6, 0), 0.5);
  assert.equal(at(() => 6, 24), 1);
  assert.equal(at(() => 6, -12), 0.25);
  // 08 04: step 5 has 4 ticks (32 units), the step before it 8 (64 units).
  const swing = (step) => (step % 2 ? 4 : 8);
  assert.equal(at(swing, 16), 1);
  assert.equal(at(swing, -16), 0.25);
  assert.deepEqual(lane({ span: 2, zoom: 'step', at: 5, hits: [hit(5, -12)] }).labels, ['-42 MS']);
  assert.deepEqual(lane({ span: 18, hits: [hit(5, -12)] }).labels, [], 'BAR has no room for them');
});

test('POCKET: the block stands where the feel and the nudge put it, its step stays outlined, and MTT keeps its own value', () => {
  const felt = (offset, feel) => lane({ span: 2, zoom: 'step', at: 5, hits: [hit(5, offset, [0], feel)] });
  assert.deepEqual(felt(0, 12).blocks, [[5, 0, 0.75]]);
  assert.deepEqual(felt(0, 12).labels, ['+42 MS']);
  assert.match(felt(0, 12).html, /nl-hit late[^>]*><i class="nl-home" style="left:25%"/);
  assert.deepEqual(felt(-12, 24).blocks, [[5, -12, 0.75]]);
  assert.match(felt(-12, 12).html, /class="nl-hit  +"/, 'nudged back onto its step: white');
});

test('hits that reach in from the next step are there, and step 0 comes round again at the end', () => {
  assert.deepEqual(lane({ span: 5, zoom: 'beat', at: 4, hits: [hit(9, -40), hit(10, -40)] }).blocks, [[9, -40, 4.667]]);
  assert.deepEqual(lane({ span: 2, zoom: 'step', at: 4, hits: [hit(6, -40)] }).blocks, [[6, -40, 1.667]]);
  assert.deepEqual(lane({ span: 5, zoom: 'beat', at: 15, hits: [hit(0)] }).blocks, [[0, 0, 4.5]]);
});

test('a HOP that sends the track round: the steps past it are marked, its end is drawn, and before step 0 comes its own last step', () => {
  const looped = lane({ span: 18, loop: 12, hits: [hit(11), hit(14)] });
  assert.equal(looped.steps[0].name, 'B');
  assert.deepEqual(looped.steps.filter(({ marks }) => marks.includes('is-past')).map(({ name }) => name).join(' '), 'C D E F');
  assert.ok(looped.html.includes(`class="nl-loop-end" aria-hidden="true" style="left:${(13 / 18) * 100}%"`));
  assert.deepEqual(looped.blocks, [[11, 0, 0], [11, 0, 12], [14, 0, 15]]);
  assert.equal(lane({ span: 18 }).html.includes('nl-loop-end'), false);
});

test('while it plays the step heard is lit in every zoom; stopped, only BAR lights the picked one', () => {
  const lit = (props) => lane(props).steps.filter(({ marks }) => marks.includes('is-now')).map(({ name }) => name);
  assert.deepEqual(lit({ span: 5, zoom: 'beat', at: 4, cursorStep: 6, playing: true }), ['6']);
  assert.deepEqual(lit({ span: 5, zoom: 'beat', at: 4, cursorStep: 4 }), []);
  assert.deepEqual(lit({ span: 18, cursorStep: 4 }), ['4']);
});

test('PULL: a hit can sit more than a row away, and the yellow preview stands where APPLY would play it', () => {
  const felt = (offset, feel) => lane({ span: 2, zoom: 'step', at: 5, hits: [hit(5, offset, [0], feel)] });
  assert.deepEqual(felt(0, -24).labels, ['-83 MS']);
  assert.match(felt(0, -24).html, /nl-hit early/);
  const html = lane({ span: 5, zoom: 'beat', at: 4, preview: Array.from({ length: 16 }, (_, step) => (step === 6 ? -24 : step === 4 ? 0 : null)) }).html;
  // BEAT shows 3.5 to 8.5: step 4 at 10%, step 6 half a row back at 40%.
  assert.deepEqual([...html.matchAll(/nl-preview[^>]*left:([\d.]+)%/g)].map((match) => Number(match[1])), [10, 40]);
});
