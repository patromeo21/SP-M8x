/**
 * Step 8: shared pieces for live MUTE / SOLO (MIXER tracks and the pad bar's modes).
 * Lit buttons glow like hardware backlights when on (red MUTE, amber SOLO) and sit dark when off.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { clearPads, latchOrHold, type MuteKind, type PerformanceMutes } from '../audio/performanceMutes';

export function usePerformanceMutes(): PerformanceMutes {
  const [state, setState] = useState<PerformanceMutes>(() => audioEngine.getPerformanceMutes());
  useEffect(() => audioEngine.subscribePerformanceMutes(setState), []);
  return state;
}

/**
 * The pad bar's MUTE / SOLO mode lives outside the pad panel, so it stays on when you switch pages
 * and come back (owner 2026-12-16). Session only.
 */
let padPerfMode: MuteKind | null = null;
const padPerfModeListeners = new Set<(mode: MuteKind | null) => void>();

export function setPadPerfMode(mode: MuteKind | null): void {
  padPerfMode = mode;
  for (const listener of padPerfModeListeners) listener(mode);
}

export function usePadPerfMode(): MuteKind | null {
  const [mode, setMode] = useState<MuteKind | null>(() => padPerfMode);
  useEffect(() => {
    padPerfModeListeners.add(setMode);
    setMode(padPerfMode);
    return () => { padPerfModeListeners.delete(setMode); };
  }, []);
  return mode;
}

/** Long-press on a lit MUTE / SOLO key clears all its pads. */
const CLEAR_HOLD_MS = 500;

/** The pad MUTE / SOLO key's gestures: tap = mode on or off, long-press = clear all its pads (the mode stays as it is). */
export function usePadPerfKey(kind: MuteKind) {
  const mode = usePadPerfMode();
  const hold = useRef<{ timer: number; cleared: boolean } | null>(null);
  const end = () => { if (hold.current) window.clearTimeout(hold.current.timer); };
  return {
    onPointerDown: () => {
      end();
      const press = { timer: 0, cleared: false };
      press.timer = window.setTimeout(() => {
        press.cleared = true;
        audioEngine.setPerformanceMutes(clearPads(audioEngine.getPerformanceMutes(), kind));
      }, CLEAR_HOLD_MS);
      hold.current = press;
    },
    onPointerUp: end, onPointerCancel: end, onPointerLeave: end,
    onClick: () => {
      // A long-press already cleared the pads; it doesn't also flip the mode.
      if (hold.current?.cleared) { hold.current = null; return; }
      setPadPerfMode(mode === kind ? null : kind);
    },
  };
}

/** Half-lit: the mode is off but pads are still muted / soloed, so the drop is still in place. */
export function dimLitClass(kind: MuteKind): string {
  return kind === 'mute'
    ? 'border-rose-500 bg-rose-950 text-rose-300 shadow-[0_0_6px_1px_rgba(244,63,94,0.35)]'
    : 'border-amber-400 bg-amber-950 text-amber-300 shadow-[0_0_6px_1px_rgba(251,191,36,0.35)]';
}

/** Backlight look for a lit MUTE (red) or SOLO (amber) control; off is dark with a dim outline. */
export function litClass(kind: MuteKind, on: boolean): string {
  if (!on) return 'border-zinc-700 bg-zinc-950 text-zinc-500';
  return kind === 'mute'
    ? 'border-rose-400 bg-rose-600 text-white shadow-[0_0_10px_2px_rgba(244,63,94,0.75)]'
    : 'border-amber-300 bg-amber-400 text-black shadow-[0_0_10px_2px_rgba(251,191,36,0.75)]';
}

interface LitButtonProps {
  kind: MuteKind;
  on: boolean;
  label: string;
  ariaLabel: string;
  title?: string;
  /** Tap = latch, hold = momentary: the press flips `on` now, a long press flips it back on release. */
  onSet: (on: boolean) => void;
  isOn: () => boolean;
  className?: string;
  children?: ReactNode;
}

/** A MUTE / SOLO button with the latch / momentary gesture. */
export function LitButton({ kind, on, label, ariaLabel, title, onSet, isOn, className = '' }: LitButtonProps) {
  const [release, setRelease] = useState<(() => void) | null>(null);
  const end = () => {
    if (!release) return;
    release();
    setRelease(null);
  };
  return (
    <button type="button" aria-label={ariaLabel} aria-pressed={on} title={title}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        setRelease(() => latchOrHold(isOn, onSet));
      }}
      onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
      onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSet(!isOn()); } }}
      className={`rounded border px-2 py-0.5 text-[10px] font-bold transition-[background-color,box-shadow] duration-75 ${litClass(kind, on)} ${className}`}>
      {label}
    </button>
  );
}
