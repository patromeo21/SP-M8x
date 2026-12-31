/**
 * The table's FLOW column left the screen on 2026-12-31 (owner; the M8 has none): THO and TIC live in the FX columns.
 * Saved FLOW cells move there where the table then plays exactly as before. One that cannot stays saved and keeps
 * playing, and the table screen shows it on its row.
 */
import type { ProjectState, TableStep } from './projectController';

const LANES = [['fx', 'fxValue', 'fx1Flow'], ['fx2', 'fx2Value', 'fx2Flow'], ['fx3', 'fx3Value', 'fx3Flow']] as const;
type Lane = (typeof LANES)[number];

const holds = (step: TableStep, [code, , flow]: Lane): boolean =>
  step[flow] !== undefined || Boolean(step[code] && step[code] !== 'OFF' && (step[code] as string) !== '00') || (code === 'fx' && Boolean(step.reset));

function put(step: TableStep, [code, value, flow]: Lane, cell: { code: 'TIC' | 'THO'; value: number }): void {
  delete step[code];
  delete step[value];
  step[flow] = { ...cell };
}

/** Moves the FLOW cells of one table; true when any moved. */
export function moveTableFlow(steps: TableStep[]): boolean {
  const flows = steps.filter((step) => step.flow !== undefined);
  if (flows.length === 0) return false;
  // The columns part ways at a TIC or HOP of their own and at a DEL; only while they go together is a move exact.
  const apart = steps.some((step) => LANES.some(([code, , flow]) => step[flow] !== undefined || step[code] === 'DEL'));
  if (apart) return false;
  const used = LANES.filter((lane) => steps.some((step) => holds(step, lane)));
  const notes = steps.some((step) => step.pitch !== null || step.volume !== null);
  // A TIC in an FX column leaves N and V at their speed, so it fits only without them; every column in use needs one.
  const tics = flows.filter((step) => step.flow?.code === 'TIC');
  if (tics.length > 0 && (notes || flows.length > tics.length || tics.some((step) => used.some((lane) => holds(step, lane))))) return false;
  if (flows.some((step) => step.flow?.code === 'THO' && LANES.every((lane) => holds(step, lane)))) return false;
  for (const step of flows) {
    const { flow } = step;
    if (!flow) continue;
    if (flow.code === 'TIC') used.forEach((lane) => put(step, lane, flow));
    else {
      const free = LANES.find((lane) => !holds(step, lane));
      if (free) put(step, free, flow);
    }
    delete step.flow;
  }
  return true;
}

/** Moves every table's FLOW cells in a loaded project; true when anything changed. */
export function moveProjectFlow(state: Pick<ProjectState, 'tracker'> & { sampler: Pick<ProjectState['sampler'], 'instruments'> }): boolean {
  let changed = false;
  for (const table of state.tracker.tables ?? []) if (moveTableFlow(table.steps)) changed = true;
  // A TIC on a sound table's first row is the table's own speed, unless a phrase swaps tables or sets speeds itself.
  const phrasesSteer = state.tracker.patterns.some(({ tracks }) => tracks.some(({ steps }) => steps.some((step) =>
    typeof step.tbl === 'number' || [step, ...(step.events ?? [])].some(({ fx, fx2, fx3 }) => fx === 'TIC' || fx2 === 'TIC' || fx3 === 'TIC'))));
  for (const instrument of state.sampler.instruments) {
    const steps = instrument.table?.steps;
    if (!steps) continue;
    if (moveTableFlow(steps)) changed = true;
    const [first] = steps;
    if (phrasesSteer || first?.flow?.code !== 'TIC' || steps.some((step, row) => row > 0 && step.flow) || steps.some((step) => LANES.some((lane) => step[lane[2]]?.code === 'TIC'))) continue;
    instrument.tableTic = first.flow.value;
    delete first.flow;
    changed = true;
  }
  return changed;
}
