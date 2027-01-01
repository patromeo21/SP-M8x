/**
 * SP-M8x Hybrid Music Production Suite
 * commandRegistry.ts — The one list of FX commands for phrase and table cells (Stage 4.4e-1).
 *
 * Every command has a name, a group (as in the M8's Effect Command Help), a value range, a scope
 * (track = the row or track; voice = only the event it sits on), whether it adds to the sound's
 * value (relative) or sets it (absolute), and where it is allowed. Commands that are not built yet
 * stay `available: false` so the pickers never offer something that does nothing.
 */

export type CommandGroup = 'Sound' | 'Mod' | 'Note' | 'Flow' | 'Variation' | 'Throws' | 'Chops' | 'Send' | 'Mixer';
export type CommandScope = 'track' | 'voice';
export type CommandMode = 'relative' | 'absolute';
export type CommandPlace = 'phrase' | 'table' | 'both';
/** Which cells may hold it today: FX1-FX3, the table FLOW column, or the phrase TBL/X column. */
export type CommandColumn = 1 | 2 | 3 | 'tblx';

export interface CommandInfo {
  /** Stored code. */
  code: string;
  /** Shown instead of the code where they differ (NOFF is shown as OFF). */
  label?: string;
  /** 'xy': two digits 0-15 (X high, Y low), shown as two boxes. */
  valueKind?: 'number' | 'xy';
  name: string;
  group: CommandGroup;
  /** One line for the help bar. */
  help: string;
  min: number;
  max: number;
  defaultValue: number;
  scope: CommandScope;
  mode: CommandMode;
  place: CommandPlace;
  columns: readonly CommandColumn[];
  available: boolean;
  /** The value counts from 1 but shows M8-style from 00 (2026-12-08: SLI 00 = the first slice). */
  showsFrom0?: boolean;
  /** In a phrase the value has its own range (M8 alignment: phrase HOP 00-FF, the table's rows 1-512). */
  phraseRange?: readonly [number, number];
  /** Kept so old saves still show and play, but not offered in the pickers (M8 alignment: EA3/EA4...). */
  legacy?: boolean;
}

const GROUP_ORDER: readonly CommandGroup[] = ['Sound', 'Mod', 'Note', 'Throws', 'Send', 'Mixer', 'Variation', 'Chops', 'Flow'];

export const COMMANDS: readonly CommandInfo[] = [
  // Built today.
  { code: 'ECH', name: 'Echo throw', group: 'Throws', valueKind: 'xy', help: 'Echo on this hit, locked to tempo. X: time (0 = 1/32, B = 5/16, F = 3/4). Y: feedback.', min: 0, max: 255, defaultValue: 0x73, scope: 'voice', mode: 'absolute', place: 'both', columns: [1, 2], available: true },
  { code: 'BND', name: 'Bend', group: 'Note', help: 'Bends this hit up or down by -24 to +24 semitones (was PS).', min: -24, max: 24, defaultValue: 0, scope: 'voice', mode: 'relative', place: 'both', columns: [1, 2], available: true },
  { code: 'BC', name: 'Degrade', group: 'Throws', help: 'Degrades this hit: darker, driven and crushed, light grit to 4-bit crunch at FF.', min: 0, max: 255, defaultValue: 128, scope: 'voice', mode: 'absolute', place: 'both', columns: [3], available: true },
  { code: 'TIC', name: 'Table tick', group: 'Flow', help: 'Ticks a table row (06 = step). Row by hit: 00 next, FC octave, FD velocity, FE note.', min: 0, max: 255, defaultValue: 1, scope: 'voice', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'GGR', name: 'Global groove', group: 'Flow', help: 'From this row on every track plays groove XX (00-1F). STOP: the song groove.', min: 0, max: 31, defaultValue: 0, scope: 'track', mode: 'absolute', place: 'phrase', columns: [1, 2, 3], available: true },
  { code: 'GRV', name: 'Track groove', group: 'Flow', help: 'From this row on this track plays groove XX (00-1F) on its own clock. STOP ends it.', min: 0, max: 31, defaultValue: 0, scope: 'track', mode: 'absolute', place: 'phrase', columns: [1, 2, 3], available: true },
  { code: 'RMX', name: 'Remix', group: 'Flow', valueKind: 'xy', help: 'Tracks to the left restart at row Y on this track\'s next step. X 0: all, 1-7: T1 to TX.', min: 0, max: 255, defaultValue: 0, scope: 'track', mode: 'absolute', place: 'phrase', columns: [1, 2, 3], available: true },
  { code: 'HOP', name: 'Hop', group: 'Flow', help: 'Table: column to row, N times (0 = always); FX1 takes N, V. Phrase: skip to XX; FF stops.', min: 1, max: 512, phraseRange: [0, 255], defaultValue: 1, scope: 'track', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  // REP and RTO (owner 2026-12-31, as on the M8): two cells make a ramp.
  { code: 'REP', name: 'Repeat', group: 'Flow', help: 'Adds XX to this lane\'s last command on every step (table: row). 00 stops it.', min: -127, max: 127, defaultValue: 8, scope: 'track', mode: 'relative', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'RTO', name: 'Repeat to', group: 'Flow', help: 'After REP: the value where the ramp stops and stays.', min: -127, max: 255, defaultValue: 0, scope: 'track', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'THO', name: 'Table hop', group: 'Flow', help: 'Table: every column to a row. Phrase: this hit\'s table, or the TBX here, starts at row XX.', min: 1, max: 512, phraseRange: [0, 255], defaultValue: 1, scope: 'voice', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'TBL', name: 'Table', group: 'Flow', help: 'This hit uses another table instead of the sound\'s own.', min: 0, max: 255, defaultValue: 128, scope: 'voice', mode: 'absolute', place: 'phrase', columns: ['tblx'], available: true },
  { code: 'TBX', name: 'Aux table', group: 'Flow', help: 'A free table runs on across this track\'s hits until TBX 00. TIC beside it: its speed.', min: 128, max: 255, defaultValue: 128, scope: 'voice', mode: 'absolute', place: 'phrase', columns: ['tblx'], available: true },
  // Approved, not built yet (each switches on in its own commit).
  { code: 'VOL', name: 'Volume', group: 'Sound', help: 'Adds to or takes from the sound\'s volume.', min: -127, max: 127, defaultValue: 0, scope: 'voice', mode: 'relative', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'PIT', name: 'Pitch', group: 'Sound', help: 'Shifts pitch in semitones.', min: -48, max: 48, defaultValue: 0, scope: 'voice', mode: 'relative', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'FIN', name: 'Fine tune', group: 'Sound', help: 'Shifts pitch in cents.', min: -100, max: 100, defaultValue: 0, scope: 'voice', mode: 'relative', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'PAN', name: 'Pan', group: 'Sound', help: 'Moves the hit left or right.', min: -64, max: 64, defaultValue: 0, scope: 'voice', mode: 'relative', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'LPF', name: 'Low-pass', group: 'Sound', help: 'Moves the low-pass cutoff: 20 = one octave (−20 darker, +20 brighter).', min: -127, max: 127, defaultValue: 0, scope: 'voice', mode: 'relative', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'HPF', name: 'High-pass', group: 'Sound', help: 'Moves the high-pass cutoff: 20 = one octave (+20 thinner, −20 fuller).', min: -127, max: 127, defaultValue: 0, scope: 'voice', mode: 'relative', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'RES', name: 'Resonance', group: 'Sound', help: 'Moves the filter resonance.', min: -127, max: 127, defaultValue: 0, scope: 'voice', mode: 'relative', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'NOFF', label: 'OFF', name: 'Note off', group: 'Note', help: 'Releases the hit after XX ticks; the sound\'s REL fades it (6 ticks = 1 step).', min: 0, max: 255, defaultValue: 6, scope: 'voice', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'KIL', name: 'Kill', group: 'Note', help: 'Cuts the hit dead after XX ticks (6 ticks = 1 step).', min: 0, max: 255, defaultValue: 3, scope: 'voice', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'DEL', name: 'Delay hit', group: 'Note', help: 'Phrase: starts the hit XX ticks late. Table: holds the column XX more ticks.', min: 0, max: 255, defaultValue: 2, scope: 'voice', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'RET', name: 'Retrigger', group: 'Note', valueKind: 'xy', help: 'Re-hits every Y ticks to the next step (table: row). X 1-7 down, 9-F up. Y 0: once at X.', min: 0, max: 255, defaultValue: 2, scope: 'voice', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  // Mod commands (Stage 4.4e-5; M8 form since the M8 alignment, 2026-12-12): EA1/EA2 act on the
  // sound's first / second envelope-type MOD slot, LA1/LA2 on its first / second LFO slot, whichever
  // MOD numbers those are. 3 and 4 stay for old saves only.
  ...[1, 2, 3, 4].map((n): CommandInfo => ({ code: `EA${n}`, name: `Env ${n} amount`, group: 'Mod', help: `Adds to the sound's ${ordinal(n)} envelope MOD amount (-100 to +100 %).`, min: -100, max: 100, defaultValue: 0, scope: 'voice', mode: 'relative', place: 'both', columns: [1, 2, 3], available: true, ...(n > 2 ? { legacy: true } : {}) })),
  ...[1, 2, 3, 4].map((n): CommandInfo => ({ code: `LA${n}`, name: `LFO ${n} amount`, group: 'Mod', help: `Adds to the sound's ${ordinal(n)} LFO MOD amount (-100 to +100 %).`, min: -100, max: 100, defaultValue: 0, scope: 'voice', mode: 'relative', place: 'both', columns: [1, 2, 3], available: true, ...(n > 2 ? { legacy: true } : {}) })),
  ...[1, 2, 3, 4].map((n): CommandInfo => ({ code: `ET${n}`, name: `Env ${n} retrigger`, group: 'Mod', help: `Restarts the sound's ${ordinal(n)} envelope MOD at this row (any value above 00).`, min: 0, max: 255, defaultValue: 1, scope: 'voice', mode: 'absolute', place: 'table', columns: [1, 2, 3], available: true, ...(n > 2 ? { legacy: true } : {}) })),
  ...[1, 2, 3, 4].map((n): CommandInfo => ({ code: `LT${n}`, name: `LFO ${n} retrigger`, group: 'Mod', help: `Restarts the sound's ${ordinal(n)} LFO MOD here; XX = where in its cycle (80 = halfway).`, min: 0, max: 255, defaultValue: 0, scope: 'voice', mode: 'absolute', place: 'table', columns: [1, 2, 3], available: true, ...(n > 2 ? { legacy: true } : {}) })),
  { code: 'PSL', name: 'Portamento', group: 'Note', help: 'Note-only step: glide there over XX ticks. Row 1 of a sound table: that pad always glides.', min: 0, max: 255, defaultValue: 6, scope: 'voice', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'CHA', name: 'Chance', group: 'Variation', valueKind: 'xy', help: 'Phrase: X = hit and lanes left, Y = lanes right (0 never, F always). Table: XX, left.', min: 0, max: 255, defaultValue: 0x8F, scope: 'track', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'NTH', name: 'Nth loop', group: 'Variation', valueKind: 'xy', help: 'X: hit and lanes left, Y: lanes right. N = every (N+1)th loop (3 = 4, 8, 12); 0 = all.', min: 0, max: 255, defaultValue: 0x03, scope: 'track', mode: 'absolute', place: 'phrase', columns: [1, 2, 3], available: true },
  { code: 'RND', name: 'Random', group: 'Variation', valueKind: 'xy', help: 'Replays this lane\'s last command, randomised (X its left digit, Y its right digit).', min: 0, max: 255, defaultValue: 0x04, scope: 'voice', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'RNL', name: 'Random left', group: 'Variation', valueKind: 'xy', help: 'Randomises the command to its left (X, Y digits). FX1: X pad, Y note (table: pitch, vol).', min: 0, max: 255, defaultValue: 0x04, scope: 'voice', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'SED', name: 'Seed', group: 'Variation', help: 'Sets this track\'s random seed, so its rolls repeat the same way.', min: 0, max: 255, defaultValue: 0, scope: 'track', mode: 'absolute', place: 'phrase', columns: [1, 2, 3], available: true },
  // Sampler commands (Stage 4.5c): phrase steps only, they set how the hit starts.
  { code: 'SLI', showsFrom0: true, name: 'Slice', group: 'Chops', help: 'Plays slice XX of the pad for this hit (00 = the first slice; silent past the last slice).', min: 1, max: 128, defaultValue: 1, scope: 'voice', mode: 'absolute', place: 'phrase', columns: [1, 2, 3], available: true },
  { code: 'STA', name: 'Start', group: 'Chops', help: 'Moves the start point: 00 = the hit\'s start, FF = near its end.', min: 0, max: 255, defaultValue: 0, scope: 'voice', mode: 'absolute', place: 'phrase', columns: [1, 2, 3], available: true },
  { code: 'LEN', name: 'Length', group: 'Chops', help: 'How much of the hit plays from the start point: FF = all.', min: 1, max: 255, defaultValue: 128, scope: 'voice', mode: 'absolute', place: 'phrase', columns: [1, 2, 3], available: true },
  { code: 'LOP', name: 'Loop point', group: 'Chops', help: 'Moves the loop point inside what plays (for loop PLY modes).', min: 0, max: 255, defaultValue: 0, scope: 'voice', mode: 'absolute', place: 'phrase', columns: [1, 2, 3], available: true },
  { code: 'PLY', name: 'Play mode', group: 'Chops', help: 'Direction for this hit: 0 fwd, 1 rev, 2 fwd loop, 3 rev loop.', min: 0, max: 3, defaultValue: 1, scope: 'voice', mode: 'absolute', place: 'phrase', columns: [1, 2, 3], available: true },
  // Stage 5 T3b: the shared delay send, song-wide (M8 Mixer & Effects commands; XDL / XDR are ours).
  // They set the value at their row and last until changed; STOP returns to the MIXER values.
  { code: 'VDE', name: 'Delay volume', group: 'Send', help: 'Sets the delay return volume (MIXER RETURN) for the song. STOP goes back to MIXER.', min: 0, max: 255, defaultValue: 0xC0, scope: 'track', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'XDF', name: 'Delay feedback', group: 'Send', help: 'Delay feedback: 00 one echo each side, FF long tails. STOP goes back to MIXER.', min: 0, max: 255, defaultValue: 0x60, scope: 'track', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'XDT', name: 'Delay time', group: 'Send', valueKind: 'xy', help: 'Delay time in whole beats: X left, Y right (21 = 2 beats left, 1 right).', min: 0, max: 255, defaultValue: 0x11, scope: 'track', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'XDL', name: 'Delay time left', group: 'Send', help: 'Left delay time like MIXER TIME L: beats, then sixteenths (0C = dotted eighth).', min: 0, max: 255, defaultValue: 0x0C, scope: 'track', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'XDR', name: 'Delay time right', group: 'Send', help: 'Right delay time like MIXER TIME R: beats, then sixteenths (08 = eighth).', min: 0, max: 255, defaultValue: 0x08, scope: 'track', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  // MIXER commands (2026-12-13, M8 Mixer & Effects): song-wide, last until changed; STOP returns to MIXER.
  { code: 'DJC', name: 'DJ filter cut', group: 'Mixer', help: 'MST DJ filter: 80 off, below low-pass side, above high-pass side. STOP: MIXER.', min: 0, max: 255, defaultValue: 0x80, scope: 'track', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'DJR', name: 'DJ filter res', group: 'Mixer', help: 'DJ filter resonance (CTRL RES), 00-FF. STOP goes back to the saved value.', min: 0, max: 255, defaultValue: 0x40, scope: 'track', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  { code: 'DJT', name: 'DJ filter type', group: 'Mixer', help: 'DJ filter type: 00 LP/HP, 01 LP/band-stop, 02 band-stop/HP. STOP: saved type.', min: 0, max: 2, defaultValue: 0, scope: 'track', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true },
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n): CommandInfo => ({ code: `VT${n}`, name: `Track ${n} volume`, group: 'Mixer', help: `Sets track ${n}'s MIXER volume (FF = full). STOP goes back to the MIXER fader.`, min: 0, max: 255, defaultValue: 0xFF, scope: 'track', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: true })),
  { code: 'XRZ', name: 'Reverb freeze', group: 'Throws', help: 'Freezes the reverb tail.', min: 0, max: 255, defaultValue: 0, scope: 'track', mode: 'absolute', place: 'both', columns: [1, 2, 3], available: false },
];

function ordinal(n: number): string {
  return n === 1 ? 'first' : n === 2 ? 'second' : n === 3 ? 'third' : 'fourth';
}

const BY_CODE = new Map(COMMANDS.map((command) => [command.code, command]));

export function commandInfo(code: string | undefined | null): CommandInfo | undefined {
  return code ? BY_CODE.get(code) : undefined;
}

/** The value range a cell shows: a phrase cell uses the command's phrase range when it has one. */
export function commandRange(info: CommandInfo, place: 'phrase' | 'table'): readonly [number, number] {
  return place === 'phrase' && info.phraseRange ? info.phraseRange : [info.min, info.max];
}

/** The commands a cell may offer today, grouped in help order. */
export function commandsFor(place: 'phrase' | 'table', column: CommandColumn): { group: CommandGroup; commands: CommandInfo[] }[] {
  return GROUP_ORDER.map((group) => ({
    group,
    commands: COMMANDS.filter((command) =>
      command.available &&
      !command.legacy &&
      command.group === group &&
      (command.place === 'both' || command.place === place) &&
      command.columns.includes(column)),
  })).filter((entry) => entry.commands.length > 0);
}


/** Voice commands act on the hit they sit on; track commands on the row or track (Stage 4.4e-2). */
export function commandScope(code: string | undefined | null): CommandScope | undefined {
  return commandInfo(code)?.scope;
}

/** Keeps a command for the voice path only when it is voice-scope (unknown legacy codes stay voice). */
export function isVoiceCommand(code: string | undefined | null): boolean {
  return commandScope(code) !== 'track';
}

/**
 * The code a cell shows: any built command stays as it is, anything else shows as OFF (empty).
 * Reads the registry, so every new command shows up in the cells without another list to update.
 */
export function shownCellCode(raw: unknown): string {
  if (typeof raw !== 'string') return 'OFF';
  return commandInfo(raw)?.available ? raw : 'OFF';
}

/**
 * Commands that are set when a note starts, so they do nothing on a step without a note
 * (Stage 4.7: FX-only steps act on the ringing note, but can't add these to it).
 */
const NEEDS_NOTE = /^(LOF|BC|DEL|SLI|STA|LEN|LOP|PLY|TIC|THO|TBL|TBX|(EA|LA|ET|LT)[1-4])$/;

export function commandNeedsNote(code: unknown): boolean {
  return typeof code === 'string' && NEEDS_NOTE.test(code);
}
