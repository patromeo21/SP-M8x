import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

/**
 * The phrase cells' own drop-down (owner 2026-12-22), in the LCD look: every choice at once, its short
 * code beside its full name. Tap a choice, or put a finger down, slide (the choice under it lights up)
 * and let go to take it. Letting go off the list takes nothing; tapping outside or ✕ closes it.
 */
export interface PickItem { value: string; code: string; name?: string }
export interface PickGroup { label: string; items: readonly PickItem[] }
export interface PickMenu {
  /** What is being set, e.g. "FX1 · STEP 4". */
  title: string;
  /** Beside the title: empty, OFF. */
  top: readonly PickItem[];
  groups: readonly PickGroup[];
  /** 'notes': an octave a row, twelve notes across. */
  layout?: 'list' | 'notes';
  /** The cell's colour, e.g. "var(--ph-fx1)". */
  tone: string;
}

/** Lists fan out into columns, so every choice shows at once: about this many rows each, as many as the screen is wide. */
const COLUMN_ROWS = 13;
const COLUMN_PX = 200;
function columnsFor(groups: readonly PickGroup[]): number {
  const rows = groups.reduce((sum, group) => sum + group.items.length + 1, 0);
  return Math.max(1, Math.min(Math.ceil(rows / COLUMN_ROWS), Math.floor((window.innerWidth - 48) / COLUMN_PX)));
}

/** Sliding this near the list's top or bottom edge scrolls it, when it is longer than the screen. */
const EDGE_PX = 36;
const EDGE_STEP_PX = 9;

export function LcdPicker({ menu, value, onChoose, onClose }: {
  menu: PickMenu; value: string; onChoose: (value: string) => void; onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const finger = useRef<{ id: number; x: number; y: number; outside: boolean } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const columns = menu.layout === 'notes' ? 1 : columnsFor(menu.groups);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const itemAt = (x: number, y: number): string | null => {
    const item = document.elementFromPoint(x, y)?.closest('[data-pick]');
    return item && panel.current?.contains(item) ? item.getAttribute('data-pick') : null;
  };

  // A list longer than the screen (many loaded pads) follows the finger at its edges.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const f = finger.current, el = panel.current?.querySelector('.lcd-picker-body');
      if (!f || f.outside || !el || el.scrollHeight <= el.clientHeight) return;
      const box = el.getBoundingClientRect();
      const by = f.y < box.top + EDGE_PX ? -EDGE_STEP_PX : f.y > box.bottom - EDGE_PX ? EDGE_STEP_PX : 0;
      if (by === 0) return;
      el.scrollTop += by;
      setOver(itemAt(f.x, f.y));
    }, 30);
    return () => window.clearInterval(timer);
  }, []);

  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (!event.isPrimary) return;
    const outside = !(event.target instanceof Node && panel.current?.contains(event.target));
    finger.current = { id: event.pointerId, x: event.clientX, y: event.clientY, outside };
    if (!outside) setOver(itemAt(event.clientX, event.clientY));
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    const f = finger.current;
    if (!f || f.id !== event.pointerId || f.outside) return;
    f.x = event.clientX;
    f.y = event.clientY;
    setOver(itemAt(f.x, f.y));
  };
  const up = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    const f = finger.current;
    if (!f || f.id !== event.pointerId) return;
    finger.current = null;
    setOver(null);
    if (f.outside) { onClose(); return; }
    if (document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-pick-close]')) { onClose(); return; }
    const next = itemAt(event.clientX, event.clientY);
    if (next !== null) onChoose(next);
  };

  const item = (entry: PickItem) => (
    <div key={entry.value} role="option" aria-selected={entry.value === value} data-pick={entry.value}
      aria-label={entry.name ? `${entry.code} ${entry.name}` : entry.code}
      className={`lcd-pick ${entry.value === value ? 'is-now' : ''} ${over === entry.value ? 'is-over' : ''}`}>
      <b>{entry.code}</b>{entry.name && <span>{entry.name}</span>}
    </div>
  );

  // data-performance-touch: no click follows the touch, so a pick never also taps the key under the list.
  return (
    <div className="lcd-picker" data-performance-touch onPointerDown={down} onPointerMove={move} onPointerUp={up}
      onPointerCancel={(event) => { event.stopPropagation(); finger.current = null; setOver(null); }} onClick={(event) => event.stopPropagation()}>
      <div ref={panel} className="lcd-picker-panel" role="dialog" aria-label={menu.title} style={{ ['--tone' as string]: menu.tone }}>
        <div className="lcd-picker-head">
          <span className="lcd-picker-title">{menu.title}</span>
          <div className="lcd-picker-top" role="listbox" aria-label={`${menu.title}, clear`}>{menu.top.map(item)}</div>
          <button type="button" className="btn" data-pick-close aria-label="Close the list"
            onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') onClose(); }}>✕</button>
        </div>
        <div className={`lcd-picker-body ${menu.layout === 'notes' ? 'is-notes' : ''}`} role="listbox" aria-label={menu.title}
          style={menu.layout === 'notes' ? undefined : { columnCount: columns, width: columns > 1 ? columns * COLUMN_PX : undefined }}>
          {menu.groups.map((group) => (
            <div key={group.label} className="lcd-picker-group" role="group" aria-label={group.label}>
              <i>{group.label}</i>
              {group.items.map(item)}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
