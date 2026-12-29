// When a page is full: shares out what stands on it over this page and new ones. A paragraph may be cut between two lines.
import type { Box } from '../core/matrix.ts';
import { cutRows, type Slab } from './room.ts';

/** A line of text, a picture or a line of a table. Its box is where it would stand if the page had no end. */
export interface Unit extends Slab {
  /** Only what had to go down can go over. */
  moves: boolean;
  page: number;
}
/** What one page shows of the endless one: from here to there, and what is added to its heights. */
export interface Sheet { from: number; to: number; add: number; /** Cut along a line of a table, which is drawn on both pages. */ ruled: boolean }

const flat = (u: Slab): boolean => u.kind === 'line' || u.kind === 'edge';
const upper = (l: Iterable<Unit>): number => { let v = Infinity; for (const u of l) v = Math.min(v, u.box[1]); return v; };
const lower = (l: Iterable<Unit>): number => { let v = -Infinity; for (const u of l) v = Math.max(v, u.box[3]); return v; };

/** `floor` says how far down things may stand on the first page. On the new ones they start at `start` and end at `end`. */
export function shareOut(units: Unit[], floor: (b: Box) => number, start: number, end: number, tall: number): Sheet[] {
  const pages: Sheet[] = [{ from: -Infinity, to: Infinity, add: 0, ruled: false }];
  let list = units.filter((u) => u.moves);
  for (let n = 0; n < 500 && list.length; n++) {
    const { add } = pages[n], over = new Set<Unit>(), out = (u: Unit): boolean => u.box[3] > (n ? end - add : floor(u.box)) + (flat(u) ? 8 : 0) + 0.01;
    const cut = (l: Unit[]): void => {
      const rows = cutRows(l, 6), at = rows.findIndex((r) => r.some(out));
      if (at < 0) return;
      const row = rows[at], cols = lower(row) - upper(row) > tall ? columns(row) : [row];
      if (cols.length > 1) cols.forEach(cut);
      else if (rows.length > 1 || lower(row) - upper(row) <= tall) for (const u of row) over.add(u);
      else { const y = upper(row.filter(out)); for (const u of row) if (u.box[1] >= y - 1) over.add(u); }
      for (const r of rows.slice(at + 1)) for (const u of r) over.add(u);
      // A heading goes along with what follows it.
      const last = rows[at - 1], next = rows[at].find((u) => u.kind === 'text');
      if (at > 1 && next && last.every((u) => u.kind === 'text' && u.lines === 1 && u.line > 1.12 * next.line)) for (const u of last) over.add(u);
    };
    cut(list);
    // Something that fits on no page stays where it is, or this would never end.
    if (over.size === list.length && n) for (const u of cutRows(list, 6)[0]) over.delete(u);
    if (!over.size) break;
    const left = list.filter((u) => !over.has(u)), y = upper(over), rule = left.filter((u) => flat(u) && u.box[1] > y - 14 && u.box[1] >= lower(left) - 2.5);
    const from = rule.length ? upper(rule) : y;
    pages[n].to = rule.length ? lower(rule) : lower(left);
    pages.push({ from, to: Infinity, add: start - from, ruled: rule.length > 0 });
    for (const u of over) u.page = n + 1;
    list = [...over];
  }
  return pages;
}

function columns(l: readonly Unit[]): Unit[][] {
  const out: Unit[][] = [];
  let right = -Infinity;
  for (const u of [...l].sort((a, b) => a.box[0] - b.box[0])) {
    if (u.box[0] >= right + 0.8) out.push([u]); else out[out.length - 1].push(u);
    right = Math.max(right, u.box[2]);
  }
  return out;
}
