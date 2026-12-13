import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { inlineProjectModules } from './helpers/inlineProjectModules.mjs';

const STORAGE_KEY = 'SP_M8X_PROJECT_STATE_V1';
const DEFAULTS = {
  // DJ FILTER (2026-12-13): RES, GLIDE, TYPE; GLIDE defaults to 0 (was drive CHAR 0.5).
  filterDrive: [0.25, 0, 0],
  lofi: [0.5, 0.5, 0.5],
  chorus: [0.5, 0.5, 0.5],
};

const compile = async () => ts.transpileModule(
  await readFile(new URL('../src/project/projectController.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;
const dataUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;

async function loadController(saved = new Map()) {
  globalThis.window = {};
  globalThis.localStorage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  };
  const source = inlineProjectModules(await compile());
  const moduleUrl = dataUrl(`${source}\n// ${Math.random()}`);
  return { controller: (await import(moduleUrl)).projectController, saved };
}

test('missing and malformed project controls migrate to exact defaults and persist', async () => {
  try {
    const { controller, saved } = await loadController();
    const legacy = structuredClone(controller.getState());
    delete legacy.settings.fxControls;
    controller.importProjectJson(legacy);
    assert.deepEqual(controller.getMacroFxControls(), DEFAULTS);
    assert.deepEqual(JSON.parse(saved.get(STORAGE_KEY)).settings.fxControls, DEFAULTS);
    assert.equal(JSON.parse(saved.get('SP_M8X_PROJECT_STATE_BEFORE_8_TRACKS')).settings.fxControls, undefined);

    const malformed = structuredClone(controller.getState());
    malformed.settings.fxControls = { filterDrive: [0.75], lofi: null, chorus: [0, 0, 0] };
    controller.importProjectJson(malformed);
    assert.deepEqual(controller.getMacroFxControls(), DEFAULTS);
    assert.deepEqual(JSON.parse(saved.get(STORAGE_KEY)).settings.fxControls, DEFAULTS);
    const extended = structuredClone(controller.getState());
    extended.settings.fxControls = { ...DEFAULTS, unexpected: [0, 0, 0] };
    controller.importProjectJson(extended);
    assert.deepEqual(controller.getMacroFxControls(), DEFAULTS);

    const storedMalformed = structuredClone(controller.getState());
    storedMalformed.settings.fxControls = { filterDrive: 'broken' };
    const startupStore = new Map([[STORAGE_KEY, JSON.stringify(storedMalformed)]]);
    const { controller: reloaded } = await loadController(startupStore);
    assert.deepEqual(reloaded.getMacroFxControls(), DEFAULTS);
    assert.deepEqual(JSON.parse(startupStore.get(STORAGE_KEY)).settings.fxControls, DEFAULTS);
  } finally {
    delete globalThis.window;
    delete globalThis.localStorage;
  }
});

test('finite controls clamp during migration while edits persist without undo history', async () => {
  try {
    const { controller, saved } = await loadController();
    const imported = structuredClone(controller.getState());
    imported.settings.fxControls = {
      filterDrive: [-2, 0.3, 5],
      lofi: [0.1, 0.6, 0.9],
      chorus: [2, -1, 0.4],
    };
    controller.importProjectJson(imported);
    assert.deepEqual(controller.getMacroFxControls(), {
      filterDrive: [0, 0.3, 1],
      lofi: [0.1, 0.6, 0.9],
      chorus: [1, 0, 0.4],
    });

    let notifications = 0;
    controller.subscribe(() => notifications++);
    assert.equal(controller.canUndo(), false);
    controller.setMacroFxControl('chorus', 2, 0.625);
    assert.equal(controller.getMacroFxControls().chorus[1], 0.625);
    assert.equal(controller.canUndo(), false);
    assert.equal(notifications, 1);
    assert.equal(JSON.parse(saved.get(STORAGE_KEY)).settings.fxControls.chorus[1], 0.625);
    controller.setMacroFxControl('chorus', 2, 0.625);
    assert.equal(notifications, 1);
    assert.throws(() => controller.setMacroFxControl('chorus', 4, 0.5), /slot/);
    assert.throws(() => controller.setMacroFxControl('chorus', 2, Infinity), /finite/);
    assert.throws(() => controller.setMacroFxControl('chorus', 2, 1.01), /between 0 and 1/);

    const { controller: restored } = await loadController(saved);
    assert.equal(restored.getMacroFxControls().chorus[1], 0.625);
  } finally {
    delete globalThis.window;
    delete globalThis.localStorage;
  }
});
