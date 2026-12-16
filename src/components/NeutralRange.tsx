/**
 * A slider with double-tap to neutral (owner request 2026-12-16): two quick, still taps put the
 * value back to its neutral point (centre, full, open or the sound's default). Dragging is untouched.
 */
import { useRef, type InputHTMLAttributes } from 'react';
import { DoubleTap } from './dragEngine';

type NeutralRangeProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  /** Called on a double-tap. */
  onNeutral: () => void;
};

export function NeutralRange({ onNeutral, onPointerDown, onPointerUp, title, ...rest }: NeutralRangeProps) {
  const tap = useRef(new DoubleTap());
  return (
    <input
      {...rest}
      type="range"
      title={title ?? 'Double-tap: back to neutral'}
      onPointerDown={(event) => {
        tap.current.press(event.clientX, event.clientY, event.timeStamp);
        onPointerDown?.(event);
      }}
      onPointerUp={(event) => {
        if (!rest.disabled && tap.current.release(event.clientX, event.clientY, event.timeStamp)) onNeutral();
        onPointerUp?.(event);
      }}
    />
  );
}
