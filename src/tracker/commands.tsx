/**
 * SP-M8x Hybrid Music Production Suite
 * commands.tsx — Command picker options and the help line (Stage 4.4e-1). The list itself is in commandRegistry.ts.
 */

import { useEffect, useState } from 'react';
import { commandInfo, commandNeedsNote, commandsFor, type CommandColumn } from './commandRegistry';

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
const helpListeners = new Set<() => void>();

export function showCommandHelp(code: string | null | undefined): void {
  const next = code && code !== 'OFF' ? code : null;
  if (next === helpCode) return;
  helpCode = next;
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
  useEffect(() => {
    const listener = () => setCode(helpCode);
    helpListeners.add(listener);
    return () => { helpListeners.delete(listener); };
  }, []);
  const info = commandInfo(code);
  return (
    <span role="status" aria-label="Command help" className="text-[11px] text-zinc-400 truncate">
      {info
        ? `${info.label ?? info.code} ${info.name}: ${info.help}${commandNeedsNote(info.code) ? ' Needs a note on its step.' : ''}`
        : 'Tap an FX cell to see what its command does.'}
    </span>
  );
}

/**
 * The value boxes for a command (Stage 4.4e-3): one number in the command's range, or X and Y
 * boxes (0-15 each) for XY commands such as RET.
 */
export function CommandValue({ code, value, label, onChange }: {
  code: string;
  value: number | undefined;
  label: string;
  onChange: (value: number) => void;
}) {
  const info = commandInfo(code);
  if (!info) return null;
  const current = value ?? info.defaultValue;
  const clamp = (raw: number, min: number, max: number) => (Number.isFinite(raw) ? Math.max(min, Math.min(max, Math.round(raw))) : min);
  if (info.valueKind === 'xy') {
    const x = (current >> 4) & 15;
    const y = current & 15;
    return (
      <span className="flex items-center gap-0.5 shrink-0">
        <input type="number" aria-label={`${label} X`} title="X" className="w-9 bg-zinc-950 border border-zinc-700 text-zinc-100 tabular-nums"
          min={0} max={15} value={x} onChange={(event) => onChange(clamp(Number(event.target.value), 0, 15) * 16 + y)} />
        <input type="number" aria-label={`${label} Y`} title="Y" className="w-9 bg-zinc-950 border border-zinc-700 text-zinc-100 tabular-nums"
          min={0} max={15} value={y} onChange={(event) => onChange(x * 16 + clamp(Number(event.target.value), 0, 15))} />
      </span>
    );
  }
  return (
    <input type="number" aria-label={`${label} value`} className="w-12 shrink-0 bg-zinc-950 border border-zinc-700 text-zinc-100 tabular-nums"
      min={info.min} max={info.max} value={current}
      onChange={(event) => onChange(clamp(Number(event.target.value), info.min, info.max))} />
  );
}
