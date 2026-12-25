import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const load = async (entry) => import(`data:text/javascript;base64,${Buffer.from((await build({
  entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node',
})).outputFiles[0].text).toString('base64')}`);
const { ChoiceDrag, dragChoice, DRAG_PX_PER_CHOICE: PX, SIDE_PX_PER_CHOICE: SIDE } = await load('src/components/dragChoice.ts');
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

test('a list slides both ways: up / down quicker, sideways slower, and a pause frees the direction', () => {
  const codes = ['OFF', 'ECH', 'RET', 'HPF', 'LPF'];
  const run = (moves, value = 'ECH') => {
    const drag = new ChoiceDrag(codes, value, undefined, 0, 0, 0);
    let at = value, x = 0, y = 0, t = 0;
    for (const [dx, dy, wait = 0] of moves) {
      t += wait;
      for (let k = 1; k <= 20; k++) at = drag.move(x + (dx * k) / 20, y + (dy * k) / 20, (t += 16));
      x += dx; y += dy;
    }
    return at;
  };
  assert.ok(SIDE > PX);
  assert.equal(run([[0, -PX]]), 'RET');
  assert.equal(run([[SIDE, 0]]), 'RET');
  assert.equal(run([[-SIDE, 0]]), 'OFF');
  assert.equal(run([[SIDE * 2, 0]]), 'HPF');
  assert.equal(run([[SIDE - 1, 0]]), 'ECH', 'under one entry of travel changes nothing');
  assert.equal(run([[0, -PX], [40, 0]]), 'RET', 'a drift sideways on the way up does not count');
  assert.equal(run([[0, -PX], [SIDE, 0, 300]]), 'HPF', 'after a pause it does');
  assert.equal(run([[SIDE * 9, 0]]), 'LPF');
});
