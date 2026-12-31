import { useEffect, useRef, useState } from 'react';
import { KnobDrag } from './dragEngine';
import { clampValue, hexDigits, parseHex, toHex, toSignedHex } from './hex';

/**
 * Hex value box with nudge editing (2026-12-08):
 * - − / + step by 1, hold to repeat (hidden by default, 2026-12-08; kept for future navigation
 *   buttons — the keyboard arrows use the same step);
 * - drag up or down on the number for big moves, sideways for one at a time (the knobs' drag, owner
 *   2026-12-25, M8 style);
 * - double-tap the number to reset to its default;
 * - hold the number and let go to type a hex value. A finger is never quite still, so a small wobble is not a
 *   slide yet (owner 2026-12-30); a clear move still is, and it counts from where it became one.
 */
export interface NudgeValueProps {
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  label: string;
  onChange: (value: number) => void;
  /** Called after a drag, keyboard edit, or typed edit is committed. */
  onEditEnd?: (value: number) => void;
  /** Replace the normal numeric reset with an exact external reset (e.g. a normalized default). */
  onReset?: () => void;
  /** Show a sign (+0C / −0C). Defaults to true when min is below zero. */
  signed?: boolean;
  /** Digits to show; defaults to what max needs (at least 2 unless the range fits in 1). */
  digits?: number;
  disabled?: boolean;
  /** Added to the value for display and typing only, e.g. -1 so slice 1 shows as 00. */
  displayOffset?: number;
  /** Show the − / + buttons. Off by default: drag on the number instead (owner decision 2026-12-08). */
  showSteps?: boolean;
  /** Own display text (e.g. MTT's wrapped hex), used in place of the signed / unsigned hex. */
  format?: (value: number) => string;
  /** Own reading of typed text, paired with `format`; null leaves the value alone. */
  parse?: (text: string) => number | null;
  /** Extra classes for the number (e.g. MTT's early / late colours). */
  valueClassName?: string;
}

const HOLD_DELAY_MS = 380;
const HOLD_REPEAT_MS = 70;
const LONG_PRESS_MS = 500;
/** How far a finger moves before it slides, and how far once it has held long enough to type (px). */
const SLIDE_PX = 10;
const HELD_SLIDE_PX = 24;
const DOUBLE_TAP_MS = 300;

export function NudgeValue({ value, min, max, defaultValue, label, onChange, onEditEnd, onReset, signed, digits, disabled, displayOffset = 0, showSteps = false, format, parse, valueClassName }: NudgeValueProps) {
  const isSigned = signed ?? min < 0;
  const shownMin = min + displayOffset;
  const shownMax = max + displayOffset;
  const width = digits ?? Math.max(shownMax <= 15 && shownMin >= 0 ? 1 : 2, hexDigits(Math.max(Math.abs(shownMin), Math.abs(shownMax))));
  const [displayValue, setDisplayValue] = useState(value);
  const shown = format ? format(displayValue + displayOffset)
    : isSigned ? toSignedHex(displayValue + displayOffset, width) : toHex(displayValue + displayOffset, width);
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState('');
  const latest = useRef(value);
  const repeat = useRef<{ delay: number | null; interval: number | null }>({ delay: null, interval: null });
  const gesture = useRef<{ id: number; x: number; y: number; drag: KnobDrag | null; dragging: boolean; held: boolean; longPress: number | null } | null>(null);
  const lastTap = useRef(0);

  useEffect(() => {
    if (gesture.current) return;
    latest.current = value;
    setDisplayValue(value);
  }, [value]);

  const set = (next: number) => {
    const clamped = clampValue(next, min, max);
    if (clamped !== latest.current) {
      latest.current = clamped;
      setDisplayValue(clamped);
      onChange(clamped);
    }
  };

  const stopRepeat = () => {
    if (repeat.current.delay !== null) window.clearTimeout(repeat.current.delay);
    if (repeat.current.interval !== null) window.clearInterval(repeat.current.interval);
    repeat.current = { delay: null, interval: null };
  };
  const startRepeat = (direction: 1 | -1) => {
    stopRepeat();
    set(latest.current + direction);
    repeat.current.delay = window.setTimeout(() => {
      repeat.current.interval = window.setInterval(() => set(latest.current + direction), HOLD_REPEAT_MS);
    }, HOLD_DELAY_MS);
  };
  const clearLongPress = () => {
    const g = gesture.current;
    if (g?.longPress != null) window.clearTimeout(g.longPress);
    if (g) g.longPress = null;
  };
  useEffect(() => () => { stopRepeat(); clearLongPress(); }, []);

  const commitDraft = () => {
    const parsed = parse ? parse(draft) : parseHex(draft);
    if (parsed !== null) {
      set(parsed - displayOffset);
      onEditEnd?.(latest.current);
    }
    setTyping(false);
  };

  const finishGesture = (cancelled = false) => {
    const current = gesture.current;
    if (!current) return;
    clearLongPress();
    gesture.current = null;
    if (current.dragging) {
      onEditEnd?.(latest.current);
      return;
    }
    if (cancelled) return;
    if (current.held) {
      setDraft(shown);
      setTyping(true);
      return;
    }
    const now = performance.now();
    if (lastTap.current !== 0 && now - lastTap.current < DOUBLE_TAP_MS) {
      lastTap.current = 0;
      if (onReset) {
        latest.current = clampValue(defaultValue, min, max);
        setDisplayValue(latest.current);
        onReset();
      } else {
        set(defaultValue);
        onEditEnd?.(latest.current);
      }
    } else {
      lastTap.current = now;
    }
  };

  const stepButton = (direction: 1 | -1) => (
    <button type="button" className="px-1 shrink-0 select-none" disabled={disabled}
      aria-label={`${label} ${direction > 0 ? 'up' : 'down'}`}
      onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); startRepeat(direction); }}
      onPointerUp={() => { stopRepeat(); onEditEnd?.(latest.current); }} onPointerLeave={stopRepeat} onPointerCancel={() => { stopRepeat(); onEditEnd?.(latest.current); }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); set(latest.current + direction); onEditEnd?.(latest.current); } }}>
      {direction > 0 ? '+' : '−'}
    </button>
  );

  return (
    <span className="nudge-value inline-flex items-center shrink-0 bg-zinc-950 border border-zinc-700 text-zinc-100 tabular-nums"
      data-disabled={disabled ? 'true' : undefined}>
      {showSteps && stepButton(-1)}
      {typing ? (
        <input autoFocus type="text" inputMode="text" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
          aria-label={`${label} type hex`} className="w-10 bg-zinc-900 text-center uppercase"
          value={draft} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setDraft(e.target.value)} onBlur={commitDraft}
          onKeyDown={(e) => { if (e.key === 'Enter') commitDraft(); if (e.key === 'Escape') setTyping(false); }} />
      ) : (
        <span role="spinbutton" tabIndex={disabled ? -1 : 0} aria-label={`${label} value`}
          aria-valuemin={min} aria-valuemax={max} aria-valuenow={displayValue} aria-valuetext={shown}
          className={`px-1 min-w-[2.2em] text-center cursor-move select-none${valueClassName ? ` ${valueClassName}` : ''}`}
          style={{ touchAction: 'none' }}
          onKeyDown={(e) => {
            if (disabled) return;
            if (e.key === 'ArrowUp') { e.preventDefault(); set(latest.current + 1); onEditEnd?.(latest.current); }
            if (e.key === 'ArrowDown') { e.preventDefault(); set(latest.current - 1); onEditEnd?.(latest.current); }
            if (e.key === 'Enter') { setDraft(shown); setTyping(true); }
          }}
          onPointerDown={(e) => {
            if (disabled) return;
            e.stopPropagation();
            e.currentTarget.setPointerCapture(e.pointerId);
            const longPress = window.setTimeout(() => {
              if (gesture.current && !gesture.current.dragging) gesture.current.held = true;
            }, LONG_PRESS_MS);
            gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY, drag: null, dragging: false, held: false, longPress };
          }}
          onPointerMove={(e) => {
            const g = gesture.current;
            if (!g || g.id !== e.pointerId) return;
            if (!g.drag) {
              if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < (g.held ? HELD_SLIDE_PX : SLIDE_PX)) return;
              g.drag = new KnobDrag(latest.current - min, max - min, e.clientX, e.clientY, e.timeStamp, true);
              g.dragging = true;
              clearLongPress();
              return;
            }
            set(min + g.drag.move(e.clientX, e.clientY, e.timeStamp));
          }}
          onPointerUp={(e) => {
            const g = gesture.current;
            if (!g || g.id !== e.pointerId) return;
            finishGesture();
          }}
          onPointerCancel={() => finishGesture(true)}
          onLostPointerCapture={() => finishGesture(true)}>
          {shown}
        </span>
      )}
      {showSteps && stepButton(1)}
    </span>
  );
}
