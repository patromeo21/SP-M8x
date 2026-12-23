/**
 * A phrase cell's native list, kept for the keyboard and screen readers. Our own drop-down does the picking
 * by touch, so the full list (72 notes, every command) is only built while the cell has focus: with all
 * of them always there the small phrase view held 10,146 elements against the whole panel's 400.
 */
import { cloneElement, useState, type ReactElement, type SelectHTMLAttributes } from 'react';

export function LightSelect({ value, children }: { value: string; children: ReactElement<SelectHTMLAttributes<HTMLSelectElement>> }) {
  const [focused, setFocused] = useState(false);
  const focus = { onFocus: () => setFocused(true), onBlur: () => setFocused(false) };
  return focused ? cloneElement(children, focus) : cloneElement(children, focus, <option value={value}>{value}</option>);
}
