/**
 * InstrumentTableEditor (Stage 4.4c-2): the table window for the selected pad's own table.
 *
 * Rows start at row 0 on every note and advance every TIC ticks (see Instrument settings in the
 * MOD drawer). LEN rows play before the wrap; rows past LEN stay dimmed and silent but keep
 * their data. Only the visible page of 16 rows is drawn.
 */

import React, { useEffect, useState } from 'react';
import {
  freeTableLabel,
  freeTableNumber,
  projectController,
  type PunchInSlotFxCode,
  type TableStep,
  type VoiceSlotFxCode,
} from '../project/projectController';
import { DEFAULT_TABLE_LENGTH, MAX_TABLE_ROWS, instrumentTableLength } from '../project/instruments';

const fieldClass = 'phrase-cell-control bg-zinc-950 border border-zinc-700 text-zinc-100 min-w-0';
const buttonClass = 'border border-zinc-700 px-2 py-1 text-zinc-300 shrink-0';
const ROWS_PER_PAGE = 16;
const VOICE_FX_OPTIONS: readonly VoiceSlotFxCode[] = ['OFF', 'FL', 'DL', 'PS'];
const PUNCH_FX3_OPTIONS: readonly PunchInSlotFxCode[] = ['OFF', 'PM', 'LF', 'BC'];

const GRID: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '56px minmax(72px, 0.9fr) minmax(96px, 1.1fr) minmax(120px, 1.4fr) minmax(120px, 1.4fr) minmax(120px, 1.4fr) minmax(96px, 1fr)',
  columnGap: '6px',
  alignItems: 'center',
};

function voiceFx(raw: unknown): VoiceSlotFxCode {
  return raw === 'FL' || raw === 'DL' || raw === 'PS' ? raw : 'OFF';
}

function punchFx(raw: unknown): PunchInSlotFxCode {
  return raw === 'PM' || raw === 'LF' || raw === 'BC' ? raw : 'OFF';
}

function fxRange(code: VoiceSlotFxCode | PunchInSlotFxCode): { min: number; max: number; fallback: number } {
  return code === 'PS' ? { min: -24, max: 24, fallback: 0 } : { min: 0, max: 127, fallback: 64 };
}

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

export function InstrumentTableEditor({ target, auditionPadId, onAudition }: InstrumentTableEditorProps) {
  const [, setRevision] = useState(0);
  const [page, setPage] = useState(0);
  const [selectedRow, setSelectedRow] = useState<number | null>(null);
  const [clipboard, setClipboard] = useState<TableStep | null>(null);
  useEffect(() => projectController.subscribe(() => setRevision((value) => value + 1)), []);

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

  const setFxValue = (index: number, key: 'fxValue' | 'fx2Value' | 'fx3Value', code: VoiceSlotFxCode | PunchInSlotFxCode, raw: number) => {
    const { min, max, fallback } = fxRange(code);
    edit(index, { [key]: Number.isFinite(raw) ? Math.max(min, Math.min(max, Math.round(raw))) : fallback } as Partial<TableStep>);
  };

  const lengthOptions: number[] = [];
  for (let rows = ROWS_PER_PAGE; rows <= MAX_TABLE_ROWS; rows += ROWS_PER_PAGE) lengthOptions.push(rows);
  if (!lengthOptions.includes(length)) lengthOptions.push(length);
  lengthOptions.sort((a, b) => a - b);

  return (
    <div className="instrument-table-editor flex-1 min-h-0 flex flex-col gap-2" aria-label={`Table for ${padName}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span role="status" className="text-cyan-300">
          {access.title} · {access.start.toUpperCase()} · TIC {access.tic}
          {target.kind === 'free' ? ` · TABLE ${freeTableNumber(target.tableId)}` : ''}
        </span>
        {access.lengthEditable && (
          <label className="control-block">LEN <select aria-label="Instrument table length" className={fieldClass} value={length}
            onChange={(event) => access.setLength(Number(event.target.value))}>
            {lengthOptions.map((rows) => <option key={rows} value={rows}>{rows}</option>)}
          </select></label>
        )}
        <label className="control-block">PAGE <select aria-label="Instrument table page" className={fieldClass} value={currentPage}
          onChange={(event) => { setPage(Number(event.target.value)); setSelectedRow(null); }}>
          {Array.from({ length: pageCount }, (_, index) => (
            <option key={index} value={index}>{index + 1} · {index * ROWS_PER_PAGE + 1}-{Math.min((index + 1) * ROWS_PER_PAGE, length)}</option>
          ))}
        </select></label>
        {onAudition && auditionPadId && (
          <button type="button" className={`${buttonClass} border-emerald-500/70 text-emerald-300`}
            aria-label={`Audition ${padName} with its table`} onClick={() => onAudition(auditionPadId)}>
            AUDITION
          </button>
        )}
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
          const fx1 = voiceFx(step.reset ? 'OFF' : step.fx);
          const fx2 = voiceFx(step.fx2);
          const fx3 = punchFx(step.fx3);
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
              <select aria-label={`Instrument table pitch row ${index + 1}`} className={fieldClass} value={step.pitch ?? ''}
                onChange={(event) => edit(index, { pitch: event.target.value === '' ? null : Number(event.target.value) })}>
                <option value="">HOLD</option>
                {Array.from({ length: 49 }, (_, i) => i - 24).map((value) => <option key={value} value={value}>{value > 0 ? `+${value}` : value}</option>)}
              </select>
              <label className="flex items-center gap-1 min-w-0">
                <input aria-label={`Instrument table volume row ${index + 1}`} type="range" min="0" max="127" step="1" className="w-full min-w-0"
                  value={step.volume ?? 127} onChange={(event) => edit(index, { volume: Number(event.target.value) })} />
                <button type="button" className="tabular-nums shrink-0" aria-label={`Set instrument table volume row ${index + 1} to hold`}
                  onClick={() => edit(index, { volume: null })}>{step.volume ?? 'H'}</button>
              </label>
              <div className="flex items-center gap-1 min-w-0">
                <select aria-label={`Instrument table FX1 row ${index + 1}`} className={`${fieldClass} flex-1`} value={fx1}
                  onChange={(event) => {
                    const code = voiceFx(event.target.value);
                    edit(index, { reset: false, fx: code, fxValue: code === 'OFF' ? undefined : fxRange(code).fallback });
                  }}>
                  {VOICE_FX_OPTIONS.map((code) => <option key={code} value={code}>{code}</option>)}
                </select>
                {fx1 !== 'OFF' && (
                  <input type="number" aria-label={`Instrument table FX1 value row ${index + 1}`} className={`${fieldClass} w-14 tabular-nums`}
                    min={fxRange(fx1).min} max={fxRange(fx1).max} value={step.fxValue ?? fxRange(fx1).fallback}
                    onChange={(event) => setFxValue(index, 'fxValue', fx1, Number(event.target.value))} />
                )}
              </div>
              <div className="flex items-center gap-1 min-w-0">
                <select aria-label={`Instrument table FX2 row ${index + 1}`} className={`${fieldClass} flex-1`} value={fx2}
                  onChange={(event) => {
                    const code = voiceFx(event.target.value);
                    edit(index, { fx2: code, fx2Value: code === 'OFF' ? undefined : fxRange(code).fallback });
                  }}>
                  {VOICE_FX_OPTIONS.map((code) => <option key={code} value={code}>{code}</option>)}
                </select>
                {fx2 !== 'OFF' && (
                  <input type="number" aria-label={`Instrument table FX2 value row ${index + 1}`} className={`${fieldClass} w-14 tabular-nums`}
                    min={fxRange(fx2).min} max={fxRange(fx2).max} value={step.fx2Value ?? fxRange(fx2).fallback}
                    onChange={(event) => setFxValue(index, 'fx2Value', fx2, Number(event.target.value))} />
                )}
              </div>
              <div className="flex items-center gap-1 min-w-0">
                <select aria-label={`Instrument table FX3 row ${index + 1}`} className={`${fieldClass} flex-1`} value={fx3}
                  onChange={(event) => {
                    const code = punchFx(event.target.value);
                    edit(index, { fx3: code, fx3Value: code === 'OFF' ? undefined : fxRange(code).fallback });
                  }}>
                  {PUNCH_FX3_OPTIONS.map((code) => <option key={code} value={code}>{code}</option>)}
                </select>
                {fx3 !== 'OFF' && (
                  <input type="number" aria-label={`Instrument table FX3 value row ${index + 1}`} className={`${fieldClass} w-14 tabular-nums`}
                    min={0} max={127} value={step.fx3Value ?? 64}
                    onChange={(event) => setFxValue(index, 'fx3Value', fx3, Number(event.target.value))} />
                )}
              </div>
              <div className="flex items-center gap-1 min-w-0">
                <select aria-label={`Instrument table flow row ${index + 1}`} className={`${fieldClass} flex-1`} value={step.flow?.code ?? 'OFF'}
                  onChange={(event) => {
                    const code = event.target.value;
                    edit(index, { flow: code === 'TIC' ? { code: 'TIC', value: access.tic } : code === 'THO' ? { code: 'THO', value: 1 } : undefined });
                  }}>
                  <option value="OFF">OFF</option>
                  <option value="TIC">TIC</option>
                  <option value="THO">THO</option>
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
