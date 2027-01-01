import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const result = await build({
  entryPoints: ['src/tracker/commands.tsx'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  jsx: 'automatic',
});
const { COMMANDS, commandsFor, commandInfo, shownCellCode } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);

const codes = (place, column) => commandsFor(place, column).flatMap((group) => group.commands.map((command) => command.code));

test('pickers only offer commands that work today, in the cells that can run them (Stage 4.4e-1)', () => {
  const sound = ['VOL', 'PIT', 'FIN', 'PAN', 'LPF', 'HPF', 'RES'];
  const note = ['NOFF', 'KIL', 'DEL', 'RET', 'PSL']; // PSL on since Stage 4.7
  // M8 alignment (owner decision 2026-12-12): EA/LA/ET/LT 1-2 like the M8; 3-4 load from old saves only.
  const slots = [1, 2];
  const chops = ['SLI', 'STA', 'LEN', 'LOP', 'PLY'];
  const send = ['VDE', 'XDF', 'XDT', 'XDL', 'XDR'];
  // MIXER commands (2026-12-13): DJ filter and track volumes, M8 style.
  const mixer = ['DJC', 'DJR', 'DJT', 'VT1', 'VT2', 'VT3', 'VT4', 'VT5', 'VT6', 'VT7', 'VT8'];
  assert.ok(!codes('table', 1).includes('STA'), 'sampler commands are phrase-only (Stage 4.5c)');
  const modAmounts = [...slots.map((n) => `EA${n}`), ...slots.map((n) => `LA${n}`)];
  const modRestarts = [...slots.map((n) => `ET${n}`), ...slots.map((n) => `LT${n}`)];
  // M8 alignment: RND re-plays its own lane (any lane), RNL is the old RND, phrase HOP, table CHA.
  // GGR (Stage 6 step 3b-1): the song groove switch; GRV and RMX (3b-2): a track's groove and the M8 re-sync. Phrase only.
  assert.deepEqual(codes('phrase', 1), [...sound, ...modAmounts, 'BND', ...note, 'ECH', ...send, ...mixer, 'CHA', 'NTH', 'RND', 'RNL', 'SED', ...chops, 'TIC', 'GGR', 'GRV', 'RMX', 'HOP', 'REP', 'RTO', 'THO']);
  // Step 6b (owner 2026-12-15): PM and LOF retired; BC is the per-hit degrade.
  assert.deepEqual(codes('phrase', 3), [...sound, ...modAmounts, ...note, 'BC', ...send, ...mixer, 'CHA', 'NTH', 'RND', 'RNL', 'SED', ...chops, 'TIC', 'GGR', 'GRV', 'RMX', 'HOP', 'REP', 'RTO', 'THO']);
  assert.deepEqual(codes('table', 2), [...sound, ...modAmounts, ...modRestarts, 'BND', ...note, 'ECH', ...send, ...mixer, 'CHA', 'RND', 'RNL', 'TIC', 'HOP', 'REP', 'RTO', 'THO']);
  assert.ok(!codes('table', 2).includes('NTH') && !codes('table', 2).includes('SED'), 'NTH and SED are phrase-only');
  assert.ok(!codes('phrase', 1).includes('EA3'), 'EA3/EA4 are kept for old saves but not offered');
  assert.ok(!COMMANDS.some((command) => ['FL', 'DL', 'PS', 'LF'].includes(command.code)), 'old names are gone (Stage 4.4e-6a)');
  assert.ok(!COMMANDS.some((command) => ['PM', 'LOF'].includes(command.code)), 'PM and LOF are retired (step 6b)');
  assert.ok(!codes('phrase', 1).includes('ET1'), 'mod restarts are table-only (Stage 4.4e-5)');
  // The FLOW column is gone (owner 2026-12-31, as on the M8): THO sits in the FX columns with TIC and HOP.
  assert.deepEqual(codes('table', 'flow'), []);
  assert.deepEqual(codes('phrase', 'tblx'), ['TBL', 'TBX']);
  // TIC joined the phrase on 2026-12-31 (owner): the speed of the TBX beside it.
  // THO joined it the same day (owner): the row the hit's table, or the TBX beside it, starts at.
  assert.ok(codes('phrase', 1).includes('THO'));
  assert.ok(COMMANDS.filter((command) => !command.available).every((command) => !codes('table', 1).includes(command.code)), 'unbuilt commands stay hidden');
});

test('every command has a sane, unique entry (Stage 4.4e-1)', () => {
  const seen = new Set();
  for (const command of COMMANDS) {
    assert.ok(!seen.has(command.code), `${command.code} is listed once`);
    seen.add(command.code);
    assert.ok(command.min <= command.defaultValue && command.defaultValue <= command.max, `${command.code} default is in range`);
    assert.ok(command.help.length > 0 && command.help.length <= 90, `${command.code} help fits one line`);
  }
  assert.equal(commandInfo('THO').group, 'Flow');
  assert.equal(commandInfo('CHA').scope, 'track', 'chance is track-scope');
  assert.equal(commandInfo('PIT').mode, 'relative', 'pitch adds to the sound');
  assert.equal(commandInfo('nope'), undefined);
});

test('cells show every built command, so mod commands no longer show as OFF (Stage 4.4e-6a)', () => {
  // Step 6b: LOF and PM are retired, so they show empty like the other retired codes.
  assert.deepEqual(['EA1', 'LT4', 'ECH', 'BND', 'BC', 'VOL', 'RET'].map(shownCellCode), ['EA1', 'LT4', 'ECH', 'BND', 'BC', 'VOL', 'RET']);
  assert.deepEqual(['FL', 'LOF', 'PM', 'XRZ', 'nope', undefined, 7].map(shownCellCode), ['OFF', 'OFF', 'OFF', 'OFF', 'OFF', 'OFF', 'OFF'], 'retired, unbuilt and junk codes show empty');
});
