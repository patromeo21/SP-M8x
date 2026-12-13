/**
 * Stage 5 (2026-12-13): play on the iPad's Silent setting, or mix with other apps.
 *
 * iPad Safari mutes web audio when Silent is on, unless the page says it's a music-playback app.
 * - PLAY: the page's audio session is 'playback', so SP-M8x is heard on Silent; other apps pause.
 * - MIX:  the session is 'ambient', so other apps keep playing alongside; Silent mutes SP-M8x.
 * Safari's audio session setting (iPadOS 16.4+) is used where it exists; older Safari gets the
 * same PLAY behaviour from a silent looping audio clip started on the first touch.
 * The choice is saved per device (not in the project). Default: PLAY.
 */

export type SilentMode = 'play' | 'mix';

const STORAGE_KEY = 'spm8x.silentMode';

export interface AudioSessionLike {
  type: string;
}

declare global {
  interface Navigator {
    /** Safari's audio session (iPadOS 16.4+); absent in older browsers. */
    audioSession?: AudioSessionLike;
  }
}

interface SilentClip {
  loop: boolean;
  src: string;
  play(): Promise<void>;
  pause(): void;
}

export interface SilentModeTargets {
  nav: Pick<Navigator, 'audioSession'>;
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  win: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  /** Makes the fallback clip (an <audio> element in the app). */
  makeClip: () => SilentClip;
}

/** A short silent mono WAV (16-bit, 8 kHz, 0.25 s) for the fallback clip. */
function silentWavDataUrl(): string {
  const samples = 2000;
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index++) bytes[offset + index] = value.charCodeAt(index);
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples * 2, true);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:audio/wav;base64,${btoa(binary)}`;
}

class SilentModeController {
  private targets: SilentModeTargets | null = null;
  private mode: SilentMode = 'play';
  private clip: SilentClip | null = null;
  private listeners = new Set<(mode: SilentMode) => void>();

  /** Reads the saved choice and applies it; the fallback clip waits for the first touch. */
  install(targets: SilentModeTargets): () => void {
    this.targets = targets;
    let saved: string | null = null;
    try {
      saved = targets.storage?.getItem(STORAGE_KEY) ?? null;
    } catch {
      saved = null;
    }
    this.mode = saved === 'mix' ? 'mix' : 'play';
    this.applySession();
    const onGesture = () => {
      targets.win.removeEventListener('pointerdown', onGesture, true);
      targets.win.removeEventListener('touchend', onGesture, true);
      this.applyClip();
    };
    targets.win.addEventListener('pointerdown', onGesture, true);
    targets.win.addEventListener('touchend', onGesture, true);
    return () => {
      targets.win.removeEventListener('pointerdown', onGesture, true);
      targets.win.removeEventListener('touchend', onGesture, true);
      this.clip?.pause();
      this.targets = null;
    };
  }

  getMode(): SilentMode {
    return this.mode;
  }

  /** Switches now (called from a tap, so the fallback clip may start) and saves the choice. */
  setMode(mode: SilentMode): void {
    if (mode !== 'play' && mode !== 'mix') throw new Error('Invalid silent mode.');
    this.mode = mode;
    try {
      this.targets?.storage?.setItem(STORAGE_KEY, mode);
    } catch {
      // Private browsing can refuse storage; the choice still holds for this visit.
    }
    this.applySession();
    this.applyClip();
    for (const listener of this.listeners) listener(mode);
  }

  subscribe(listener: (mode: SilentMode) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private applySession(): void {
    const session = this.targets?.nav.audioSession;
    if (session) session.type = this.mode === 'play' ? 'playback' : 'ambient';
  }

  /** Older Safari only: a silent looping clip puts the page in playback mode while PLAY is on. */
  private applyClip(): void {
    const targets = this.targets;
    if (!targets || targets.nav.audioSession) return;
    if (this.mode === 'mix') {
      this.clip?.pause();
      return;
    }
    if (!this.clip) {
      this.clip = targets.makeClip();
      this.clip.loop = true;
      this.clip.src = silentWavDataUrl();
    }
    void this.clip.play().catch(() => {
      // Refused without a touch: the next PLAY / MIX tap tries again.
    });
  }
}

export const silentMode = new SilentModeController();
