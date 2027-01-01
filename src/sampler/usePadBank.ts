/**
 * SP-M8x Hybrid Music Production Suite
 * usePadBank.ts — Shared pad state (banks A-D) bridging the UI to the single audio engine
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { computeNormalizeGain, migrateNormalizeGain, NORMALIZE_TARGET_DB } from '../audio/normalize';
import { projectController, type BankId } from '../project/projectController';
import { resolveModulators, tickSeconds } from '../project/instruments';
import { feelBpm } from '../tracker/halfTime';
import { buildInstrumentTableModulation, noteWindowSeconds, tablePslTicks, type TableHit } from '../tracker/tableModulation';
import { livePadHits, padTableKey, soundTableKey, recordTableRun } from '../tracker/tablePlayhead';
import { deletePads, legacyPlaybackMode, migrateStoredPad, readStoredAudio, readStoredPads, savePadSettings, saveSample, saveSlices, type StoredPad } from './padStorage';
import { percentFromFrame, rangeFromPercent } from './sampleRange';
import { gridSliceMarkers, gridSliceRanges, refitSliceMarkers, sliceRange } from './gridSlices';
import { shouldEnableSliceNotesByDefault } from './sliceMapping';
import type { PadPlayMode } from './chromatic';
import type { PlyMode, TriggerMode } from '../types';
import { currentHitVelocity, VELOCITY_MAX } from '../tracker/recordVelocity';

export const BANKS: readonly BankId[] = ['A', 'B', 'C', 'D'];
export const PADS_PER_BANK = 16;

export interface PadSlot {
  id: string; // canonical pad id, e.g. "A1" .. "D16"
  name: string;
  buffer: AudioBuffer | null;
  sampleKey: string | null;
  loading: boolean;
  startPct: number; // 0-100
  endPct: number; // 0-100
  pitch: number; // semitones
  triggerMode: TriggerMode;
  plyMode: PlyMode;
  loopStartFrame?: number;
  sliceMarkers: number[];
  /** Import normalization gain (Stage 3.5); undefined = not normalized. */
  normalizeGain?: number;
}

export interface LoadSampleOptions {
  /** File import: peak-normalize this sample (Stage 3.5). */
  normalize?: boolean;
  /** Edit of the same sample (e.g. crop): keep the pad's existing normalization. */
  keepNormalization?: boolean;
  /** RESAMPLE (step 10): cut the new sample into this many even slices in the same save (SLI plays them). */
  sliceCount?: number;
}

export type PadSlotPatch = Partial<Pick<PadSlot, 'startPct' | 'endPct' | 'pitch' | 'triggerMode' | 'plyMode' | 'loopStartFrame' | 'sliceMarkers'>>;

export interface PadBankApi {
  slots: Record<string, PadSlot>;
  activeBank: BankId;
  selectedPadId: string;
  selectedPad: PadSlot;
  padPlayMode: PadPlayMode;
  chromaticRootOffset: number;
  setPadPlayMode: (mode: PadPlayMode) => void;
  setChromaticRootOffset: (offset: number) => void;
  setActiveBank: (bank: BankId) => void;
  stopGatedVoices: () => void;
  selectPad: (padId: string) => void;
  loadSample: (padId: string, buffer: AudioBuffer, name: string, audio: Blob, options?: LoadSampleOptions) => void;
  updatePad: (padId: string, patch: PadSlotPatch) => void;
  previewRange: (padId: string, startPct: number, endPct: number) => void;
  chopToBank: (padId: string, bank: BankId, count: number) => Promise<string[]>;
  generateSliceMarkers: (padId: string, count: number) => Promise<void>;
  copyPad: (sourceId: string, destinationId: string) => Promise<void>;
  deletePads: (padIds: string[]) => Promise<void>;
  triggerPad: (padId: string, onTriggered?: (time: number) => number | void, semitoneOffset?: number, pointerTime?: number, sliceIndex?: number, playThrough?: boolean) => (pointerTime?: number) => void;
  /** Loads the pads a phrase uses and returns the ones with no sample, which stay silent. */
  preparePads: (padIds: string[]) => Promise<string[]>;
  refreshFromStorage: () => Promise<void>;
  getPadSettings: (padId: string) => PadSlot | undefined;
  stopAll: () => void;
  storageReady: boolean;
  storageStatus: string;
  storageError: boolean;
}

const emptySlot = (id: string): PadSlot => ({
  id, name: 'EMPTY', buffer: null, sampleKey: null, loading: false, startPct: 0, endPct: 100, pitch: 0,
  triggerMode: 'one-shot', plyMode: 'fwd', sliceMarkers: [],
});

const createSlots = (): Record<string, PadSlot> => {
  const slots: Record<string, PadSlot> = {};
  for (const bank of BANKS) {
    for (let i = 1; i <= PADS_PER_BANK; i++) {
      const id = `${bank}${i}`;
      slots[id] = emptySlot(id);
    }
  }
  return slots;
};

function storedPad(slot: PadSlot): StoredPad {
  if (!slot.sampleKey) throw new Error(`Pad ${slot.id} has no sample.`);
  return {
    id: slot.id, sampleKey: slot.sampleKey, name: slot.name, startPct: slot.startPct,
    endPct: slot.endPct, pitch: slot.pitch, loop: slot.plyMode.endsWith('-loop'),
    playbackMode: legacyPlaybackMode(slot.triggerMode), triggerMode: slot.triggerMode, plyMode: slot.plyMode,
    ...(slot.loopStartFrame === undefined ? {} : { loopStartFrame: slot.loopStartFrame }),
    sliceMarkers: slot.sliceMarkers,
    ...(slot.normalizeGain === undefined ? {} : { normalizeGain: slot.normalizeGain, normalizeTargetDb: NORMALIZE_TARGET_DB }),
  };
}

export function usePadBank(): PadBankApi {
  const [slots, setSlots] = useState<Record<string, PadSlot>>(createSlots);
  const [activeBank, setActiveBank] = useState<BankId>('A');
  const [selectedPadId, setSelectedPadId] = useState<string>('A1');
  const [padPlayMode, setPadPlayMode] = useState<PadPlayMode>('BANK_64');
  const [chromaticRootOffset, setChromaticRootOffset] = useState(0);
  const [storageReady, setStorageReady] = useState(false);
  const [storageStatus, setStorageStatus] = useState('RESTORING PADS');
  const [storageError, setStorageError] = useState(false);

  const slotsRef = useRef(slots);
  const loopVoices = useRef(new Map<string, string>());
  /** LEGATO live holds (Stage 4.7b): the held voice per pad and the keys still down, oldest first. */
  const legatoHolds = useRef(new Map<string, { voiceId: string; keys: number[] }>());
  const activeGates = useRef(new Set<() => void>());
  const pendingLoads = useRef(new Map<string, Promise<AudioBuffer>>());
  const reservedPads = useRef(new Set<string>());
  const pendingWrites = useRef(0);
  const failedWrite = useRef(false);
  const playbackGeneration = useRef(0);

  const putSlot = useCallback((slot: PadSlot) => {
    slotsRef.current = { ...slotsRef.current, [slot.id]: slot };
    setSlots(slotsRef.current);
  }, []);

  const persist = useCallback((operation: Promise<void>) => {
    pendingWrites.current++;
    if (!failedWrite.current) setStorageStatus('SAVING');
    void operation.catch((error: unknown) => {
      console.error('[usePadBank] Could not save sample:', error);
      failedWrite.current = true;
      setStorageError(true);
      setStorageStatus('SAVE FAILED — CHANGES MAY BE LOST');
    }).finally(() => {
      pendingWrites.current--;
      if (pendingWrites.current === 0 && !failedWrite.current) setStorageStatus('SAVED LOCALLY');
    });
  }, []);

  const refreshFromStorage = useCallback(async () => {
    const saved = await readStoredPads();
      const restored = { ...slotsRef.current };
      for (const pad of saved) {
        if (pad.startPct < 0 || pad.endPct > 100 || pad.startPct >= pad.endPct) {
          throw new Error(`Saved slice for ${pad.id} is invalid.`);
        }
        const { normalizeTargetDb, ...migrated } = migrateStoredPad(pad);
        // Master headroom step: gains saved for the old -1 dBFS target drop to -12 dBFS.
        const normalizeGain = migrateNormalizeGain(migrated.normalizeGain, normalizeTargetDb);
        restored[pad.id] = { ...restored[pad.id], ...migrated, normalizeGain, buffer: null, loading: false };
      }
      slotsRef.current = restored;
      setSlots(restored);
      setStorageStatus('LOCAL STORAGE READY');
      setStorageError(false);
  }, []);

  useEffect(() => {
    let active = true;
    void refreshFromStorage().catch((error: unknown) => {
      if (!active) return;
      console.error('[usePadBank] Could not restore samples:', error);
      failedWrite.current = true;
      setStorageError(true);
      setStorageStatus('STORAGE UNAVAILABLE — CHANGES MAY BE LOST');
    }).finally(() => {
      if (active) setStorageReady(true);
    });
    return () => { active = false; };
  }, [refreshFromStorage]);

  const stopLoop = useCallback((padId: string, pitch?: number, sliceIndex?: number): boolean => {
    let stopped = false;
    for (const [key, voiceId] of loopVoices.current) {
      if (pitch === undefined ? !key.startsWith(`${padId}:`) : key !== `${padId}:${pitch}:${sliceIndex ?? 0}`) continue;
      loopVoices.current.delete(key);
      // A loop voice can end without this tap (stolen, choked, phrase stop).
      // A stale entry must not consume the next tap as a "stop".
      if (!audioEngine.hasVoice(voiceId)) continue;
      audioEngine.stopVoice(voiceId);
      stopped = true;
    }
    return stopped;
  }, []);

  const updatePad = useCallback((padId: string, patch: PadSlotPatch) => {
    const current = slotsRef.current[padId];
    if (!current) return;
    if (reservedPads.current.has(padId)) {
      setStorageError(true);
      setStorageStatus(`PAD ${padId} IS RESERVED FOR SLICES`);
      return;
    }
    const next = { ...current, ...patch };
    if (next.buffer) {
      const { start, end } = rangeFromPercent(next.startPct, next.endPct, next.buffer.length);
      next.startPct = percentFromFrame(start, next.buffer.length);
      next.endPct = percentFromFrame(end, next.buffer.length);
      if (next.loopStartFrame !== undefined) {
        next.loopStartFrame = Math.max(start, Math.min(end - 1, next.loopStartFrame));
      }
      // S5: moving start/end refits the slices that play (even cuts re-cut, hand markers trimmed).
      const rangeMoved = patch.startPct !== undefined || patch.endPct !== undefined;
      if (rangeMoved && patch.sliceMarkers === undefined && next.sliceMarkers.length >= 2) {
        next.sliceMarkers = refitSliceMarkers(next.sliceMarkers, start, end);
      }
    }
    putSlot(next);
    if (next.sampleKey) {
      const save = savePadSettings(storedPad(next));
      const savedSetting = projectController.getState().sampler.pads[padId]?.sliceNotes;
      const firstCut = shouldEnableSliceNotesByDefault(current.sliceMarkers.length, next.sliceMarkers.length, savedSetting);
      persist(save);
      if (firstCut) {
        void save.then(() => {
          const currentSlot = slotsRef.current[padId];
          if (currentSlot?.sampleKey === next.sampleKey && currentSlot.sliceMarkers.length >= 3 &&
              projectController.getState().sampler.pads[padId]?.sliceNotes === undefined) {
            projectController.updatePadMetadata(padId, { sliceNotes: true });
          }
        })
          .catch((error: unknown) => console.error('[usePadBank] Could not enable NOTES for new slices:', error));
      }
    }
    if ((patch.plyMode && patch.plyMode !== current.plyMode) ||
        (patch.triggerMode && patch.triggerMode !== current.triggerMode)) {
      stopLoop(padId);
    }
  }, [persist, putSlot, stopLoop]);

  const previewRange = useCallback((padId: string, startPct: number, endPct: number) => {
    const current = slotsRef.current[padId];
    if (!current?.buffer || reservedPads.current.has(padId)) return;
    const range = rangeFromPercent(startPct, endPct, current.buffer.length);
    putSlot({
      ...current,
      startPct: percentFromFrame(range.start, current.buffer.length),
      endPct: percentFromFrame(range.end, current.buffer.length),
    });
  }, [putSlot]);

  const loadSample = useCallback((padId: string, buffer: AudioBuffer, name: string, audio: Blob, options?: LoadSampleOptions) => {
    const current = slotsRef.current[padId];
    if (!current) return;
    if (reservedPads.current.has(padId)) {
      setStorageError(true);
      setStorageStatus(`PAD ${padId} IS RESERVED FOR SLICES`);
      return;
    }
    stopLoop(padId);
    const sampleKey = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const normalizeGain = options?.normalize
      ? computeNormalizeGain(buffer)
      : options?.keepNormalization ? current.normalizeGain : undefined;
    const sliceMarkers = options?.sliceCount && options.sliceCount > 1 ? gridSliceMarkers(0, 100, buffer.length, options.sliceCount) : [];
    const next = { ...current, buffer, name, sampleKey, loading: false, startPct: 0, endPct: 100, loopStartFrame: undefined, sliceMarkers, normalizeGain };
    audioEngine.setPadBuffer(padId, buffer, normalizeGain ?? 1);
    putSlot(next);
    if (sliceMarkers.length > 0) {
      const savedSetting = projectController.getState().sampler.pads[padId]?.sliceNotes;
      if (shouldEnableSliceNotesByDefault(current.sliceMarkers.length, sliceMarkers.length, savedSetting)) {
        projectController.updatePadMetadata(padId, { sliceNotes: true });
      }
    }
    persist(saveSample(storedPad(next), audio));
  }, [persist, putSlot, stopLoop]);

  const ensureBuffer = useCallback((padId: string, sampleKey: string): Promise<AudioBuffer> => {
    const slot = slotsRef.current[padId];
    putSlot({ ...slot, loading: true });
    let operation = pendingLoads.current.get(sampleKey);
    if (!operation) {
      const shared = Object.values(slotsRef.current).find((item) => item.sampleKey === sampleKey && item.buffer)?.buffer;
      operation = shared ? Promise.resolve(shared) : readStoredAudio(padId, sampleKey)
        .then((blob) => blob.arrayBuffer())
        .then((bytes) => audioEngine.decodeAudioData(bytes));
      pendingLoads.current.set(sampleKey, operation);
      const sharedOperation = operation;
      void operation.finally(() => {
        if (pendingLoads.current.get(sampleKey) === sharedOperation) pendingLoads.current.delete(sampleKey);
      }).catch(() => undefined);
    }
    return operation
      .then((buffer) => {
        const current = slotsRef.current[padId];
        if (current.sampleKey !== sampleKey) throw new Error(`Sample on ${padId} changed while loading.`);
        audioEngine.setPadBuffer(padId, buffer, current.normalizeGain ?? 1);
        const range = rangeFromPercent(current.startPct, current.endPct, buffer.length);
        const loopStartFrame = current.loopStartFrame === undefined
          ? undefined
          : Math.max(range.start, Math.min(range.end - 1, current.loopStartFrame));
        putSlot({ ...current, buffer, loading: false, loopStartFrame });
        return buffer;
      }).catch((error: unknown) => {
        const current = slotsRef.current[padId];
        if (current.sampleKey === sampleKey) putSlot({ ...current, loading: false });
        throw error;
      });
  }, [putSlot]);

  const generateSliceMarkers = useCallback(async (padId: string, count: number): Promise<void> => {
    if (!storageReady || failedWrite.current) throw new Error('Sample storage is unavailable or has unsaved changes.');
    const source = slotsRef.current[padId];
    if (!source?.sampleKey || reservedPads.current.has(padId)) throw new Error('Select an available pad with a sample first.');
    const sampleKey = source.sampleKey;
    reservedPads.current.add(padId);
    pendingWrites.current++;
    setStorageStatus('SAVING');
    try {
      const buffer = source.buffer ?? await ensureBuffer(padId, sampleKey);
      const current = slotsRef.current[padId];
      if (current.sampleKey !== sampleKey) throw new Error('Source sample changed. Try again.');
      const next = { ...current, sliceMarkers: gridSliceMarkers(current.startPct, current.endPct, buffer.length, count) };
      await savePadSettings(storedPad(next));
      putSlot(next);
      const savedSetting = projectController.getState().sampler.pads[padId]?.sliceNotes;
      if (shouldEnableSliceNotesByDefault(current.sliceMarkers.length, next.sliceMarkers.length, savedSetting)) {
        projectController.updatePadMetadata(padId, { sliceNotes: true });
      }
      if (!failedWrite.current) { setStorageError(false); setStorageStatus(pendingWrites.current > 1 ? 'SAVING' : 'SAVED LOCALLY'); }
    } finally {
      pendingWrites.current--;
      reservedPads.current.delete(padId);
    }
  }, [storageReady, ensureBuffer, putSlot]);

  const chopToBank = useCallback(async (padId: string, bank: BankId, count: number): Promise<string[]> => {
    if (!storageReady || failedWrite.current) throw new Error('Sample storage is unavailable or has unsaved changes.');
    const source = slotsRef.current[padId];
    if (!source?.sampleKey) throw new Error('Select a pad with a sample first.');
    if (!BANKS.includes(bank)) throw new Error('Choose a valid destination bank.');
    const sampleKey = source.sampleKey;
    const buffer = source.buffer ?? await ensureBuffer(padId, sampleKey);
    const current = slotsRef.current[padId];
    if (current.sampleKey !== sampleKey) throw new Error('Source sample changed. Try again.');
    const ranges = gridSliceRanges(current.startPct, current.endPct, buffer.length, count);
    const bankIndex = BANKS.indexOf(bank);
    const destinationBanks = count > 16
      ? Array.from({ length: BANKS.length }, (_, index) => BANKS[(bankIndex + index) % BANKS.length])
      : [bank];
    const ids = destinationBanks.flatMap((destination) => Array.from({ length: PADS_PER_BANK }, (_, index) => `${destination}${index + 1}`))
      .filter((id) => !slotsRef.current[id].sampleKey && !reservedPads.current.has(id));
    if (ids.length < count) throw new Error(`${count} empty pads needed; ${ids.length} available${count <= 16 ? ` in bank ${bank}` : ''}.`);
    const destinations = ids.slice(0, count);
    destinations.forEach((id) => reservedPads.current.add(id));
    const slices = destinations.map((id, index): PadSlot => ({
      ...slotsRef.current[id], ...ranges[index], name: `${current.name} ${index + 1}/${count}`,
      buffer, sampleKey, loading: false, pitch: current.pitch, triggerMode: current.triggerMode,
      plyMode: current.plyMode, loopStartFrame: undefined, sliceMarkers: [], normalizeGain: current.normalizeGain,
    }));
    pendingWrites.current++;
    setStorageStatus('SAVING');
    try {
      await saveSlices(padId, sampleKey, slices.map(storedPad));
      const next = { ...slotsRef.current };
      for (const slice of slices) {
        next[slice.id] = slice;
        audioEngine.setPadBuffer(slice.id, buffer, slice.normalizeGain ?? 1);
      }
      slotsRef.current = next;
      setSlots(next);
      if (!failedWrite.current) {
        setStorageError(false);
        setStorageStatus(pendingWrites.current > 1 ? 'SAVING' : 'SLICES SAVED LOCALLY');
      }
      return destinations;
    } catch (error) {
      if (!failedWrite.current) {
        setStorageError(true);
        setStorageStatus('SLICE ASSIGNMENT FAILED — NO PADS CHANGED');
      }
      throw error;
    } finally {
      pendingWrites.current--;
      destinations.forEach((id) => reservedPads.current.delete(id));
    }
  }, [ensureBuffer, storageReady]);

  const copyPad = useCallback(async (sourceId: string, destinationId: string): Promise<void> => {
    if (!storageReady || failedWrite.current) throw new Error('Sample storage is unavailable or has unsaved changes.');
    const source = slotsRef.current[sourceId];
    const destination = slotsRef.current[destinationId];
    if (!source?.sampleKey) throw new Error('Source pad is empty.');
    if (!destination || destination.sampleKey || reservedPads.current.has(destinationId)) throw new Error('Destination pad is occupied or busy.');
    const sampleKey = source.sampleKey;
    reservedPads.current.add(destinationId);
    pendingWrites.current++;
    setStorageStatus('SAVING');
    try {
      const buffer = source.buffer ?? await ensureBuffer(sourceId, sampleKey);
      const current = slotsRef.current[sourceId];
      if (current.sampleKey !== sampleKey) throw new Error('Source sample changed.');
      const copy: PadSlot = { ...current, id: destinationId, buffer, loading: false };
      await saveSlices(sourceId, sampleKey, [storedPad(copy)]);
      audioEngine.setPadBuffer(destinationId, buffer, copy.normalizeGain ?? 1);
      putSlot(copy);
      if (!failedWrite.current) {
        setStorageError(false);
        setStorageStatus(pendingWrites.current > 1 ? 'SAVING' : 'PAD COPIED');
      }
    } catch (error) {
      console.error('[usePadBank] Could not copy pad:', error);
      if (!failedWrite.current) {
        setStorageError(true);
        setStorageStatus('PAD COPY FAILED');
      }
      throw error;
    } finally {
      pendingWrites.current--;
      reservedPads.current.delete(destinationId);
    }
  }, [ensureBuffer, putSlot, storageReady]);

  const removePads = useCallback(async (padIds: string[]) => {
    if (!storageReady || failedWrite.current) throw new Error('Sample storage is unavailable or has unsaved changes.');
    if (!padIds.length || new Set(padIds).size !== padIds.length) throw new Error('Choose pads to delete.');
    const expected = padIds.map((id) => {
      const slot = slotsRef.current[id];
      if (!slot?.sampleKey || reservedPads.current.has(id)) throw new Error(`Pad ${id} is empty or busy.`);
      return { id, sampleKey: slot.sampleKey };
    });
    for (const { id } of expected) reservedPads.current.add(id);
    pendingWrites.current++;
    setStorageStatus('DELETING');
    try {
      await deletePads(expected);
      const next = { ...slotsRef.current };
      for (const { id } of expected) {
        audioEngine.stopVoice(id);
        stopLoop(id);
        audioEngine.clearPadBuffer(id);
        next[id] = emptySlot(id);
      }
      slotsRef.current = next;
      setSlots(next);
      if (!failedWrite.current) {
        setStorageError(false);
        setStorageStatus(pendingWrites.current > 1 ? 'SAVING' : 'PADS DELETED');
      }
    } catch (error) {
      console.error('[usePadBank] Could not delete pads:', error);
      setStorageError(true);
      setStorageStatus('DELETE FAILED — NO PADS CHANGED');
      throw error;
    } finally {
      pendingWrites.current--;
      for (const { id } of expected) reservedPads.current.delete(id);
    }
  }, [storageReady, stopLoop]);

  const triggerPad = useCallback((padId: string, onTriggered?: (time: number) => number | void, semitoneOffset = 0, _pointerTime?: number, sliceIndex?: number, playThrough = false) => {
    setSelectedPadId(padId);
    // Step 6: the hit's velocity (FIXED level, or ZONE from the touch), read now while the press is live.
    const hitVolume = currentHitVelocity() / VELOCITY_MAX;
    const noop = () => {};
    const audioReady = audioEngine.initialize();
    const reportUnlockFailure = (error: unknown) => console.error('[usePadBank] Could not unlock audio on pad touch:', error);
    if (!storageReady) {
      void audioReady.catch(reportUnlockFailure);
      return noop;
    }
    const slot = slotsRef.current[padId];
    const sampleKey = slot?.sampleKey;
    if (!sampleKey || reservedPads.current.has(padId)) {
      void audioReady.catch(reportUnlockFailure);
      return noop;
    }
    const resolvedSlice = sliceIndex === undefined ? undefined : Math.min(sliceIndex, slot.sliceMarkers.length - 1);
    if (sliceIndex !== undefined && (!Number.isInteger(sliceIndex) || sliceIndex < 1 || !resolvedSlice || resolvedSlice < 1)) {
      void audioReady.catch(reportUnlockFailure);
      setStorageError(true);
      setStorageStatus(`NO SLICE MARKERS FOR ${padId}`);
      return noop;
    }
    const triggerMode = slot.triggerMode;
    // GATE and LEGATO both hold while pressed (Stage 4.7b).
    const sustained = triggerMode === 'gate' || triggerMode === 'legato';
    const plyMode = slot.plyMode;
    // LEGATO live: another key on a pad that's already held glides the held note there instead
    // of re-hitting; letting go returns to the key still held, and the last key ends it.
    const hold = triggerMode === 'legato' ? legatoHolds.current.get(padId) : undefined;
    if (hold && audioEngine.hasVoice(hold.voiceId)) {
      const instrument = projectController.getPadInstrument(padId);
      const bpm = feelBpm(projectController.getState().settings);
      const glide = (tablePslTicks(instrument.table) ?? 0) * tickSeconds(bpm);
      const pitchOf = (offset: number) => slot.pitch + instrument.fineTune / 100 + offset;
      const now = () => audioEngine.getContext()?.currentTime ?? 0;
      hold.keys.push(semitoneOffset);
      audioEngine.changeVoiceAt(hold.voiceId, now(), { pitchTo: { semitones: pitchOf(semitoneOffset), glide } });
      let keyReleased = false;
      return () => {
        if (keyReleased) return;
        keyReleased = true;
        const index = hold.keys.lastIndexOf(semitoneOffset);
        const wasTop = index === hold.keys.length - 1;
        if (index >= 0) hold.keys.splice(index, 1);
        if (hold.keys.length === 0) {
          legatoHolds.current.delete(padId);
          audioEngine.releaseGatedVoice(hold.voiceId, now());
        } else if (wasTop) {
          audioEngine.changeVoiceAt(hold.voiceId, now(), { pitchTo: { semitones: pitchOf(hold.keys[hold.keys.length - 1]), glide } });
        }
      };
    }
    const isLoop = plyMode.endsWith('-loop');
    if (isLoop && triggerMode === 'one-shot' && stopLoop(padId, semitoneOffset, resolvedSlice)) return noop;
    const generation = playbackGeneration.current;
    let released = false;
    let gateVoice: string | null = null;

    void audioReady.then(() => {
      if (generation !== playbackGeneration.current || reservedPads.current.has(padId) || (sustained && released) ||
          slotsRef.current[padId].sampleKey !== sampleKey) return null;
      return slot.buffer ?? ensureBuffer(padId, sampleKey);
    }).then((buffer) => {
      const current = slotsRef.current[padId];
      if (!buffer || generation !== playbackGeneration.current || reservedPads.current.has(padId) || (sustained && released) ||
          current.sampleKey !== sampleKey || current.triggerMode !== triggerMode || current.plyMode !== plyMode) return;
      if (isLoop && triggerMode === 'one-shot' && stopLoop(padId, semitoneOffset, resolvedSlice)) return;
      const range = resolvedSlice === undefined ? rangeFromPercent(current.startPct, current.endPct, buffer.length) :
        sliceRange(current.sliceMarkers, resolvedSlice, buffer.length);
      if (!range) throw new Error(`Invalid slice markers for ${padId}.`);
      const { start, end } = range;
      const padProjectMeta = projectController.getState().sampler.pads[padId];
      const instrument = projectController.getPadInstrument(padId);
      const bpm = feelBpm(projectController.getState().settings);
      // The instrument's own table starts with the note (Stage 4.4b).
      const tableHit: TableHit = { note: 48 + semitoneOffset, velocity: Math.round(hitVolume * VELOCITY_MAX), before: livePadHits.get(instrument.id) };
      const tableChanges = buildInstrumentTableModulation(
        instrument,
        tickSeconds(bpm),
        noteWindowSeconds(((playThrough && resolvedSlice !== undefined ? buffer.length : end) - start) / buffer.sampleRate,
          current.pitch + semitoneOffset, isLoop || sustained),
        Math.random, // live hits roll table RND freshly each time (Stage 4.4e-6c)
        tableHit,
        (after) => livePadHits.set(instrument.id, after),
      );
      const voiceId = audioEngine.triggerPad(padId, {
        sliceStart: start / buffer.sampleRate,
        sliceEnd: (playThrough && resolvedSlice !== undefined ? buffer.length : end) / buffer.sampleRate,
        semitoneOffset: current.pitch + semitoneOffset,
        plyMode,
        ...(resolvedSlice === undefined ? { loopStartFrame: current.loopStartFrame } : {}),
        ...(resolvedSlice === undefined ? {} : { loopStartFrame: start }),
        loop: isLoop,
        reverse: plyMode.startsWith('rev'),
        gated: sustained,
        volume: hitVolume,
        padVolume: instrument.volume,
        fineTuneCents: instrument.fineTune,
        pan: instrument.pan,
        envelope: instrument.adsr,
        lowpassHz: instrument.lowpassHz,
        highpassHz: instrument.highpassHz,
        resonance: instrument.resonance,
        modulators: resolveModulators(instrument, bpm),
        ...(tableChanges ? { modulation: tableChanges } : {}),
        chokeGroup: padProjectMeta?.chokeGroup ?? null,
        trackIndex: padProjectMeta?.targetTrack ?? 0,
      });
      if (voiceId) {
        // Show the table playheads in the table window (Stage 4.4d-3b); display only.
        const startedAt = audioEngine.getContext()?.currentTime;
        if (startedAt !== undefined) {
          recordTableRun(soundTableKey(padId, projectController.getPadLinkOwner(padId)), instrument.table, instrument.tableTic, startedAt, tickSeconds(bpm),
            noteWindowSeconds(((playThrough && resolvedSlice !== undefined ? buffer.length : end) - start) / buffer.sampleRate,
              current.pitch + semitoneOffset, isLoop || sustained), `${padId} · LIVE`, tableHit);
        }
      }
      if (voiceId && onTriggered) {
        const context = audioEngine.getContext();
        if (context) {
          const track = onTriggered(context.currentTime);
          if (track !== undefined) audioEngine.setVoiceTrack(voiceId, track);
        }
      }
      if (isLoop && triggerMode === 'one-shot' && voiceId) loopVoices.current.set(`${padId}:${semitoneOffset}:${resolvedSlice ?? 0}`, voiceId);
      if (sustained) gateVoice = voiceId;
      if (triggerMode === 'legato' && voiceId) legatoHolds.current.set(padId, { voiceId, keys: [semitoneOffset] });
    }).catch((error: unknown) => {
      if (slotsRef.current[padId]?.sampleKey !== sampleKey) return;
      console.error('[usePadBank] Could not play pad:', error);
      setStorageError(true);
      if (!failedWrite.current) setStorageStatus(`COULD NOT PLAY ${padId} — CHECK SAMPLE`);
    });
    const release = () => {
      if (released) return;
      released = true;
      const held = triggerMode === 'legato' ? legatoHolds.current.get(padId) : undefined;
      if (held && gateVoice && held.voiceId === gateVoice) {
        const index = held.keys.indexOf(semitoneOffset);
        const wasTop = index === held.keys.length - 1;
        if (index >= 0) held.keys.splice(index, 1);
        if (held.keys.length > 0) {
          // Other keys still held: keep the note and return to the newest held key.
          if (wasTop) {
            const instrument = projectController.getPadInstrument(padId);
            const glide = (tablePslTicks(instrument.table) ?? 0) * tickSeconds(feelBpm(projectController.getState().settings));
            audioEngine.changeVoiceAt(gateVoice, audioEngine.getContext()?.currentTime ?? 0, {
              pitchTo: { semitones: slot.pitch + instrument.fineTune / 100 + held.keys[held.keys.length - 1], glide },
            });
          }
          activeGates.current.delete(release);
          return;
        }
        legatoHolds.current.delete(padId);
      }
      if (gateVoice) {
        // Follows the instrument's envelope release, like phrase playback (a fixed 4 ms fade clicked).
        audioEngine.releaseGatedVoice(gateVoice, audioEngine.getContext()?.currentTime ?? 0);
        gateVoice = null;
      }
      activeGates.current.delete(release);
    };
    if (sustained) activeGates.current.add(release);
    return release;
  }, [ensureBuffer, stopLoop, storageReady]);

  const preparePads = useCallback(async (padIds: string[]) => {
    if (!storageReady) throw new Error('Pads are still restoring.');
    const empty: string[] = [];
    for (const id of new Set(padIds)) {
      const slot = slotsRef.current[id];
      if (!slot?.sampleKey) { empty.push(id); continue; }
      if (!slot.buffer) await ensureBuffer(id, slot.sampleKey);
    }
    return empty;
  }, [ensureBuffer, storageReady]);

  const getPadSettings = useCallback((padId: string) => slotsRef.current[padId], []);

  const stopAll = useCallback(() => {
    playbackGeneration.current++;
    for (const release of [...activeGates.current]) release();
    loopVoices.current.clear();
    audioEngine.stopAllVoices();
  }, []);

  const stopGatedVoices = useCallback(() => {
    for (const release of [...activeGates.current]) release();
    legatoHolds.current.clear();
    audioEngine.stopGatedVoices();
  }, []);

  useEffect(() => stopAll, [stopAll]);

  return {
    slots,
    activeBank,
    selectedPadId,
    selectedPad: slots[selectedPadId],
    padPlayMode,
    chromaticRootOffset,
    setPadPlayMode,
    setChromaticRootOffset,
    setActiveBank,
    stopGatedVoices,
    selectPad: setSelectedPadId,
    loadSample,
    updatePad,
    previewRange,
    chopToBank,
    generateSliceMarkers,
    copyPad,
    deletePads: removePads,
    triggerPad,
    preparePads,
    refreshFromStorage,
    getPadSettings,
    stopAll,
    storageReady,
    storageStatus,
    storageError,
  };
}

export interface EngineStatus {
  state: AudioContextState | 'interrupted' | 'idle';
  voices: number;
}

/** Polls engine telemetry so the footer can show live voice counts while testing polyphony. */
export function useEngineStatus(intervalMs = 100): EngineStatus {
  const [status, setStatus] = useState<EngineStatus>({ state: 'idle', voices: 0 });
  useEffect(() => {
    const id = window.setInterval(() => {
      const state = audioEngine.getContext()?.state ?? 'idle';
      const voices = audioEngine.getActiveVoiceCount();
      setStatus((prev) => (prev.state === state && prev.voices === voices ? prev : { state, voices }));
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return status;
}