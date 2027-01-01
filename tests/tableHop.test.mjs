// HOP and THO in a table take no time and their row plays nothing, as on the M8 (owner 2026-12-31).
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: [new URL('../src/tracker/tableModulation.ts', import.meta.url).pathname], bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'error' });
const { buildTrigTableChanges, runningTableChanges, startTable } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const TICK = 0.01;
const row = (more = {}) => ({ pitch: null, volume: null, ...more });
const pad16 = (rows) => [...rows, ...Array.from({ length: 16 - rows.length }, () => row())];
const flow = (code, to, count) => ({ code, value: to + 1, ...(code === 'HOP' ? { count: count ?? 0 } : {}) });
const play = (rows, tic, ticks) => buildTrigTableChanges(pad16(rows), 16, tic, TICK, (ticks - 0.5) * TICK);
const ticks = (changes, read) => changes.filter((item) => read(item) !== undefined).map((item) => [Math.round(item.offset / TICK), read(item)]);
const pitch = (item) => item.semitoneOffset;
const pan = (item) => (item.sound?.pan === undefined ? undefined : Math.round(item.sound.pan * 64));

test('a three note arp with THO on row 3 is an even roll of three', () => {
  const rows = [row({ pitch: 0 }), row({ pitch: 3 }), row({ pitch: 7 }), row({ fx1Flow: flow('THO', 0) })];
  assert.deepEqual(ticks(play(rows, 2, 14), pitch), [[0, 0], [2, 3], [4, 7], [6, 0], [8, 3], [10, 7], [12, 0]]);
});

test('N and V go with FX1, as on the M8: its HOP, its TIC and its DEL; FX2 and FX3 keep to themselves', () => {
  // The M8 arp: 00 03 07 0C, HOP 00 in FX1 on row 4, TIC 0C on FX1's last row.
  const arp = pad16([row({ pitch: 0, volume: 127 }), row({ pitch: 3 }), row({ pitch: 7 }), row({ pitch: 12, volume: 64 }), row({ fx1Flow: flow('HOP', 0) })]);
  arp[15] = row({ fx1Flow: { code: 'TIC', value: 12 } });
  const changes = buildTrigTableChanges(arp, 16, 1, TICK, 65 * TICK);
  assert.deepEqual(ticks(changes, pitch), [[0, 0], [12, 3], [24, 7], [36, 12], [48, 0], [60, 3]]);
  assert.deepEqual(ticks(changes, (item) => item.volume).map(([tick]) => tick), [0, 36, 48]);
  const held = [row({ pitch: 1, fx: 'DEL', fxValue: 2, fx2: 'PAN', fx2Value: 1 }), row({ pitch: 2, fx2: 'PAN', fx2Value: 2 })];
  assert.deepEqual(ticks(play(held, 1, 5), pitch), [[0, 1], [3, 2]]);
  assert.deepEqual(ticks(play(held, 1, 5), pan), [[0, 1], [1, 2]]);
  const counted = [row({ pitch: 1 }), row({ fx1Flow: flow('HOP', 0, 1) }), row({ pitch: 3 })];
  assert.deepEqual(ticks(play(counted, 1, 6), pitch), [[0, 1], [1, 1], [2, 3]]);
});

test('HOP in FX2 loops its own column evenly; the others run on', () => {
  const rows = [row({ pitch: 1, fx2: 'PAN', fx2Value: 1 }), row({ pitch: 2, fx2: 'PAN', fx2Value: 2 }), row({ pitch: 3, fx2Flow: flow('HOP', 0) })];
  const changes = play(rows, 3, 15);
  assert.deepEqual(ticks(changes, pan), [[0, 1], [3, 2], [6, 1], [9, 2], [12, 1]]);
  assert.deepEqual(ticks(changes, pitch), [[0, 1], [3, 2], [6, 3]]);
});

test('HOP with a count jumps that often, then goes straight on; a jump to its own row holds', () => {
  const rows = [row({ fx: 'PAN', fxValue: 1 }), row({ fx1Flow: flow('HOP', 0, 2) }), row({ fx: 'PAN', fxValue: 3 }), row({ fx1Flow: flow('HOP', 3) })];
  assert.deepEqual(ticks(play(rows, 1, 40), pan), [[0, 1], [1, 1], [2, 1], [3, 3]]);
  const hold = [row({ pitch: 9 }), row({ pitch: 5, fx1Flow: flow('THO', 1) })];
  assert.deepEqual(ticks(play(hold, 4, 14), pitch), [[0, 9], [4, 5], [8, 5], [12, 5]], 'the held row itself plays');
});

test('a THO sends columns of every speed to its row at once', () => {
  // FX2 runs at TIC 5 (its last row), FX1 and pitch at 2.
  const rows = pad16([row({ pitch: 1, fx2: 'PAN', fx2Value: 1 }), row({ pitch: 2, fx2: 'PAN', fx2Value: 2 }), row({ fx1Flow: flow('THO', 0) })]);
  rows[15] = row({ fx2Flow: { code: 'TIC', value: 5 } });
  const changes = buildTrigTableChanges(rows, 16, 2, TICK, 9.5 * TICK);
  assert.deepEqual(ticks(changes, pitch), [[0, 1], [2, 2], [4, 1], [6, 2], [8, 1]]);
  assert.deepEqual(ticks(changes, pan), [[0, 1], [4, 1], [8, 1]], 'never reaches its second row');
});

test('jumps that only lead to each other do not hang, at any speed', () => {
  const rows = pad16([row({ fx1Flow: flow('THO', 1), fx2Flow: flow('HOP', 1) }), row({ fx1Flow: flow('THO', 0), fx2Flow: flow('HOP', 0) })]);
  for (const tic of [0, 1, 6, 0xfc, 0xfd, 0xfe, 0xff]) assert.ok(Array.isArray(buildTrigTableChanges(rows, 16, tic, TICK, 30)));
});

test('a TBX table jumps the same under every hit of the track', () => {
  const table = { steps: pad16([row({ pitch: 1 }), row({ pitch: 2 }), row({ pitch: 3 }), row({ fx3Flow: flow('THO', 0) })]), length: 16 };
  const running = startTable(6, 0, table);
  const heard = Array.from({ length: 12 }, (_, step) => runningTableChanges(running, table, step * 6, TICK, 5 * TICK).changes.find((item) => item.offset === 0)?.semitoneOffset);
  assert.deepEqual(heard, [1, 2, 3, 1, 2, 3, 1, 2, 3, 1, 2, 3]);
});

test('5,000 random tables: each plays like the same table with its jumps written out', () => {
  let seed = 11;
  const r = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return Math.floor((seed / 0x80000000) * n); };
  let jumps = 0;
  for (let k = 0; k < 5000; k++) {
    const rows = pad16([]).map((_, at) => row({ pitch: at, fx: 'PAN', fxValue: at + 1 }));
    const all = k % 2 === 0;
    for (let n = 1 + r(3); n > 0; n--) {
      const at = r(16); const to = r(16);
      if (to === at) continue;
      jumps += 1;
      rows[at] = all ? row({ fx1Flow: flow('THO', to) }) : row({ pitch: 99, fx1Flow: flow('HOP', to) });
    }
    const tic = 1 + r(5);
    const target = (at) => { const cell = rows[at].fx1Flow; return cell ? cell.value - 1 : undefined; };
    const want = [];
    let at = 0;
    let lost = false;
    for (let tick = 0; tick < 60 && !lost; tick += tic) {
      for (let guard = 0; target(at) !== undefined; guard++) { if (guard > 16) { lost = true; break; } at = target(at); }
      if (!lost) want.push([tick, at + 1]);
      at = (at + 1) % 16;
    }
    if (lost) continue;
    const changes = play(rows, tic, 60);
    assert.deepEqual(ticks(changes, pan), want, `table ${k}`);
    assert.deepEqual(ticks(changes, pitch), want.map(([tick, pan1]) => [tick, pan1 - 1]), `pitch ${k}`);
  }
  assert.ok(jumps > 5000);
});
