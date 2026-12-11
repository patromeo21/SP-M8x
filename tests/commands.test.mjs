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
  const slots = [1, 2, 3, 4];
  const chops = ['SLI', 'STA', 'LEN', 'LOP', 'PLY'];
  const send = ['VDE', 'XDF', 'XDT', 'XDL', 'XDR'];
  assert.ok(!codes('table', 1).includes('STA'), 'sampler commands are phrase-only (Stage 4.5c)');
  const modAmounts = [...slots.map((n) => `EA${n}`), ...slots.map((n) => `LA${n}`)];
  const modRestarts = [...slots.map((n) => `ET${n}`), ...slots.map((n) => `LT${n}`)];
  assert.deepEqual(codes('phrase', 1), [...sound, ...modAmounts, 'BND', ...note, 'ECH', ...send, 'CHA', 'NTH', 'SED', ...chops]);
  assert.deepEqual(codes('phrase', 3), [...sound, ...modAmounts, ...note, 'PM', 'LOF', 'BC', ...send, 'CHA', 'NTH', 'RND', 'SED', ...chops]);
  assert.deepEqual(codes('table', 2), [...sound, ...modAmounts, ...modRestarts, 'BND', ...note, 'ECH', ...send, 'RND', 'TIC', 'HOP']);
  assert.ok(!codes('phrase', 1).includes('RND'), 'RND needs a cell to its left (Stage 4.4e-6c)');
  assert.ok(!codes('table', 2).includes('CHA'), 'CHA, NTH and SED are phrase-only');
  assert.ok(!COMMANDS.some((command) => ['FL', 'DL', 'PS', 'LF'].includes(command.code)), 'old names are gone (Stage 4.4e-6a)');
  assert.ok(!codes('phrase', 1).includes('ET1'), 'mod restarts are table-only (Stage 4.4e-5)');
  assert.deepEqual(codes('table', 'flow'), ['TIC', 'THO']);
  assert.deepEqual(codes('phrase', 'tblx'), ['TBL', 'TBX']);
  assert.ok(!codes('phrase', 1).includes('TIC'), 'table flow never shows in the phrase');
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
  assert.deepEqual(['EA1', 'LT4', 'ECH', 'BND', 'LOF', 'VOL', 'RET'].map(shownCellCode), ['EA1', 'LT4', 'ECH', 'BND', 'LOF', 'VOL', 'RET']);
  assert.deepEqual(['FL', 'XRZ', 'nope', undefined, 7].map(shownCellCode), ['OFF', 'OFF', 'OFF', 'OFF', 'OFF'], 'retired, unbuilt and junk codes show empty');
});
