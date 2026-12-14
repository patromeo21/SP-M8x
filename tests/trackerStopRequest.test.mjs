import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { withGrid } from './helpers/timingGridModule.mjs';

const moduleUrl = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
const compile = async (path) => ts.transpileModule(
  await readFile(new URL(path, import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;

test('stop-request subscribers fire when already stopped without changing stop subscribers', async () => {
  const pool = moduleUrl(await compile('../src/fx/VoiceFxPool.ts'));
  const fx = moduleUrl(withGrid(await compile('../src/fx/fxEngine.ts')).replace("'./VoiceFxPool'", `'${pool}'`));
  const groove = moduleUrl(await compile('../src/tracker/groovePresets.ts'));
  globalThis.t2StopBridge = { cancelPending() {} };
  globalThis.t2StopAudio = { stopAllVoices() {}, cancelMetronomeClicks() {} };
  globalThis.t2StopProject = { getState: () => ({}) };
  try {
    const source = withGrid(await compile('../src/tracker/trackerEngine.ts'))
      .replace("'./trackerBridge'", `'${moduleUrl('export const trackerBridge = globalThis.t2StopBridge;')}'`)
      .replace("'../audio/audioEngine'", `'${moduleUrl('export const audioEngine = globalThis.t2StopAudio;')}'`)
      .replace("'../fx/fxEngine'", `'${fx}'`)
      .replace("'../project/projectController'", `'${moduleUrl('export const projectController = globalThis.t2StopProject;')}'`)
      .replace("'./groovePresets'", `'${groove}'`);
    const { TrackerEngine } = await import(moduleUrl(source));
    const tracker = new TrackerEngine();
    let stopRequests = 0;
    let activeStops = 0;
    tracker.subscribeStopRequest(() => { stopRequests++; });
    tracker.subscribeStop(() => { activeStops++; });

    tracker.stop();
    tracker.stop();

    assert.equal(stopRequests, 2);
    assert.equal(activeStops, 0, 'existing stop subscribers remain active-transport-only');
  } finally {
    delete globalThis.t2StopBridge;
    delete globalThis.t2StopAudio;
    delete globalThis.t2StopProject;
  }
});
