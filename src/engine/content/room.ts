// Makes room: works out how far everything has to go down when a paragraph gets longer.
// Places are as seen on the screen: x to the right, y down, in points.
import type { Box } from '../core/matrix.ts';

/** Something that stands on the page, in one piece. */
export interface Slab {
  box: Box;
  /** Words; a thin line across; the lower edge of a box around the paragraph; anything else. */
  kind: 'text' | 'line' | 'edge' | 'solid';
  /** Height and number of its lines of text. */
  line: number;
  lines: number;
  /** For lower edges: how much room there is above the words in that box. */
  pad?: number;
}

/** The paragraph that gets longer. */
export interface Growing {
  /** Where it stood, as wide as it is now. */
  box: Box;
  /** How much further down it reaches now. */
  by: number;
  line: number;
  lines: number;
}

/** An upright line, or the side of a box: what stands left and right of it in a table row has nothing to do with each other. */
export interface Bar { x: number; y0: number; y1: number }

interface Part extends Slab { i: number }
const OPEN = -1;

const top = (l: readonly Part[]): number => { let v = Infinity; for (const p of l) v = Math.min(v, p.box[1]); return v; };
const bottom = (l: readonly Part[]): number => { let v = -Infinity; for (const p of l) v = Math.max(v, p.box[3]); return v; };
const thin = (p: Slab): boolean => p.kind === 'line' || p.kind === 'edge';
const holds = (l: readonly Part[]): boolean => l.some((p) => p.i === OPEN);
/** Stand above or below each other. */
const stacked = (a: Slab, b: Slab, slack = 1.5): boolean => a.box[0] < b.box[2] - slack && b.box[0] < a.box[2] - slack;

/** How far each slab goes down, and how much room was missing. `limit` says how far down the page something may stand. */
export function makeRoom(slabs: readonly Slab[], bars: readonly Bar[], open: Growing, limit: (b: Box) => number): { far: number[]; short: number } {
  const out = new Array<number>(slabs.length).fill(0), unit = Math.max(4, open.line);
  if (open.by <= 0.01) return { far: out, short: 0 };
  const me: Part = { box: open.box, kind: 'text', line: open.line, lines: open.lines, i: OPEN };
  const groups = together(slabs, open), parts: Part[] = groups.map((g, i) => {
    const first = slabs[g[0]];
    if (g.length === 1) return { ...first, i };
    let box = first.box;
    for (const k of g) { const b = slabs[k].box; box = [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])]; }
    const words = g.every((k) => slabs[k].kind === 'text');
    return { box, kind: words ? 'text' : 'solid', line: first.line, lines: words ? Math.max(...g.map((k) => slabs[k].lines)) : 0, i };
  });
  const end = (p: Part): number => limit(p.box) + (thin(p) ? 8 : 0), work: Work = { far: new Array<number>(parts.length).fill(0), unit, bars, end, depth: 0, short: 0, picked: false }, { far } = work, all = [me, ...parts];
  grow(all, open.by, reach(all, work), work, true);
  if (work.short <= 0.01) apart(parts, me, open.by, far, unit);
  for (const p of parts) { const most = Math.max(0, end(p) - p.box[3]); if (far[p.i] > most) { work.short = Math.max(work.short, far[p.i] - most); far[p.i] = most; } }
  groups.forEach((g, i) => { for (const k of g) out[k] = far[i]; });
  return { far: out, short: work.short };
}

/** Things that lie on top of each other move as one: a box with its words, a drawing with its labels. */
function together(slabs: readonly Slab[], open: Growing): number[][] {
  const n = slabs.length, up = Int32Array.from({ length: n }, (_, i) => i);
  const root = (i: number): number => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
  // What starts higher than the paragraph ends does not move, so it holds nothing back that stands lower.
  const order = slabs.map((_, i) => i).filter((i) => !thin(slabs[i]) && slabs[i].box[1] >= open.box[3] - 0.5 * open.line).sort((a, b) => slabs[a].box[1] - slabs[b].box[1]);
  for (let x = 0; x < order.length; x++) {
    const a = slabs[order[x]];
    for (let y = x + 1; y < order.length; y++) {
      const b = slabs[order[y]];
      if (b.box[1] >= a.box[3]) break;
      const high = Math.min(a.box[3], b.box[3]) - b.box[1], wide = Math.min(a.box[2], b.box[2]) - Math.max(a.box[0], b.box[0]);
      if (wide > 1 && high > Math.min(3, 0.3 * Math.min(a.box[3] - a.box[1], b.box[3] - b.box[1]))) { const p = root(order[x]), q = root(order[y]); if (p !== q) up[Math.max(p, q)] = Math.min(p, q); }
    }
  }
  const sets = new Map<number, number[]>();
  for (let i = 0; i < n; i++) { const r = root(i), l = sets.get(r); if (l) l.push(i); else sets.set(r, [i]); }
  return [...sets.values()];
}
/** The paragraph lies in or on it. */
export const covers = (b: Box, o: Box): boolean => b[0] <= (o[0] + o[2]) / 2 && b[2] >= (o[0] + o[2]) / 2 && b[1] <= o[1] + 2 && b[3] >= o[3] - 2;

interface Work { far: number[]; /** Height of a line of the paragraph. */ unit: number; bars: readonly Bar[]; end: (p: Part) => number; depth: number; short: number; /** Some columns in between are left out just now. */ picked: boolean }
/** How far the lowest of these things may go down when nothing else stands below them. */
const reach = (l: readonly Part[], w: Work): number => { const low = bottom(l); let v = Infinity; for (const p of l) if (p.box[3] + 1 >= low) v = Math.min(v, w.end(p)); return Math.max(0, v - low); };

/** Moves what stands below the paragraph in this part of the page, whose lower end may go down by `most`. Returns how much lower it ends now. */
function grow(parts: Part[], by: number, most: number, w: Work, last: boolean): number {
  if (parts.length < 2 || by <= 0 || w.depth > 40) { w.short = Math.max(w.short, by - most); return Math.max(0, by); }
  const rows = cutRows(parts, w.unit), at = rows.findIndex(holds);
  // A column can go down further than the others when the page number is not in its way.
  const next = (p: Part[], d: number, m: number, end: boolean): number => { w.depth++; const r = grow(p, d, end && p.length < parts.length ? Math.max(m, reach(p, w)) : m, w, end); w.depth--; return r; };
  if (rows.length > 1) {
    const c = cell(rows, at, w.bars, !w.picked) ?? column(rows, at, w.unit), block = c ? rows.slice(c.from, c.to + 1).flat() : rows[at], mine = c ? block.filter(c.mine) : block, low = bottom(block), after = rows.slice((c ? c.to : at) + 1);
    const room = rooms(low, after, most, w.unit), spare = low - bottom(mine);
    return follow(Math.max(0, next(mine, by, room[0] + spare, last && !after.length) - spare), low, after, room, w);
  }
  const cols = cutCols(parts, 0.8), open = parts.find((p) => p.i === OPEN)!;
  // A picture the words lie on counts for nothing until they reach its lower end.
  const mine = cols.length > 1 ? mates(cols, w.unit) : parts.filter((p) => p === open || !covers(p.box, open.box)), spare = bottom(parts) - bottom(mine);
  if (mine.length < parts.length) {
    const was = w.picked;
    w.picked ||= cols.length > 1 && cutCols(mine, 0.8).length > 1;
    const d = Math.max(0, next(mine, by, most + spare, last) - spare);
    w.picked = was;
    return d;
  }
  return tangle(parts, by, most, w);
}

/** How far the end of a block and each row after it can go down when the last one can go down by `most`. Wide gaps may get smaller. */
function rooms(low: number, rows: readonly Part[][], most: number, unit: number): number[] {
  const out = [most], lows = [low];
  for (const r of rows) lows.push(Math.max(lows[lows.length - 1], bottom(r)));
  for (let k = rows.length - 1; k >= 0; k--) out.unshift(out[0] + Math.max(0, top(rows[k]) - lows[k] - (rows[k].some(thin) ? 2.2 : 1.3) * unit));
  return out;
}

/** Moves whole rows. Only a lot of empty room right below the paragraph, or at the bottom of a box around it, is used up first. */
function follow(by: number, low: number, rows: readonly Part[][], room: readonly number[], w: Work): number {
  let d = 0;
  rows.forEach((r, n) => {
    const gap = top(r) - low, edge = r.find((p) => p.kind === 'edge');
    if (edge) by -= Math.max(0, gap - Math.min(gap, Math.max(2, edge.pad ?? w.unit)));
    else if (!n) by -= Math.max(0, gap - Math.min(gap, 2.2 * w.unit));
    d = Math.max(0, Math.min(by, room[n + 1]));
    for (const p of r) if (p.i !== OPEN) w.far[p.i] += d;
    low = Math.max(low, bottom(r));
  });
  return rows.length ? d : by;
}

/** Things that cannot be told apart by straight cuts: only what stands below something that moves is moved. */
function tangle(parts: Part[], by: number, most: number, w: Work): number {
  const old = bottom(parts), list = [...parts].sort((a, b) => a.box[1] - b.box[1]), open = parts.find((p) => p.i === OPEN)!, moved: Part[] = [open];
  w.short = Math.max(w.short, open.box[3] + by - old - most);
  for (const b of list) {
    if (b.i === OPEN || b.box[1] < open.box[3] - 0.5 * w.unit) continue;
    let d = 0;
    for (const a of moved) {
      if (!stacked(a, b) || b.box[1] < a.box[3] - 0.5 * w.unit) continue;
      const gap = b.box[1] - a.box[3];
      d = Math.max(d, a.i === OPEN ? by - Math.max(0, gap - 2.2 * w.unit) : w.far[a.i]);
    }
    const can = Math.max(0, old + most - b.box[3]);
    if (d > can) { w.short = Math.max(w.short, d - can); d = can; }
    if (d > 0) { w.far[b.i] += d; moved.push(b); }
  }
  let low = open.box[3] + by;
  for (const p of parts) if (p.i !== OPEN) low = Math.max(low, p.box[3] + w.far[p.i]);
  return Math.max(0, low - old);
}

/** The last word: nothing may end up on top of something it stood below. */
function apart(parts: Part[], open: Part, by: number, far: number[], unit: number): void {
  const list = parts.filter((p) => p.box[3] > open.box[1]).sort((a, b) => a.box[1] - b.box[1]);
  const need = (a: Part, b: Part, low: number): void => {
    if (!stacked(a, b) || b.box[1] < a.box[3] - 0.25 * unit) return;
    const gap = Math.max(0, b.box[1] - a.box[3]), least = low + Math.min(gap, thin(a) || thin(b) ? 1.5 : 0.25 * unit) - b.box[1];
    if (least > far[b.i]) far[b.i] = least;
  };
  list.forEach((b, k) => {
    need(open, b, open.box[3] + by);
    for (let j = 0; j < k; j++) if (far[list[j].i] > 0) need(list[j], b, list[j].box[3] + far[list[j].i]);
  });
}

/** Rows of things, from top to bottom: between two of them a straight line fits across. */
export function cutRows<T extends Slab>(parts: readonly T[], unit: number): T[][] {
  const list = [...parts].sort((a, b) => a.box[1] - b.box[1] || a.box[3] - b.box[3]), out: T[][] = [];
  let low = -Infinity;
  for (const p of list) {
    // A line drawn close under words touches the tails of their letters.
    if (p.box[1] >= low - (thin(p) ? 0.3 : 0.1) * unit) out.push([p]); else out[out.length - 1].push(p);
    low = Math.max(low, p.box[3]);
  }
  return out;
}
/** Columns, from left to right. */
function cutCols(parts: readonly Part[], least: number): Part[][] {
  const list = [...parts].sort((a, b) => a.box[0] - b.box[0]), out: Part[][] = [];
  let right = -Infinity;
  for (const p of list) {
    if (p.box[0] >= right + least) out.push([p]); else out[out.length - 1].push(p);
    right = Math.max(right, p.box[2]);
  }
  return out;
}

/** The column with the paragraph, and those whose rows go together with it. Something tall between them can hide that there are rows. */
function mates(cols: Part[][], unit: number): Part[] {
  const own = cols.find(holds)!, x0 = Math.min(...own.map((p) => p.box[0])), x1 = Math.max(...own.map((p) => p.box[2]));
  const also = cols.filter((c) => {
    if (c === own) return false;
    const c0 = Math.min(...c.map((p) => p.box[0])), c1 = Math.max(...c.map((p) => p.box[2])), rows = cutRows([...own, ...c], unit);
    return rows.length > 1 && running(rows, c0 >= x1 ? (x1 + c0) / 2 : (c1 + x0) / 2) < 0;
  });
  const all = [own, ...also].flat();
  return also.length && also.length < cols.length - 1 && cutRows(all, unit).length > 1 ? all : own;
}

/** The cell of a table with upright lines: the rows between the lines above and below it, and what stands in it. */
function cell(rows: Part[][], at: number, bars: readonly Bar[], all: boolean): { from: number; to: number; mine: (p: Part) => boolean } | null {
  const open = rows[at].find((p) => p.i === OPEN)!.box, y = (open[1] + open[3]) / 2;
  let left = -Infinity, right = Infinity, from = 0, to = rows.length - 1;
  for (const b of bars) if (b.y0 < y && b.y1 > y) { if (b.x <= open[0] + 1) left = Math.max(left, b.x); else if (b.x >= open[2] - 1) right = Math.min(right, b.x); }
  if (left === -Infinity && right === Infinity) return null;
  const border = (r: Part[]): boolean => r.some((p) => thin(p) && p.box[0] < open[2] && p.box[2] > open[0]), whole = (r: Part[]): boolean => r.every((p) => (p.box[0] >= left - 1.5 && p.box[2] <= right + 1.5) || p.box[2] <= left + 1.5 || p.box[0] >= right - 1.5);
  if (!whole(rows[at])) return null;
  for (let k = at - 1; k >= 0; k--) if (border(rows[k]) || !whole(rows[k])) { from = k + 1; break; }
  for (let k = at + 1; k < rows.length; k++) if (border(rows[k]) || !whole(rows[k])) { to = k - 1; break; }
  // The line under the row may be drawn piece by piece, and not quite level.
  while (to > at && to < rows.length - 1 && rows[to].every(thin) && top(rows[to + 1]) - top(rows[to]) < 2.5) to--;
  // A long table with upright lines only: its rows stay together.
  if (all) for (const x of [left, right]) {
    const both = rows.slice(from, to + 1).filter((r) => r.some((p) => p.lines && p.box[2] <= x) && r.some((p) => p.lines && p.box[0] >= x));
    if (both.length > 3 && running(both, x) < 0) return null;
  }
  const mine = (p: Part): boolean => p.box[0] >= left - 1.5 && p.box[2] <= right + 1.5;
  return to > from && rows.slice(from, to + 1).some((r) => r.some((p) => !mine(p))) ? { from, to, mine } : null;
}

/** The column of running text around the paragraph, when the page has several: which rows it takes up, and what is in it. */
function column(rows: Part[][], at: number, unit: number): { from: number; to: number; mine: (p: Part) => boolean } | null {
  const open = rows[at].find((p) => p.i === OPEN)!, half = Math.max(2.5, 0.25 * unit), tried = new Set<number>();
  let best: { from: number; to: number; mine: (p: Part) => boolean } | null = null, most = 0;
  for (const r of rows) {
    const cols = cutCols(r, 2 * half);
    for (let k = 1; k < cols.length; k++) {
      const a = Math.max(...cols[k - 1].map((p) => p.box[2])), x = (a + Math.min(...cols[k].map((p) => p.box[0]))) / 2, key = Math.round(x / 4);
      if (tried.has(key) || (x > open.box[0] && x < open.box[2])) continue;
      tried.add(key);
      const free = (l: Part[]): boolean => l.every((p) => p.box[2] <= x - half || p.box[0] >= x + half);
      if (!free(rows[at])) continue;
      let from = at, to = at;
      while (from > 0 && free(rows[from - 1])) from--;
      while (to < rows.length - 1 && free(rows[to + 1])) to++;
      if (from === to) continue;
      const left = open.box[2] <= x, score = running(rows.slice(from, to + 1), x);
      if (score > most) { most = score; best = { from, to, mine: (p) => (p.box[2] <= x) === left }; }
    }
  }
  if (!best) return null;
  // Both sides must have something in them, or nothing is gained.
  const all = rows.slice(best.from, best.to + 1).flat(), { mine } = best;
  return all.some((p) => !mine(p)) ? best : null;
}

/** Above 0 when both sides of a cut run on by themselves, like the columns of a newspaper. Below 0 when their rows belong together, like in a table. */
function running(rows: Part[][], x: number): number {
  let score = 0, seen = 0;
  const sides = [{ lines: 0, blocks: 0 }, { lines: 0, blocks: 0 }];
  for (const r of rows) {
    const words = r.filter((p) => !thin(p)), a = words.filter((p) => p.box[2] <= x), b = words.filter((p) => p.box[0] >= x);
    [a, b].forEach((l, k) => { for (const p of l) if (p.lines) { sides[k].lines += p.lines; sides[k].blocks++; } });
    if (!a.length || !b.length) continue;
    const la = cutRows(a, a[0].line || 10), lb = cutRows(b, b[0].line || 10), level = beside(la, lb), first = !seen++;
    let s: number;
    if (la.length > 1 && lb.length > 1) s = level > 0.9 ? 1 : 2; // several things on both sides, and no straight line fits between them
    else if (la.length > 1 || lb.length > 1) s = level > 0.9 ? -0.5 : 0.5;
    else s = level > 0.9 ? -1 : level ? -0.5 : 1;
    // Columns start at the same height too.
    score += first && s < 0 ? 0.25 * s : s;
  }
  // Long paragraphs on both sides.
  if (seen && sides.every((k) => k.lines >= 10 && k.lines >= 3 * k.blocks)) score += 1.5;
  return score;
}
/** How well the things on both sides line up: 1 when they start at the same height, less when only their middles or their ends do, 0 when nothing does. */
function beside(a: readonly Part[][], b: readonly Part[][]): number {
  let best = 0;
  for (const p of a[0]) for (const q of b[0]) {
    const h = Math.min(p.line || p.box[3] - p.box[1], p.box[3] - p.box[1]), k = Math.min(q.line || q.box[3] - q.box[1], q.box[3] - q.box[1]), near = 0.15 * Math.min(h, k) + 0.4;
    // Letters of different sizes stand on the same line, pictures and boxes start at the same height.
    if (Math.abs(p.box[1] + h - q.box[1] - k) <= near || (!(p.lines && q.lines) && Math.abs(p.box[1] - q.box[1]) <= near)) return 1;
    if (Math.abs(p.box[1] + p.box[3] - q.box[1] - q.box[3]) / 2 <= near || Math.abs(p.box[3] - q.box[3]) <= near) best = 0.5;
  }
  return best;
}
