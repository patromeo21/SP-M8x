import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

test('pad pointer releases its own voice without a second click trigger', async () => {
  const effects = [];
  const listeners = new Map();
  const calls = [];
  const react = {
    createElement(type, props, ...children) { return { type, props: { ...props, children } }; },
    useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}]; },
    useRef(value) { return { current: value }; },
    useCallback(value) { return value; },
    useMemo(value) { return value(); },
    useEffect(effect) { effects.push(effect); },
  };
  const controller = { getLiveEraseState: () => ({ isPadHeld: false }), assignedPadTrack: () => null };
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.window = {
    addEventListener(name, callback) { listeners.set(name, callback); },
    removeEventListener(name) { listeners.delete(name); },
  };
  globalThis.document = {
    visibilityState: 'visible',
    addEventListener(name, callback) { listeners.set(name, callback); },
    removeEventListener(name) { listeners.delete(name); },
  };
  globalThis.__padPointerTest = { react, controller };
  try {
    const result = await build({
      entryPoints: ['src/sampler/PadBankManager.tsx'], bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'transform',
      plugins: [{
        name: 'pointer-test-mocks',
        setup(build) {
          build.onResolve({ filter: /^(react|react\/jsx-runtime|\.\.\/project\/projectController)$/ }, (args) => ({ path: args.path, namespace: 'mock' }));
          build.onLoad({ filter: /.*/, namespace: 'mock' }, (args) => ({
            contents: args.path === 'react'
              ? 'const r = globalThis.__padPointerTest.react; export default r; export const {useState,useRef,useCallback,useMemo,useEffect} = r;'
              : args.path === 'react/jsx-runtime'
                ? 'export const jsx = (type, props) => ({type, props}); export const jsxs = jsx;'
                : 'export const projectController = globalThis.__padPointerTest.controller;',
            loader: 'js',
          }));
        },
      }],
    });
    const { PadBankManager } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
    const tree = PadBankManager({
      slots: {}, activeBank: 'A', selectedPadId: 'A1', padPlayMode: 'BANK_64',
      chromaticRootOffset: 0, storageReady: true, sliActive: false,
      triggerPad(id) {
        const voice = calls.filter((entry) => entry[0] === 'start').length + 1;
        calls.push(['start', id, voice]);
        return () => calls.push(['release', id, voice]);
      },
    });
    const cleanups = effects.map((effect) => effect()).filter(Boolean);
    const findPad = (node, id) => {
      if (!node || typeof node !== 'object') return undefined;
      if (node.props?.['aria-label'] === `Pad ${id}`) return node;
      for (const child of [node.props?.children].flat(Infinity)) {
        const found = findPad(child, id);
        if (found) return found;
      }
    };
    const a1 = findPad(tree, 'A1').props;
    const a2 = findPad(tree, 'A2').props;
    const captured = new Set();
    const event = (pointerId) => ({
      pointerId,
      currentTarget: {
        setPointerCapture(id) { captured.add(id); },
        // Step 6: the pad reads where it was touched (ZONE velocity).
        getBoundingClientRect() { return { top: 0, height: 40 }; },
        hasPointerCapture(id) { return captured.has(id); },
      },
    });
    a1.onPointerDown(event(1));
    a2.onPointerDown(event(2));
    a1.onPointerUp(event(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    a1.onClick({ detail: 1 });
    assert.deepEqual(calls, [['start', 'A1', 1], ['start', 'A2', 2], ['release', 'A1', 1]]);
    a2.onPointerCancel(event(2));
    a2.onLostPointerCapture(event(2));
    assert.deepEqual(calls.at(-1), ['release', 'A2', 2]);
    assert.equal(calls.length, 4, 'cancel and lost capture must not release twice');
    a1.onPointerDown(event(3));
    listeners.get('blur')();
    assert.deepEqual(calls.at(-1), ['release', 'A1', 3]);
    a2.onPointerDown(event(4));
    cleanups.forEach((cleanup) => cleanup());
    assert.deepEqual(calls.at(-1), ['release', 'A2', 4]);
    a1.onClick({ detail: 0 });
    assert.deepEqual(calls.at(-1), ['start', 'A1', 5], 'non-pointer activation remains available');
  } finally {
    delete globalThis.__padPointerTest;
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
  }
});
