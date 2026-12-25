// How many items of a wrapping row fit, so that "+N more" counts what is really
// hidden at the current width.

export interface FitOptions {
  /** Rows shown before the rest is hidden. */
  rows: number;
  gap: number;
  /** Room kept for the "+N more" button when something is hidden. */
  more: number;
  /** Width of what always follows the items (the add button), or 0. */
  end: number;
}

function rowsNeeded(widths: number[], room: number, gap: number): number {
  let rows = 1;
  let x = 0;
  for (const w of widths) {
    const width = Math.min(w, room);
    if (x > 0 && x + gap + width > room + 0.5) {
      rows += 1;
      x = width;
    } else x += (x > 0 ? gap : 0) + width;
  }
  return rows;
}

/** The number of items to show (always at least one when there are any). */
export function fitCount(widths: number[], room: number, { rows, gap, more, end }: FitOptions): number {
  const tail = end > 0 ? [end] : [];
  if (room <= 0 || rowsNeeded([...widths, ...tail], room, gap) <= rows) return widths.length;
  for (let n = widths.length - 1; n > 1; n--) {
    if (rowsNeeded([...widths.slice(0, n), more, ...tail], room, gap) <= rows) return n;
  }
  return Math.min(1, widths.length);
}
