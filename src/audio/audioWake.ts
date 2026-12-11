/**
 * S3 (2026-12-10): wake the audio after the app comes back from the background.
 *
 * iPad Safari suspends (or "interrupts") the AudioContext when the app is hidden, the screen
 * locks or a call comes in. Coming back, we try to resume straight away; if Safari still wants a
 * user gesture, the next touch anywhere resumes it. Nothing here creates audio nodes.
 */

export interface WakeableContext {
  readonly state: string;
  resume(): Promise<void>;
  addEventListener(type: 'statechange', listener: () => void): void;
}

export interface WakeTargets {
  doc: Pick<Document, 'addEventListener' | 'removeEventListener'> & { readonly visibilityState: string };
  win: Pick<Window, 'addEventListener' | 'removeEventListener'>;
}

const sleeping = (state: string) => state === 'suspended' || state === 'interrupted';

/** Installs the listeners once for this context. Returns a function that removes them. */
export function installAudioWake(context: WakeableContext, targets: WakeTargets): () => void {
  const { doc, win } = targets;
  let gestureArmed = false;

  const onGesture = () => {
    disarmGesture();
    if (sleeping(context.state)) void context.resume().catch(() => armGesture());
  };
  const armGesture = () => {
    if (gestureArmed) return;
    gestureArmed = true;
    win.addEventListener('pointerdown', onGesture, true);
    win.addEventListener('touchend', onGesture, true);
  };
  const disarmGesture = () => {
    if (!gestureArmed) return;
    gestureArmed = false;
    win.removeEventListener('pointerdown', onGesture, true);
    win.removeEventListener('touchend', onGesture, true);
  };

  const wake = async () => {
    if (!sleeping(context.state)) return;
    try {
      await context.resume();
    } catch {
      // Safari can refuse without a gesture; the next touch tries again.
    }
    if (sleeping(context.state)) armGesture();
  };

  const onVisibility = () => {
    if (doc.visibilityState === 'visible') void wake();
  };
  const onPageShow = () => { void wake(); };
  const onStateChange = () => {
    if (sleeping(context.state) && doc.visibilityState === 'visible') void wake();
  };

  doc.addEventListener('visibilitychange', onVisibility);
  win.addEventListener('pageshow', onPageShow);
  context.addEventListener('statechange', onStateChange);

  return () => {
    doc.removeEventListener('visibilitychange', onVisibility);
    win.removeEventListener('pageshow', onPageShow);
    disarmGesture();
  };
}
