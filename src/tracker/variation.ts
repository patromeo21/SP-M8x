/**
 * SP-M8x Hybrid Music Production Suite
 * variation.ts — Seeded variation commands (Stage 4.4e-6c).
 *
 * M8 forms (Stage 5 M8 alignment, 2026-12-12; Dirtywave M8 manual v6.0.0):
 * CHA XY: in a phrase, X is the chance for everything to the left of the command (the hit and the
 *   lanes before it), Y for the lanes to its right, 0 never to F always. In a table, CHA XX is the
 *   chance for everything to its left (00 never, FF always).
 * NTH XY: X gates the left side, Y the right side; a digit N fires every (N+1)th loop and skips
 *   the first N (NTH 30 = loops 4, 8, 12...); 0 = every loop. Phrase only.
 * RND XY: re-plays the last command that played in its own lane, with its value randomised.
 * RNL XY: randomises the command just to its left. In FX1 it randomises the hit itself.
 *   X randomises the value's left digit (+/-X x 16), Y its right digit (+/-Y).
 * SED XX: sets the track's random seed.
 *
 * Every roll comes from the seed, the loop number, the track and the step, so each loop rolls
 * differently but a song plays the same way every time it starts (until RE-ROLL or a new SED).
 */

import { commandInfo } from './commandRegistry';

export const VARIATION_CODES: ReadonlySet<string> = new Set(['CHA', 'NTH', 'RND', 'RNL', 'SED']);

/** Seed a phrase uses until RE-ROLL gives it its own. */
export function defaultPatternSeed(patternIndex: number): number {
  return (0x5eed + Math.imul(patternIndex + 1, 0x9e3779b1)) >>> 0;
}

/** The seed that makes a phrase kept in track slot `to` roll exactly as it did in slot `from` with `seed` (CLONE): both slots' shares in the rolls below, swapped. */
export function cloneSeed(seed: number, from: number, to: number): number {
  const share = (slot: number) => Math.imul(slot + 1, 0x9e3779b1) ^ Math.imul(slot, 0xc2b2ae35);
  return (seed ^ share(from) ^ share(to)) >>> 0;
}

/** A repeatable 0..1 roll for one seed, loop, track, step and purpose. */
export function seededUnit(seed: number, pass: number, track: number, step: number, salt = 0): number {
  let x = (seed >>> 0) ^ Math.imul(pass | 0, 0x85ebca6b) ^ Math.imul(track | 0, 0xc2b2ae35) ^ Math.imul(step | 0, 0x27d4eb2f) ^ Math.imul(salt | 0, 0x165667b1);
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return (x >>> 0) / 0x100000000;
}

/** A roll generator for one hit: each call gives the next 0..1 value. */
export function seededRandom(seed: number, pass: number, track: number, step: number): () => number {
  let salt = 100;
  return () => seededUnit(seed, pass, track, step, salt++);
}

export interface FxCells {
  fx?: string; fxValue?: number;
  fx2?: string; fx2Value?: number;
  fx3?: string; fx3Value?: number;
}

const PAIRS = [['fx', 'fxValue'], ['fx2', 'fx2Value'], ['fx3', 'fx3Value']] as const;

/** The value of the first cell holding `code`, or undefined. */
export function cellValue(cells: FxCells, code: string): number | undefined {
  for (const [codeKey, valueKey] of PAIRS) {
    if (cells[codeKey] === code) {
      const value = cells[valueKey];
      return typeof value === 'number' && Number.isFinite(value) ? value : commandInfo(code)?.defaultValue ?? 0;
    }
  }
  return undefined;
}

/** The track's seed: its first SED value, else the phrase seed mixed with the track number. */
export function trackSeed(steps: readonly FxCells[], patternSeed: number, track: number): number {
  for (const step of steps) {
    const sed = cellValue(step, 'SED');
    if (sed !== undefined) return (Math.imul(Math.max(0, Math.min(255, Math.round(sed))) + 1, 0x01000193) ^ 0x811c9dc5) >>> 0;
  }
  return (patternSeed ^ Math.imul(track + 1, 0x9e3779b1)) >>> 0;
}

/** Table CHA XX: does this row's left side play this time? 00 never, FF always. */
export function chancePasses(value: number, roll: number): boolean {
  const chance = Math.max(0, Math.min(255, Math.round(value))) / 255;
  return roll < chance;
}

/** NTH digit (M8): 0 = every loop; N = every (N+1)th loop, the first N skipped. `pass` counts from 0. */
export function nthFires(digit: number, pass: number): boolean {
  const n = Math.max(0, Math.min(15, Math.round(digit)));
  return n === 0 || (Math.max(0, Math.floor(pass)) + 1) % (n + 1) === 0;
}

/** CHA digit (M8 phrase form): 0 never, F always, in fifteenths. */
export function chanceDigitPasses(digit: number, roll: number): boolean {
  return roll < Math.max(0, Math.min(15, Math.round(digit))) / 15;
}

/** One XY wobble: the left digit moves by up to +/-X (x16), the right by up to +/-Y. */
export function xyWobble(xy: number, random: () => number): number {
  const value = Math.max(0, Math.min(255, Math.round(xy)));
  const x = value >> 4;
  const y = value & 15;
  return Math.round((random() * 2 - 1) * x) * 16 + Math.round((random() * 2 - 1) * y);
}

/** A command's value moved by an XY wobble, kept inside the command's range. */
export function wobbledValue(code: string, value: number | undefined, xy: number, random: () => number): number | undefined {
  const info = commandInfo(code);
  if (!info) return value;
  const base = typeof value === 'number' && Number.isFinite(value) ? value : info.defaultValue;
  return Math.max(info.min, Math.min(info.max, base + xyWobble(xy, random)));
}

/** Codes RND can re-play: any built command except variation and flow (table / hop) commands. */
export function replayable(code: unknown): code is string {
  if (typeof code !== 'string' || code === '' || code === 'OFF') return false;
  const info = commandInfo(code);
  return Boolean(info?.available) && info?.group !== 'Variation' && info?.group !== 'Flow';
}

/** Which side of a phrase step a CHA or NTH lets through this time. lane: 0-2 (FX1-FX3). */
export interface SideGate {
  lane: number;
  left: boolean;
  right: boolean;
}

/**
 * The step's CHA and NTH gates for this loop (M8 phrase forms; the first lane holding a code wins).
 * `roll(salt)` gives a repeatable 0..1 roll per purpose.
 */
export function phraseGates(cells: FxCells, pass: number, roll: (salt: number) => number): SideGate[] {
  const gates: SideGate[] = [];
  const seen = new Set<string>();
  PAIRS.forEach(([codeKey, valueKey], lane) => {
    const code = cells[codeKey];
    if ((code !== 'CHA' && code !== 'NTH') || seen.has(code)) return;
    seen.add(code);
    const raw = cells[valueKey];
    const value = typeof raw === 'number' && Number.isFinite(raw)
      ? Math.max(0, Math.min(255, Math.round(raw)))
      : commandInfo(code)?.defaultValue ?? 0;
    const x = value >> 4;
    const y = value & 15;
    gates.push(code === 'NTH'
      ? { lane, left: nthFires(x, pass), right: nthFires(y, pass) }
      : { lane, left: chanceDigitPasses(x, roll(1)), right: chanceDigitPasses(y, roll(2)) });
  });
  return gates;
}

/** Lanes (0-2) a step's gates hold back this time; variation cells themselves always stay. */
export function gatedLanes(gates: readonly SideGate[]): { hit: boolean; lanes: boolean[] } {
  const lanes = [true, true, true];
  let hit = true;
  for (const gate of gates) {
    if (!gate.left) {
      hit = false;
      for (let lane = 0; lane < gate.lane; lane++) lanes[lane] = false;
    }
    if (!gate.right) for (let lane = gate.lane + 1; lane < 3; lane++) lanes[lane] = false;
  }
  return { hit, lanes };
}

/** The cells with the held-back lanes cleared (variation cells stay, so RNL / SED still read them). */
export function withoutLanes<T extends FxCells>(cells: T, lanes: readonly boolean[]): T {
  if (lanes.every(Boolean)) return cells;
  const next: FxCells = { ...cells };
  PAIRS.forEach(([codeKey, valueKey], lane) => {
    if (lanes[lane]) return;
    const code = cells[codeKey];
    if (typeof code === 'string' && VARIATION_CODES.has(code)) return;
    delete next[codeKey];
    delete next[valueKey];
  });
  return next as T;
}

/**
 * RNL in FX2 / FX3: randomises the cell just to its left by its XY wobble, kept inside that
 * command's range. RNL in FX1 randomises the hit itself and is read by the player.
 */
export function applyRandomLeft<T extends FxCells>(cells: T, random: () => number): T {
  if (!PAIRS.some(([codeKey]) => cells[codeKey] === 'RNL')) return cells;
  const next: FxCells = { ...cells };
  for (let index = 1; index < PAIRS.length; index++) {
    const [codeKey, valueKey] = PAIRS[index];
    if (cells[codeKey] !== 'RNL') continue;
    const [leftCode, leftValue] = PAIRS[index - 1];
    const target = next[leftCode];
    if (typeof target !== 'string' || target === 'OFF' || VARIATION_CODES.has(target) || !commandInfo(target)) continue;
    const xy = typeof cells[valueKey] === 'number' ? (cells[valueKey] as number) : 0;
    next[leftValue] = wobbledValue(target, next[leftValue], xy, random);
  }
  return next as T;
}

/** The XY of an RNL in FX1 (it randomises the hit: X the pad, Y the note), or undefined. */
export function firstLaneRandomLeft(cells: FxCells): number | undefined {
  if (cells.fx !== 'RNL') return undefined;
  return typeof cells.fxValue === 'number' && Number.isFinite(cells.fxValue) ? Math.max(0, Math.min(255, Math.round(cells.fxValue))) : 0;
}

/** REP and RTO: the command a lane played last and how it goes on. Never changed in place, so a copied list stays as it was. */
export interface LaneRepeat { readonly code: string; readonly value: number; readonly by: number; readonly limit?: number }
/** A lane REP moved on this row: its value now, and where the next row takes it. */
export interface LaneRamp { readonly code: string; readonly value: number; readonly next: number }

const emptyCell = (code: unknown): boolean => typeof code !== 'string' || code === '' || code === '00' || code === 'OFF';

function repeated({ code, value, by, limit }: LaneRepeat): number {
  const info = commandInfo(code);
  const next = Math.max(info?.min ?? 0, Math.min(info?.max ?? 255, value + by));
  if (limit === undefined || (by > 0 ? value > limit : value < limit)) return next;
  return by > 0 ? Math.min(next, limit) : Math.max(next, limit);
}

/**
 * REP XX (owner 2026-12-31, as on the M8): from its row on, the lane's last command plays on every row, XX higher
 * each time, over new hits too. REP 00 or another command in the lane stops it; RTO XX is the value it stays at.
 * The cells come back with the command and its value written in.
 */
export function applyRepeat<T extends FxCells>(cells: T, repeats: (LaneRepeat | undefined)[]): { cells: T; ramps: (LaneRamp | undefined)[] } {
  const ramps: (LaneRamp | undefined)[] = [];
  let next: FxCells | null = null;
  PAIRS.forEach(([codeKey, valueKey], lane) => {
    const code = cells[codeKey];
    const raw = cells[valueKey];
    const value = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : undefined;
    const own = code === 'REP' || code === 'RTO';
    if (!own && !emptyCell(code)) {
      repeats[lane] = undefined;
      return;
    }
    let repeat = repeats[lane];
    if (repeat && code === 'REP') repeat = { code: repeat.code, value: repeat.value, by: value ?? 0 };
    else if (repeat && code === 'RTO') repeat = { ...repeat, limit: value ?? 0 };
    if (own) {
      next ??= { ...cells };
      delete next[codeKey];
      delete next[valueKey];
    }
    if (repeat && repeat.by !== 0) {
      repeat = { ...repeat, value: repeated(repeat) };
      next ??= { ...cells };
      next[codeKey] = repeat.code;
      next[valueKey] = repeat.value;
      ramps[lane] = { code: repeat.code, value: repeat.value, next: repeated(repeat) };
    }
    repeats[lane] = repeat;
  });
  return { cells: (next ?? cells) as T, ramps };
}

/** What a row played (after RND and RNL) is what a REP after it goes on from. */
export function noteRepeats(cells: FxCells, ramps: readonly (LaneRamp | undefined)[], repeats: (LaneRepeat | undefined)[]): void {
  PAIRS.forEach(([codeKey, valueKey], lane) => {
    const code = cells[codeKey];
    if (ramps[lane] || !replayable(code)) return;
    const value = cells[valueKey];
    repeats[lane] = { code, value: typeof value === 'number' && Number.isFinite(value) ? value : commandInfo(code)?.defaultValue ?? 0, by: 0 };
  });
}

/** Commands that move between rows too, a bit every tick, as on the M8: sound, delay and mixer values. */
const GLIDING = new Set(['Sound', 'Send', 'Mixer']);

/** Where a ramp is `share` (0 to 1) of the way through its row, in whole values; undefined for commands that only jump. */
export function rampValue(ramp: LaneRamp, share: number): number | undefined {
  const info = commandInfo(ramp.code);
  if (!info || !GLIDING.has(info.group) || info.valueKind === 'xy' || ramp.next === ramp.value) return undefined;
  return ramp.value + Math.trunc((ramp.next - ramp.value) * share + Math.sign(ramp.next - ramp.value) * 1e-9);
}

/** Last command that played in each lane of one track (or table column), for RND. */
export type LaneMemory = ([string, number | undefined] | undefined)[];

/**
 * RND: an RND cell re-plays the last command that played in its own lane, its value randomised by
 * the RND's XY; with nothing played before it, it does nothing. Other cells update the memory.
 */
export function applyRandomReplay<T extends FxCells>(cells: T, memory: LaneMemory, random: () => number): T {
  let next: FxCells | null = null;
  PAIRS.forEach(([codeKey, valueKey], lane) => {
    const code = cells[codeKey];
    if (code === 'RND') {
      const last = memory[lane];
      next ??= { ...cells };
      if (!last) {
        delete next[codeKey];
        delete next[valueKey];
        return;
      }
      const xy = typeof cells[valueKey] === 'number' ? (cells[valueKey] as number) : 0;
      next[codeKey] = last[0];
      next[valueKey] = wobbledValue(last[0], last[1], xy, random);
    } else if (replayable(code)) {
      const value = cells[valueKey];
      memory[lane] = [code, typeof value === 'number' && Number.isFinite(value) ? value : undefined];
    }
  });
  return (next ?? cells) as T;
}
