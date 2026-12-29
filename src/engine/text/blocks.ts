// Finds words, lines and paragraphs the way a reader sees them.
// A PDF only says "draw this letter here"; which letters belong together has to be worked out from where they are.
import type { Glyph, Mark, PageContent, Path, Show } from '../content/read.ts';
import { asName, asNum, asNums, type Resolver } from '../core/objects.ts';
import { grow, type Box } from '../core/matrix.ts';
import { fromU, fromV, isBlank, looks, noteOf, style, toU, toV, type Align, type Cell, type Frame, type ParaShape, type Rule, type SourceLine, type Style, type TextBlock } from './model.ts';

/** One letter with its place along (u) and across (v) the line. */
interface Rec { g: Glyph; u: number; end: number; v: number; h: number; blank: boolean; style: Style; twins: Rec[] | null }

interface Seg {
  recs: Rec[];
  u0: number; u1: number;
  v: number; h: number;
  text: string;
  /** Number of pieces of text on the same row, and the nearest one on the left. */
  row: number;
  before: Seg | null;
  /** Main look, and the looks at both ends. */
  main: Style; head: Style; tail: Style;
}

interface HLine { v: number; u0: number; u1: number; thick: number; path: Path; alone: boolean }
interface VLine { u: number; v0: number; v1: number }

const BULLET = /^\s*(?:[\u2022\u25aa\u25e6\u2023\u00b7\u25cf\u25cb\u25a0\u25a1\u27a2\u27a4\u2713\u2714\uf0b7\uf0a7\uf0d8\u2756*]|[-\u2013\u2014](?=\s)|\(?(?:\d{1,3}|[ivxIVX]{1,4}|[a-zA-Z])[.)](?=\s|$)|\d{1,3}(?:\.\d{1,3}){1,4}\.?(?=\s))\s*/;
/** Dotted lines leading to a page number. */
const LEADER = /(?:[.\u2026_\u00b7]\s?){5,}\s*[\divxlc]*\s*$/;

export function findBlocks(content: PageContent, page: Box): TextBlock[] {
  const groups: Groups = new Map(), noted = new Map<Mark, Group>();
  const room = grow(page, 2);
  for (const it of content.items) {
    if (it.kind !== 'text' || it.hidden || (it.state.mode >= 4 && it.state.mode !== 7 && it.state.mode !== 4) || it.state.mode === 7) continue;
    const note = noteOf(it.mark);
    if (note?.props) { const one: Groups = new Map([['', noted.get(note)!]].filter((x) => x[1]) as [string, Group][]); collect(it, FAR, one, ''); if (one.has('')) noted.set(note, one.get('')!); } else collect(it, room, groups);
  }
  const blocks: TextBlock[] = [];
  for (const [mark, g] of noted) {
    const b = fromNote(mark, g.recs, g.frame, ruling(content, g.frame).h);
    if (b) blocks.push(b);
    else for (const s of new Set(g.recs.map((r) => r.g.show))) collect(s, room, groups);
  }
  for (const g of groups.values()) {
    const { h, v } = ruling(content, g.frame);
    if (g.vertical) { blocks.push(...uprightRuns(g.recs, g.frame)); continue; }
    const recs = foldTwins(g.recs);
    const segs = segments(recs, v);
    blocks.push(...paragraphs(segs, h, g.frame, page, g.invisible));
  }
  blocks.sort((a, b) => a.glyphs[0].show.start - b.glyphs[0].show.start);
  blocks.forEach((b, i) => { b.id = `t${i}`; });
  return blocks;
}

/** Text of our own is read back completely, also where it runs off the paper. */
const FAR: Box = [-1e6, -1e6, 1e6, 1e6];

interface Group { frame: Frame; recs: Rec[]; invisible: boolean; vertical: boolean }
type Groups = Map<string, Group>;

/** Sorts letters by the direction they run in. */
function collect(it: Show, room: Box, groups: Groups, name?: string): void {
  const [a, b, c, d] = it.m, wide = Math.hypot(a, b);
  if (!(wide > 1e-6)) return;
  const det = a * d - b * c, high = Math.abs(det) / wide;
  if (!(high > 1e-6) || high * it.font.em < 0.4) return;
  const dir = { c: a / wide, s: b / wide }, flip = det < 0 ? -1 : 1;
  const angle = Math.round((Math.atan2(dir.s, dir.c) * 180) / Math.PI * 2) / 2;
  if (Math.abs(dir.s) < 0.002) { dir.s = 0; dir.c = Math.sign(dir.c); } else if (Math.abs(dir.c) < 0.002) { dir.c = 0; dir.s = Math.sign(dir.s); }
  const st = it.state, invisible = st.mode === 3 || ((st.mode === 1 || st.fillAlpha === 0) && (st.mode === 0 || st.strokeAlpha === 0)), key = name ?? `${angle === -180 ? 180 : angle}/${flip}/${invisible}/${it.font.vertical}`;
  let g = groups.get(key);
  if (!g) groups.set(key, g = { frame: { ...dir, flip }, recs: [], invisible, vertical: it.font.vertical });
  const f = g.frame, per = st.size ? wide / st.size : 0; // page length of one unit of text space
  const lean = (c * dir.c + d * dir.s) / high;
  const s = style({
    font: it.font, fontObj: st.fontObj, size: high, stretch: wide / high, skew: Math.abs(lean) < 0.003 ? 0 : lean, rise: 0, space: st.charSpace * per,
    fill: st.fill, stroke: st.stroke, mode: st.mode === 4 ? 0 : st.mode, outline: st.lineWidth * Math.sqrt(Math.abs(st.ctm[0] * st.ctm[3] - st.ctm[1] * st.ctm[2])),
    fillAlpha: st.fillAlpha, strokeAlpha: st.strokeAlpha, blend: st.blend, mask: st.mask, under: null, strike: null, twins: null,
  });
  const h = high * it.font.em;
  for (const gl of it.glyphs) {
    if (gl.x < room[0] || gl.x > room[2] || gl.y < room[1] || gl.y > room[3]) continue; // off the page
    const u = toU(f, gl.x, gl.y);
    g.recs.push({ g: gl, u, end: u + gl.w * wide, v: toV(f, gl.x, gl.y), h, blank: gl.text === '' ? it.font.isEmpty(gl.code) : /^[\s\u00a0]*$/.test(gl.text), style: s, twins: null });
  }
}

/** Letters drawn twice at nearly the same place (made-up bold, shadows) count as one. */
function foldTwins(recs: Rec[]): Rec[] {
  const grid = new Map<string, Rec[]>(), out: Rec[] = [];
  for (const r of recs) {
    const step = Math.max(r.h * 0.12, 0.05), gu = Math.round(r.u / step), gv = Math.round(r.v / step);
    let main: Rec | null = null;
    if (!r.blank) for (let i = -1; i <= 1 && !main; i++) for (let j = -1; j <= 1 && !main; j++) for (const o of grid.get(`${gu + i},${gv + j}`) ?? []) {
      if (o.g.text === r.g.text && o.g.code === r.g.code && o.style.font === r.style.font && Math.abs(o.h - r.h) < 0.05 * r.h && Math.abs(o.u - r.u) < step && Math.abs(o.v - r.v) < step) { main = o; break; }
    }
    if (main) { (main.twins ??= []).push(r); continue; }
    out.push(r);
    const k = `${gu},${gv}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k)!.push(r);
  }
  for (const r of out) if (r.twins) {
    // The last one drawn is on top: that is the real letter, the others lie behind it.
    const all = [r, ...r.twins], top = all[all.length - 1];
    const twins = all.slice(0, -1).map((t) => ({ du: Math.round((t.u - top.u) * 100) / 100, dv: Math.round((t.v - top.v) * 100) / 100, fill: t.style.fill }));
    r.style = style({ ...top.style, twins });
    r.u = top.u; r.v = top.v; r.end = top.end;
  }
  return out;
}

/** Straight thin lines on the page: table borders, underlines. */
function ruling(content: PageContent, f: Frame): { h: HLine[]; v: VLine[] } {
  const h: HLine[] = [], v: VLine[] = [];
  for (const p of content.items) {
    if (p.kind !== 'path' || p.hidden || !p.lines.length || p.lines.length > 400) continue;
    const alone = p.lines.length === 1;
    for (const l of p.lines) {
      const us: number[] = [], vs: number[] = [];
      for (let i = 0; i < l.length; i += 2) { us.push(toU(f, l[i], l[i + 1])); vs.push(toV(f, l[i], l[i + 1])); }
      const u0 = Math.min(...us), u1 = Math.max(...us), v0 = Math.min(...vs), v1 = Math.max(...vs), w = u1 - u0, t = v1 - v0;
      if (p.fill && !p.stroke) {
        if (t <= 3 && w > t * 2 && w > 2) h.push({ v: (v0 + v1) / 2, u0, u1, thick: t, path: p, alone });
        else if (w <= 3 && t > w * 2 && t > 2) v.push({ u: (u0 + u1) / 2, v0, v1 });
        continue;
      }
      const thick = p.state.lineWidth * Math.sqrt(Math.abs(p.state.ctm[0] * p.state.ctm[3] - p.state.ctm[1] * p.state.ctm[2]));
      for (let i = 1; i < us.length; i++) {
        if (Math.abs(vs[i] - vs[i - 1]) < 0.2 && Math.abs(us[i] - us[i - 1]) > 2) h.push({ v: vs[i], u0: Math.min(us[i], us[i - 1]), u1: Math.max(us[i], us[i - 1]), thick, path: p, alone: alone && us.length === 2 });
        else if (Math.abs(us[i] - us[i - 1]) < 0.2 && Math.abs(vs[i] - vs[i - 1]) > 2) v.push({ u: us[i], v0: Math.min(vs[i], vs[i - 1]), v1: Math.max(vs[i], vs[i - 1]) });
      }
    }
  }
  return { h, v };
}

// ---- Lines ------------------------------------------------------------------

function segments(recs: Rec[], walls: VLine[]): Seg[] {
  // Letters that follow each other closely.
  const chunks: { recs: Rec[]; u0: number; u1: number; v: number; h: number; order: number }[] = [];
  let c: (typeof chunks)[number] | null = null;
  recs.forEach((r, i) => {
    if (c) {
      const h = Math.max(c.h, r.h), gap = r.u - c.u1;
      if (Math.abs(r.v - c.v) < 0.02 * h + 0.02 && Math.abs(r.h - c.h) < 0.03 * h && gap > -0.4 * h && gap < 0.3 * h) { c.recs.push(r); c.u1 = Math.max(c.u1, r.end); return; }
    }
    chunks.push(c = { recs: [r], u0: r.u, u1: r.end, v: r.v, h: r.h, order: i });
  });
  // Chunks on the same row, joined from left to right.
  const rows: (typeof chunks)[] = [];
  const sorted = [...chunks].sort((a, b) => b.v - a.v || a.u0 - b.u0);
  for (const k of sorted) {
    let row: typeof chunks | undefined;
    for (let i = rows.length - 1; i >= 0 && i >= rows.length - 4; i--) if (Math.abs(rows[i][0].v - k.v) <= 0.14 * Math.min(k.h, rows[i][0].h)) { row = rows[i]; break; }
    if (row) row.push(k); else rows.push([k]);
  }
  const wall = (u0: number, u1: number, v: number, h: number): boolean => walls.some((w) => w.u > u0 - 0.1 * h && w.u < u1 + 0.1 * h && w.v0 < v + 0.4 * h && w.v1 > v + 0.2 * h);
  const lines: Rec[][] = [];
  for (const row of rows) {
    const list = row.flatMap((k) => k.recs).sort((a, b) => a.u - b.u || a.end - b.end);
    // Gaps that can be seen between letters, blanks not counted.
    let cur: Rec[] = [], last: Rec | null = null, blanks = 0, order = -1;
    const gaps: { i: number; gap: number; blanks: number; h: number; near: boolean }[] = [];
    const index = new Map<Rec, number>();
    row.forEach((k) => k.recs.forEach((r, j) => index.set(r, k.order + j)));
    list.forEach((r, i) => {
      if (r.blank) { blanks++; return; }
      if (last) gaps.push({ i, gap: r.u - last.end, blanks, h: Math.max(r.h, last.h), near: Math.abs(index.get(r)! - order) < 6 });
      last = r; blanks = 0; order = index.get(r)!;
    });
    // In justified text all gaps are stretched alike; then wide gaps are still just spaces.
    const word = gaps.filter((g) => g.gap > 0.17 * g.h).map((g) => g.gap / g.h).sort((a, b) => a - b), middle = word.length ? word[word.length >> 1] : 0;
    const cutAt = new Set<number>();
    for (const g of gaps) {
      const e = g.gap / g.h, even = word.length >= 4 && e < 1.7 * middle && middle < 2;
      const limit = even ? 99 : g.blanks > 2 ? 1.25 : g.blanks > 0 ? 1.6 : g.near ? 1.0 : 0.65;
      const from = list[g.i], prev = list.slice(0, g.i).reverse().find((x) => !x.blank)!;
      if (e > limit || (e > 0.12 && wall(prev.end, from.u, from.v, g.h))) cutAt.add(g.i);
    }
    list.forEach((r, i) => {
      if (cutAt.has(i) && cur.length) {
        while (cur.length && cur[cur.length - 1].blank) cur.pop(); // blanks between columns belong to nobody
        if (cur.length) lines.push(cur);
        cur = [];
      }
      if (!cur.length && r.blank && list.slice(i).some((x) => !x.blank)) return; // leading blanks do not matter
      cur.push(r);
    });
    if (cur.length) lines.push(cur);
  }
  // Raised and lowered text joins the line it belongs to.
  const segs = lines.filter((l) => l.some((r) => !r.blank)).map((l) => measure(l));
  for (const s of segs) level(s);
  segs.sort((a, b) => b.h - a.h);
  const gone = new Set<Seg>();
  for (const small of [...segs].reverse()) {
    let best: Seg | null = null, dist = 1e9;
    for (const big of segs) {
      if (big === small || gone.has(big) || small.h > 0.86 * big.h || small.h < 0.3 * big.h) continue;
      const dv = small.v - big.v;
      if (dv < -0.4 * big.h || dv > 0.75 * big.h || Math.abs(dv) < 0.005 * big.h) continue;
      const g = small.u0 >= big.u0 ? gapIn(big, small) : big.u0 - small.u1;
      if (g > -0.25 * big.h && g < 0.28 * big.h && Math.abs(g) + Math.abs(dv) < dist) { best = big; dist = Math.abs(g) + Math.abs(dv); }
    }
    if (!best || small.u1 - small.u0 > 8 * best.h) continue;
    gone.add(small);
    const line = best.v;
    for (const r of small.recs) r.style = style({ ...r.style, rise: r.style.rise + r.v - line });
    Object.assign(best, measure([...best.recs, ...small.recs].sort((a, b) => a.u - b.u), line, best.h));
  }
  const out = segs.filter((s) => !gone.has(s));
  // A line cut in two by a raised letter becomes one again.
  out.sort((a, b) => b.v - a.v || a.u0 - b.u0);
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length && out[i].v - out[j].v < 0.05 * out[i].h; j++) {
    const a = out[i].u0 <= out[j].u0 ? out[i] : out[j], b = a === out[i] ? out[j] : out[i], raised = a.recs[a.recs.length - 1].style.rise !== 0 || b.recs[0].style.rise !== 0;
    const g = b.u0 - a.u1, h = Math.max(a.h, b.h);
    if (raised && g > -0.3 * h && g < 0.6 * h && Math.abs(a.h - b.h) < 0.1 * h && !wall(a.u1, b.u0, a.v, h)) { out[i] = measure([...a.recs, ...b.recs], a.v, h); out.splice(j, 1); j = i; }
  }
  for (const s of out) {
    const row = out.filter((o) => Math.abs(o.v - s.v) < 0.35 * Math.min(o.h, s.h));
    s.row = row.length;
    s.before = row.filter((o) => o.u1 <= s.u0 + 0.1 * s.h).sort((a, b) => b.u1 - a.u1)[0] ?? null;
  }
  return out;
}

/** Letters that stand a little above or below their line keep that distance. */
function level(s: Seg): void {
  for (const r of s.recs) { const rise = r.v - s.v; if (Math.abs(rise) > 0.004 * s.h && Math.abs(rise - r.style.rise) > 0.02) r.style = style({ ...r.style, rise }); }
}

/** Room between the letters of a line and a small piece that may sit in a hole of it. */
function gapIn(big: Seg, small: Seg): number {
  let end = -1e9;
  for (const r of big.recs) if (!r.blank && r.u < small.u0 + 0.02 * big.h) end = Math.max(end, r.end);
  const next = big.recs.find((r) => !r.blank && r.u >= small.u0 + 0.02 * big.h);
  if (next && next.u < small.u1 - 0.3 * big.h) return 1e9; // would lie on top of the next letters
  return end < -1e8 ? big.u0 - small.u1 : small.u0 - end;
}

function measure(recs: Rec[], line?: number, high?: number): Seg {
  let u0 = 1e9, u1 = -1e9, text = '', prev: Rec | null = null;
  const size = new Map<number, number>(), looksOf = new Map<Style, number>();
  for (const r of recs) {
    if (!r.blank) { u0 = Math.min(u0, r.u); u1 = Math.max(u1, r.end); size.set(r.h, (size.get(r.h) ?? 0) + 1); looksOf.set(r.style, (looksOf.get(r.style) ?? 0) + 1); }
    if (prev && !prev.blank && !r.blank && r.u - prev.end > 0.17 * r.h) text += ' ';
    text += r.g.text || '\ufffd';
    prev = r;
  }
  const most = <T>(m: Map<T, number>): T => [...m].sort((a, b) => b[1] - a[1])[0][0];
  const h = high ?? most(size), solid = recs.filter((r) => !r.blank), base = solid.filter((r) => r.h === h);
  return { recs, u0, u1, v: line ?? (base.length ? base[base.length >> 1].v : solid[0].v), h, text, row: 1, before: null, main: most(looksOf), head: solid[0].style, tail: solid[solid.length - 1].style };
}

// ---- Paragraphs -------------------------------------------------------------

interface Stack { segs: Seg[]; lead: number; u0: number; u1: number; hang: number }

const similar = (a: Style, b: Style): boolean => a === b || (a.font === b.font && Math.abs(a.size - b.size) < 0.06 * a.size && a.fill.rgb === b.fill.rgb) || (a.font.style.bold === b.font.style.bold && a.font.style.family === b.font.style.family && Math.abs(a.size - b.size) < 0.06 * a.size && a.fill.rgb === b.fill.rgb);
const firstWord = (s: Seg): number => {
  let end = s.u0, seen = false;
  for (let i = 0; i < s.recs.length; i++) {
    const r = s.recs[i];
    if (r.blank) { if (seen) break; continue; }
    if (seen && r.u - end > 0.17 * s.h) break;
    end = r.end; seen = true;
  }
  return end - s.u0;
};
const spaceOf = (s: Seg): number => Math.max(0.2, Math.min(0.4, s.main.font.space)) * s.h;
const words = (s: Seg): number => s.text.trim().split(/\s+/).length;
const startsLow = (s: Seg): boolean => /^\s*[a-z\u00df-\u00f6\u00f8-\u00ff]/.test(s.text);

/** Where the text starts after a bullet or number at the beginning of a line. */
function hangOf(s: Seg): number {
  const m = BULLET.exec(s.text);
  if (!m || m[0].length >= s.text.length) return 0;
  let seen = false;
  for (let i = 1; i < s.recs.length; i++) {
    const r = s.recs[i], p = s.recs[i - 1];
    if (r.blank) { seen = true; continue; }
    if (seen || r.u - p.end > 0.17 * s.h) return r.u - s.u0;
  }
  return 0;
}

function paragraphs(segs: Seg[], rules: HLine[], frame: Frame, page: Box, invisible: boolean): TextBlock[] {
  segs.sort((a, b) => b.v - a.v || a.u0 - b.u0);
  const stacks: Stack[] = [], last = new Map<Seg, Stack>();
  segs.forEach((s, i) => {
    // The nearest text above it.
    let above: Seg[] = [], near = 1e9;
    for (let j = i - 1; j >= 0; j--) {
      const o = segs[j], d = o.v - s.v;
      if (d < 0.35 * Math.min(o.h, s.h)) continue;
      if (d > 4 * s.h || d > near + 0.35 * s.h) break;
      if (Math.min(o.u1, s.u1) - Math.max(o.u0, s.u0) <= 0.05 * Math.min(o.u1 - o.u0, s.u1 - s.u0)) continue;
      if (d < near) near = d;
      above.push(o);
    }
    above = above.filter((o) => o.v - s.v < near + 0.35 * s.h);
    let home: Stack | null = null;
    if (above.length === 1) { const k = last.get(above[0]); if (k && belongs(k, above[0], s, rules)) home = k; }
    if (home) {
      last.delete(above[0]);
      if (!home.lead) home.lead = above[0].v - s.v;
      home.segs.push(s); home.u0 = Math.min(home.u0, s.u0); home.u1 = Math.max(home.u1, s.u1);
    } else stacks.push(home = { segs: [s], lead: 0, u0: s.u0, u1: s.u1, hang: hangOf(s) });
    last.set(s, home);
  });
  return stacks.map((k) => finish(k, stacks, rules, frame, page, invisible));
}

function belongs(k: Stack, a: Seg, b: Seg, rules: HLine[]): boolean {
  const h = Math.min(a.h, b.h), d = a.v - b.v, tol = 0.3 * h;
  if (h < 0.85 * Math.max(a.h, b.h) || d < 0.75 * h || d > 2.6 * h) return false;
  if (BULLET.test(b.text) && !LEADER.test(b.text)) return false;
  if (b.before && BULLET.test(b.before.text) && b.before.text.trim().length < 5 && b.u0 - b.before.u1 < 5 * h) return false;
  if (k.lead && Math.abs(d - k.lead) > Math.max(0.1 * h, 0.05 * k.lead)) return false;
  // A line drawn between them, wider than the text itself, keeps them apart.
  for (const r of rules) if (r.v < a.v - 0.03 * h && r.v > b.v + 0.55 * h && Math.min(r.u1, Math.max(a.u1, b.u1)) - Math.max(r.u0, Math.min(a.u0, b.u0)) > 0.5 * Math.min(a.u1 - a.u0, b.u1 - b.u0) && (r.u0 < Math.min(a.u0, b.u0) - 0.5 * h || r.u1 > Math.max(a.u1, b.u1) + 0.5 * h)) return false;

  const lines = k.segs, left = lines.length > 1 ? Math.min(...lines.slice(1).map((s) => s.u0)) : a.u0;
  const same = Math.abs(b.u0 - a.u0) <= tol || Math.abs(b.u0 - left) <= tol;
  const hanging = k.hang > 0 && Math.abs(b.u0 - (lines[0].u0 + k.hang)) <= tol;
  const outdent = lines.length === 1 && a.u0 - b.u0 > 0 && a.u0 - b.u0 < 6 * h; // the first line was indented
  const indent = b.u0 - left > 0 && b.u0 - left < 6 * h && lines.length > 1; // a new paragraph starts here
  const right = Math.abs(b.u1 - a.u1) <= tol, center = Math.abs(b.u0 + b.u1 - a.u0 - a.u1) / 2 <= tol;
  const limit = Math.max(k.u1, a.u1), full = limit - a.u1 < firstWord(b) + spaceOf(b);
  const wide = (a.u1 - a.u0) / h;
  const deep = lines.length === 1 && b.u0 > a.u0 && wide > 20 && full && b.u0 - a.u0 < 0.5 * (a.u1 - a.u0); // only the first line starts at the edge
  if (!same && !hanging && !right && !center && !deep && !(outdent && full) && !(indent && wide > 12)) return false;

  const flows = full && (startsLow(b) || /[-,\u00ad]$/.test(a.text.trim())), long = full && wide > 11 && words(a) >= 3;
  // Rows of a table look like lines of a paragraph, but have neighbours.
  if (a.row > 1 && b.row > 1) { if (!long || (d > 1.45 * h && !startsLow(b) && wide < 20)) return false; }
  else if (a.row > 1 || b.row > 1) { if (d > (flows ? 1.7 : 1.4) * h && !(long && k.lead)) return false; }
  // Headings and the text under them.
  if (!similar(a.tail, b.head) && !similar(a.main, b.main)) return false;
  if (a.main.font.style.bold !== b.main.font.style.bold && !full) return false;
  if (Math.abs(a.main.size - b.main.size) > 0.04 * h && !full) return false;
  if (!k.lead && d > 1.45 * h && !flows && !long && !(d < 1.95 * h && full && wide > 11)) return false;
  return true;
}

function finish(k: Stack, all: Stack[], rules: HLine[], frame: Frame, page: Box, invisible: boolean): TextBlock {
  const { segs } = k, n = segs.length, h = segs[0].h;
  const lead = n > 1 ? (segs[0].v - segs[n - 1].v) / (n - 1) : k.lead || usualLead(k, all) || h * 1.2;

  // Which line ends are only there because the line was full?
  const full: boolean[] = [];
  for (let i = 0; i < n - 1; i++) full.push(k.u1 - segs[i].u1 < firstWord(segs[i + 1]) + spaceOf(segs[i + 1]));
  const evenRight = segs.slice(0, -1).filter((s) => k.u1 - s.u1 < 0.12 * h).length, mostFull = full.filter(Boolean).length >= 0.6 * full.length;
  const lefts = segs.slice(1).map((s) => s.u0);
  const spread = (v: number[]): number => (v.length ? Math.max(...v) - Math.min(...v) : 0);
  const centers = segs.map((s) => (s.u0 + s.u1) / 2);
  const leftEven = n > 1 && spread([...lefts, ...(k.hang ? [segs[0].u0 + k.hang] : [])].length > 1 ? lefts : segs.map((s) => s.u0)) < 0.35 * h;
  const centered = n > 1 && !leftEven && spread(centers) < 0.4 * h, rightEven = n > 1 && !leftEven && !centered && spread(segs.map((s) => s.u1)) < 0.35 * h;
  const soft = full.map((f, i) => {
    const a = segs[i], b = segs[i + 1], w = (a.u1 - a.u0) / h;
    if (!f || LEADER.test(a.text)) return false;
    if (b.u0 - Math.min(...lefts) > 0.8 * h && leftEven) return false; // the next line is indented: a new paragraph
    let points = 0;
    if (startsLow(b)) points += 2;
    if (/[-\u00ad]$/.test(a.text.trim())) points += 2;
    if (w > 18) points++;
    if (w > 32) points++;
    if (n > 2 && mostFull && w > 10) points++;
    if (evenRight >= 2) points++;
    if (/[.:;!?]$/.test(a.text.trim()) && !startsLow(b)) points--;
    if (/^\s*[A-Z\d]/.test(b.text) && w < 14) points--;
    return points > 0;
  });

  // Edges and alignment.
  const softEnds = segs.filter((_, i) => soft[i]);
  let align: Align = 'left';
  // Hyphens and full stops may stick out a little, so not every line has to end at exactly the same place.
  const ends = softEnds.map((s) => s.u1).sort((x, y) => x - y), edge = ends[ends.length >> 1], even = ends.filter((e) => Math.abs(e - edge) < 0.12 * h).length;
  if (softEnds.length && leftEven && even >= 0.7 * ends.length && k.u1 - edge < 0.6 * h && (softEnds.length > 2 || (softEnds.length === 2 && even === 2 && k.u1 - edge < 0.12 * h) || others(k, all).some((o) => o.segs.length > 2 && Math.abs(o.u1 - k.u1) < 0.3 * h))) align = 'justify';
  else if (segs.some((s) => LEADER.test(s.text))) align = 'left';
  else if (centered) align = 'center';
  else if (rightEven) align = 'right';
  else if (n === 1) align = single(k, all, frame, page);

  const paraLeft = leftEven || align === 'justify' ? Math.min(...lefts) : k.u0;
  const left = Math.min(k.u0, paraLeft);
  let right: number | null = null;
  if (soft.some(Boolean)) {
    let most = 1e9;
    segs.forEach((s, i) => { if (soft[i]) most = Math.min(most, s.u1 + spaceOf(s) + firstWord(segs[i + 1])); });
    right = align === 'justify' ? edge : k.u1;
    if (align === 'left') for (const o of others(k, all)) if (o.segs.length > 1 && o.u1 > right && o.u1 < most - 0.05 * h) right = o.u1;
  } else if (align === 'left') {
    for (const o of others(k, all)) if (o.segs.length > 2 && o.u1 > k.u1 + 0.02 * h && o.u1 - o.u0 > 15 * h && segs.every((s) => s.row === 1) && (right === null || o.u1 > right)) right = o.u1;
  }

  const shape = (i: number): ParaShape => {
    const from = segs[i].u0 - left;
    let next = from;
    if (soft[i]) next = segs[i + 1].u0 - left;
    else if (k.hang && i === 0) next = k.hang + from;
    else if (leftEven && n > 1 && from > 0.3 * h && !BULLET.test(segs[i].text)) next = paraLeft - left;
    return { first: from, left: next };
  };
  const paras: ParaShape[] = [];
  segs.forEach((_, i) => { if (i === 0 || !soft[i - 1]) paras.push(align === 'left' || align === 'justify' ? shape(i) : { first: 0, left: 0 }); });
  const axis = align === 'center' ? centers.reduce((a, b) => a + b, 0) / n : align === 'right' ? k.u1 : 0;
  return build(segs, segs.map((s) => s.v), soft, paras, rules, { frame, align, left, right, axis, lead, invisible });
}

/** Puts lines together into a block. A line without letters is null. */
function build(segs: (Seg | null)[], vs: number[], soft: boolean[], paras: ParaShape[], rules: HLine[], b: Pick<TextBlock, 'frame' | 'align' | 'left' | 'right' | 'axis' | 'lead' | 'invisible'>): TextBlock {
  const cells: Cell[] = [], lines: SourceLine[] = [], glyphs: Glyph[] = [], used: Path[] = [], n = segs.length, sideways = b.align === 'center' || b.align === 'right';
  const some = segs.find((s) => s)!;
  let u0 = Infinity, u1 = -Infinity, top = -Infinity, bottom = Infinity, p = 0, first = true;
  segs.forEach((s, i) => {
    const from = cells.length, at: number[] = [];
    if (s) for (const c of toCells(s, i, underlines(s, rules, used), glyphs)) { at.push(c.u); cells.push(c.cell); }
    const count = cells.length - from, end = cells[cells.length - 1], start = b.left + (first ? paras[p].first : paras[p].left), last = end?.style ?? some.main;
    lines.push({ from, to: cells.length, u0: s?.u0 ?? start, u1: s?.u1 ?? start, v: vs[i], at, base: sideways ? b.axis : start });
    if (s) for (const r of s.recs) if (!r.blank) {
      u0 = Math.min(u0, r.u); u1 = Math.max(u1, r.end);
      top = Math.max(top, vs[i] + r.style.rise + r.h * r.style.font.ascent); bottom = Math.min(bottom, vs[i] + r.style.rise + r.h * r.style.font.descent);
    }
    first = false;
    if (i === n - 1) return;
    const next = segs[i + 1];
    if (soft[i]) {
      if (s && next && /^[-\u00ad\u2010]$/.test(end.t) && splitWord(s, next)) end.split = true;
      else if (end && end.t !== '\n' && !isBlank(end)) cells.push(gap(end.style, i, count, s ? spaceOf(s) : 0.3 * looks(end.style)));
    } else {
      cells.push({ ...gap(last, i, count, 0), t: '\n', para: paras[p] });
      p++; first = true;
    }
  });
  // Gaps between words that were stretched to fill the line get their normal width back once the line changes.
  if (b.align === 'justify') {
    const gaps = (list: Cell[]): number[] => list.filter((c) => c.t === ' ' && !c.code && c.w > 0).map((c) => c.w / looks(c.style)).sort((x, y) => x - y);
    const loose = gaps(lines.flatMap((l, i) => (soft[i] ? [] : cells.slice(l.from, l.to)))), all = gaps(cells);
    const usual = loose.length > 2 ? loose[loose.length >> 1] : all.length ? Math.max(all[0], Math.min(0.333, all[all.length >> 1])) : 0.3;
    for (const c of cells) if (c.t === ' ' && !c.code) c.w = usual * looks(c.style);
  }
  return { id: '', ...b, cells, lines, para: paras[p], u0, u1, top, bottom, glyphs, rules: used, vertical: false };
}

/** Reads a block this program wrote earlier: its notes say exactly which lines belong together. */
function fromNote(m: Mark, recs: Rec[], frame: Frame, rules: HLine[]): TextBlock | null {
  const d = m.props!, r: Resolver = { get: () => null };
  const list = (k: string): number[] => asNums(r, d.get(k)) ?? [], N = list('N'), S = list('S'), V = list('V'), P = list('P'), E = list('E'), F = list('F');
  const total = N.reduce((a, b) => a + b, 0);
  if (!N.length || total !== recs.length || S.length !== N.length || V.length !== N.length || E.length !== 3 || F.length !== 3) return null;
  if (Math.abs(F[0] - frame.c) > 0.01 || Math.abs(F[1] - frame.s) > 0.01 || F[2] !== frame.flip) return null;
  const segs: (Seg | null)[] = [];
  let at = 0;
  for (let i = 0; i < N.length; i++) {
    const line = recs.slice(at, at + N[i]);
    at += N[i];
    if (!line.some((x) => !x.blank)) { segs.push(null); continue; }
    const h = measure(line).h;
    for (const x of line) { const rise = x.v - V[i]; if (Math.abs(rise) > 1.2 * h) return null; if (Math.abs(rise) > 0.02 * h) x.style = style({ ...x.style, rise }); }
    segs.push(measure(line, V[i], h));
  }
  if (!segs.some((s) => s)) return null;
  const paras: ParaShape[] = [], need = S.slice(0, -1).filter((x) => !x).length + 1;
  for (let i = 0; i + 1 < P.length; i += 2) paras.push({ first: P[i], left: P[i + 1] });
  if (paras.length < need) return null;
  const align = ({ L: 'left', C: 'center', R: 'right', J: 'justify' } as const)[asName(r, d.get('A')) as 'L'] ?? 'left';
  return build(segs, V, S.map((x) => x === 1), paras, rules, { frame, align, left: E[0], right: E[1] < -9e5 ? null : E[1], axis: E[2], lead: asNum(r, d.get('D'), 0) || 12, invisible: false });
}

/** Other paragraphs in the same column. */
const others = (k: Stack, all: Stack[]): Stack[] => all.filter((o) => o !== k && Math.abs(o.segs[0].h - k.segs[0].h) < 0.2 * k.segs[0].h && (Math.abs(o.u0 - k.u0) < 0.5 * k.segs[0].h || Math.abs(o.segs[o.segs.length - 1].u0 - k.u0) < 0.5 * k.segs[0].h));
function usualLead(k: Stack, all: Stack[]): number {
  const l = all.filter((o) => o.lead && Math.abs(o.segs[0].h - k.segs[0].h) < 0.05 * k.segs[0].h && o.lead < 2 * k.segs[0].h).map((o) => o.lead).sort((a, b) => a - b);
  return l.length ? l[l.length >> 1] : 0;
}

/** Alignment of a lonely line, judged by its neighbours above and below. */
function single(k: Stack, all: Stack[], f: Frame, page: Box): Align {
  const s = k.segs[0], c = (s.u0 + s.u1) / 2, tol = 0.12 * s.h;
  let lefts = 0, rights = 0, centers = 0;
  for (const o of all) for (const t of o.segs) {
    if (t === s || Math.abs(t.v - s.v) > 14 * s.h || Math.abs(t.h - s.h) > 0.6 * s.h || Math.abs(t.v - s.v) < 0.35 * s.h) continue;
    if (Math.abs(t.u0 - s.u0) < tol) lefts++;
    else if (Math.abs(t.u1 - s.u1) < tol) rights++;
    else if (Math.abs((t.u0 + t.u1) / 2 - c) < tol) centers++;
  }
  if (lefts) return 'left';
  if (rights && rights >= centers) return 'right';
  const xs = [toU(f, page[0], page[1]), toU(f, page[2], page[3])], middle = (xs[0] + xs[1]) / 2, half = Math.abs(xs[1] - xs[0]) / 2;
  if (centers || (Math.abs(c - middle) < 0.6 * s.h && s.u1 - s.u0 < 1.5 * half)) return 'center';
  return 'left';
}

/** A word split over two lines gets its hyphen taken out when the halves meet again, unless the word is always written that way. */
function splitWord(a: Seg, b: Seg): boolean {
  const head = /([\p{L}]+)[-\u00ad\u2010]\s*$/u.exec(a.text)?.[1], tail = /^\s*(\p{Ll}+)/u.exec(b.text)?.[1];
  return !!head && !!tail && head.length > 1 && !/^(self|well|non|co|re|pre|anti|multi|semi|cross|high|low|long|short|state|end|up|on|off|in)$/i.test(head);
}

interface Lined { under: { u0: number; u1: number; rule: Rule }[]; strike: { u0: number; u1: number; rule: Rule }[] }
function underlines(s: Seg, rules: HLine[], used: Path[]): Lined {
  const out: Lined = { under: [], strike: [] };
  for (const r of rules) {
    if (!r.alone || r.u1 - r.u0 < 0.15 * s.h || r.u0 < s.u0 - 0.35 * s.h || r.u1 > s.u1 + 0.35 * s.h || r.thick > 0.18 * s.h) continue;
    const dv = r.v - s.v, rule: Rule = { dv, thick: Math.max(r.thick, 0.1), paint: r.path.fill ? r.path.state.fill : r.path.state.stroke };
    if (dv < -0.01 * s.h && dv > -0.32 * s.h) out.under.push({ u0: r.u0, u1: r.u1, rule });
    else if (dv > 0.14 * s.h && dv < 0.45 * s.h) out.strike.push({ u0: r.u0, u1: r.u1, rule });
    else continue;
    if (!used.includes(r.path)) used.push(r.path);
  }
  return out;
}

const gap = (s: Style, line: number, index: number, w: number): Cell => ({ t: ' ', style: s, code: null, w, line, index, step: w });

function toCells(s: Seg, line: number, marks: Lined, glyphs: Glyph[]): { cell: Cell; u: number }[] {
  const out: { cell: Cell; u: number }[] = [], recs = s.recs;
  // Spread-out headings have the same small gap after every letter.
  const inner: number[] = [];
  for (let i = 1; i < recs.length; i++) if (!recs[i].blank && !recs[i - 1].blank) inner.push(recs[i].u - recs[i - 1].end);
  inner.sort((a, b) => a - b);
  const usual = inner.length > 3 ? Math.max(0, inner[inner.length >> 2]) : 0;
  const marked = (r: Rec): Style => {
    const mid = (r.u + r.end) / 2, under = marks.under.find((m) => mid > m.u0 - 0.05 && mid < m.u1 + 0.05)?.rule ?? null, strike = marks.strike.find((m) => mid > m.u0 - 0.05 && mid < m.u1 + 0.05)?.rule ?? null;
    return under || strike ? style({ ...r.style, under, strike }) : r.style;
  };
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i], prev = recs[i - 1];
    glyphs.push(r.g);
    if (r.twins) for (const t of r.twins) glyphs.push(t.g);
    if (prev && !prev.blank && !r.blank && r.u - prev.end > usual + 0.17 * Math.min(r.h, s.h)) {
      const w = r.u - prev.end;
      out.push({ cell: gap(prev.style === r.style ? marked(prev) : prev.style, line, out.length, w), u: prev.end });
    }
    const st = marked(r), wide = r.g.w * st.size * st.stretch;
    const on = r.twins ? [r, ...r.twins].at(-1)! : r;
    out.push({ cell: { t: r.g.text === '' ? '\ufffd' : r.g.text === '\u00a0' ? '\u00a0' : r.g.text, style: st, code: codeOf(on.g), w: wide + st.space, line, index: out.length, step: 0 }, u: r.u });
  }
  for (let i = 0; i < out.length; i++) out[i].cell.step = i + 1 < out.length ? out[i + 1].u - out[i].u : out[i].cell.w;
  return out;
}

const codeOf = (g: Glyph): Uint8Array => { const b = new Uint8Array(g.size); for (let i = g.size - 1, c = g.code; i >= 0; i--) { b[i] = c & 255; c = Math.floor(c / 256); } return b; };

/** Text that runs from top to bottom: kept together as it was drawn. */
function uprightRuns(recs: Rec[], frame: Frame): TextBlock[] {
  const out: TextBlock[] = [];
  let run: Rec[] = [];
  const close = (): void => {
    if (!run.some((r) => !r.blank)) { run = []; return; }
    const us = run.map((r) => r.u), ends = run.map((r) => r.end), vs = run.map((r) => r.v), h = run[0].h;
    const cells = run.map((r, i): Cell => ({ t: r.g.text || '\ufffd', style: r.style, code: codeOf(r.g), w: 0, line: 0, index: i, step: 0 }));
    out.push({
      id: '', frame, cells, lines: [], align: 'left', left: Math.min(...us), right: null, axis: 0, para: { first: 0, left: 0 }, lead: h,
      u0: Math.min(...us), u1: Math.max(...ends), top: Math.max(...vs) + 0.9 * h, bottom: Math.min(...vs) - 0.12 * h, glyphs: run.map((r) => r.g), rules: [], invisible: false, vertical: true,
    });
    run = [];
  };
  for (const r of recs) {
    const p = run[run.length - 1];
    if (p && (Math.abs((r.u + r.end) / 2 - (p.u + p.end) / 2) > 0.3 * r.h || p.v - r.v < 0.2 * r.h || p.v - r.v > 1.8 * r.h)) close();
    run.push(r);
  }
  close();
  return out;
}

/** The four corners of a block on the page. */
export function corners(b: { frame: Frame; u0: number; u1: number; top: number; bottom: number }): number[] {
  const f = b.frame, out: number[] = [];
  for (const [u, v] of [[b.u0, b.top], [b.u1, b.top], [b.u1, b.bottom], [b.u0, b.bottom]]) out.push(fromU(f, u, v), fromV(f, u, v));
  return out;
}
