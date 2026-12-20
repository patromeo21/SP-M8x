import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { percentUnit } from '../components/units';
import { NudgeValue } from '../components/NudgeValue';
import { projectController } from '../project/projectController';
import { trackerEngine } from '../tracker/trackerEngine';
import {
  createMacroFxFrameScheduler,
  DEFAULT_MACRO_FX_CONTROLS,
  DJ_FILTER_TYPE_LABELS,
  djFilterGlide,
  djFilterType,
  latestMacroFxPointer,
  mapMacroFxAmount,
  moveMacroFxPointers,
  type FxBus,
  type MacroFx,
  type MacroFxAmounts,
  type MacroFxControl,
  type MacroFxControls,
  RMX_MODES,
  type RmxMode,
} from './fxEngine';

export type Trigger = MacroFx | 'rmx' | 'tape';
export type ControlEffect = Exclude<MacroFx, 'mute'>;
type Held = { bus: FxBus; effect: Trigger; amount: number; order: number; ready: boolean };
type PendingControl = { effect: ControlEffect; slot: MacroFxControl; value: number };

export const triggers: { effect: Trigger; label: string }[] = [
  { effect: 'filterDrive', label: 'DJ FILTER' },
  // DJFX LOOPER (SP-404's name; was RMX until 2026-12-14, when RMX became the M8 re-sync command). Live-only.
  { effect: 'rmx', label: 'DJFX LOOPER' },
  { effect: 'lofi', label: 'LO-FI' },
  { effect: 'chorus', label: 'CHORUS' },
  { effect: 'mute', label: 'PUNCH-MUTE' },
  // Live-only (2026-12-13): finger left of centre = tape stop (slower to the left), right = back spin.
  { effect: 'tape', label: 'TAPE STOP' },
];
const buses: FxBus[] = ['A', 'B', 'MST'];
export const rmxModeLabel = (mode: RmxMode): string => (typeof mode === 'number' ? String(mode) : mode);
export const rmxModeHelp = (mode: RmxMode): string => {
  if (mode === 1) return '1 step loop';
  if (mode === 2) return '2 step loop';
  if (mode === 4) return '4 step loop';
  if (mode === 'T4') return 'repeat every 4 ticks (2 per step)';
  if (mode === 'T3') return 'repeat every 3 ticks (triplet roll)';
  if (mode === 'T2') return 'repeat every 2 ticks (4 per step)';
  return 'shuffle: ticks 0 and 5 (long-short)';
};
const macroEffects: MacroFx[] = ['filterDrive', 'lofi', 'chorus', 'mute'];
export const controlEffects: ControlEffect[] = ['filterDrive', 'lofi', 'chorus'];
export const controlLabels: Record<ControlEffect, [string, string, string]> = {
  filterDrive: ['RES', 'GLIDE', 'TYPE'],
  lofi: ['BITS', 'RATE*', 'TONE'],
  chorus: ['RATE', 'MIX', 'WIDTH'],
};

function copyControls(controls: MacroFxControls): MacroFxControls {
  return {
    filterDrive: [...controls.filterDrive],
    lofi: [...controls.lofi],
    chorus: [...controls.chorus],
  };
}

/** CTRL readout: DJ FILTER GLIDE in seconds and TYPE by name; the rest in %. */
export function controlReadout(effect: ControlEffect, slot: MacroFxControl, value: number): string {
  if (effect === 'filterDrive' && slot === 2) return `${djFilterGlide(value).toFixed(2)} s`;
  if (effect === 'filterDrive' && slot === 3) return DJ_FILTER_TYPE_LABELS[djFilterType(value)];
  return percentUnit(Math.round(value * 255), 255);
}

function controlKey(effect: ControlEffect, slot: MacroFxControl): string {
  return `${effect}:${slot}`;
}

/**
 * The punch-in FX logic (bus, held effects, CTRL 1-3, DJFX LOOPER length), shared by the SAMPLER
 * dock (FxStrip) and the main panel's EFFECTS bay (2d, 2026-12-20). Mount one user at a time.
 */
export function usePunchInFx() {
  const [bus, setBus] = useState<FxBus>('MST');
  const [controlEffect, setControlEffect] = useState<ControlEffect>('filterDrive');
  const [length, setLength] = useState<RmxMode>(1);
  const [pressed, setPressed] = useState<readonly Held[]>([]);
  const [error, setError] = useState('');
  const pointers = useRef(new Map<number, Held>());
  const buttonRefs = useRef(new Map<Trigger, HTMLButtonElement>());
  const nextOrder = useRef(0);
  const generation = useRef(0);
  const frameScheduler = useRef<ReturnType<typeof createMacroFxFrameScheduler> | null>(null);
  const projectState = useRef(projectController.getState());
  const appliedControls = useRef<MacroFxControls | null>(null);
  const controlDrafts = useRef(new Map<string, number>());
  const pendingControls = useRef(new Map<string, PendingControl>());
  const controlFrame = useRef<number | null>(null);
  const [controlRevision, setControlRevision] = useState(0);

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
    if (audioEngine.getContext()) {
      buses.forEach((target) => {
        audioEngine.setMacroFx(target, {}, 0.05);
        audioEngine.releaseTapeStop(target);
      });
    }
    if (updateState) setPressed([]);
    triggers.forEach(({ effect }) => setFill(effect));
  };

  const flushControlFrame = () => {
    if (controlFrame.current !== null) window.cancelAnimationFrame(controlFrame.current);
    controlFrame.current = null;
    for (const [key, pending] of pendingControls.current) {
      audioEngine.setMacroFxControl(pending.effect, pending.slot, pending.value);
      if (appliedControls.current) appliedControls.current[pending.effect][pending.slot - 1] = pending.value;
      pendingControls.current.delete(key);
    }
  };

  const queueControlChange = (effect: ControlEffect, slot: MacroFxControl, hex: number) => {
    const value = hex / 255;
    const key = controlKey(effect, slot);
    controlDrafts.current.set(key, value);
    pendingControls.current.set(key, { effect, slot, value });
    if (controlFrame.current !== null) return;
    controlFrame.current = window.requestAnimationFrame(flushControlFrame);
  };

  const finishControlChange = (effect: ControlEffect, slot: MacroFxControl) => {
    const key = controlKey(effect, slot);
    const value = controlDrafts.current.get(key);
    if (value === undefined) return;
    pendingControls.current.delete(key);
    flushControlFrame();
    audioEngine.setMacroFxControl(effect, slot, value);
    if (appliedControls.current) appliedControls.current[effect][slot - 1] = value;
    controlDrafts.current.delete(key);
    pendingControls.current.delete(key);
    projectController.setMacroFxControl(effect, slot, value);
  };

  const selectControlEffect = (effect: ControlEffect) => {
    for (const slot of [1, 2, 3] as const) {
      if (controlDrafts.current.has(controlKey(controlEffect, slot))) {
        finishControlChange(controlEffect, slot);
      }
    }
    setControlEffect(effect);
  };

  const resetControl = (effect: ControlEffect, slot: MacroFxControl) => {
    const key = controlKey(effect, slot);
    const value = DEFAULT_MACRO_FX_CONTROLS[effect][slot - 1];
    controlDrafts.current.delete(key);
    pendingControls.current.delete(key);
    flushControlFrame();
    audioEngine.setMacroFxControl(effect, slot, value);
    if (appliedControls.current) appliedControls.current[effect][slot - 1] = value;
    projectController.setMacroFxControl(effect, slot, value);
  };

  useEffect(() => {
    const syncControls = (state = projectController.getState(), force = false) => {
      const controls = state.settings.fxControls ?? projectController.getMacroFxControls();
      const previous = appliedControls.current;
      for (const effect of controlEffects) {
        for (const slot of [1, 2, 3] as const) {
          const draftKey = controlKey(effect, slot);
          if (!force && controlDrafts.current.has(draftKey)) continue;
          if (force || !previous || previous[effect][slot - 1] !== controls[effect][slot - 1]) {
            audioEngine.setMacroFxControl(effect, slot, controls[effect][slot - 1]);
          }
        }
      }
      const nextApplied = copyControls(controls);
      if (!force && previous) {
        for (const effect of controlEffects) {
          for (const slot of [1, 2, 3] as const) {
            if (controlDrafts.current.has(controlKey(effect, slot))) {
              nextApplied[effect][slot - 1] = previous[effect][slot - 1];
            }
          }
        }
      }
      appliedControls.current = nextApplied;
    };
    syncControls(projectState.current, true);
    const unsubscribe = projectController.subscribe((state) => {
      const replaced = state !== projectState.current;
      if (replaced) {
        if (controlFrame.current !== null) window.cancelAnimationFrame(controlFrame.current);
        controlFrame.current = null;
        pendingControls.current.clear();
        controlDrafts.current.clear();
        setControlRevision((revision) => revision + 1);
      }
      projectState.current = state;
      syncControls(state, replaced);
    });
    return () => {
      unsubscribe();
      if (controlFrame.current !== null) window.cancelAnimationFrame(controlFrame.current);
      controlFrame.current = null;
      const saved = projectController.getMacroFxControls();
      for (const effect of controlEffects) {
        for (const slot of [1, 2, 3] as const) {
          if (controlDrafts.current.has(controlKey(effect, slot))) {
            audioEngine.setMacroFxControl(effect, slot, saved[effect][slot - 1]);
          }
        }
      }
      pendingControls.current.clear();
      controlDrafts.current.clear();
    };
  }, []);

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
    if (held.effect === 'tape' && audioEngine.getContext()) audioEngine.releaseTapeStop(held.bus);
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
    // RMX, MUTE and TAPE STOP keep what the press chose; the others follow the finger.
    if (held.effect === 'rmx' || held.effect === 'mute' || held.effect === 'tape') return;
    const bounds = event.currentTarget.getBoundingClientRect();
    held.amount = mapMacroFxAmount(event.clientX, bounds.left, bounds.width);
    held.order = ++nextOrder.current;
    setFill(held.effect);
    scheduleApply(0.01);
  };

  const triggerDown = (effect: Trigger, event: ReactPointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (effect === 'filterDrive' || effect === 'lofi' || effect === 'chorus') {
      selectControlEffect(effect);
    }
    if (pointers.current.has(event.pointerId)) return;
    if (effect === 'rmx' && [...pointers.current.values()].some((held) => held.effect === 'rmx')) return;
    if (effect === 'tape' && [...pointers.current.values()].some((held) => held.effect === 'tape')) return;

    if (effect === 'rmx' && !trackerEngine.startRmx(bus, length)) {
      setError('PRESS PLAY FOR DJFX LOOPER');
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
    if (effect === 'tape' && held.ready) audioEngine.engageTapeStop(held.bus, held.amount / 255);

    if (effect === 'rmx') return;
    const currentGeneration = generation.current;
    void audioEngine.initialize().then(() => {
      if (
        currentGeneration !== generation.current ||
        pointers.current.get(pointerId) !== held
      ) return;
      const engageTape = effect === 'tape' && !held.ready;
      held.ready = true;
      if (engageTape) audioEngine.engageTapeStop(held.bus, held.amount / 255);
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
  };

  const triggerMove = (effect: Trigger, event: ReactPointerEvent<HTMLButtonElement>) => {
    const held = pointers.current.get(event.pointerId);
    if (held && held.effect === effect) updateAmount(event, held);
  };

  const triggerRef = (effect: Trigger) => (element: HTMLButtonElement | null) => {
    if (element) buttonRefs.current.set(effect, element);
    else buttonRefs.current.delete(effect);
  };

  /** CTRL n of the effect: the value being dragged, or the saved one. */
  const controlValue = (effect: ControlEffect, slot: MacroFxControl): number =>
    controlDrafts.current.get(controlKey(effect, slot)) ?? projectController.getMacroFxControls()[effect][slot - 1];

  return {
    bus, moveBus, controlEffect, selectControlEffect, length, setLength, pressed, error, controlRevision,
    controlValue, queueControlChange, finishControlChange, resetControl,
    triggerDown, triggerMove, triggerEnd: end, triggerRef,
  };
}

export function FxStrip() {
  const {
    bus, moveBus, controlEffect, selectControlEffect, length, setLength, pressed, error, controlRevision,
    controlValue, queueControlChange, finishControlChange, resetControl,
    triggerDown, triggerMove, triggerEnd, triggerRef,
  } = usePunchInFx();

  return (
    <div className="macro-dock" aria-label="Performance macro dock">
      <div className="macro-presets-overlay">
        <div className="macro-ctrl-panel" aria-label="Punch-in effect controls">
          <div className="macro-ctrl-effects" aria-label="CTRL effect">
            {controlEffects.map((effect) => (
              <button
                type="button"
                key={effect}
                aria-label={`Show ${triggers.find((trigger) => trigger.effect === effect)?.label} controls`}
                aria-pressed={controlEffect === effect}
                className={controlEffect === effect ? 'is-selected' : ''}
                onClick={() => selectControlEffect(effect)}
              >
                {effect === 'filterDrive' ? 'DJF' : effect === 'lofi' ? 'LO-FI' : 'CHORUS'}
              </button>
            ))}
          </div>
          <div className="macro-ctrl-values" aria-label={`${controlEffect} CTRL 1 through 3`}>
            {([1, 2, 3] as const).map((slot) => {
              const label = controlLabels[controlEffect][slot - 1];
              const value = controlValue(controlEffect, slot);
              const inactive = controlEffect === 'lofi' && slot === 2;
              const readOnly = projectController.isReadOnly();
              const disabled = inactive || readOnly;
              const disabledReason = inactive ? 'inactive until DSP step' : readOnly ? 'project is read-only' : '';
              return (
                <label key={`${controlRevision}-${controlEffect}-${slot}`} className="macro-ctrl-value">
                  <span title={inactive ? 'Inactive until the DSP step' : readOnly ? 'Project is read-only' : undefined}>{label}</span>
                  <NudgeValue
                    value={Math.round(value * 255)}
                    min={0}
                    max={255}
                    defaultValue={Math.round(DEFAULT_MACRO_FX_CONTROLS[controlEffect][slot - 1] * 255)}
                    label={`${controlEffect} CTRL ${slot}${disabledReason ? `, ${disabledReason}` : ''}`}
                    digits={2}
                    disabled={disabled}
                    onChange={(hex) => queueControlChange(controlEffect, slot, hex)}
                    onEditEnd={() => finishControlChange(controlEffect, slot)}
                    onReset={() => resetControl(controlEffect, slot)}
                  />
                  <span className="text-zinc-500">{controlReadout(controlEffect, slot, value)}</span>
                </label>
              );
            })}
          </div>
        </div>
        <div className="macro-presets" aria-label="DJFX LOOPER length">
          {RMX_MODES.map((value) => (
            <button
              type="button"
              key={String(value)}
              aria-label={`DJFX LOOPER ${rmxModeLabel(value)}: ${rmxModeHelp(value)}`}
              title={rmxModeHelp(value)}
              aria-pressed={length === value}
              disabled={pressed.some((held) => held.effect === 'rmx')}
              className={`${length === value ? 'is-selected' : ''} ${value === 'T4' ? 'rmx-group-start' : ''}`}
              onClick={() => setLength(value)}
            >
              {rmxModeLabel(value)}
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
            ref={triggerRef(effect)}
            aria-label={`${label} punch-in`}
            aria-pressed={pressed.some((held) => held.bus === bus && held.effect === effect)}
            data-control-selected={effect === controlEffect ? 'true' : undefined}
            className="macro-trigger"
            onPointerDown={(event) => triggerDown(effect, event)}
            onPointerMove={(event) => triggerMove(effect, event)}
            onPointerUp={(event) => triggerEnd(event.pointerId)}
            onPointerCancel={(event) => triggerEnd(event.pointerId)}
            onLostPointerCapture={(event) => triggerEnd(event.pointerId)}
            onClick={() => {
              if (effect === 'filterDrive' || effect === 'lofi' || effect === 'chorus') {
                selectControlEffect(effect);
              }
            }}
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