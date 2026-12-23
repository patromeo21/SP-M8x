import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const load = async (entry) => import(`data:text/javascript;base64,${Buffer.from((await build({
  entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node',
})).outputFiles[0].text).toString('base64')}`);
const { dragChoice, DRAG_PX_PER_CHOICE: PX } = await load('src/components/dragChoice.ts');
const list = ['OFF', 'ECH', 'RET', 'LPF'];

test('hold and drag on a list cell: up is the next entry, down the one before (2026-12-22)', () => {
  assert.equal(dragChoice(list, 'ECH', undefined, -PX), 'RET');
  assert.equal(dragChoice(list, 'ECH', undefined, PX), 'OFF');
  assert.equal(dragChoice(list, 'ECH', undefined, -(PX - 1)), 'ECH', 'under one step of travel changes nothing');
});

test('drags stop at both ends of the list', () => {
  assert.equal(dragChoice(list, 'ECH', undefined, -PX * 50), 'LPF');
  assert.equal(dragChoice(list, 'ECH', undefined, PX * 50), 'OFF');
});

test('an empty cell lands on its starting entry first, in either direction', () => {
  const notes = ['B-3', 'C-4', 'C#4'];
  assert.equal(dragChoice(notes, '---', 'C-4', -PX), 'C-4');
  assert.equal(dragChoice(notes, '---', 'C-4', PX), 'C-4');
  assert.equal(dragChoice(notes, '---', 'C-4', -PX * 2), 'C#4');
  assert.equal(dragChoice(notes, 'OFF', undefined, -PX), 'B-3', 'no start given: the first entry');
  assert.equal(dragChoice(notes, 'OFF', 'gone', -PX), 'B-3', 'an unknown start: the first entry');
  assert.equal(dragChoice([], '---', 'C-4', -PX * 3), '---', 'nothing to pick');
});
