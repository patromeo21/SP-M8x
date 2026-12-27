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

// METER (2026-12-27): a phrase's bars (it imports the grid).
const meter = ts.transpileModule(
  readFileSync(new URL('../../src/tracker/meter.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText.replace("'./timingGrid'", `'${GRID_URL}'`);
export const METER_URL = `data:text/javascript;base64,${Buffer.from(meter).toString('base64')}`;

export function withGrid(compiled) {
  return compiled
    .replace("'../tracker/meter'", `'${METER_URL}'`)
    .replace("'./meter'", `'${METER_URL}'`)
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
