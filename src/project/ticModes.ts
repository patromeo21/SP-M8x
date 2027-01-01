/**
 * The M8's TIC modes (owner 2026-12-31), once per project ('m8-v7'): TIC FC, FD and FE now pick a row by octave,
 * velocity and note. A saved one meant that many ticks a row, so it becomes FB, the slowest speed left.
 */
import type { ProjectState, TableStep } from './projectController';

const SLOWEST = 0xfb;
const isSlow = (value: unknown): value is number => typeof value === 'number' && value > SLOWEST && value < 0xff;
const FLOWS = ['flow', 'fx1Flow', 'fx2Flow', 'fx3Flow'] as const;
const LANES = [['fx', 'fxValue'], ['fx2', 'fx2Value'], ['fx3', 'fx3Value']] as const;

function keepRows(steps: readonly TableStep[]): void {
  for (const step of steps) for (const key of FLOWS) {
    const flow = step[key];
    if (flow?.code === 'TIC' && isSlow(flow.value)) flow.value = SLOWEST;
  }
}

export function keepSlowTics(state: Pick<ProjectState, 'tracker'> & { sampler: Pick<ProjectState['sampler'], 'instruments'> }): void {
  for (const table of state.tracker.tables ?? []) keepRows(table.steps);
  for (const instrument of state.sampler.instruments) {
    if (isSlow(instrument.tableTic)) instrument.tableTic = SLOWEST;
    if (instrument.table) keepRows(instrument.table.steps);
  }
  for (const { tracks } of state.tracker.patterns) for (const { steps } of tracks) for (const step of steps) {
    for (const row of [step, ...(step.events ?? [])]) for (const [code, value] of LANES) {
      if (row[code] === 'TIC' && isSlow(row[value])) Object.assign(row, { [value]: SLOWEST });
    }
  }
}
