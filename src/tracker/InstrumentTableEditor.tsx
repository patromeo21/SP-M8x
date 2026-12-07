/**
 * InstrumentTableEditor (Stage 4.4c-2): the table window for the selected pad's own table.
 *
 * Rows start at row 0 on every note and advance every TIC ticks (see Instrument settings in the
 * MOD drawer). LEN rows play before the wrap; rows past LEN stay dimmed and silent but keep
 * their data. Only the visible page of 16 rows is drawn.
 */

import React, { useEffect, useState } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { freeTableKey, soundTableKey, tableRowsAt } from './tablePlayhead';
import { freeTableUsers, soundTableUsers } from './tableUsage';
import { CommandOptions, CommandValue, commandInfo } from './commands';
import { shownCellCode } from './commandRegistry';
import {
  MAX_HOP_COUNT,
  freeTableLabel,
  freeTableNumber,
  projectController,
  type TableStep,
} from '../project/projectController';
import { DEFAULT_TABLE_LENGTH, MAX_TABLE_ROWS, instrumentTableLength } from '../project/instruments';

const fieldClass = 'phrase-cell-control bg-zinc-950 border border-zinc-700 text-zinc-100 min-w-0';
// Coloured buttons use toolButton alone, so the grey default never fights their colour.
const toolButton = 'border px-2 py-1 shrink-0';
const buttonClass = `${toolButton} border-zinc-700 text-zinc-300`;
const ROWS_PER_PAGE = 16;

const GRID: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '56px minmax(72px, 0.9fr) minmax(96px, 1.1fr) minmax(120px, 1.4fr) minmax(120px, 1.4fr) minmax(120px, 1.4fr) minmax(96px, 1fr)',
  columnGap: '6px',
  alignItems: 'center',
};

/** Which table the window edits: the selected pad's own table, or a free table from the pool (Stage 4.4d-2). */
export type TableTarget = { kind: 'pad'; padId: string; padName: string } | { kind: 'free'; tableId: number };

interface InstrumentTableEditorProps {
  target: TableTarget;
  /** The pad AUDITION plays (a free table is heard through the selected pad). */
  auditionPadId?: string;
  onAudition?: (padId: string) => void;
}

interface TableAccess {
  title: string;
  start: 'trig' | 'grid';
  tic: number;
  steps: readonly TableStep[];
  length: number;
  lengthEditable: boolean;
  edit: (index: number, changes: Partial<TableStep>) => void;
  setRow: (index: number, step: TableStep) => void;
  insertRow: (index: number) => void;
  deleteRow: (index: number) => void;
  setLength: (rows: number) => void;
}

function tableAccess(target: TableTarget, auditionPadId: string | undefined): TableAccess | null {
  if (target.kind === 'pad') {
    const { padId } = target;
    const instrument = projectController.getPadInstrument(padId);
    const table = instrument.table;
    return {
      title: `${padId} · ${target.padName}`,
      start: table?.start ?? 'trig',
      tic: instrument.tableTic,
      steps: table?.steps ?? [],
      length: table ? instrumentTableLength(table) : DEFAULT_TABLE_LENGTH,
      lengthEditable: true,
      edit: (index, changes) => projectController.updatePadTableStep(padId, index, changes),
      setRow: (index, step) => projectController.setPadTableRow(padId, index, step),
      insertRow: (index) => projectController.insertPadTableRow(padId, index),
      deleteRow: (index) => projectController.deletePadTableRow(padId, index),
      setLength: (rows) => projectController.setPadTableLength(padId, rows),
    };
  }
  const table = projectController.getTables().find((item) => item.id === target.tableId);
  if (!table) return null;
  const start = table.start ?? 'grid';
  const tic = auditionPadId ? projectController.getPadInstrument(auditionPadId).tableTic : 1;
  return {
    title: `${freeTableLabel(table.id)} · FREE`,
    start,
    tic,
    steps: table.steps,
    length: start === 'trig' ? instrumentTableLength(table) : table.steps.length,
    lengthEditable: start === 'trig',
    edit: (index, changes) => projectController.updateTableStep(table.id, index, changes),
    setRow: (index, step) => projectController.setTableRow(table.id, index, step),
    insertRow: (index) => projectController.insertTableRow(table.id, index),
    deleteRow: (index) => projectController.deleteTableRow(table.id, index),
    setLength: (rows) => projectController.setTableLength(table.id, rows),
  };
}

type FxSlot = 1 | 2 | 3;
const FLOW_KEY = { 1: 'fx1Flow', 2: 'fx2Flow', 3: 'fx3Flow' } as const;
const CODE_KEY = { 1: 'fx', 2: 'fx2', 3: 'fx3' } as const;
const VALUE_KEY = { 1: 'fxValue', 2: 'fx2Value', 3: 'fx3Value' } as const;

/** One FX cell: a sound FX, or this column's own TIC or HOP (Stage 4.4d-3). */
const LIT = { 1: 'outline outline-2 outline-cyan-400 rounded', 2: 'outline outline-2 outline-fuchsia-400 rounded', 3: 'outline outline-2 outline-emerald-400 rounded' } as const;

function FxCell({ slot, index, step, edit, lit = false }: {
  slot: FxSlot;
  index: number;
  step: TableStep;
  edit: (index: number, changes: Partial<TableStep>) => void;
  /** This column's playhead is on this row. */
  lit?: boolean;
}) {
  const flow = step[FLOW_KEY[slot]];
  // Any built command shows in any cell (Stage 4.4e-6a reads the registry, so mod commands show too).
  const sound = shownCellCode(slot === 3 ? step.fx3 : slot === 1 ? (step.reset ? 'OFF' : step.fx) : step.fx2);
  const value = flow ? flow.code : sound;
  const label = `Instrument table FX${slot} row ${index + 1}`;
  const flowMax = flow?.code === 'TIC' ? 254 : MAX_TABLE_ROWS;
  return (
    <div className={`flex items-center gap-1 min-w-0 ${lit ? LIT[slot] : ''}`}>
      <select aria-label={label} className={`${fieldClass} flex-1`} value={value}
        onChange={(event) => {
          const code = event.target.value;
          if (code === 'TIC' || code === 'HOP') {
            edit(index, { [FLOW_KEY[slot]]: code === 'TIC' ? { code: 'TIC', value: 1 } : { code: 'HOP', value: 1, count: 0 } } as Partial<TableStep>);
            return;
          }
          const fallback = code === 'OFF' ? undefined : commandInfo(code)?.defaultValue ?? 64;
          edit(index, {
            [FLOW_KEY[slot]]: undefined,
            ...(slot === 1 ? { reset: false } : {}),
            [CODE_KEY[slot]]: code,
            [VALUE_KEY[slot]]: fallback,
          } as Partial<TableStep>);
        }}>
        <CommandOptions place="table" column={slot} />
      </select>
      {flow ? (
        <>
          <input type="number" aria-label={`${label} ${flow.code === 'TIC' ? 'ticks per row' : 'hop to row'}`}
            className={`${fieldClass} w-12 tabular-nums`} min={1} max={flowMax} value={flow.value}
            onChange={(event) => {
              const raw = Math.round(Number(event.target.value));
              edit(index, { [FLOW_KEY[slot]]: { ...flow, value: Number.isFinite(raw) ? Math.max(1, Math.min(flowMax, raw)) : 1 } } as Partial<TableStep>);
            }} />
          {flow.code === 'HOP' && (
            <input type="number" aria-label={`${label} hop count (0 = always)`} title="times per note, 0 = always"
              className={`${fieldClass} w-10 tabular-nums`} min={0} max={MAX_HOP_COUNT} value={flow.count ?? 0}
              onChange={(event) => {
                const raw = Math.round(Number(event.target.value));
                edit(index, { [FLOW_KEY[slot]]: { ...flow, count: Number.isFinite(raw) ? Math.max(0, Math.min(MAX_HOP_COUNT, raw)) : 0 } } as Partial<TableStep>);
              }} />
          )}
        </>
      ) : sound !== 'OFF' && (
        <CommandValue code={sound} value={step[VALUE_KEY[slot]]} label={`Instrument table FX${slot} row ${index + 1}`}
          onChange={(value) => edit(index, { [VALUE_KEY[slot]]: value } as Partial<TableStep>)} />
      )}
    </div>
  );
}

export function InstrumentTableEditor({ target, auditionPadId, onAudition }: InstrumentTableEditorProps) {
  const [, setRevision] = useState(0);
  const [page, setPage] = useState(0);
  const [selectedRow, setSelectedRow] = useState<number | null>(null);
  const [clipboard, setClipboard] = useState<TableStep | null>(null);
  useEffect(() => projectController.subscribe(() => setRevision((value) => value + 1)), []);

  // Playheads (Stage 4.4d-3b): which row each column is on, read against the audio clock.
  const [heads, setHeads] = useState<(number | null)[]>([null, null, null, null]);
  const [playing, setPlaying] = useState(false);
  const [via, setVia] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  // A linked pad plays its owner's table, so it shows the owner's playhead (Stage 4.6d).
  const runKey = target.kind === 'pad'
    ? soundTableKey(target.padId, projectController.getPadLinkOwner(target.padId))
    : freeTableKey(target.tableId);
  useEffect(() => {
    let frame = 0;
    let last = '';
    const tick = () => {
      const context = audioEngine.getContext();
      const now = context ? tableRowsAt(runKey, context.currentTime) : null;
      const rows = now?.rows ?? [null, null, null, null];
      const signature = `${rows.join(',')}|${now?.playing ? 1 : 0}|${now?.via ?? ''}`;
      if (signature !== last) {
        last = signature;
        setHeads(rows);
        setPlaying(Boolean(now?.playing));
        setVia(now?.via ?? null);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [runKey]);
  // The view follows the pitch/volume playhead page by page, while playing and after it stops.
  useEffect(() => {
    if (!follow) return;
    const row = heads[0] ?? heads.find((value) => value !== null) ?? null;
    if (row !== null) setPage(Math.floor(row / ROWS_PER_PAGE));
  }, [heads, follow]);

  const state = projectController.getState();
  const users = target.kind === 'pad' ? soundTableUsers(state, target.padId) : freeTableUsers(state, target.tableId);
  const access = tableAccess(target, auditionPadId);
  if (!access) return <p className="text-zinc-400">That table no longer exists.</p>;
  const { length } = access;
  const padName = target.kind === 'pad' ? target.padName : (target.kind === 'free' ? freeTableLabel(target.tableId) : '');
  const pageCount = Math.max(1, Math.ceil(length / ROWS_PER_PAGE));
  const currentPage = Math.min(page, pageCount - 1);
  const firstRow = currentPage * ROWS_PER_PAGE;
  const lastRow = Math.min(MAX_TABLE_ROWS, firstRow + ROWS_PER_PAGE);

  const edit = access.edit;
  const rowAt = (index: number): TableStep => access.steps[index] ?? { pitch: null, volume: null };
  const hasRows = access.steps.length > 0;


  return (
    <div className="instrument-table-editor flex-1 min-h-0 flex flex-col gap-2" aria-label={`Table for ${padName}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span role="status" className="text-cyan-300">
          {access.title} · {access.start.toUpperCase()} · TIC {access.tic}
          {target.kind === 'free' ? ` · TABLE ${freeTableNumber(target.tableId)}` : ''}
        </span>
        {access.lengthEditable && (
          <span className="text-zinc-400" aria-label="Table length">
            {length} ROWS · grows as you edit · shorten with HOP
          </span>
        )}
        <label className="control-block">PAGE <select aria-label="Instrument table page" className={fieldClass} value={currentPage}
          onChange={(event) => { setFollow(false); setPage(Number(event.target.value)); setSelectedRow(null); }}>
          {Array.from({ length: pageCount }, (_, index) => (
            <option key={index} value={index}>{index + 1} · {index * ROWS_PER_PAGE + 1}-{Math.min((index + 1) * ROWS_PER_PAGE, length)}</option>
          ))}
        </select></label>
        <button type="button" aria-pressed={follow} className={`${follow ? `${toolButton} border-amber-400/80 text-amber-300` : buttonClass}`}
          onClick={() => setFollow((value) => !value)}>FOLLOW</button>
        <span role="status" aria-label="Table playheads" className={`tabular-nums text-[11px] ${playing ? 'text-zinc-100' : 'text-zinc-500'}`}>
          {playing ? '▶' : '■'}{' '}
          <span className="text-amber-300">P {heads[0] === null ? '--' : heads[0] + 1}</span>{' · '}
          <span className="text-cyan-300">FX1 {heads[1] === null ? '--' : heads[1] + 1}</span>{' · '}
          <span className="text-fuchsia-300">FX2 {heads[2] === null ? '--' : heads[2] + 1}</span>{' · '}
          <span className="text-emerald-300">FX3 {heads[3] === null ? '--' : heads[3] + 1}</span>
        </span>
        {via && (
          <span role="status" aria-label="Playing via" className={`text-[10px] ${playing ? 'text-amber-200' : 'text-zinc-500'}`}>
            VIA {via}
          </span>
        )}
        {onAudition && auditionPadId && (
          <button type="button" className={`${toolButton} border-emerald-500/70 text-emerald-300`}
            aria-label={`Audition ${padName} with its table`} onClick={() => onAudition(auditionPadId)}>
            AUDITION
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1 text-[10px]" aria-label="Used by">
        <span className="text-zinc-400">USED BY:</span>
        {users.pads.length === 0 && users.steps.length === 0 && <span className="text-zinc-500">nothing yet</span>}
        {users.pads.map((id, index) => (
          <span key={id} className="px-1 border border-violet-600/60 text-violet-200">{index > 0 ? `⛓${id}` : id}</span>
        ))}
        {users.steps.slice(0, 6).map((ref) => <span key={ref} className="px-1 border border-zinc-700 text-zinc-300">{ref}</span>)}
        {users.steps.length > 6 && <span className="text-zinc-500">+{users.steps.length - 6} more</span>}
      </div>

      <div className="flex flex-wrap items-center gap-1 text-[10px]" aria-label="Table row tools">
        <span className="text-zinc-400 mr-1">{selectedRow === null ? 'TAP A ROW NUMBER FOR ROW TOOLS' : `ROW ${String(selectedRow + 1).padStart(3, '0')}`}</span>
        <button type="button" className={buttonClass} disabled={selectedRow === null}
          onClick={() => { if (selectedRow !== null) setClipboard({ ...rowAt(selectedRow) }); }}>COPY</button>
        <button type="button" className={buttonClass} disabled={selectedRow === null || clipboard === null}
          onClick={() => { if (selectedRow !== null && clipboard) access.setRow(selectedRow, { ...clipboard }); }}>PASTE</button>
        <button type="button" className={buttonClass} disabled={selectedRow === null || !hasRows}
          onClick={() => { if (selectedRow !== null) access.setRow(selectedRow, { pitch: null, volume: null }); }}>CLEAR</button>
        <button type="button" className={buttonClass} disabled={selectedRow === null || !hasRows}
          onClick={() => { if (selectedRow !== null) access.insertRow(selectedRow); }}>INSERT</button>
        <button type="button" className={buttonClass} disabled={selectedRow === null || !hasRows}
          onClick={() => { if (selectedRow !== null) access.deleteRow(selectedRow); }}>DELETE</button>
      </div>

      <div className="table-grid-scroll table-sequencer-list relative flex-1 min-h-0 overflow-y-auto" aria-label="Instrument table rows">
        <div className="table-grid-header table-sequencer-grid" style={GRID}>
          <span>ROW</span><span>PITCH</span><span>VOL</span><span>FX1</span><span>FX2</span><span>FX3</span><span>FLOW</span>
        </div>
        {Array.from({ length: lastRow - firstRow }, (_, offset) => {
          const index = firstRow + offset;
          const step = rowAt(index);
          const silent = index >= length;
          const selected = selectedRow === index;
          const label = String(index + 1).padStart(3, '0');
          return (
            <div key={index} data-row={index + 1} data-silent={silent ? 'true' : undefined}
              className={`table-row table-sequencer-grid ${silent ? 'opacity-40' : ''} ${index === length - 1 ? 'border-b-2 border-b-cyan-500/70' : ''} ${selected ? 'ring-1 ring-cyan-400/70 bg-cyan-950/20' : ''}`}
              style={GRID}>
              <button type="button" aria-pressed={selected} aria-label={`Select table row ${index + 1}`}
                onClick={() => setSelectedRow(selected ? null : index)}
                className={`tabular-nums px-1 py-1 border rounded ${selected ? 'border-cyan-300 text-cyan-200' : 'border-zinc-700 text-zinc-300'}`}>
                {label}
              </button>
              <select aria-label={`Instrument table pitch row ${index + 1}`} className={`${fieldClass} ${heads[0] === index ? 'outline outline-2 outline-amber-400' : ''}`} value={step.pitch ?? ''}
                onChange={(event) => edit(index, { pitch: event.target.value === '' ? null : Number(event.target.value) })}>
                <option value="">HOLD</option>
                {Array.from({ length: 49 }, (_, i) => i - 24).map((value) => <option key={value} value={value}>{value > 0 ? `+${value}` : value}</option>)}
              </select>
              <label className={`flex items-center gap-1 min-w-0 ${heads[0] === index ? 'outline outline-2 outline-amber-400 rounded' : ''}`}>
                <input aria-label={`Instrument table volume row ${index + 1}`} type="range" min="0" max="127" step="1" className="w-full min-w-0"
                  value={step.volume ?? 127} onChange={(event) => edit(index, { volume: Number(event.target.value) })} />
                <button type="button" className="tabular-nums shrink-0" aria-label={`Set instrument table volume row ${index + 1} to hold`}
                  onClick={() => edit(index, { volume: null })}>{step.volume ?? 'H'}</button>
              </label>
              <FxCell slot={1} index={index} step={step} edit={edit} lit={heads[1] === index} />
              <FxCell slot={2} index={index} step={step} edit={edit} lit={heads[2] === index} />
              <FxCell slot={3} index={index} step={step} edit={edit} lit={heads[3] === index} />
              <div className="flex items-center gap-1 min-w-0">
                <select aria-label={`Instrument table flow row ${index + 1}`} className={`${fieldClass} flex-1`} value={step.flow?.code ?? 'OFF'}
                  onChange={(event) => {
                    const code = event.target.value;
                    edit(index, { flow: code === 'TIC' ? { code: 'TIC', value: access.tic } : code === 'THO' ? { code: 'THO', value: 1 } : undefined });
                  }}>
                  <CommandOptions place="table" column="flow" />
                </select>
                {step.flow && (
                  <input type="number" aria-label={`Instrument table flow value row ${index + 1}`} className={`${fieldClass} w-14 tabular-nums`}
                    min={1} max={step.flow.code === 'TIC' ? 254 : MAX_TABLE_ROWS} value={step.flow.value}
                    onChange={(event) => {
                      const max = step.flow?.code === 'TIC' ? 254 : MAX_TABLE_ROWS;
                      const raw = Math.round(Number(event.target.value));
                      if (step.flow) edit(index, { flow: { code: step.flow.code, value: Number.isFinite(raw) ? Math.max(1, Math.min(max, raw)) : 1 } });
                    }} />
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
