// Tiles laid out by group: in group order, a group starting a new row only where it does not fit in what is left of the current one,
// each group under its name with a rule over its tiles.
import { esc } from './figure.js';
import { RULE } from './style.js';

/** Slots for items in group order: { item, col, row, first } where first marks a group's first tile. */
export function packByGroup(items, cols, groupOf) {
  const slots = [];
  let i = 0, prev;
  items.forEach((item, k) => {
    const g = groupOf(item);
    if (k && g !== prev) {
      // A group that does not fit on this row starts the next; a row holds whole groups where it can.
      const size = items.filter(x => groupOf(x) === g).length, used = i % cols;
      if (used && used + Math.min(size, cols) > cols) i += cols - used;
    }
    slots.push({ item, col: i % cols, row: Math.floor(i / cols), first: k === 0 || g !== prev, group: g });
    prev = g; i++;
  });
  return slots;
}

/** Rows' tops when a row that starts a group takes `head` more: [top of row 0, top of row 1, …, total]; rowHeight is a number or a function of the row. */
export function rowTops(slots, rowHeight, head) {
  const rows = slots.length ? Math.max(...slots.map(s => s.row)) + 1 : 0, tops = [0];
  const h = typeof rowHeight === 'function' ? rowHeight : () => rowHeight;
  for (let r = 0; r < rows; r++) tops.push(tops[r] + (slots.some(s => s.row === r && s.first) ? head : 0) + h(r));
  return tops;
}

/** The heading of a group over its tiles on one row: its name, and a rule to the end of its last tile there. */
export function groupHeading(slots, slot, x, y, tw, gap, extra = '') {
  const inRow = slots.filter(s => s.row === slot.row && s.group === slot.group).length;
  const end = x + inRow * (tw + gap) - gap, name = String(slot.group ?? '');
  return `<text class="lab" x="${x}" y="${y}">${esc(name)}</text>`
    + `<line x1="${x + name.length * 6 + 6}" x2="${end - (extra ? extra.length * 4.6 + 8 : 0)}" y1="${y - 3}" y2="${y - 3}" stroke="${RULE}" stroke-width=".8"/>`
    + (extra ? `<text class="sub" x="${end}" y="${y}" text-anchor="end">${esc(extra)}</text>` : '');
}

/** Of the column counts given, the one that lays the items out by group in the fewest rows; on a tie, the fewer columns. */
export function bestCols(items, choices, groupOf) {
  let best;
  for (const cols of choices) {
    const rows = Math.max(...packByGroup(items, cols, groupOf).map(s => s.row)) + 1;
    if (!best || rows < best.rows) best = { cols, rows };
  }
  return best.cols;
}
