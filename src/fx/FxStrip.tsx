import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { trackerEngine } from '../tracker/trackerEngine';
import {
  createMacroFxFrameScheduler,
  latestMacroFxPointer,
  mapMacroFxAmount,
  moveMacroFxPointers,
  type FxBus,
  type MacroFx,
  type MacroFxAmounts,
  type RmxLength,
} from './fxEngine';

type Trigger = MacroFx | 'rmx';
type Held = { bus: FxBus; effect: Trigger; amount: number; order: number; ready: boolean };

const triggers: { effect: Trigger; label: string }[] = [
  { effect: 'filterDrive', label: 'FILTER+DRIVE' },
  { effect: 'rmx', label: 'RMX' },
  { effect: 'lofi', label: 'LO-FI' },
  { effect: 'chorus', label: 'CHORUS' },
  { effect: 'mute', label: 'PUNCH-MUTE' },
];
const buses: FxBus[] = ['A', 'B', 'MST'];
const lengths: RmxLength[] = [1, 2, 4];
const macroEffects: MacroFx[] = ['filterDrive', 'lofi', 'chorus', 'mute'];

export function FxStrip() {
  const [bus, setBus] = useState<FxBus>('MST');
  const [length, setLength] = useState<RmxLength>(1);
  const [pressed, setPressed] = useState<readonly Held[]>([]);
  const [error, setError] = useState('');
  const pointers = useRef(new Map<number, Held>());
  const buttonRefs = useRef(new Map<Trigger, HTMLButtonElement>());
  const nextOrder = useRef(0);
  const generation = useRef(0);
  const frameScheduler = useRef<ReturnType<typeof createMacroFxFrameScheduler> | null>(null);

  const setFill = (effect: Trigger) => {
    const pointer = latestMacroFxPointer(
      [...pointers.current.values()].filter((held) => held.effect === effect),
    );
    buttonRefs.current.get(effect)?.style.setProperty(
      '--macro-fill',
      `${pointer ? (pointer.amount / 255) * 100 : 0}%`,
    );
  };

  const buildAmounts = (target: FxBus): MacroFxAmounts => {
    const amounts: MacroFxAmounts = {};
    for (const effect of macroEffects) {
      const pointer = latestMacroFxPointer(
        [...pointers.current.values()].filter(
          (held) => held.bus === target && held.effect === effect && held.ready,
        ),
      );
      if (pointer) amounts[effect] = effect === 'mute' ? 255 : pointer.amount;
    }
    return amounts;
  };

  const applyAll = (activeDuration: number) => {
    if (!audioEngine.getContext()) return;
    buses.forEach((target) => audioEngine.setMacroFx(target, buildAmounts(target), activeDuration));
  };

  const cancelFrame = () => {
    frameScheduler.current?.cancel();
  };

  const scheduleApply = (activeDuration = 0.01) => {
    frameScheduler.current ??= createMacroFxFrameScheduler(
      (callback) => window.requestAnimationFrame(callback),
      (frameId) => window.cancelAnimationFrame(frameId),
      applyAll,
    );
    frameScheduler.current.schedule(activeDuration);
  };

  const refreshPressed = () => {
    setPressed([...pointers.current.values()]);
    triggers.forEach(({ effect }) => setFill(effect));
  };

  const clearHeld = (updateState: boolean) => {
    generation.current++;
    cancelFrame();
    pointers.current.clear();
    trackerEngine.stopRmx();
    if (audioEngine.getContext()) buses.forEach((target) => audioEngine.setMacroFx(target, {}, 0.05));
    if (updateState) setPressed([]);
    triggers.forEach(({ effect }) => setFill(effect));
  };

  useEffect(() => {
    const unsubscribe = trackerEngine.subscribeStopRequest(() => clearHeld(true));
    return () => {
      unsubscribe();
      clearHeld(false);
    };
  }, []);

  const end = (pointerId: number) => {
    const held = pointers.current.get(pointerId);
    if (!held) return;
    pointers.current.delete(pointerId);
    if (held.effect === 'rmx') trackerEngine.stopRmx();
    refreshPressed();
    scheduleApply(0.05);
  };

  const moveBus = (target: FxBus) => {
    if (target === bus) return;
    moveMacroFxPointers(pointers.current.values(), target);
    setBus(target);
    refreshPressed();
    scheduleApply(0.05);
  };

  const updateAmount = (event: ReactPointerEvent<HTMLButtonElement>, held: Held) => {
    if (held.effect === 'rmx' || held.effect === 'mute') return;
    const bounds = event.currentTarget.getBoundingClientRect();
    held.amount = mapMacroFxAmount(event.clientX, bounds.left, bounds.width);
    held.order = ++nextOrder.current;
    setFill(held.effect);
    scheduleApply(0.01);
  };

  return (
    <div className="macro-dock" aria-label="Performance macro dock">
      <div className="macro-presets-overlay">
        <div className="macro-presets" aria-label="RMX repeat length">
          {lengths.map((value, index) => (
            <button
              type="button"
              key={value}
              aria-label={`RMX preset ${index + 1}: ${value} ${value === 1 ? 'row' : 'rows'}`}
              aria-pressed={length === value}
              disabled={pressed.some((held) => held.effect === 'rmx')}
              className={length === value ? 'is-selected' : ''}
              onClick={() => setLength(value)}
            >
              P{index + 1}
            </button>
          ))}
        </div>
      </div>
      <div className="macro-row">
        <div className="macro-bus-selector" aria-label="Macro bus">
          {buses.map((target) => (
            <button
              type="button"
              key={target}
              aria-label={`Macro bus ${target}`}
              aria-pressed={bus === target}
              className={bus === target ? 'is-selected' : ''}
              onClick={() => moveBus(target)}
            >
              {target}
            </button>
          ))}
        </div>
        {triggers.map(({ effect, label }) => (
          <button
            type="button"
            key={effect}
            ref={(element) => {
              if (element) buttonRefs.current.set(effect, element);
              else buttonRefs.current.delete(effect);
            }}
            aria-label={`${label} punch-in`}
            aria-pressed={pressed.some((held) => held.bus === bus && held.effect === effect)}
            className="macro-trigger"
            onPointerDown={(event) => {
              event.preventDefault();
              if (pointers.current.has(event.pointerId)) return;
              if (effect === 'rmx' && [...pointers.current.values()].some((held) => held.effect === 'rmx')) return;

              if (effect === 'rmx' && !trackerEngine.startRmx(bus, length)) {
                setError('START PLAYBACK BEFORE RMX');
                return;
              }

              const pointerId = event.pointerId;
              event.currentTarget.setPointerCapture(event.pointerId);
              const bounds = event.currentTarget.getBoundingClientRect();
              const held: Held = {
                bus,
                effect,
                amount: effect === 'mute' ? 255 : mapMacroFxAmount(event.clientX, bounds.left, bounds.width),
                order: ++nextOrder.current,
                ready: effect === 'rmx' || Boolean(audioEngine.getContext()),
              };
              pointers.current.set(event.pointerId, held);
              refreshPressed();
              setError('');
              scheduleApply(0.01);

              if (effect === 'rmx') return;
              const currentGeneration = generation.current;
              void audioEngine.initialize().then(() => {
                if (
                  currentGeneration !== generation.current ||
                  pointers.current.get(pointerId) !== held
                ) return;
                held.ready = true;
                refreshPressed();
                scheduleApply(0.01);
              }).catch((failure: unknown) => {
                console.error('[SP-M8x] Could not activate macro FX:', failure);
                if (pointers.current.get(pointerId) === held) {
                  pointers.current.delete(pointerId);
                  refreshPressed();
                  scheduleApply(0.05);
                  setError('MACRO FX UNAVAILABLE');
                }
              });
            }}
            onPointerMove={(event) => {
              const held = pointers.current.get(event.pointerId);
              if (held && held.effect === effect) updateAmount(event, held);
            }}
            onPointerUp={(event) => end(event.pointerId)}
            onPointerCancel={(event) => end(event.pointerId)}
            onLostPointerCapture={(event) => end(event.pointerId)}
            onContextMenu={(event) => event.preventDefault()}
          >
            {label}
          </button>
        ))}
      </div>
      {error && <span role="alert" className="text-[9px] text-rose-400">{error}</span>}
    </div>
  );
}

export default FxStrip;