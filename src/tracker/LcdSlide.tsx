/**
 * A value under the full and small phrase views (EUCLID, step 4f; POCKET, 2026-12-26): slide on it, < and > for one
 * at a time, double-tap = back to its start.
 */
import { useEffect, useRef } from 'react';
import { DoubleTap } from '../components/dragEngine';

export function LcdSlide({ group, label, value, min, max, neutral, shown, note, charged = false, onChange }: {
  /** Whose value it is, for the spoken name. */
  group: string;
  label: string; value: number; min: number; max: number; neutral: number;
  /** The value as it reads on screen. */
  shown: string;
  /** A small line under the name, such as the value in milliseconds. */
  note?: string;
  /** The note names a command that is in charge instead. */
  charged?: boolean;
  /** `done` is false while a slide is still moving. */
  onChange: (value: number, done: boolean) => void;
}) {
  const tap = useRef(new DoubleTap());
  const drag = useRef<{ id: number; x: number; value: number; moved: boolean; last: number } | null>(null);
  const latest = useRef(onChange);
  latest.current = onChange;
  const name = `${group} ${label.toLowerCase()}`;
  const clamp = (next: number) => Math.max(min, Math.min(max, next));
  // A value with two sides fills from its middle.
  const zero = min < 0 ? neutral : min;
  const shareOf = (at: number) => (max > min ? (at - min) / (max - min) : 0);
  const left = shareOf(Math.min(value, zero));
  const width = shareOf(Math.max(value, zero)) - left;
  const finish = () => {
    const held = drag.current;
    drag.current = null;
    if (held?.moved) latest.current(held.last, true);
    return held?.moved ?? false;
  };
  // A slide cut off by a view change still ends.
  useEffect(() => () => { finish(); }, []);
  return (
    <div className="euclid-slide">
      <button type="button" aria-label={`${name} down`} disabled={value <= min} onClick={() => onChange(clamp(value - 1), true)}>&lt;</button>
      <div className={`euclid-value ${note === undefined ? '' : 'has-note'} ${charged ? 'is-charged' : ''}`} role="slider" tabIndex={0} aria-label={name} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
        aria-valuetext={note ? `${shown}, ${note}` : shown} data-performance-touch
        onKeyDown={(event) => {
          const step = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? -1 : 0;
          if (step) { event.preventDefault(); onChange(clamp(value + step), true); }
        }}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          tap.current.press(event.clientX, event.clientY, event.timeStamp);
          drag.current = { id: event.pointerId, x: event.clientX, value, moved: false, last: value };
        }}
        onPointerMove={(event) => {
          const held = drag.current;
          if (!held || held.id !== event.pointerId) return;
          const dx = event.clientX - held.x;
          if (!held.moved && Math.abs(dx) < 5) return;
          held.moved = true;
          // The whole range is one slide across the control, and never less than 5 px a value.
          const perValue = Math.max(5, event.currentTarget.clientWidth / Math.max(1, max - min));
          const next = clamp(held.value + Math.round(dx / perValue));
          if (next === held.last) return;
          held.last = next;
          onChange(next, false);
        }}
        onPointerUp={(event) => {
          const twice = tap.current.release(event.clientX, event.clientY, event.timeStamp);
          if (!finish() && twice) onChange(clamp(neutral), true);
        }}
        onPointerCancel={finish}>
        <i style={{ left: `${left * 100}%`, width: `${width * 100}%` }} /><span>{label}</span>{note !== undefined && <em>{note}</em>}<b>{shown}</b>
      </div>
      <button type="button" aria-label={`${name} up`} disabled={value >= max} onClick={() => onChange(clamp(value + 1), true)}>&gt;</button>
    </div>
  );
}
