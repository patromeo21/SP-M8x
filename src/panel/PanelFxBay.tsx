import { useState } from 'react';
import { Knob } from '../components/Knob';
import { DEFAULT_MACRO_FX_CONTROLS, RMX_MODES, type FxBus } from '../fx/fxEngine';
import {
  controlLabels,
  controlReadout,
  rmxModeHelp,
  rmxModeLabel,
  triggers,
  usePunchInFx,
  type Trigger,
} from '../fx/FxStrip';
import { projectController } from '../project/projectController';

/** Panel key names (two lines where the v5 keys have them). */
const KEY_LABELS: Record<Trigger, [string, string?]> = {
  filterDrive: ['DJ', 'FILTER'],
  rmx: ['DJFX', 'LOOPER'],
  lofi: ['LO-FI'],
  chorus: ['CHORUS'],
  mute: ['PUNCH', 'MUTE'],
  tape: ['TAPE', 'STOP'],
};
const BUSES: FxBus[] = ['A', 'B', 'MST'];

/**
 * EFFECTS bay (CSS step 2d, 2026-12-20): the six punch-in keys (hold to punch in; DJ FILTER,
 * LO-FI and CHORUS follow the finger sideways, TAPE STOP left = stop / right = back spin),
 * the target bus A / B / MST, and CTRL 1-3 knobs for the effect touched last (SP-404 style).
 * Touching DJFX LOOPER swaps the knobs for its length keys. Same engine as the SAMPLER dock.
 */
export function PanelFxBay() {
  const fx = usePunchInFx();
  const [looperFocus, setLooperFocus] = useState(false);
  const readOnly = projectController.isReadOnly();
  const name = looperFocus ? 'DJFX LOOPER' : triggers.find((trigger) => trigger.effect === fx.controlEffect)?.label ?? '';

  return (
    <div className="bay fx-bay">
      <div className="bay-title">
        <span>EFFECTS</span>
        <span className={fx.error ? 'fx-error' : ''}>{fx.error || `${name} → ${fx.bus}`}</span>
      </div>
      <div className="fx-top">
        <div className="fx-bus" aria-label="Punch-in bus">
          {BUSES.map((target) => (
            <button key={target} type="button" className={`btn icy ${fx.bus === target ? 'active' : ''}`}
              aria-pressed={fx.bus === target} aria-label={`Punch-in bus ${target}`} onClick={() => fx.moveBus(target)}>{target}</button>
          ))}
        </div>
        {looperFocus ? (
          <div className="fx-looper" aria-label="DJFX LOOPER length">
            {RMX_MODES.map((mode) => (
              <button key={String(mode)} type="button" title={rmxModeHelp(mode)}
                aria-label={`DJFX LOOPER ${rmxModeLabel(mode)}: ${rmxModeHelp(mode)}`}
                aria-pressed={fx.length === mode} disabled={fx.pressed.some((held) => held.effect === 'rmx')}
                className={`btn icy ${fx.length === mode ? 'active' : ''}`} onClick={() => fx.setLength(mode)}>{rmxModeLabel(mode)}</button>
            ))}
          </div>
        ) : (
          <div className="knob-row" key={`${fx.controlRevision}-${fx.controlEffect}`}>
            {([1, 2, 3] as const).map((slot) => {
              const effect = fx.controlEffect;
              const inactive = effect === 'lofi' && slot === 2;
              return (
                <Knob key={slot} look="cap" label={`CTRL ${slot}`} sub={controlLabels[effect][slot - 1]}
                  ariaLabel={`${name} CTRL ${slot} ${controlLabels[effect][slot - 1]}${inactive ? ', inactive until the DSP step' : ''}`}
                  value={Math.round(fx.controlValue(effect, slot) * 255)} min={0} max={255} step={1}
                  neutral={Math.round(DEFAULT_MACRO_FX_CONTROLS[effect][slot - 1] * 255)}
                  format={(hex) => controlReadout(effect, slot, hex / 255)}
                  disabled={inactive || readOnly}
                  onChange={(hex) => fx.queueControlChange(effect, slot, hex)}
                  onEnd={() => fx.finishControlChange(effect, slot)} />
              );
            })}
          </div>
        )}
      </div>
      <div className="g3 fx-keys">
        {triggers.map(({ effect }) => {
          const [top, bottom] = KEY_LABELS[effect];
          const held = fx.pressed.some((press) => press.bus === fx.bus && press.effect === effect);
          const focused = effect === 'rmx' ? looperFocus : !looperFocus && effect === fx.controlEffect;
          return (
            <button key={effect} type="button" ref={fx.triggerRef(effect)}
              className={`btn icy fx-key ${held ? 'active' : ''} ${focused ? 'sel' : ''}`}
              aria-pressed={held} aria-label={`${triggers.find((trigger) => trigger.effect === effect)?.label} punch-in`}
              onPointerDown={(event) => {
                if (effect === 'rmx') setLooperFocus(true);
                else if (effect === 'filterDrive' || effect === 'lofi' || effect === 'chorus') setLooperFocus(false);
                fx.triggerDown(effect, event);
              }}
              onPointerMove={(event) => fx.triggerMove(effect, event)}
              onPointerUp={(event) => fx.triggerEnd(event.pointerId)}
              onPointerCancel={(event) => fx.triggerEnd(event.pointerId)}
              onLostPointerCapture={(event) => fx.triggerEnd(event.pointerId)}
              onContextMenu={(event) => event.preventDefault()}>
              {top}{bottom && <><br />{bottom}</>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
