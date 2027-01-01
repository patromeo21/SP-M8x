import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
import ts from 'typescript';
import { withGrid } from './timingGridModule.mjs';

const transpile = (url) => ts.transpileModule(
  readFileSync(url, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;

const compile = (path) => transpile(new URL(`../../src/project/${path}`, import.meta.url));
const compileSrc = (path) => transpile(new URL(`../../src/${path}`, import.meta.url));

const dataUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const stepTypes = compileSrc('tracker/stepTypes.ts');
const padIds = compileSrc('sampler/padIds.ts');
const types = compileSrc('types.ts');
// padEraseAndClear has its own runtime imports, which must be inlined too.
const padEraseAndClear = withGrid(compileSrc('tracker/padEraseAndClear.ts'))
  .replace("'../sampler/padIds'", `'${dataUrl(padIds)}'`)
  .replace("'../types'", `'${dataUrl(types)}'`);
const ahdsr = compileSrc('audio/ahdsr.ts');
const voiceFxPool = withGrid(compileSrc('fx/VoiceFxPool.ts'));
const fxEngine = withGrid(compileSrc('fx/fxEngine.ts'))
  .replace("'./VoiceFxPool'", `'${dataUrl(voiceFxPool)}'`);
// instruments.ts imports ahdsr, modulation and fxRenames, so inline them too.
const modulation = compileSrc('audio/modulation.ts');
const fxRenames = compile('fxRenames.ts');
const instruments = withGrid(compile('instruments.ts'))
  .replace("'./fxRenames'", `'${dataUrl(fxRenames)}'`)
  .replace("'../audio/ahdsr'", `'${dataUrl(ahdsr)}'`)
  .replace("'../audio/modulation'", `'${dataUrl(modulation)}'`);

// 16-step phrases (2026-12-30): the conversion, with what it imports.
const phraseMigration = buildSync({
  entryPoints: [new URL('../../src/project/phraseMigration.ts', import.meta.url).pathname], bundle: true, write: false, format: 'esm', logLevel: 'error',
}).outputFiles[0].text;

// The FLOW column's cells (2026-12-31).
const tableFlow = buildSync({
  entryPoints: [new URL('../../src/project/tableFlow.ts', import.meta.url).pathname], bundle: true, write: false, format: 'esm', logLevel: 'error',
}).outputFiles[0].text;

// Controller tests import projectController.ts as a data: URL, so its relative
// imports must be rewritten to inlined data: URLs before loading.
export function inlineProjectModules(controllerSource) {
  return withGrid(controllerSource)
    .replace("'./undoStack'", `'${dataUrl(compile('undoStack.ts').replace("'./instruments'", `'${dataUrl(instruments)}'`))}'`)
    .replace("'./stepModel'", `'${dataUrl(withGrid(compile('stepModel.ts')))}'`)
    .replace("'./fxRenames'", `'${dataUrl(fxRenames)}'`)
    .replace("'./condToCha'", `'${dataUrl(compile('condToCha.ts'))}'`)
    .replace("'../tracker/stepTypes'", `'${dataUrl(stepTypes)}'`)
    .replace("'../sampler/padIds'", `'${dataUrl(padIds)}'`)
    .replace("'../tracker/padEraseAndClear'", `'${dataUrl(padEraseAndClear)}'`)
    .replace("'../audio/ahdsr'", `'${dataUrl(ahdsr)}'`)
    .replace("'../fx/fxEngine'", `'${dataUrl(fxEngine)}'`)
    .replace("'../fx/sendDelay'", `'${dataUrl(compileSrc('fx/sendDelay.ts'))}'`)
    .replace("'../fx/sidechain'", `'${dataUrl(withGrid(compileSrc('fx/sidechain.ts')))}'`)
    .replace("'./m8CommandMigration'", `'${dataUrl(withGrid(compile('m8CommandMigration.ts')))}'`)
    .replace("'./savedMeter'", `'${dataUrl(compile('savedMeter.ts'))}'`)
    .replace("'./phraseMigration'", `'${dataUrl(phraseMigration)}'`)
    .replace("'./ticModes'", `'${dataUrl(compile('ticModes.ts'))}'`)
    .replace("'./tableFlow'", `'${dataUrl(tableFlow)}'`)
    .replace("'./instruments'", `'${dataUrl(instruments)}'`);
}
