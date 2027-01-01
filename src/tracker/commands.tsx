/**
 * SP-M8x Hybrid Music Production Suite
 * commands.tsx — Command picker options and the help line (Stage 4.4e-1). The list itself is in commandRegistry.ts.
 */

import { useEffect, useState } from 'react';
import { NudgeValue } from '../components/NudgeValue';
import { projectController } from '../project/projectController';
import { commandInfo, commandNeedsNote, commandRange, commandsFor, type CommandColumn } from './commandRegistry';

export * from './commandRegistry';

/** Option list for a picker: OFF (empty) first, then each group. */
export function CommandOptions({ place, column }: { place: 'phrase' | 'table'; column: CommandColumn }) {
  return (
    <>
      <option value="OFF">---</option>
      {commandsFor(place, column).map(({ group, commands }) => (
        <optgroup key={group} label={group}>
          {commands.map((command) => (
            <option key={command.code} value={command.code} title={command.help}>
              {command.label ?? command.code} · {command.name} [{command.scope === 'track' ? 'T' : 'V'}]
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
}

// The help bar shows the command in the last cell you touched.
let helpCode: string | null = null;
/** S5: a plain message (e.g. why a step's red "--" is silent) shown instead of a command. */
let helpMessage: string | null = null;
const helpListeners = new Set<() => void>();

export function showCommandHelp(code: string | null | undefined): void {
  const next = code && code !== 'OFF' ? code : null;
  if (next === helpCode && helpMessage === null) return;
  helpCode = next;
  helpMessage = null;
  helpListeners.forEach((listener) => listener());
}

export function showHelpMessage(message: string): void {
  helpMessage = message;
  helpListeners.forEach((listener) => listener());
}

/** Put on an editor's root: any FX / FLOW / TBL-X picker you touch shows its command in the help bar. */
function helpFromEvent(event: { target: EventTarget | null }): void {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement)) return;
  const label = target.getAttribute('aria-label') ?? '';
  if (!/FX[123]|flow|table step/i.test(label)) return;
  const value = target.value;
  showCommandHelp(value.startsWith('l:') ? 'TBL' : value.startsWith('x:') ? 'TBX' : value);
}
export const commandHelpHandlers = { onFocusCapture: helpFromEvent, onChangeCapture: helpFromEvent };

export function CommandHelpLine() {
  const [code, setCode] = useState<string | null>(helpCode);
  const [message, setMessage] = useState<string | null>(helpMessage);
  useEffect(() => {
    const listener = () => { setCode(helpCode); setMessage(helpMessage); };
    helpListeners.add(listener);
    return () => { helpListeners.delete(listener); };
  }, []);
  const info = commandInfo(code);
  // HALF puts 12 ticks in a phrase step; tables keep 6.
  const help = projectController.getState().settings.halfTime ? info?.help.replace('6 ticks = 1 step', '12 ticks = 1 step in a phrase') : info?.help;
  return (
    <span role="status" aria-label="Command help" className="text-[11px] text-zinc-400 truncate">
      {message ?? (info
        ? `${info.label ?? info.code} ${info.name}: ${help}${commandNeedsNote(info.code) ? ' Needs a note on its step.' : ''}`
        : 'Tap an FX cell to see what its command does.')}
    </span>
  );
}

/**
 * The value boxes for a command (Stage 4.4e-3): one number in the command's range, or X and Y
 * boxes (0-15 each) for XY commands such as RET.
 */
export function CommandValue({ code, value, label, onChange, place = 'table' }: {
  code: string;
  value: number | undefined;
  label: string;
  onChange: (value: number) => void;
  /** Phrase cells use a command's phrase range where it has one (phrase HOP 00-FF). */
  place?: 'phrase' | 'table';
}) {
  // A screen that closes under the finger ends the slide too.
  useEffect(() => () => projectController.endSlide(), []);
  const info = commandInfo(code);
  if (!info) return null;
  const slide = (next: number) => { projectController.beginSlide(); onChange(next); };
  const slid = () => projectController.endSlide();
  const current = value ?? info.defaultValue;
  // Hex nudge boxes (2026-12-08): display only; the saved value is the same number as before.
  if (info.valueKind === 'xy') {
    const x = (current >> 4) & 15;
    const y = current & 15;
    const fallback = info.defaultValue;
    return (
      <span className="flex items-center gap-0.5 shrink-0">
        <NudgeValue label={`${label} X`} value={x} min={0} max={15} digits={1} defaultValue={(fallback >> 4) & 15}
          onChange={(next) => slide(next * 16 + y)} onEditEnd={slid} />
        <NudgeValue label={`${label} Y`} value={y} min={0} max={15} digits={1} defaultValue={fallback & 15}
          onChange={(next) => slide(x * 16 + next)} onEditEnd={slid} />
      </span>
    );
  }
  const [min, max] = commandRange(info, place);
  return (
    <NudgeValue label={label} value={Math.max(min, Math.min(max, current))} min={min} max={max}
      defaultValue={Math.max(min, Math.min(max, info.defaultValue))}
      signed={min < 0} displayOffset={info.showsFrom0 ? -1 : 0} onChange={slide} onEditEnd={slid} />
  );
}
