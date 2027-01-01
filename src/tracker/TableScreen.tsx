/**
 * TABLE (owner 2026-12-31, from the mock-up he approved): the M8's table view, rows down and N, V, FX1-FX3 across,
 * a playhead for each column, in the phrase screen's LCD look. The cells' gestures are the phrase cells'. A slide down
 * the row numbers picks a range, and FILL writes every value between its first and last row.
 */
import { useEffect, useReducer, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { DragPick } from '../components/DragPick';
import { toHex, toSignedHex } from '../components/hex';
import type { PickGroup } from '../components/LcdPicker';
import { NudgeValue } from '../components/NudgeValue';
import { DEFAULT_TABLE_LENGTH, DEFAULT_TABLE_TIC, instrumentTableLength, MAX_FREE_TABLES, MAX_TABLE_ROWS, TABLE_TIC_RANGE } from '../project/instruments';
import { freeTableLabel, MAX_HOP_COUNT, projectController, type TableColumnFlow, type TableStep } from '../project/projectController';
import { padIdToInstrumentId } from '../sampler/padIds';
import { CommandHelpLine, CommandOptions, CommandValue, commandHelpHandlers, commandInfo, commandsFor, showCommandHelp } from './commands';
import { shownCellCode } from './commandRegistry';
import { LightSelect } from './LightSelect';
import { fillBetween } from './tableFill';
import { TBX_TIC, ticMode } from './tableModulation';
import { freeTableKey, soundTableKey, tableRowsAt } from './tablePlayhead';
import { freeTableUsers, soundTableUsers } from './tableUsage';
import { heardTime } from './timingGrid';
import { usePhraseCursor } from './usePhraseCursor';

const PAGE = 16;
const LANES = [
  { code: 'fx', value: 'fxValue', flow: 'fx1Flow', slot: 1 },
  { code: 'fx2', value: 'fx2Value', flow: 'fx2Flow', slot: 2 },
  { code: 'fx3', value: 'fx3Value', flow: 'fx3Flow', slot: 3 },
] as const;
type Lane = (typeof LANES)[number];
const FLOW_CODES: ReadonlySet<string> = new Set(['TIC', 'HOP', 'THO']);
const EMPTY: TableStep = { pitch: null, volume: null };
/** The grid's columns: row number, N, V, FX1-FX3. */
const ROW_COLUMN = 0, FX1_COLUMN = 3;
const FX_TOP = [{ value: 'OFF', code: '---', name: 'Empty' }];
const lcdCode = (code: string) => (code === 'OFF' ? '---' : commandInfo(code)?.label ?? code);
const codeGroups = (slot: 1 | 2 | 3): PickGroup[] => commandsFor('table', slot).map(({ group, commands }) => ({
  label: group.toUpperCase(), items: commands.map((command) => ({ value: command.code, code: command.label ?? command.code, name: command.name })),
}));
const GROUPS = { 1: codeGroups(1), 2: codeGroups(2), 3: codeGroups(3) };
const CHOICES = { 1: codeChoices(1), 2: codeChoices(2), 3: codeChoices(3) };
function codeChoices(slot: 1 | 2 | 3): string[] {
  return ['OFF', ...commandsFor('table', slot).flatMap(({ commands }) => commands.map((command) => command.code))];
}
const rowName = (index: number) => (index < PAGE ? index.toString(16).toUpperCase() : toHex(index));
const laneCode = (step: TableStep, lane: Lane): string => step[lane.flow]?.code ?? shownCellCode(lane.slot === 1 && step.reset ? 'OFF' : step[lane.code]);

/** The table shown: the pad in use's own, or a free one. It comes back when the screen opens again. */
type Shown = 'sound' | number;
let lastShown: Shown = 'sound';
/** SOUND's TABLE key asks for the pad's own table. */
export const showSoundTable = (): void => { lastShown = 'sound'; };

export function TableScreen({ pad, onAudition }: { pad: { id: string; name: string }; onAudition: (padId: string) => void }) {
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  useEffect(() => projectController.subscribe(refresh), []);
  const [picked, setPicked] = useState<Shown>(lastShown);
  const show = (next: Shown) => { lastShown = next; setPicked(next); setRange(null); setPage(0); };
  const [page, setPage] = useState(0);
  const [follow, setFollow] = useState(true);
  const [range, setRange] = useState<[number, number] | null>(null);
  const [clipboard, setClipboard] = useState<TableStep | null>(null);
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState<string | null>(null);

  const state = projectController.getState();
  const frees = projectController.getTables();
  const free = typeof picked === 'number' ? frees.find((table) => table.id === picked) : undefined;
  const instrument = projectController.getPadInstrument(pad.id);
  const table = free ?? instrument.table;
  const steps: readonly TableStep[] = table?.steps ?? [];
  const length = table ? instrumentTableLength(table) : DEFAULT_TABLE_LENGTH;
  const rowAt = (index: number): TableStep => steps[index] ?? EMPTY;
  const edit = (index: number, changes: Partial<TableStep>) => (free ? projectController.updateTableStep(free.id, index, changes) : projectController.updatePadTableStep(pad.id, index, changes));
  const setRow = (index: number, step: TableStep) => (free ? projectController.setTableRow(free.id, index, step) : projectController.setPadTableRow(pad.id, index, step));

  // Where each column is, at the time being heard. A linked pad plays its owner's table.
  const runKey = free ? freeTableKey(free.id) : soundTableKey(pad.id, projectController.getPadLinkOwner(pad.id));
  const [heads, setHeads] = useState<readonly (number | null)[]>([null, null, null, null]);
  useEffect(() => {
    let frame = 0;
    let last = '';
    const tick = () => {
      const context = audioEngine.getContext();
      const now = context ? tableRowsAt(runKey, heardTime(context)) : null;
      const rows = now?.playing ? now.rows : [null, null, null, null];
      const signature = rows.join();
      if (signature !== last) {
        last = signature;
        setHeads(rows);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [runKey]);

  const pages = Math.max(1, Math.ceil(length / PAGE));
  const shownPage = Math.min(page, Math.floor(MAX_TABLE_ROWS / PAGE) - 1);
  const firstRow = shownPage * PAGE;
  // A table longer than the screen turns its page with N and V's playhead.
  const lead = heads[0] ?? heads.find((row) => row !== null) ?? null;
  useEffect(() => { if (follow && pages > 1 && lead !== null) setPage(Math.floor(lead / PAGE)); }, [follow, pages, lead]);

  const cursor = usePhraseCursor(true, firstRow, `${runKey} ${shownPage}`, FX1_COLUMN);
  const at = cursor.row !== null && cursor.row >= firstRow && cursor.row < firstRow + PAGE ? cursor.row : firstRow;
  /** 0 = N, 1 = V, 2-4 = FX1-FX3. */
  const lastColumn = useRef(FX1_COLUMN);
  if (cursor.column) lastColumn.current = cursor.column;
  const column = lastColumn.current - 1;

  // A slide down the row numbers.
  const slide = useRef<{ id: number; from: number } | null>(null);
  const rowUnder = (event: ReactPointerEvent): number | null => {
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest('.table-lcd-row');
    return row instanceof HTMLElement ? Number(row.dataset.row) : null;
  };
  const rangeKeys = {
    onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => {
      const from = rowUnder(event);
      if (from === null || !event.isPrimary) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      slide.current = { id: event.pointerId, from };
      setNote('');
    },
    onPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => {
      const from = slide.current?.id === event.pointerId ? slide.current.from : null;
      const to = from === null ? null : rowUnder(event);
      if (from !== null && to !== null && (to !== from || range)) setRange([Math.min(from, to), Math.max(from, to)]);
    },
    onPointerUp: () => { slide.current = null; },
    onPointerCancel: () => { slide.current = null; },
  };
  const tapRow = (index: number) => {
    if (range && range[0] !== range[1]) return;
    setRange(null);
    cursor.goTo(index, ROW_COLUMN);
  };

  const emptyCell = (at: number): Partial<TableStep> => {
    if (at === 0) return { pitch: null };
    if (at === 1) return { volume: null };
    const lane = LANES[at - 2];
    return { [lane.code]: 'OFF', [lane.value]: undefined, [lane.flow]: undefined, ...(lane.slot === 1 ? { reset: false } : {}) };
  };
  const target = free ? { tableId: free.id } : { padId: pad.id };
  const filled = range && fillBetween(steps, range[0], range[1], column);
  const fill = () => {
    if (!range || !filled) return;
    projectController.editTableRows(target, filled);
    setNote(`ROWS ${rowName(range[0])}-${rowName(range[1])} FILLED`);
    setRange(null);
  };
  const clearRange = () => {
    if (!range) return;
    const rows = Array.from({ length: range[1] - range[0] + 1 }, (_, k) => range[0] + k).filter((index) => steps[index]);
    projectController.editTableRows(target, rows.map((index) => [index, emptyCell(column)] as const));
    setRange(null);
  };
  const clearCell = () => {
    if (!steps[at]) return;
    if (cursor.column === ROW_COLUMN) setRow(at, EMPTY);
    else edit(at, emptyCell(column));
  };

  const list: Shown[] = ['sound', ...frees.map((item) => item.id)];
  const place = Math.max(0, list.indexOf(free ? free.id : 'sound'));
  const nameOf = (value: string) => (value === 'sound' ? toHex(padIdToInstrumentId(projectController.getPadLinkOwner(pad.id) ?? pad.id) ?? 0) : freeTableLabel(Number(value)));
  const addTable = () => {
    if (frees.length >= MAX_FREE_TABLES) { setNote('ALL 128 FREE TABLES ARE IN USE'); return; }
    const id = projectController.createTable();
    show(id);
    setNote(`TABLE ${freeTableLabel(id)}: PUT IT IN A PHRASE'S TBX COLUMN`);
  };
  const users = free ? freeTableUsers(state, free.id) : soundTableUsers(state, pad.id);
  const usedBy = [...users.pads, ...users.steps];
  const track = projectController.getSelectedTrackIndex();
  const openTrack = (next: number) => {
    if (projectController.getViewedPhrase(next)) projectController.setSelectedTrackIndex(next);
    else setNote(`T${next + 1} HAS NOTHING TO PLAY ON THIS SONG ROW`);
  };
  const pageCount = Math.min(MAX_TABLE_ROWS / PAGE, pages + 1);
  const pageName = (value: string) => `${toHex(Number(value) * PAGE)}-${toHex(Number(value) * PAGE + PAGE - 1)}`;
  const hint = range ? (filled ? 'FILL WRITES EVERY VALUE BETWEEN THE FIRST AND LAST ROW' : `PUT ONE COMMAND IN THE FIRST AND LAST ROW OF ${['N', 'V', 'FX1', 'FX2', 'FX3'][column]}, THEN FILL`) : '';

  /** The bottom line says what a TIC without a speed does. */
  const sayTic = (tic: number) => setNote(ticMode(tic) ? `TIC ${toHex(tic)}: ${ticMode(tic)}` : '');
  const flowValue = (index: number, lane: Lane, flow: TableColumnFlow) => {
    const label = `Table FX${lane.slot} row ${index + 1}`;
    const set = (next: TableColumnFlow) => edit(index, { [lane.flow]: next });
    // Rows count from 0, as on the M8; the saved row counts from 1.
    if (flow.code !== 'HOP') return <NudgeValue label={`${label} ${flow.code}`} value={flow.value} min={flow.code === 'TIC' ? TABLE_TIC_RANGE.min : 1} max={flow.code === 'TIC' ? TABLE_TIC_RANGE.max : MAX_TABLE_ROWS} defaultValue={1} digits={2} displayOffset={flow.code === 'THO' ? -1 : 0}
      onChange={() => undefined} onEditEnd={(value) => { set({ ...flow, value }); if (flow.code === 'TIC') sayTic(value); }} />;
    // HOP XY: X times (0 = always) to row Y. A row past F needs two digits.
    return (
      <span className="flex">
        <NudgeValue label={`${label} HOP times`} value={flow.count ?? 0} min={0} max={MAX_HOP_COUNT} digits={1} defaultValue={0} onChange={() => undefined} onEditEnd={(count) => set({ ...flow, count })} />
        <NudgeValue label={`${label} HOP row`} value={flow.value} min={1} max={Math.max(length, flow.value)} digits={length > PAGE || flow.value > PAGE ? 2 : 1} defaultValue={1} displayOffset={-1} onChange={() => undefined} onEditEnd={(value) => set({ ...flow, value })} />
      </span>
    );
  };
  const pickCode = (index: number, lane: Lane, code: string) => {
    if (FLOW_CODES.has(code)) {
      const flow = code === 'TIC' ? { code, value: TBX_TIC } : code === 'HOP' ? { code, value: 1, count: 0 } : { code, value: 1 };
      edit(index, { ...emptyCell(lane.slot + 1), [lane.flow]: flow });
    } else if (code === 'OFF') edit(index, emptyCell(lane.slot + 1));
    else edit(index, { ...emptyCell(lane.slot + 1), [lane.code]: code, [lane.value]: commandInfo(code)?.defaultValue ?? 0 });
  };

  const lit = (index: number, head: number, filledCell: boolean) => `${filledCell ? 'has-value' : ''} ${heads[head] === index ? 'is-on' : ''}`;
  const inRange = (index: number, at: number) => (range && at === column && index >= range[0] && index <= range[1] ? 'is-picked' : '');

  return (
    <section className="table-lcd phr-lcd phr-full relative flex-1 min-h-0 flex flex-col" aria-label="Table" {...commandHelpHandlers}
      onPointerDownCapture={(event) => { if (note && event.target instanceof Element && event.target.closest('.table-lcd-row')) setNote(''); }}>
      <div className="phr-head">
        <div className="phr-title">
          <span className="phr-field">TABLE
            <DragPick format={nameOf} value={String(list[place])} filled choices={list.map(String)} marked={false} onTouch={() => undefined} onPick={(value) => show(value === 'sound' ? 'sound' : Number(value))}
              menu={() => ({ title: 'TABLE', tone: 'var(--ph-text)', top: [{ value: 'sound', code: nameOf('sound'), name: `${pad.id} own table` }], groups: frees.length ? [{ label: 'FREE TABLES', items: frees.map(({ id }) => ({ value: String(id), code: freeTableLabel(id) })) }] : [] })}>
              <select aria-label="Table" value={String(list[place])} onChange={(event) => show(event.target.value === 'sound' ? 'sound' : Number(event.target.value))}>
                <option value="sound">{pad.id} own table</option>
                {frees.map(({ id }) => <option key={id} value={id}>{freeTableLabel(id)}</option>)}
              </select>
            </DragPick>
          </span>
          <span className="phr-field">TIC {free ? <b title="Under a TBX a row lasts a step; a TIC beside the TBX changes it.">{toHex(TBX_TIC)}</b>
            : <NudgeValue label="Table TIC" value={instrument.tableTic} min={TABLE_TIC_RANGE.min} max={TABLE_TIC_RANGE.max} digits={2} defaultValue={DEFAULT_TABLE_TIC} onChange={() => undefined} onEditEnd={(value) => { projectController.setPadTableTic(pad.id, value); sayTic(value); }} />}</span>
          <span className="phr-field">ROWS
            <DragPick format={pageName} value={String(shownPage)} filled choices={Array.from({ length: pageCount }, (_, k) => String(k))} marked={false} onTouch={() => undefined} onPick={(value) => { setFollow(false); setRange(null); setPage(Number(value)); }}
              menu={() => ({ title: 'ROWS', tone: 'var(--ph-text)', top: [], groups: [{ label: '', items: Array.from({ length: pageCount }, (_, k) => ({ value: String(k), code: pageName(String(k)), name: k < pages ? '' : 'Longer' })) }] })}>
              <select aria-label="Table rows shown" value={shownPage} onChange={(event) => { setFollow(false); setPage(Number(event.target.value)); }}>
                {Array.from({ length: pageCount }, (_, k) => <option key={k} value={k}>{pageName(String(k))}</option>)}
              </select>
            </DragPick>
          </span>
          <span className="phr-field table-used">USED BY <b>{usedBy.length === 0 ? '--' : usedBy[0]}</b>{usedBy.length > 1 && <em>+{usedBy.length - 1}</em>}</span>
          <span className="phr-field phr-sound"><b>{pad.id}</b> <em>{pad.name.toUpperCase().slice(0, 10)}</em></span>
          <span className="phr-field phr-tracks">
            {Array.from({ length: 8 }, (_, index) => (
              <button key={index} type="button" aria-pressed={index === track} aria-label={`Track ${index + 1}`} className={index === track ? 'on' : ''} onClick={() => openTrack(index)}>T{index + 1}</button>
            ))}
          </span>
        </div>
      </div>
      <div ref={cursor.grid} className="table-lcd-grid" aria-label="Table rows"
        onPointerDownCapture={(event) => { if (!(event.target instanceof Element && event.target.closest('.table-lcd-number'))) { cursor.onPointerDownCapture(event); setRange(null); } }}>
        {cursor.box && !range && (
          <span className="phrase-cursor" aria-hidden="true" style={{ top: cursor.box.top, height: cursor.box.height, left: cursor.box.left, width: cursor.box.right - cursor.box.left }}>
            <b>{'\uE001'}</b><b>{'\uE002'}</b>
          </span>
        )}
        <div className="table-lcd-header"><span>ROW</span><span>N</span><span>V</span><span>FX1</span><span>FX2</span><span>FX3</span></div>
        {Array.from({ length: PAGE }, (_, offset) => {
          const index = firstRow + offset;
          const step = rowAt(index);
          return (
            <div key={index} data-row={index} data-silent={index >= length ? 'true' : undefined} className="table-lcd-row">
              <button type="button" aria-label={`Table row ${index + 1}`} aria-pressed={at === index}
                className={`table-lcd-number ${index % 4 === 0 ? 'is-beat' : ''} ${range && index >= range[0] && index <= range[1] ? 'is-picked' : ''}`}
                {...rangeKeys} onClick={() => tapRow(index)}>{rowName(index)}{step.flow && <small>{step.flow.code} {toHex(step.flow.code === 'THO' ? step.flow.value - 1 : step.flow.value)}</small>}</button>
              <div className={`is-n ${lit(index, 0, step.pitch !== null)} ${inRange(index, 0)}`}>
                <NudgeValue label={`Table N row ${index + 1}`} value={step.pitch ?? 0} min={-24} max={24} defaultValue={0} digits={2} format={(value) => (step.pitch === null && value === 0 ? '---' : toSignedHex(value))}
                  onChange={() => undefined} onEditEnd={(pitch) => edit(index, { pitch })} onReset={() => edit(index, { pitch: null })} />
              </div>
              <div className={`is-v ${lit(index, 0, step.volume !== null)} ${inRange(index, 1)}`}>
                <NudgeValue label={`Table V row ${index + 1}`} value={step.volume ?? 127} min={0} max={127} defaultValue={127} digits={2} format={(value) => (step.volume === null && value === 127 ? '--' : toHex(value))}
                  onChange={() => undefined} onEditEnd={(volume) => edit(index, { volume })} onReset={() => edit(index, { volume: null })} />
              </div>
              {LANES.map((lane) => {
                const code = laneCode(step, lane);
                const flow = step[lane.flow];
                const id = `${index}.${lane.slot}`;
                return (
                  <div key={lane.slot} className={`is-fx${lane.slot} ${lit(index, lane.slot, code !== 'OFF')} ${inRange(index, lane.slot + 1)}`}>
                    <DragPick format={lcdCode} value={code} filled={code !== 'OFF'} choices={CHOICES[lane.slot]} onPick={(next) => pickCode(index, lane, next)} onPreview={showCommandHelp} marked={touched === id} onTouch={() => setTouched(id)}
                      menu={() => ({ title: `FX${lane.slot} · ROW ${rowName(index)}`, tone: `var(--ph-fx${lane.slot})`, top: FX_TOP, groups: GROUPS[lane.slot] })}>
                      <LightSelect value={code}>
                        <select aria-label={`Table FX${lane.slot} row ${index + 1}`} value={code} onChange={(event) => pickCode(index, lane, event.target.value)}><CommandOptions place="table" column={lane.slot} /></select>
                      </LightSelect>
                    </DragPick>
                    {flow ? flowValue(index, lane, flow) : code !== 'OFF' && (
                      <CommandValue code={code} value={step[lane.value]} label={`Table FX${lane.slot} row ${index + 1}`} onChange={(value) => edit(index, { [lane.value]: value })} />
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      <div className="phr-foot" aria-label="Table tools">
        <span className="phr-tools">
          {range ? (
            <>
              <button type="button" className={filled ? 'is-go' : ''} disabled={!filled} onClick={fill}>FILL</button>
              <button type="button" onClick={clearRange}>CLEAR</button>
              <button type="button" onClick={() => setRange(null)}>DONE</button>
            </>
          ) : (
            <>
              <button type="button" aria-label="Previous table" disabled={place === 0} onClick={() => show(list[place - 1])}><i>◂</i>TBL</button>
              <button type="button" aria-label="Next table" disabled={place >= list.length - 1} onClick={() => show(list[place + 1])}>TBL<i>▸</i></button>
              <button type="button" aria-label="New free table" onClick={addTable}>+TBL</button>
              <button type="button" onClick={() => { setClipboard({ ...rowAt(at) }); setNote(`ROW ${rowName(at)} COPIED`); }}>COPY</button>
              <button type="button" disabled={!clipboard} onClick={() => { if (clipboard) setRow(at, { ...clipboard }); }}>PASTE</button>
              <button type="button" onClick={clearCell}>CLEAR</button>
              <button type="button" disabled={!steps[at]} onClick={() => (free ? projectController.insertTableRow(free.id, at) : projectController.insertPadTableRow(pad.id, at))}>INSERT</button>
              <button type="button" disabled={!steps[at]} onClick={() => (free ? projectController.deleteTableRow(free.id, at) : projectController.deletePadTableRow(pad.id, at))}>DELETE</button>
              <button type="button" aria-label={`Hear ${pad.id} with its own table`} onClick={() => onAudition(pad.id)}>AUDITION</button>
              {pages > 1 && <button type="button" className={follow ? 'on' : ''} aria-pressed={follow} onClick={() => setFollow(!follow)}>FOLLOW</button>}
            </>
          )}
        </span>
        <span className="phr-foot-msg">{note ? <span role="status">{note}</span> : hint || <CommandHelpLine />}</span>
      </div>
    </section>
  );
}
