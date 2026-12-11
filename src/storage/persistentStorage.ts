/**
 * S3 (2026-12-10): ask the browser to keep this app's stored samples and projects.
 *
 * Without it, Safari may clear a site's storage after weeks without a visit. A Home Screen
 * install makes Safari far more likely to agree. Asked once at startup and, if refused, once more
 * on the first touch (some browsers only grant after the user interacts).
 */

export type StorageKeep = 'checking' | 'kept' | 'may-clear' | 'unsupported';

export interface PersistApi {
  persisted?: () => Promise<boolean>;
  persist?: () => Promise<boolean>;
}

let current: StorageKeep = 'checking';
const listeners = new Set<(state: StorageKeep) => void>();

const set = (next: StorageKeep) => {
  if (next === current) return;
  current = next;
  listeners.forEach((listener) => listener(next));
};

export function getStorageKeep(): StorageKeep {
  return current;
}

export function subscribeStorageKeep(listener: (state: StorageKeep) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** One request; resolves to the resulting state. Never throws. */
export async function requestStorageKeep(api: PersistApi | undefined): Promise<StorageKeep> {
  if (!api || typeof api.persist !== 'function') {
    set('unsupported');
    return current;
  }
  try {
    const already = typeof api.persisted === 'function' ? await api.persisted() : false;
    set(already || await api.persist() ? 'kept' : 'may-clear');
  } catch {
    set('may-clear');
  }
  return current;
}

/** Startup request, plus one retry on the first touch if the browser said no. */
export function startStorageKeep(
  api: PersistApi | undefined,
  win: Pick<Window, 'addEventListener' | 'removeEventListener'>,
): void {
  void requestStorageKeep(api).then((state) => {
    if (state !== 'may-clear') return;
    const retry = () => {
      win.removeEventListener('pointerdown', retry, true);
      void requestStorageKeep(api);
    };
    win.addEventListener('pointerdown', retry, true);
  });
}
