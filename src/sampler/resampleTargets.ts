/**
 * RESAMPLE (Stage 6 step 10, owner 2026-12-07 / 2026-12-20): one block replacing BOUNCE and SKIP.
 * RECORD captures the next 1, 2, 4 or 8 bars of MST, bus A or bus B; a takeover screen previews it,
 * and nothing is written until SAVE puts it on a pad: the selected pad (amber REPLACES when it holds
 * a sample), the next free pad (A1 to D16), or the first free pad of a bank. Live MUTE / SOLO
 * (tracks on the MIXER, pads on the pad bar) set before RECORD decide what is in the capture.
 */
import { isHeard, type PerformanceMutes } from '../audio/performanceMutes';
import type { BankId } from '../project/projectController';

// The pad bank's order (usePadBank BANKS / PADS_PER_BANK), kept here so this file stays free of React.
const BANKS: readonly BankId[] = ['A', 'B', 'C', 'D'];
const PADS_PER_BANK = 16;

export const RESAMPLE_SOURCES = ['MST', 'A', 'B'] as const;
export type ResampleSource = (typeof RESAMPLE_SOURCES)[number];

export type ResampleTarget = { kind: 'selected' } | { kind: 'free' } | { kind: 'bank'; bank: BankId };

type PadLookup = (padId: string) => { sampleKey: string | null; name: string } | undefined;

const padIds = (bank: BankId) => Array.from({ length: PADS_PER_BANK }, (_, index) => `${bank}${index + 1}`);

/** The first pad with no sample in a bank, or null when the bank is full. */
export function firstFreeInBank(getPad: PadLookup, bank: BankId): string | null {
  return padIds(bank).find((id) => getPad(id)?.sampleKey === null) ?? null;
}

/** The first pad with no sample, A1 to D16, or null when every pad holds one. */
export function nextFreePad(getPad: PadLookup): string | null {
  for (const bank of BANKS) {
    const id = firstFreeInBank(getPad, bank);
    if (id) return id;
  }
  return null;
}

/**
 * SEND SLICES TO BANK: the banks `count` slices land on from `bank` (that bank alone up to 16, then on
 * into the next banks, D wrapping to A, the pad bank's chop order) and how many of their pads are
 * empty, leaving out `exclude` (the SAVE TO pad, which fills first).
 */
export function sliceBanks(bank: BankId, count: number): BankId[] {
  const all = BANKS.map((_, step) => BANKS[(BANKS.indexOf(bank) + step) % BANKS.length]);
  return count > PADS_PER_BANK ? all : [bank];
}

export function emptyPadsFor(getPad: PadLookup, bank: BankId, count: number, exclude: string | null): number {
  return sliceBanks(bank, count).flatMap(padIds).filter((id) => id !== exclude && getPad(id)?.sampleKey === null).length;
}

/** Where SAVE puts the capture, or null when that choice has no pad. */
export function resolveTarget(target: ResampleTarget, selectedPadId: string, getPad: PadLookup): string | null {
  if (target.kind === 'selected') return getPad(selectedPadId) ? selectedPadId : null;
  if (target.kind === 'free') return nextFreePad(getPad);
  return firstFreeInBank(getPad, target.bank);
}

/** The pad name SAVE would replace, or null for an empty pad. */
export function replacedName(padId: string | null, getPad: PadLookup): string | null {
  if (!padId) return null;
  const pad = getPad(padId);
  return pad && pad.sampleKey !== null ? (pad.name || padId) : null;
}

/**
 * Which tracks feed a source (bus A = T1-T4, bus B = T5-T8, MST = all) and are heard under the
 * live track mutes and solos. Pad mutes and solos silence single pads inside a track on top of this.
 */
export function tracksInCapture(source: ResampleSource, mutes: PerformanceMutes): boolean[] {
  return Array.from({ length: 8 }, (_, track) => {
    const feeds = source === 'MST' || (source === 'A' ? track < 4 : track >= 4);
    return feeds && isHeard({ ...mutes, padMute: [], padSolo: [] }, track, '');
  });
}
