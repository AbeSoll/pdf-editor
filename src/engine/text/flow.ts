// Puts the letters of a block into lines. Lines nobody touched keep their exact original place.
import type { Box } from '../core/matrix.ts';
import { isBlank, looks, toU, type Align, type Cell, type Frame, type ParaShape, type SourceLine, type TextBlock } from './model.ts';

/** A block of text as it is now, original or edited. */
export interface Flow {
  readonly cells: readonly Cell[];
  readonly lines: readonly SourceLine[];
  readonly align: Align;
  readonly left: number;
  readonly right: number | null;
  readonly axis: number;
  readonly para: ParaShape;
  readonly lead: number;
  /** Baseline of the first line. */
  readonly v: number;
  /** Letter height the line distance belongs to. */
  readonly base: number;
  /** True once width, alignment or line distance were changed: then no line stays where it was. */
  readonly free: boolean;
  /** How far lines may reach when no width was set, so that text does not run off the paper or out of its cell. Not used when it is narrower than so many letters. */
  readonly room?: readonly [number, number, number];
}

export interface LaidLine {
  /** Cells of the line; a '\n' at the end is not included. */
  from: number;
  to: number;
  /** Start of every cell, and where the caret stands after the last one. */
  u: number[];
  end: number;
  v: number;
  /** The line ended because it was full. */
  soft: boolean;
  /** Exactly as in the original. */
  kept: boolean;
}

export interface Layout { lines: LaidLine[]; u0: number; u1: number; top: number; bottom: number }

export function flowOf(b: TextBlock): Flow {
  const base = Math.max(1, ...b.cells.filter((c) => !isBlank(c) && c.t !== '\n').map((c) => looks(c.style)));
  return { cells: b.cells, lines: b.lines, align: b.align, left: b.left, right: b.right, axis: b.axis, para: b.para, lead: b.lead, v: b.lines[0]?.v ?? 0, base, free: false };
}

/** A hyphen at the very end stays, also when the rest of its word is somewhere else now. */
const whole = (l: Cell[]): Cell[] => (l.at(-1)?.split ? [...l.slice(0, -1), { ...l.at(-1)!, split: false }] : l);

/** Some lines of a block as a block of their own: from the first of them up to, but without, another one. */
export function linesOf(b: TextBlock, from: number, to: number): TextBlock {
  const lines = b.lines.slice(from, to), first = lines[0].from, last = lines[lines.length - 1].to, z = b.lines[b.lines.length - 1], broken = from > 0 && b.cells[first - 1]?.t !== '\n';
  let k = last;
  while (k < b.cells.length && b.cells[k].t !== '\n') k++;
  const para = b.cells[k]?.para ?? b.para;
  return {
    ...b, cells: whole(b.cells.slice(first, last)).map((c) => (c.line < 0 ? c : { ...c, line: c.line - from })), lines: lines.map((l) => ({ ...l, from: l.from - first, to: l.to - first })),
    para: broken && !b.cells.slice(first, last).some((c) => c.t === '\n') ? { ...para, first: para.left } : para,
    u0: Math.min(...lines.map((l) => l.u0)), u1: Math.max(...lines.map((l) => l.u1)), top: lines[0].v + b.top - b.lines[0].v, bottom: lines[lines.length - 1].v - (z.v - b.bottom),
  };
}

/** Some lines of an edited text, exactly as they stand. */
export function cutFlow(f: Flow, l: Layout, from: number, to: number): { flow: Flow; lay: Layout } {
  const lines = l.lines.slice(from, to), first = lines[0].from, last = lines[lines.length - 1].to, lead = f.cells[first - 1]?.t === '\n' || !first;
  let k = last;
  while (k < f.cells.length && f.cells[k].t !== '\n') k++;
  const para = f.cells[k]?.para ?? f.para, several = f.cells.slice(first, last).some((c) => c.t === '\n');
  return {
    flow: { ...f, cells: whole(f.cells.slice(first, last)), para: lead || several ? para : { ...para, first: para.left }, v: lines[0].v },
    lay: { ...l, lines: lines.map((x, i) => ({ ...x, from: x.from - first, to: x.to - first, soft: x.soft && i < lines.length - 1 })), top: from ? lines[0].v + l.top - l.lines[0].v : l.top, bottom: lines[lines.length - 1].v - (l.lines[l.lines.length - 1].v - l.bottom) },
  };
}
export const shiftLaid = (l: Layout, du: number, dv: number): Layout => ({ u0: l.u0 + du, u1: l.u1 + du, top: l.top + dv, bottom: l.bottom + dv, lines: l.lines.map((x) => ({ ...x, u: x.u.map((v) => v + du), end: x.end + du, v: x.v + dv })) });

/** What stands to the left and right of a text. */
export interface Walls { left: number; right: number; /** Both are lines of a table or a box. */ cell: boolean }

/** Sets how far lines may reach on this paper. Text that is already further out may stay there. */
export function onPaper(f: Flow, frame: Frame, page: Box, walls?: Walls): Flow {
  let lo = Infinity, hi = -Infinity;
  for (const x of [page[0], page[2]]) for (const y of [page[1], page[3]]) { const u = toU(frame, x, y); lo = Math.min(lo, u); hi = Math.max(hi, u); }
  const l = layOut({ ...f, room: undefined }), from = Number.isFinite(l.u0) ? l.u0 : f.left, to = Number.isFinite(l.u1) ? l.u1 : f.left;
  const margin = (d: number): number => Math.max(6, Math.min(36, d));
  lo += margin(hi - to); hi -= margin(from - lo);
  if (!walls) return { ...f, room: [Math.min(from, lo), Math.max(to, hi), 5] };
  const { left, right } = walls, next: Flow = { ...f, room: [Math.min(from, Math.max(lo, left)), Math.max(to, Math.min(hi, right)), left > lo || right < hi ? 2 : 5] };
  if (!walls.cell || f.lines.length !== 1 || f.align !== 'left' || f.right !== null || f.cells.some((c) => c.t === '\n')) return next;
  // One line in the middle or at the right side of its cell stays there.
  const a = from - left, b = right - to, align: Align = Math.abs(a - b) < 0.12 * f.base && a > 0.6 * f.base ? 'center' : b < 0.4 * f.base && a > 1.5 * f.base ? 'right' : 'left', axis = align === 'center' ? (from + to) / 2 : to;
  return align === 'left' ? next : { ...next, align, axis, lines: f.lines.map((l) => ({ ...l, base: axis })) };
}

const wideChar = (t: string): boolean => { const c = t.codePointAt(0) ?? 0; return (c >= 0x2e80 && c < 0xd7a4) || (c >= 0xf900 && c < 0xfb00) || (c >= 0xff00 && c < 0xffef) || c >= 0x20000; };
const NO_START = '\u3001\u3002\uff0c\uff0e\uff1a\uff1b\uff01\uff1f\u300d\u300f\uff09\u3011\u300b\u3009)]}!?,.:;%\u201d\u2019';

/** Distance from one cell to the next when nothing is stretched. */
function step(f: Flow, i: number, stretchable: boolean): number {
  const a = f.cells[i], b = f.cells[i + 1];
  if (a.split && b && b.t !== '\n') return 0;
  if (b && a.line >= 0 && a.line === b.line && b.index === a.index + 1 && !(stretchable && isBlank(a))) return a.step;
  return a.w;
}

export function layOut(f: Flow): Layout {
  const { cells } = f, lines: LaidLine[] = [], justify = f.align === 'justify', sideways = f.align === 'center' || f.align === 'right';
  const width = f.right === null ? Infinity : f.right - f.left;
  // Without a set width the paper is the limit, unless there is hardly any room left anyway.
  const paper = (start: number): number => {
    if (!f.room) return Infinity;
    const [lo, hi, least] = f.room, w = f.align === 'center' ? 2 * Math.min(f.axis - lo, hi - f.axis) : f.align === 'right' ? f.axis - lo : hi - start;
    return w > least * f.base ? w : Infinity;
  };

  /** The original line starting at cell i, if it can stay. Gives the cell after it. */
  const keep = (i: number, end: number): { line: SourceLine; to: number; next: number } | null => {
    const c = cells[i];
    if (f.free || !c || i >= end || c.line < 0 || c.index !== 0) return null;
    const line = f.lines[c.line], n = line.to - line.from;
    if (i + n > end) return null;
    for (let k = 1; k < n; k++) if (cells[i + k].line !== c.line || cells[i + k].index !== k) return null;
    let next = i + n;
    if (next === end) return { line, to: next, next };
    if (next < end && cells[next].line === c.line && cells[next].index === n && !cells[next].code) next++; // the blank between two lines
    if (next === end) return { line, to: next, next };
    // The line may stay as long as the word after it still does not fit on it.
    const crowded = (): boolean => {
      if (f.right === null) return false;
      let w = 0;
      for (let k = next; k < end && !isBlank(cells[k]); k++) w += step(f, k, justify);
      const room = sideways ? width - (line.u1 - line.u0) : f.right - line.u1;
      return blankWidth(i, next) + w > room + 0.05 * f.base;
    };
    const after = cells[next];
    if (after.line !== c.line + 1 || after.index !== 0) return (isBlank(cells[next - 1]) || cells[next - 1].split) && crowded() ? { line, to: next, next } : null;
    for (let k = next + 1; k < end && !isBlank(cells[k]) && cells[k - 1].line === after.line; k++) {
      if (cells[k].line === after.line ? cells[k].index !== k - next : f.lines[after.line].to - f.lines[after.line].from !== k - next) return crowded() ? { line, to: next, next } : null;
    }
    return { line, to: next, next };
  };
  const blankWidth = (from: number, to: number): number => { let w = 0; for (let k = to - 1; k >= from && isBlank(cells[k]); k--) w += cells[k].w; return w; };

  const place = (from: number, to: number, start: number, soft: boolean): void => {
    const u: number[] = [];
    let x = 0, blanks = 0, seen = 0, room = 0; // room = width without trailing blanks
    for (let i = from; i < to; i++) {
      u.push(x);
      x += i === to - 1 ? (cells[i].split && !soft ? 0 : cells[i].w) : step(f, i, justify);
      if (isBlank(cells[i])) blanks++; else { room = x - (i < to - 1 ? step(f, i, justify) - shown(i) : 0); seen = blanks; }
    }
    const limit = width - (start - f.left);
    if (justify && soft && seen > 0 && Number.isFinite(limit)) {
      const extra = (limit - room) / seen;
      if (extra < 3 * f.base) { let add = 0; for (let i = from, k = 0; i < to; i++) { u[i - from] += add; if (isBlank(cells[i]) && k++ < seen) add += extra; } x += add; }
    }
    const base = f.align === 'center' ? f.axis - room / 2 : f.align === 'right' ? f.axis - room : start;
    lines.push({ from, to, u: u.map((v) => v + base), end: x + base, v: 0, soft, kept: false });
  };
  const shown = (i: number): number => cells[i].w - cells[i].style.space;

  for (let p = 0; ;) {
    let q = p;
    while (q < cells.length && cells[q].t !== '\n') q++;
    const para = q < cells.length ? cells[q].para ?? f.para : f.para;
    let i = p, first = true;
    do {
      const start = sideways ? f.axis : f.left + (first ? para.first : para.left);
      const kept = keep(i, q);
      if (kept) {
        const dx = start - kept.line.base, u = kept.line.at.map((x) => x + dx), n = kept.line.to - kept.line.from;
        for (let k = i + n; k < kept.to; k++) u.push(kept.line.u1 + dx);
        const lastCell = cells[i + n - 1], end = u[n - 1] + (isBlank(lastCell) || kept.to === i + n ? lastCell.w : 0);
        lines.push({ from: i, to: kept.to, u, end: Math.max(end, kept.line.u1 + dx) + (kept.to > i + n ? cells[kept.to - 1].w : 0), v: 0, soft: kept.next < q, kept: true });
        i = kept.next; first = false;
        continue;
      }
      // Fill the line word by word.
      const limit = f.right === null ? paper(start) : sideways ? width : width - (start - f.left);
      // One ordinary word may stick out of a narrow block: that looks better than a broken word.
      const most = f.right === null || f.free ? limit : Math.max(limit, Math.min(paper(start), 12 * f.base));
      let x = 0, cut = -1, j = i, slack = 0;
      for (; j < q; j++) {
        const c = cells[j];
        if (isBlank(c)) { x += step(f, j, justify); if (justify) slack += 0.2 * c.w; cut = j + 1; continue; }
        const w = c.split && j < q - 1 ? c.w : shown(j);
        if (x + w > (cut > i ? limit + slack : most) + 0.02 * f.base && j > i) break;
        x += step(f, j, justify);
        const n = cells[j + 1];
        if (c.split || (/^[-\u2010\u2013\u2014]$/.test(c.t) && j > i && n && !isBlank(n) && !isBlank(cells[j - 1])) || (n && (wideChar(c.t) || wideChar(n.t)) && !NO_START.includes(n.t) && c.t !== '\uff08' && c.t !== '\u300c')) cut = j + 1;
      }
      if (j >= q) { place(i, q, start, false); i = q; }
      else { const end = cut > i ? cut : j; place(i, end, start, true); i = end; }
      first = false;
    } while (i < q);
    if (q >= cells.length) break;
    p = q + 1;
    if (p > cells.length) break;
    if (p === cells.length) { // an empty line at the very end
      const start = sideways ? f.axis : f.left + f.para.first;
      lines.push({ from: p, to: p, u: [], end: start, v: 0, soft: false, kept: false });
      break;
    }
  }

  // Heights.
  let v = f.v, u0 = Infinity, u1 = -Infinity, top = -Infinity, bottom = Infinity;
  lines.forEach((l, i) => {
    let tall = 0;
    for (let k = l.from; k < l.to; k++) if (!isBlank(cells[k])) tall = Math.max(tall, looks(cells[k].style));
    if (i > 0) {
      const own = !f.free && i < f.lines.length ? f.lines[i - 1].v - f.lines[i].v : f.lead;
      v -= own * Math.max(1, tall / f.base);
    }
    l.v = v;
    const mark = cells[l.from] ?? cells[l.from - 1] ?? cells[cells.length - 1];
    let up = 0, down = 0;
    for (let k = l.from; k < Math.max(l.to, l.from + 1); k++) { const s = (cells[k] ?? mark)?.style; if (!s) continue; const h = looks(s); up = Math.max(up, s.rise + h * s.font.ascent); down = Math.min(down, s.rise + h * s.font.descent); }
    top = Math.max(top, v + up); bottom = Math.min(bottom, v + down);
    let last = l.from;
    for (let k = l.from; k < l.to; k++) if (!isBlank(cells[k])) last = k + 1;
    u0 = Math.min(u0, l.u[0] ?? l.end); u1 = Math.max(u1, last > l.from ? l.u[last - 1 - l.from] + shown(last - 1) : l.end);
  });
  return { lines, u0, u1, top, bottom };
}
