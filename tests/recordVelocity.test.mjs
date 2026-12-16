import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { readFile } from 'node:fs/promises';

const compile = async (path) => ts.transpileModule(
  await readFile(new URL(path, import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;
const load = async () => import(`data:text/javascript;base64,${Buffer.from(await compile('../src/tracker/recordVelocity.ts')).toString('base64')}#${Math.random()}`);

test('VEL: FIXED 7F by default; ZONE maps the top edge to 7F and the bottom to 20', async () => {
  const v = await load();
  assert.equal(v.velocityMode(), 'fixed');
  assert.equal(v.fixedVelocity(), 0x7f);
  assert.equal(v.currentHitVelocity(), 0x7f, 'no touch, FIXED: 7F (today\'s behaviour)');
  assert.equal(v.zoneVelocity(0), 0x7f);
  assert.equal(v.zoneVelocity(1), 0x20);
  assert.equal(v.zoneVelocity(0.5), Math.round((0x7f + 0x20) / 2));
  assert.equal(v.zoneVelocity(-3), 0x7f, 'clamped above the pad');
  assert.equal(v.zoneVelocity(9), 0x20, 'clamped below the pad');
  assert.equal(v.hitVelocity('zone', 0x40, null), 0x40, 'ZONE with no touch uses the FIXED level');
  assert.equal(v.hitVelocity('fixed', 0x40, 1), 0x40, 'FIXED ignores the touch');
  assert.equal(v.clampVelocity(0), 1, 'never a silent hit');
  assert.equal(v.clampVelocity(500), 0x7f);
});

test('VEL: the touch position is read only during its own press', async () => {
  const v = await load();
  v.setVelocityMode('zone');
  assert.equal(v.withTouchPosition(1, () => v.currentHitVelocity()), 0x20, 'bottom edge: ghost level');
  assert.equal(v.withTouchPosition(0, () => v.withTouchPosition(1, () => v.currentHitVelocity())), 0x20, 'inner press wins');
  assert.equal(v.withTouchPosition(0, () => { v.withTouchPosition(1, () => 0); return v.currentHitVelocity(); }), 0x7f, 'outer press restored');
  assert.equal(v.currentHitVelocity(), v.fixedVelocity(), 'after the press: FIXED level');
  assert.throws(() => v.withTouchPosition(0.2, () => { throw new Error('press failed'); }), /press failed/);
  assert.equal(v.currentHitVelocity(), v.fixedVelocity(), 'cleared even when the press throws');
  v.setFixedVelocity(0x40);
  v.setVelocityMode('fixed');
  assert.equal(v.withTouchPosition(1, () => v.currentHitVelocity()), 0x40, 'FIXED level for a ghost pass');
});
