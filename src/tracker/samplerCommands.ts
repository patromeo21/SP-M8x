/**
 * SP-M8x Hybrid Music Production Suite
 * samplerCommands.ts — Per-hit sample commands on phrase steps (Stage 4.5c).
 *
 * SLI XX plays slice XX of the pad. STA XX moves the start point (00 = the hit's start, FF = near
 * its end). LEN XX sets how much of the rest plays (FF = all). LOP XX moves the loop point inside
 * what plays. PLY XX picks the direction: 0 fwd, 1 rev, 2 fwd loop, 3 rev loop.
 * Phrase steps only: a table can't move a start point once the hit is playing.
 */

export type PlyMode = 'fwd' | 'rev' | 'fwd-loop' | 'rev-loop';
export const PLY_MODES: readonly PlyMode[] = ['fwd', 'rev', 'fwd-loop', 'rev-loop'];

export interface SamplerCommands {
  sli?: number;
  sta?: number;
  len?: number;
  lop?: number;
  ply?: PlyMode;
}

const clampInt = (value: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(value)));

/**
 * The sampler commands among (code, value) pairs, in lane order (FX1, FX2, FX3).
 * M8 order (S2, owner decision 2026-12-09): the first lane holding a code wins; later copies are ignored.
 */
export function samplerCommands(cells: readonly (readonly [unknown, unknown])[]): SamplerCommands {
  const commands: SamplerCommands = {};
  const seen = new Set<string>();
  for (const [code, raw] of cells) {
    if (typeof code !== 'string' || seen.has(code)) continue;
    seen.add(code);
    const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
    if (code === 'SLI') commands.sli = clampInt(value ?? 1, 1, 128);
    else if (code === 'STA') commands.sta = clampInt(value ?? 0, 0, 255);
    else if (code === 'LEN') commands.len = clampInt(value ?? 255, 1, 255);
    else if (code === 'LOP') commands.lop = clampInt(value ?? 0, 0, 255);
    else if (code === 'PLY') commands.ply = PLY_MODES[clampInt(value ?? 0, 0, 3)];
  }
  return commands;
}

/**
 * The hit's frames after STA / LEN / LOP. `loopStart` is only set when LOP is used.
 * Always at least one frame long.
 */
export function applySampleCommands(
  start: number,
  end: number,
  commands: SamplerCommands,
): { start: number; end: number; loopStart?: number } {
  const span = Math.max(1, end - start);
  const from = commands.sta === undefined ? start : Math.min(end - 1, start + Math.floor((commands.sta / 256) * span));
  const rest = Math.max(1, end - from);
  const to = commands.len === undefined ? end : Math.max(from + 1, from + Math.ceil((commands.len / 255) * rest));
  const played = Math.max(1, to - from);
  return {
    start: from,
    end: Math.min(end, to),
    ...(commands.lop === undefined ? {} : { loopStart: Math.min(to - 1, from + Math.floor((commands.lop / 256) * played)) }),
  };
}
