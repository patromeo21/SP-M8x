// Stage 6 step 2: modules that count ticks import the shared timing grid. Tests that load source
// files as data: URLs inline it with withGrid().
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = ts.transpileModule(
  readFileSync(new URL('../../src/tracker/timingGrid.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;

export const GRID_URL = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;

export function withGrid(compiled) {
  return compiled
    .replace("'../tracker/timingGrid'", `'${GRID_URL}'`)
    .replace("'./timingGrid'", `'${GRID_URL}'`);
}
