/**
 * SP-M8x Hybrid Music Production Suite
 * commands.tsx — Command picker options and the help line (Stage 4.4e-1). The list itself is in commandRegistry.ts.
 */

import { useEffect, useState } from 'react';
import { commandInfo, commandsFor, type CommandColumn } from './commandRegistry';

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
              {command.code} · {command.name} [{command.scope === 'track' ? 'T' : 'V'}]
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
      {info ? `${info.code} ${info.name}: ${info.help}` : 'Tap an FX cell to see what its command does.'}
    </span>
  );
}
