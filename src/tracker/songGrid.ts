/**
 * SONG > CHAIN > PHRASE (step 2, owner 2026-12-30), on the M8's rules:
 * - a phrase is 16 rows for one track, with a number of its own (01-FF) that any track can play;
 * - a chain is up to 16 phrases, each with a transpose; its first -- ends it;
 * - the song is a grid of chain numbers, tracks across and sections down. Each track goes on to its next cell when its own
 *   chain ends, whatever the others do. At a -- it goes back to the first chain of the run it is in, so rows further
 *   down, past a gap, are a place of their own to try things.
 * Phrases are kept eight to a block (the save's `patterns`, one per track slot): block 1 holds 01-08, block 2 holds 09-10.
 */
import type { Pattern, PhraseTrack, ProjectState } from '../project/projectController';

export const CHAIN_ROWS = 16;
export const SONG_ROWS = 256;
/** Phrase and chain numbers run 01-FF. */
export const LAST_NUMBER = 255;
export const MAX_TRANSPOSE = 48;
const SLOTS = 8;

/** The chain and phrase used last (opened, typed or slid), which a tap on a -- puts in, as the M8 does. */
export const lastUsed = { chain: 1, phrase: 1 };

export interface ChainPhrase { phrase: number; tsp: number }
export type Chain = (ChainPhrase | null)[];
/** Chains by number (index 0 is not used), and the song's rows of eight chain numbers; 0 = --. */
export interface SongData { chains: (Chain | null)[]; song: number[][] }
type Tracker = Pick<ProjectState['tracker'], 'patterns' | 'chains' | 'song'>;

/** Where phrase `number` is kept. */
export const phraseSlot = (number: number): { patternIndex: number; slot: number } => ({ patternIndex: Math.floor((number - 1) / SLOTS), slot: (number - 1) % SLOTS });
export const phraseNumber = (patternIndex: number, slot: number): number => patternIndex * SLOTS + slot + 1;

/** The phrase as saved, with the block it is in; undefined while nothing has been written that far. */
export function savedPhrase(tracker: Pick<Tracker, 'patterns'>, number: number): { pattern: Pattern; track: PhraseTrack } | undefined {
  const { patternIndex, slot } = phraseSlot(number);
  const pattern = tracker.patterns[patternIndex];
  return pattern && { pattern, track: pattern.tracks[slot] };
}

/** A chain's phrases, up to its first --. */
export function chainPhrases(tracker: Tracker, chain: number | undefined): ChainPhrase[] {
  const rows = chain ? tracker.chains?.[chain] : undefined;
  if (!rows) return [];
  const end = rows.findIndex((row) => !row?.phrase);
  return (end < 0 ? rows : rows.slice(0, end)).filter((row): row is ChainPhrase => row !== null);
}

export const songCell = (tracker: Tracker, row: number, track: number): number => tracker.song?.[row]?.[track] ?? 0;

/** What PLAY plays: the song from a row on, or one track's chain or phrase round and round. */
export interface PlayPlan {
  mode: 'song' | 'chain' | 'phrase'; row: number; track: number; chainRow: number;
  /** REC BARS while recording: how long a track with nothing in it goes round, in phrases. */
  bars?: number;
}

/** Where a track is: its cell in the song, its row in that chain, and the phrase and transpose found there. */
export interface TrackPlace {
  readonly row: number; readonly chainRow: number;
  /** 0 = nothing is there yet: the track counts its bars in silence, for a recording to land in (step 3). */
  readonly phrase: number;
  readonly tsp: number;
  /** An open track's phrases since PLAY. */
  readonly bar?: number;
}

const phraseUses = (tracker: Tracker, phrase: number): number =>
  (tracker.chains ?? []).reduce((uses, chain) => uses + (chain ?? []).filter((row) => row?.phrase === phrase).length, 0);

/**
 * A track a recording may make phrases for, or make longer (step 3, owner 2026-12-31): no chain on this song row, or a
 * chain that stands alone, holds nothing yet, and is not used anywhere else.
 */
export function isOpenTrack(tracker: Tracker, row: number, track: number): boolean {
  const chain = songCell(tracker, row, track);
  if (chain === 0) return true;
  if ((row > 0 && songCell(tracker, row - 1, track) !== 0) || songCell(tracker, row + 1, track) !== 0) return false;
  const phrases = chainPhrases(tracker, chain);
  if (phrases.some(({ phrase }) => { const saved = savedPhrase(tracker, phrase); return saved && (saved.pattern.groove !== undefined || !isEmptyPhrase(saved.track)); })) return false;
  // Rows kept below a -- are something he made too.
  if ((tracker.chains?.[chain] ?? []).some((at, index) => index >= phrases.length && at?.phrase)) return false;
  return (tracker.song ?? []).reduce((uses, cells) => uses + cells.filter((cell) => cell === chain).length, 0) === 1 &&
    phrases.every(({ phrase }) => phraseUses(tracker, phrase) === 1);
}

/** An open track's place `bar` phrases after PLAY: round its own empty phrases, or as many as REC BARS says. */
function openPlace(tracker: Tracker, plan: PlayPlan, track: number, row: number, bar: number): TrackPlace {
  const phrases = chainPhrases(tracker, songCell(tracker, row, track));
  const chainRow = bar % Math.max(1, phrases.length, plan.bars ?? 0);
  return { row, chainRow, phrase: phrases[chainRow]?.phrase ?? 0, tsp: phrases[chainRow]?.tsp ?? 0, bar };
}

/** A place of a track that has just been given its phrases. */
export function filledPlace(tracker: Tracker, track: number, place: TrackPlace): TrackPlace {
  const phrases = chainPhrases(tracker, songCell(tracker, place.row, track));
  if (phrases.length === 0) return place;
  const chainRow = (place.bar ?? place.chainRow) % phrases.length;
  return { row: place.row, chainRow, ...phrases[chainRow] };
}

/** The first phrase from cell `row` down: chains with nothing in them take no time, and a -- leads to the top of the run. */
function enterCell(tracker: Tracker, track: number, row: number): TrackPlace | null {
  let at = row;
  for (let looked = 0; looked <= SONG_ROWS; looked++) {
    if (songCell(tracker, at, track) === 0) {
      while (at > 0 && songCell(tracker, at - 1, track) !== 0) at--;
      if (songCell(tracker, at, track) === 0) return null;
    }
    const [first] = chainPhrases(tracker, songCell(tracker, at, track));
    if (first) return { row: at, chainRow: 0, ...first };
    at++;
  }
  return null;
}

/** Where a track starts when `plan` is played; null = it stays silent and can't be recorded on. */
export function firstPlace(tracker: Tracker, plan: PlayPlan, track: number): TrackPlace | null {
  if (plan.mode !== 'phrase' && (plan.mode === 'song' || track === plan.track) && isOpenTrack(tracker, plan.row, track)) return openPlace(tracker, plan, track, plan.row, 0);
  if (plan.mode === 'song') return songCell(tracker, plan.row, track) === 0 ? null : enterCell(tracker, track, plan.row);
  if (track !== plan.track) return null;
  const phrases = chainPhrases(tracker, songCell(tracker, plan.row, track));
  const at = plan.mode === 'phrase' ? plan.chainRow : 0;
  return phrases[at] ? { row: plan.row, chainRow: at, ...phrases[at] } : null;
}

/** Where a track goes when its phrase at `place` ends. */
export function nextPlace(tracker: Tracker, plan: PlayPlan, track: number, place: TrackPlace): TrackPlace | null {
  const phrases = chainPhrases(tracker, songCell(tracker, place.row, track));
  if (plan.mode === 'phrase') return phrases[place.chainRow] ? { ...place, ...phrases[place.chainRow] } : place;
  // Also a chain a take was undone in: it is open again.
  if ((place.phrase === 0 || place.bar !== undefined || songCell(tracker, place.row, track) !== 0) && isOpenTrack(tracker, place.row, track)) {
    return openPlace(tracker, plan, track, place.row, (place.bar ?? place.chainRow) + 1);
  }
  if (place.phrase === 0) return filledPlace(tracker, track, { ...place, bar: (place.bar ?? place.chainRow) + 1 });
  const next = phrases[place.chainRow + 1];
  if (next) return { row: place.row, chainRow: place.chainRow + 1, ...next };
  const round = plan.mode === 'song' ? enterCell(tracker, track, place.row + 1) : phrases[0] ? { row: place.row, chainRow: 0, ...phrases[0] } : null;
  // A take that was undone took the chain away again: the track counts on.
  if (!round && place.row === plan.row && isOpenTrack(tracker, place.row, track)) return openPlace(tracker, plan, track, place.row, place.chainRow + 1);
  return round;
}

/** One song row's phrases, one per track, at row `chainRow` of each chain (a shorter chain's last one); undefined = no chain. */
export function phrasesAt(tracker: Tracker, row: number, chainRow: number): (ChainPhrase | undefined)[] {
  return Array.from({ length: SLOTS }, (_, track) => {
    const phrases = chainPhrases(tracker, songCell(tracker, row, track));
    return phrases[Math.min(chainRow, phrases.length - 1)];
  });
}

/** The phrases a plan can reach, for loading their pads. */
export function phrasesOfPlan(tracker: Tracker, plan: PlayPlan): number[] {
  const found = new Set<number>();
  for (let track = 0; track < SLOTS; track++) {
    const first = firstPlace(tracker, plan, track);
    if (!first?.phrase) continue;
    if (plan.mode === 'phrase') { found.add(first.phrase); continue; }
    if (plan.mode === 'chain') { chainPhrases(tracker, songCell(tracker, plan.row, track)).forEach(({ phrase }) => found.add(phrase)); continue; }
    let top = plan.row;
    while (top > 0 && songCell(tracker, top - 1, track) !== 0) top--;
    for (let row = top; songCell(tracker, row, track) !== 0; row++) chainPhrases(tracker, songCell(tracker, row, track)).forEach(({ phrase }) => found.add(phrase));
  }
  return [...found];
}

/** The lowest chain number that holds nothing and is not in the song. */
export function freeChain(tracker: Tracker): number | null {
  const used = new Set(tracker.song?.flat() ?? []);
  for (let number = 1; number <= LAST_NUMBER; number++) if (!used.has(number) && !tracker.chains?.[number]?.some((row) => row?.phrase)) return number;
  return null;
}

/** Nothing typed or recorded in it, and no feel of its own. */
export function isEmptyPhrase(track: PhraseTrack): boolean {
  return !track.pocket && track.groove === undefined && track.steps.every((step) => Object.entries(step).every(([key, value]) =>
    value === null || value === undefined || value === '' || value === '---' || (key === 'subTickOffset' && value === 0) || (Array.isArray(value) && value.length === 0)));
}

/** The lowest `count` phrase numbers that no chain plays and nothing is written in; null = not that many are left. */
export function freePhrases(tracker: Tracker, count: number): number[] | null {
  const used = new Set((tracker.chains ?? []).flatMap((chain) => (chain ?? []).map((row) => row?.phrase ?? 0)));
  const free: number[] = [];
  for (let number = 1; number <= LAST_NUMBER && free.length < count; number++) {
    if (used.has(number)) continue;
    const saved = savedPhrase(tracker, number);
    if (!saved || isEmptyPhrase(saved.track)) free.push(number);
  }
  return free.length < count ? null : free;
}

export const freePhrase = (tracker: Tracker): number | null => freePhrases(tracker, 1)?.[0] ?? null;

/**
 * A save from before the song (its phrases held all eight tracks): every phrase becomes one song row, and each
 * track gets a chain, numbered like its first phrase. The parts a longer phrase was cut into (step 1) follow each other in
 * that chain, so a 4-bar loop is one row again. `pages` = how many of those parts a track played before its old LOOP
 * sent it round, for the phrases that had one.
 */
export function songFromPatterns(patterns: readonly Pattern[], pages: ReadonlyMap<number, readonly (number | undefined)[]> = new Map()): SongData {
  const chains: (Chain | null)[] = [null];
  const song: number[][] = [];
  const names = new Map(patterns.map((pattern, index) => [pattern.name, index]));
  const partOf = (pattern: Pattern, index: number): number | null => {
    const match = /^(.*) \(part (\d+)\)$/.exec(pattern.name);
    const first = match ? names.get(match[1]) : undefined;
    return first !== undefined && first < index ? first : null;
  };
  const rows = patterns.flatMap((pattern, index) => (partOf(pattern, index) === null ? [[index]] : []));
  patterns.forEach((pattern, index) => {
    const first = partOf(pattern, index);
    // A part of a part, or one past the chain's 16 rows, is a row of its own.
    const row = first === null ? undefined : rows.find((parts) => parts[0] === first && parts.length < CHAIN_ROWS);
    if (row) row.push(index);
    else if (first !== null) rows.push([index]);
  });
  for (const parts of rows.slice(0, SONG_ROWS)) {
    song.push(Array.from({ length: SLOTS }, (_, track) => {
      const number = phraseNumber(parts[0], track);
      while (chains.length <= number) chains.push(null);
      chains[number] = parts.slice(0, pages.get(parts[0])?.[track]).map((part) => ({ phrase: phraseNumber(part, track), tsp: 0 }));
      return number;
    }));
  }
  return { chains, song };
}

/** Song data from a save, with anything unusable taken out. Null = there is none that can be used. */
export function cleanSong(raw: { chains?: unknown; song?: unknown }): SongData | null {
  if (!Array.isArray(raw.chains) || !Array.isArray(raw.song)) return null;
  const whole = (value: unknown, low: number, high: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= low && value <= high;
  return {
    chains: raw.chains.map((chain: unknown, number) => (number > 0 && Array.isArray(chain) ? chain.slice(0, CHAIN_ROWS).map((row: unknown) => {
      if (!row || typeof row !== 'object' || !('phrase' in row) || !whole(row.phrase, 1, 4096)) return null;
      return { phrase: row.phrase, tsp: 'tsp' in row && whole(row.tsp, -MAX_TRANSPOSE, MAX_TRANSPOSE) ? row.tsp : 0 };
    }) : null)),
    song: raw.song.slice(0, SONG_ROWS).map((row: unknown) => Array.from({ length: SLOTS }, (_, track) => {
      const cell: unknown = Array.isArray(row) ? row[track] : 0;
      return whole(cell, 0, 4096) ? cell : 0;
    })),
  };
}
