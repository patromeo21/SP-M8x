/** A pad's PLY, LOP and CROP, shared by the SAMPLER toolbar and the SOUND bay's SMP tab (step 4j). */
import { encodePcm16Wav } from './encodeWav';
import type { PadBankApi, PadSlot, PadSlotPatch } from './usePadBank';

const PLY_MODES = ['fwd', 'rev', 'fwd-loop', 'rev-loop'] as const;

export function nextPlyMode(mode: PadSlot['plyMode']): PadSlot['plyMode'] {
  return PLY_MODES[(PLY_MODES.indexOf(mode) + 1) % PLY_MODES.length];
}

/** LOP +: a loop start halfway between S and E; LOP CLR takes it away. */
export function toggleLoopStart(pad: Pick<PadSlot, 'buffer' | 'startPct' | 'endPct' | 'loopStartFrame'>): PadSlotPatch {
  if (pad.loopStartFrame !== undefined) return { loopStartFrame: undefined };
  const length = pad.buffer?.length ?? 0;
  const start = Math.max(0, Math.min(length - 1, Math.round(pad.startPct * length / 100)));
  const end = Math.max(start + 1, Math.min(length, Math.round(pad.endPct * length / 100)));
  return { loopStartFrame: Math.floor((start + end) / 2) };
}

/** S and E as clean percentages (E always after S). */
function trimOf(slot: Pick<PadSlot, 'startPct' | 'endPct'>): { startPct: number; endPct: number } {
  const startPct = Math.max(0, Math.min(99.9, Number.isFinite(slot.startPct) ? slot.startPct : 0));
  const endPct = Math.max(startPct + 0.1, Math.min(100, Number.isFinite(slot.endPct) ? slot.endPct : 100));
  return { startPct, endPct };
}

/** True when S and E leave something to cut away. */
export function hasTrim(slot: Pick<PadSlot, 'startPct' | 'endPct'>): boolean {
  const { startPct, endPct } = trimOf(slot);
  return startPct > 0 || endPct < 100;
}

/** CROP: keeps only the audio between S and E, stored as the pad's own sample so it survives a reload. */
export function cropPad(padBank: Pick<PadBankApi, 'slots' | 'loadSample' | 'updatePad'>, padId: string): void {
  const slot = padBank.slots[padId];
  if (!slot) return;
  const { startPct, endPct } = trimOf(slot);
  const buffer: AudioBuffer | null = slot.buffer ?? null;
  if (buffer && buffer.length > 0 && typeof AudioBuffer !== 'undefined') {
    const startFrame = Math.max(0, Math.min(buffer.length - 1, Math.floor((startPct / 100) * buffer.length)));
    const endFrame = Math.max(startFrame + 1, Math.min(buffer.length, Math.ceil((endPct / 100) * buffer.length)));
    try {
      const cropped = new AudioBuffer({ numberOfChannels: buffer.numberOfChannels, length: endFrame - startFrame, sampleRate: buffer.sampleRate });
      for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        cropped.copyToChannel(buffer.getChannelData(channel).subarray(startFrame, endFrame), channel);
      }
      padBank.loadSample(padId, cropped, slot.name, encodePcm16Wav(cropped), { keepNormalization: true });
      padBank.updatePad(padId, { startPct: 0, endPct: 100 });
      return;
    } catch {
      // No new buffer could be made: keep the whole sample and trim by S and E.
    }
  }
  padBank.updatePad(padId, { startPct, endPct });
}
