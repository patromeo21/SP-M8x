/**
 * A choice as an LCD cell (owner 2026-12-25), beside the value cells: slide up / down or sideways through the
 * list, or tap for the drop-down. It saves once, when the finger lifts.
 */
import { DragPick } from './DragPick';

export interface ListChoice { value: string; code: string; name?: string }

export function ListCell({ label, ariaLabel, value, choices, sub, disabled = false, onPick }: {
  label: string;
  ariaLabel: string;
  value: string;
  choices: readonly ListChoice[];
  /** Small line under the choice. */
  sub?: string;
  disabled?: boolean;
  onPick: (value: string) => void;
}) {
  const codeOf = (key: string) => choices.find((choice) => choice.value === key)?.code ?? key;
  return (
    <div className={`slide-cell is-list ${disabled ? 'is-off' : ''}`}>
      <DragPick format={codeOf} value={value} filled choices={choices.map((choice) => choice.value)} onPick={onPick} disabled={disabled}
        menu={() => ({ title: label, top: [], groups: [{ label: '', items: choices }], tone: 'var(--ph-vol)' })} marked={false} onTouch={() => undefined}>
        <i>{label}</i>
        <u>{sub}</u>
        <select aria-label={ariaLabel} value={value} disabled={disabled} onChange={(event) => onPick(event.target.value)}>
          {choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.name ?? choice.code}</option>)}
        </select>
      </DragPick>
    </div>
  );
}
