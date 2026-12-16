import type { PlyMode, TriggerMode } from '../types';

export type PlaybackMode = 'one-shot' | 'gate' | 'loop';

export interface StoredPad {
  id: string;
  sampleKey: string;
  name: string;
  startPct: number;
  endPct: number;
  pitch: number;
  loop: boolean;
  triggerMode?: TriggerMode;
  plyMode?: PlyMode;
  loopStartFrame?: number;
  playbackMode?: PlaybackMode;
  audioKey?: string;
  sliceMarkers?: number[];
  /** Import normalization gain (Stage 3.5); missing = not normalized. */
  normalizeGain?: number;
  /** Peak target (dBFS) the gain was made for; missing = the old -1 dBFS target. */
  normalizeTargetDb?: number;
}

const DATABASE = 'sp-m8x-samples';
const METADATA = 'pads';
const AUDIO = 'audio';

let database: Promise<IDBDatabase> | null = null;
let writes: Promise<void> = Promise.resolve();

function openDatabase(): Promise<IDBDatabase> {
  if (!database) {
    database = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 1);
      let blocked = false;
      request.onupgradeneeded = () => {
        request.result.createObjectStore(METADATA, { keyPath: 'id' });
        request.result.createObjectStore(AUDIO);
      };
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) {
          db.close();
          return;
        }
        db.onversionchange = () => {
          db.close();
          database = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error ?? new Error('Could not open sample storage.'));
      request.onblocked = () => {
        blocked = true;
        reject(new Error('Sample storage is blocked by another tab.'));
      };
    }).catch((error: unknown) => {
      database = null;
      throw error;
    });
  }
  return database;
}

function validPad(value: unknown): value is StoredPad {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Partial<StoredPad>;
  return typeof record.id === 'string' && /^[A-D](?:[1-9]|1[0-6])$/.test(record.id) &&
    typeof record.name === 'string' &&
    typeof record.sampleKey === 'string' &&
    (record.audioKey === undefined || typeof record.audioKey === 'string') &&
    typeof record.startPct === 'number' && Number.isFinite(record.startPct) &&
    typeof record.endPct === 'number' && Number.isFinite(record.endPct) &&
    typeof record.pitch === 'number' && Number.isFinite(record.pitch) &&
    typeof record.loop === 'boolean' &&
    (record.triggerMode === undefined || record.triggerMode === 'one-shot' || record.triggerMode === 'gate' || record.triggerMode === 'legato') &&
    (record.plyMode === undefined || record.plyMode === 'fwd' || record.plyMode === 'rev' ||
      record.plyMode === 'fwd-loop' || record.plyMode === 'rev-loop') &&
    (record.loopStartFrame === undefined || (Number.isSafeInteger(record.loopStartFrame) && record.loopStartFrame >= 0)) &&
    (record.sliceMarkers === undefined || (Array.isArray(record.sliceMarkers) &&
      (record.sliceMarkers.length === 0 || (record.sliceMarkers.length >= 3 && record.sliceMarkers.length <= 129)) &&
      record.sliceMarkers.every((frame, index, markers) => Number.isSafeInteger(frame) && frame >= 0 && (index === 0 || frame > markers[index - 1])))) &&
    (record.playbackMode === undefined || record.playbackMode === 'one-shot' ||
      record.playbackMode === 'gate' || record.playbackMode === 'loop');
}

export async function readStoredPads(): Promise<StoredPad[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction(METADATA, 'readonly').objectStore(METADATA).getAll();
    request.onsuccess = () => {
      const records: unknown[] = request.result;
      if (!records.every(validPad)) {
        reject(new Error('Saved pad metadata is invalid.'));
      } else {
        resolve(records.map(migrateStoredPad));
      }
    };
    request.onerror = () => reject(request.error ?? new Error('Could not read saved pads.'));
  });
}

export function migrateStoredPad(pad: StoredPad): StoredPad & { triggerMode: TriggerMode; plyMode: PlyMode } {
  const legacyMode = pad.playbackMode ?? (pad.loop ? 'loop' : 'one-shot');
  const triggerMode = pad.triggerMode ?? (legacyMode === 'gate' ? 'gate' : 'one-shot');
  const plyMode = pad.plyMode ?? (legacyMode === 'loop' ? 'fwd-loop' : 'fwd');
  return { ...pad, triggerMode, plyMode };
}

export async function readStoredAudio(id: string, sampleKey: string): Promise<Blob> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([METADATA, AUDIO], 'readonly');
    const metadata = tx.objectStore(METADATA).get(id);
    metadata.onsuccess = () => {
      if (metadata.result?.sampleKey !== sampleKey) {
        reject(new Error(`Saved audio for ${id} changed.`));
        return;
      }
      const request = tx.objectStore(AUDIO).get(metadata.result.audioKey ?? id);
      request.onsuccess = () => {
        if (request.result instanceof Blob) resolve(request.result);
        else reject(new Error(`Saved audio for ${id} is missing.`));
      };
      request.onerror = () => reject(request.error ?? new Error(`Could not read audio for ${id}.`));
    };
    metadata.onerror = () => reject(metadata.error ?? new Error(`Could not read audio for ${id}.`));
  });
}

function enqueue(work: () => Promise<void>): Promise<void> {
  const operation = writes.then(work);
  writes = operation.catch(() => undefined);
  return operation;
}

function writePad(pad: StoredPad, audio?: Blob): Promise<void> {
  return enqueue(async () => {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(audio ? [METADATA, AUDIO] : [METADATA], 'readwrite');
      let saveError: Error | null = null;
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(saveError ?? tx.error ?? new Error('Sample save was interrupted.'));
      tx.onerror = () => reject(tx.error ?? new Error('Could not save sample.'));
      const store = tx.objectStore(METADATA);
      if (audio) {
        const all = store.getAll();
        all.onsuccess = () => {
          const previous = (all.result as StoredPad[]).find((item) => item.id === pad.id);
          const audioKey = `source:${pad.sampleKey}`;
          store.put({ ...pad, audioKey });
          const audioStore = tx.objectStore(AUDIO);
          audioStore.put(audio, audioKey);
          if (previous) {
            const oldKey = previous.audioKey ?? previous.id;
            if (oldKey !== audioKey && !(all.result as StoredPad[]).some(
              (item) => item.id !== pad.id && (item.audioKey ?? item.id) === oldKey,
            )) audioStore.delete(oldKey);
          }
        };
      } else {
        const request = store.get(pad.id);
        request.onsuccess = () => {
          if (request.result?.sampleKey !== pad.sampleKey) {
            saveError = new Error(`The sample for ${pad.id} was not saved.`);
            tx.abort();
          } else {
            store.put({ ...pad, ...(request.result.audioKey ? { audioKey: request.result.audioKey } : {}) });
          }
        };
      }
    });
  });
}

export function saveSample(pad: StoredPad, audio: Blob): Promise<void> {
  return writePad(pad, audio);
}

export function savePadSettings(pad: StoredPad): Promise<void> {
  return writePad(pad);
}

export function deletePads(expected: { id: string; sampleKey: string }[]): Promise<void> {
  return enqueue(async () => {
    if (!expected.length || new Set(expected.map((pad) => pad.id)).size !== expected.length) {
      throw new Error('Choose at least one pad to delete.');
    }
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([METADATA, AUDIO], 'readwrite');
      const pads = tx.objectStore(METADATA);
      const audio = tx.objectStore(AUDIO);
      let failure: Error | null = null;
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(failure ?? tx.error ?? new Error('Pad deletion was interrupted.'));
      tx.onerror = () => reject(tx.error ?? new Error('Could not delete pads.'));
      const request = pads.getAll();
      request.onsuccess = () => {
        const existing = request.result as StoredPad[];
        const selected = new Set(expected.map((pad) => pad.id));
        if (expected.some((pad) => !existing.some((item) => item.id === pad.id && item.sampleKey === pad.sampleKey))) {
          failure = new Error('A selected pad changed. No pads were deleted.');
          tx.abort();
          return;
        }
        const retainedKeys = new Set(existing.filter((pad) => !selected.has(pad.id)).map((pad) => pad.audioKey ?? pad.id));
        const removedKeys = new Set(existing.filter((pad) => selected.has(pad.id)).map((pad) => pad.audioKey ?? pad.id));
        for (const pad of expected) pads.delete(pad.id);
        for (const key of removedKeys) if (!retainedKeys.has(key)) audio.delete(key);
      };
    });
  });
}

/** Assign all slices in one transaction, converting a legacy pad's audio on demand. */
export function saveSlices(sourceId: string, sampleKey: string, slices: StoredPad[]): Promise<void> {
  return enqueue(async () => {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([METADATA, AUDIO], 'readwrite');
      const pads = tx.objectStore(METADATA);
      const audio = tx.objectStore(AUDIO);
      let failure: Error | null = null;
      const abort = (message: string) => { failure = new Error(message); tx.abort(); };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(failure ?? tx.error ?? new Error('Slice assignment was interrupted.'));
      tx.onerror = () => reject(tx.error ?? new Error('Could not save slices.'));
      const request = pads.getAll();
      request.onsuccess = () => {
        const existing = request.result as StoredPad[];
        const source = existing.find((pad) => pad.id === sourceId);
        if (!source || source.sampleKey !== sampleKey) {
          abort(`Source pad ${sourceId} changed. Try again.`);
          return;
        }
        if (!slices.length || new Set(slices.map((pad) => pad.id)).size !== slices.length ||
            slices.some((pad) => pad.sampleKey !== sampleKey || existing.some((item) => item.id === pad.id))) {
          abort('A destination pad is occupied. No slices were assigned.');
          return;
        }
        const oldKey = source.audioKey ?? source.id;
        const audioKey = source.audioKey ?? `source:${sampleKey}`;
        const audioRequest = audio.get(oldKey);
        audioRequest.onsuccess = () => {
          if (!(audioRequest.result instanceof Blob)) {
            abort(`Saved audio for ${sourceId} is missing.`);
            return;
          }
          if (!source.audioKey) {
            audio.put(audioRequest.result, audioKey);
            audio.delete(oldKey);
            pads.put({ ...source, audioKey });
          }
          for (const slice of slices) pads.put({ ...slice, audioKey });
        };
      };
    });
  });
}

/**
 * Zero-crossing slice snapping integration.
 * Snaps slice boundaries to sample-accurate zero-crossings to prevent clicks
 * at the cost of minimal boundary shift — used during pad load / slice processing.
 */
const reversedBufferCache = new WeakMap<AudioBuffer, AudioBuffer>();

export function createProcessedSlice(
  audioBuffer: AudioBuffer,
  rawStartFrame: number,
  rawEndFrame: number,
  searchWindow: number = 256
) {
  // Snap boundaries to the nearest sample-accurate zero-crossing to prevent clicks
  const snappedStart = findZeroCrossing(audioBuffer, rawStartFrame, searchWindow);
  const snappedEnd = findZeroCrossing(audioBuffer, rawEndFrame, searchWindow);

  return {
    startFrame: snappedStart,
    endFrame: Math.max(snappedStart + 10, snappedEnd),
    startNorm: snappedStart / audioBuffer.length,
    endNorm: snappedEnd / audioBuffer.length,
  };
}

function findZeroCrossing(
  buffer: AudioBuffer,
  targetSample: number,
  searchWindow: number = 256,
  channel: number = 0
): number {
  const data = buffer.getChannelData(channel);
  const len = data.length;
  const start = Math.max(0, Math.min(len - 1, Math.round(targetSample)));
  const maxDist = Math.min(searchWindow, len - start - 1);

  // Scan forward for rising edge zero-crossing (- to +)
  for (let i = 0; i <= maxDist; i++) {
    const idx = start + i;
    if (idx < len - 1) {
      if (data[idx] <= 0 && data[idx + 1] >= 0) {
        return idx;
      }
    }
  }
  // Fallback to exact target if no zero-crossing found within window
  return start;
}

/** The legacy playbackMode written next to triggerMode: LEGATO saves as 'gate' for older readers (Stage 4.7b). */
export function legacyPlaybackMode(triggerMode: TriggerMode): PlaybackMode {
  return triggerMode === 'legato' ? 'gate' : triggerMode;
}
