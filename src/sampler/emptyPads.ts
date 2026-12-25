/** "B2 EMPTY": pads a phrase uses that hold no sample. The rest of the phrase still plays (owner 2026-12-25). */
export function emptyPadsMessage(padIds: readonly string[]): string {
  if (padIds.length === 0) return '';
  const shown = padIds.slice(0, 3).join(', ');
  return `${shown}${padIds.length > 3 ? ` +${padIds.length - 3}` : ''} EMPTY`;
}
