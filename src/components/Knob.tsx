/**
 * Touch knob (owner request 2026-12-16, MPC Q-Link / EP-133 feel), driven by the shared drag engine:
 * drag up / down for coarse, sideways for fine, faster drags speed up (dragEngine.ts).
 * Double-tap: back to neutral. A single still tap lets you type a value. The arc shows the value
 * and the knob lights amber while touched; under it, hex (00-FF of its travel) and the real unit.
 * The 'cell' look (owner 2026-12-25) is the same control as an LCD value cell, like the phrase's.
 */
import { useEffect, useRef, useState } from 'react';
import { DOUBLE_TAP_MS, DoubleTap, KnobDrag } from './dragEngine';
import { toHex, toSignedHex } from './hex';

export const LOG_KNOB_NOTCHES = 255;

export interface KnobProps {
  label: string;
  ariaLabel: string;
  value: number;
  min: number;
  max: number;
  /** Finest step (linear knobs). Log knobs have 255 notches. */
  step: number;
  /** Where a double-tap sends it. */
  neutral: number;
  scale?: 'linear' | 'log';
  /** The real unit readout (ms, %, Hz, st...). */
  format: (value: number) => string;
  /** Typed entry: the value as text in the readout's unit, and back (null = not a number). */
  toText?: (value: number) => string;
  fromText?: (text: string) => number | null;
  disabled?: boolean;
  onChange: (value: number) => void;
  /** Called once when a drag, double-tap or typed value ends (for saving). */
  onEnd?: (value: number) => void;
  /** 'cap': the main panel's v5 hardware knob cap (2026-12-20); 'cell': an LCD value cell; 'ring' (default): the arc knob. */
  look?: 'ring' | 'cap' | 'cell';
  /** 'cell': the big text, where it isn't the hex value (e.g. OFF). */
  code?: (value: number) => string | null;
  /** Small line under the label on the cap look (e.g. the CTRL's job: RES, BITS). */
  sub?: string;
}

/** Knob travel in notches, and value <-> notch. */
export function knobNotches(min: number, max: number, step: number, scale: 'linear' | 'log'): number {
  if (scale === 'log') return LOG_KNOB_NOTCHES;
  return Math.max(1, Math.round((max - min) / step));
}

export function valueToNotch(value: number, min: number, max: number, step: number, scale: 'linear' | 'log'): number {
  const total = knobNotches(min, max, step, scale);
  const v = Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));
  if (scale === 'log') return Math.round((Math.log(v / min) / Math.log(max / min)) * total);
  return Math.round((v - min) / step);
}

export function notchToValue(notch: number, min: number, max: number, step: number, scale: 'linear' | 'log'): number {
  const total = knobNotches(min, max, step, scale);
  const n = Math.max(0, Math.min(total, Math.round(notch)));
  if (scale === 'log') return min * (max / min) ** (n / total);
  // Rounded to the step so a value never drifts (e.g. 0.30000000000000004).
  const raw = min + n * step;
  const decimals = Math.max(0, Math.ceil(-Math.log10(step)) + 1);
  return Math.min(max, Number(raw.toFixed(decimals)));
}

const ARC_START = 135; // degrees, 0 = right, clockwise
const ARC_SWEEP = 270;

function arcPath(fraction: number, r: number, c: number): string {
  const end = ARC_START + ARC_SWEEP * Math.max(0, Math.min(1, fraction));
  const point = (deg: number) => {
    const rad = (deg * Math.PI) / 180;
    return [c + r * Math.cos(rad), c + r * Math.sin(rad)];
  };
  const [sx, sy] = point(ARC_START);
  const [ex, ey] = point(end);
  const large = end - ARC_START > 180 ? 1 : 0;
  return `M ${sx} ${sy} A ${r} ${r} 0 ${large} 1 ${ex} ${ey}`;
}

export function Knob({ label, ariaLabel, value: savedValue, min, max, step, neutral, scale = 'linear', format, toText, fromText, disabled, onChange, onEnd, look = 'ring', sub, code }: KnobProps) {
  // While a finger turns it, the knob shows its own live value (some callers save only on release).
  const [live, setLive] = useState<number | null>(null);
  const value = live ?? savedValue;
  const total = knobNotches(min, max, step, scale);
  const notch = valueToNotch(value, min, max, step, scale);
  const fraction = notch / total;
  const drag = useRef<KnobDrag | null>(null);
  const tap = useRef(new DoubleTap());
  const typeTimer = useRef<number | null>(null);
  const latest = useRef(value);
  latest.current = value;
  const [active, setActive] = useState(false);
  const [typing, setTyping] = useState<string | null>(null);

  useEffect(() => () => { if (typeTimer.current !== null) window.clearTimeout(typeTimer.current); }, []);

  const set = (next: number) => {
    if (next !== latest.current) onChange(next);
    latest.current = next;
    setLive(next);
  };
  const finish = (final: number) => {
    setLive(null);
    onEnd?.(final);
  };

  const commitTyped = (text: string) => {
    setTyping(null);
    const parsed = fromText?.(text);
    if (parsed === null || parsed === undefined || !Number.isFinite(parsed)) return;
    const clamped = notchToValue(valueToNotch(parsed, min, max, step, scale), min, max, step, scale);
    set(clamped);
    finish(clamped);
  };

  const C = 28;
  const zero = min < 0 ? valueToNotch(0, min, max, step, scale) : null;
  const cell = look === 'cell' ? (
    <><i>{label}</i>{typing === null && <><b>{code?.(value) ?? (zero === null ? toHex(Math.round(fraction * 255)) : toSignedHex(notch - zero))}</b><u>{format(value)}</u></>}</>
  ) : null;
  return (
    <div className={look === 'cell' ? `slide-cell ${active ? 'is-live' : ''} ${disabled ? 'is-off' : ''}` : look === 'cap' ? `knob-unit ${active ? 'is-active' : ''} ${disabled ? 'is-disabled' : ''}` : `knob flex flex-col items-center gap-0.5 select-none ${disabled ? 'opacity-40' : ''}`}>
      {look === 'ring' && <span className="text-[9px] font-bold tracking-wider text-zinc-400">{label}</span>}
      <div
        role="slider" tabIndex={disabled ? -1 : 0} aria-label={ariaLabel} aria-valuemin={min} aria-valuemax={max}
        aria-valuenow={value} aria-valuetext={format(value)} aria-disabled={disabled}
        title="Drag up/down: coarse. Sideways: fine. Faster = bigger moves. Double-tap: neutral. Tap: type."
        style={look === 'cap' ? { touchAction: 'none', transform: `rotate(${ARC_START - 270 + ARC_SWEEP * fraction}deg)` } : { touchAction: 'none' }}
        className={look === 'cell' ? 'slide-face' : look === 'cap' ? 'knob-cap' : 'knob-face cursor-ns-resize'}
        onPointerDown={(event) => {
          if (disabled) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = new KnobDrag(valueToNotch(latest.current, min, max, step, scale), total, event.clientX, event.clientY, event.timeStamp);
          tap.current.press(event.clientX, event.clientY, event.timeStamp);
          if (typeTimer.current !== null) { window.clearTimeout(typeTimer.current); typeTimer.current = null; }
          setActive(true);
        }}
        onPointerMove={(event) => {
          if (!drag.current) return;
          set(notchToValue(drag.current.move(event.clientX, event.clientY, event.timeStamp), min, max, step, scale));
        }}
        onPointerUp={(event) => {
          if (!drag.current) return;
          const moved = drag.current.hasMoved();
          drag.current = null;
          setActive(false);
          if (tap.current.release(event.clientX, event.clientY, event.timeStamp)) {
            set(neutral);
            finish(neutral);
            return;
          }
          setLive(null);
          if (moved) { onEnd?.(latest.current); return; }
          // A single still tap: wait out a possible second tap, then offer typing.
          if (toText && fromText) {
            typeTimer.current = window.setTimeout(() => { typeTimer.current = null; setTyping(toText(latest.current)); }, DOUBLE_TAP_MS);
          }
        }}
        onPointerCancel={() => { if (drag.current) { drag.current = null; setActive(false); finish(latest.current); } }}
        onKeyDown={(event) => {
          if (disabled) return;
          const delta = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? -1 : 0;
          if (!delta) return;
          event.preventDefault();
          const next = notchToValue(valueToNotch(latest.current, min, max, step, scale) + delta, min, max, step, scale);
          set(next);
          finish(next);
        }}
      >
        {cell ?? (look === 'cap' ? <div className="knob-line" /> : <svg width={C * 2} height={C * 2} viewBox={`0 0 ${C * 2} ${C * 2}`} aria-hidden="true">
          <circle cx={C} cy={C} r={C - 8} className={active ? 'fill-zinc-800' : 'fill-zinc-900'} stroke="#3f3f46" strokeWidth="1.5" />
          <path d={arcPath(1, C - 3, C)} fill="none" stroke="#27272a" strokeWidth="4" strokeLinecap="round" />
          <path d={arcPath(fraction, C - 3, C)} fill="none" stroke={active ? '#fbbf24' : '#f59e0b'} strokeWidth="4" strokeLinecap="round"
            style={active ? { filter: 'drop-shadow(0 0 4px rgba(251,191,36,0.8))' } : undefined} />
          {(() => {
            const rad = ((ARC_START + ARC_SWEEP * fraction) * Math.PI) / 180;
            return <line x1={C} y1={C} x2={C + (C - 11) * Math.cos(rad)} y2={C + (C - 11) * Math.sin(rad)} stroke={active ? '#fde68a' : '#e4e4e7'} strokeWidth="2.5" strokeLinecap="round" />;
          })()}
        </svg>)}
      </div>
      {typing !== null ? (
        <input autoFocus aria-label={`Type ${ariaLabel}`} defaultValue={typing} inputMode="decimal"
          className="w-14 bg-zinc-950 border border-amber-400 text-center text-[10px] text-amber-200"
          onBlur={(event) => commitTyped(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commitTyped(event.currentTarget.value);
            if (event.key === 'Escape') setTyping(null);
          }} />
      ) : look === 'cell' ? null : look === 'cap' ? (
        <span className="lbl">{label}{sub && <><br /><span className="knob-sub">{sub}</span></>}<br /><span className="knob-read">{toHex(Math.round(fraction * 255))} {format(value)}</span></span>
      ) : (
        <span className="text-[10px] tabular-nums text-zinc-200"><span className="text-amber-300">{toHex(Math.round(fraction * 255))}</span> {format(value)}</span>
      )}
    </div>
  );
}
