/**
 * Keeps a phrase row clear of the SOUND and pads popups (step 4j, owner 2026-12-25): the grid scrolls only
 * when the row would sit under them, and only as far as it takes.
 */
export function clearRowScroll({ rowTop, rowHeight, scrollTop, header, free }: {
  /** The row's place in the grid, its height, and the grid's scroll now. */
  rowTop: number;
  rowHeight: number;
  scrollTop: number;
  /** The grid's own header, always on top. */
  header: number;
  /** Room between the header and the popups. */
  free: number;
}): number {
  const highest = rowTop - header;
  if (highest < scrollTop) return Math.max(0, highest);
  const lowest = rowTop + rowHeight - header - Math.max(rowHeight, free);
  return lowest > scrollTop ? Math.max(0, lowest) : scrollTop;
}
