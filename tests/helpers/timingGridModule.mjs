// Stage 6 step 2: modules that count ticks import the shared timing grid. Tests that load source
// files as data: URLs inline it with withGrid().
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = ts.transpileModule(
  readFileSync(new URL('../../src/tracker/timingGrid.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;

export const GRID_URL = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;

// Stage 6 step 3b-1: the M8 grooves module (it imports the grid too).
const grooves = ts.transpileModule(
  readFileSync(new URL('../../src/tracker/grooves.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText.replace("'./timingGrid'", `'${GRID_URL}'`);
export const GROOVES_URL = `data:text/javascript;base64,${Buffer.from(grooves).toString('base64')}`;

// HALF (2026-12-25): the double clock, on top of the grid and the grooves.
const halfTime = ts.transpileModule(
  readFileSync(new URL('../../src/tracker/halfTime.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText.replace("'./timingGrid'", `'${GRID_URL}'`).replace("'./grooves'", `'${GROOVES_URL}'`);
export const HALF_TIME_URL = `data:text/javascript;base64,${Buffer.from(halfTime).toString('base64')}`;

// Stage 6 step 3d: ECH XY's tempo-locked echo times (no imports of its own).
const echoTimes = ts.transpileModule(
  readFileSync(new URL('../../src/fx/echoTimes.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;
export const ECHO_TIMES_URL = `data:text/javascript;base64,${Buffer.from(echoTimes).toString('base64')}`;

// POCKET (2026-12-26): a track's own feel (it imports the grid).
const pocket = ts.transpileModule(
  readFileSync(new URL('../../src/tracker/pocket.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText.replace("'./timingGrid'", `'${GRID_URL}'`);
export const POCKET_URL = `data:text/javascript;base64,${Buffer.from(pocket).toString('base64')}`;

// Song and chains (2026-12-30): no imports of its own but types.
const songGrid = ts.transpileModule(
  readFileSync(new URL('../../src/tracker/songGrid.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;
export const SONG_GRID_URL = `data:text/javascript;base64,${Buffer.from(songGrid).toString('base64')}`;

// The seeded rolls (their rows' commands are not read here).
const variation = ts.transpileModule(
  readFileSync(new URL('../../src/tracker/variation.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText.replace("import { commandInfo } from './commandRegistry';", 'const commandInfo = () => undefined;');
export const VARIATION_URL = `data:text/javascript;base64,${Buffer.from(variation).toString('base64')}`;

export function withGrid(compiled) {
  return compiled
    .replace("'../tracker/songGrid'", `'${SONG_GRID_URL}'`)
    .replace("'./songGrid'", `'${SONG_GRID_URL}'`)
    .replace("'../tracker/variation'", `'${VARIATION_URL}'`)
    .replace("'../tracker/pocket'", `'${POCKET_URL}'`)
    .replace("'./pocket'", `'${POCKET_URL}'`)
    .replace("'../fx/echoTimes'", `'${ECHO_TIMES_URL}'`)
    .replace("'./echoTimes'", `'${ECHO_TIMES_URL}'`)
    .replace("'../tracker/timingGrid'", `'${GRID_URL}'`)
    .replace("'./timingGrid'", `'${GRID_URL}'`)
    .replace("'../tracker/grooves'", `'${GROOVES_URL}'`)
    .replace("'./grooves'", `'${GROOVES_URL}'`)
    .replace("'../tracker/halfTime'", `'${HALF_TIME_URL}'`)
    .replace("'./halfTime'", `'${HALF_TIME_URL}'`);
}
