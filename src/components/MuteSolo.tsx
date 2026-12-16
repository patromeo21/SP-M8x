/**
 * Step 8: shared pieces for live MUTE / SOLO (MIXER tracks and the pad bar's modes).
 * Lit buttons glow like hardware backlights when on (red MUTE, amber SOLO) and sit dark when off.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { latchOrHold, type MuteKind, type PerformanceMutes } from '../audio/performanceMutes';

export function usePerformanceMutes(): PerformanceMutes {
  const [state, setState] = useState<PerformanceMutes>(() => audioEngine.getPerformanceMutes());
  useEffect(() => audioEngine.subscribePerformanceMutes(setState), []);
  return state;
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
