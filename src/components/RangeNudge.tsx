import { NudgeValue } from './NudgeValue';
import { POSITION_STEPS, positionValue, rangePosition } from './hex';

/**
 * Hex position box for a real-unit slider (2026-12-08): shows 00-7F (or -40..+40 for centred
 * controls like pan), and − / + / drag move the slider one step in 128. The saved value stays in
 * its real unit; the caller shows the unit beside it.
 */
export function RangeNudge({ value, min, max, step, defaultValue, label, onChange, disabled }: {
  value: number;
  min: number;
  max: number;
  /** The slider's own step, so nudged values land where the slider can. */
  step: number;
  defaultValue: number;
  label: string;
  onChange: (value: number) => void;
  disabled?: boolean;
}) {
  const centred = min === -max;
  const half = (POSITION_STEPS + 1) / 2;
  return (
    <NudgeValue label={`${label} position`} disabled={disabled}
      value={rangePosition(value, min, max)}
      min={centred ? -half : 0} max={centred ? half : POSITION_STEPS}
      defaultValue={rangePosition(defaultValue, min, max)}
      onChange={(position) => onChange(positionValue(position, min, max, step))} />
  );
}
