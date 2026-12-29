// What a person would call "one thing" on a page: a paragraph, a picture, a drawing made of many lines.
import { area, boxOf, grow, join, meet, tx, ty, type Box, type Mat } from '../core/matrix.ts';
import { corners as blockCorners } from '../text/blocks.ts';
import type { TextBlock } from '../text/model.ts';
import type { Form, Image, Mark, Movable, PageContent, PageItem, Part, Path, Shade } from './read.ts';

export interface Thing {
  id: string;
  kind: 'text' | 'image' | 'shape';
  /** Upright box around it. */
  box: Box;
  /** Four corners, top left first, for things that stand at an angle. */
  corners: number[];
  items: Movable[];
  /** The shapes one by one, also when they are moved in one piece. */
  shapes: (Path | Shade)[];
  block: TextBlock | null;
  /** Something this program drew: moves and disappears as a whole. */
  mark: Mark | null;
  /** Fills (nearly) the whole page, or cannot be seen: only picked when asked for twice. */
  back: boolean;
  /** Later things lie on top. */
  order: number;
}

export const GROUP_MARK = 'PdfEGroup';
const groupOf = (m: Mark | null): Mark | null => { for (; m; m = m.parent) if (m.tag === GROUP_MARK) return m; return null; };
const figureOf = (m: Mark | null): Mark | null => { for (; m; m = m.parent) if (m.tag === 'Figure') return m; return null; };

export const boxCorners = (b: Box): number[] => [b[0], b[3], b[2], b[3], b[2], b[1], b[0], b[1]];
export const imageCorners = (m: Mat): number[] => { const c = [[0, 1], [1, 1], [1, 0], [0, 0]].flatMap(([x, y]) => [tx(m, x, y), ty(m, x, y)]); return c; };

export function findThings(content: PageContent, blocks: TextBlock[], page: Box): Thing[] {
  const out: Thing[] = [], order = new Map<PageItem, number>(), size = area(page);
  content.items.forEach((i, k) => order.set(i, k));
  for (const b of blocks) {
    const c = blockCorners(b), box: Box = [Math.min(c[0], c[2], c[4], c[6]), Math.min(c[1], c[3], c[5], c[7]), Math.max(c[0], c[2], c[4], c[6]), Math.max(c[1], c[3], c[5], c[7])];
    out.push({ id: b.id, kind: 'text', box, corners: c, items: [], shapes: [], block: b, mark: null, back: false, order: order.get(b.glyphs[b.glyphs.length - 1].show) ?? 0 });
  }
  const lines = new Set<PageItem>(blocks.flatMap((b) => b.rules)), shapes: (Path | Shade)[] = [], groups = new Map<Mark, (Image | Path | Shade)[]>();
  content.items.forEach((i, k) => {
    if (i.hidden || i.kind === 'text' || lines.has(i)) return;
    const g = groupOf(i.mark);
    if (g) { let l = groups.get(g); if (!l) groups.set(g, l = []); l.push(i); return; }
    const seen = meet(i.box, page);
    if (seen[2] < seen[0] || seen[3] < seen[1]) return;
    if (i.kind === 'image') {
      const whole = boxOf(i.state.ctm, [0, 0, 1, 1]), cut = area(i.box) < 0.98 * area(whole);
      out.push({ id: `i${k}`, kind: 'image', box: i.box, corners: cut ? boxCorners(i.box) : imageCorners(i.state.ctm), items: [i], shapes: [], block: null, mark: null, back: area(seen) > 0.85 * size, order: k });
    } else shapes.push(i);
  });
  const total = new Map<Part, number>();
  for (const i of content.items) if (!i.hidden) for (let p: Part | undefined = i.part; p?.from; p = p.from.part) total.set(p, (total.get(p) ?? 0) + 1);
  for (const [m, items] of groups) out.push(make('g', items, order, size, m));
  for (const items of clusters(shapes, size)) { const t = make('s', items, order, size, null); out.push({ ...t, items: whole(items, total, order) }); }
  out.sort((a, b) => a.order - b.order);
  return out;
}

function make(prefix: string, items: (Image | Path | Shade)[], order: Map<PageItem, number>, page: number, mark: Mark | null): Thing {
  let box: Box | null = null;
  for (const i of items) box = join(box, i.box);
  const one = items.length === 1 ? items[0] : null;
  const corners = mark && one?.kind === 'image' ? imageCorners(one.state.ctm) : boxCorners(box!);
  return { id: `${prefix}${order.get(items[0])}`, kind: mark && items.every((i) => i.kind === 'image') ? 'image' : 'shape', box: box!, corners, items, shapes: items.filter((i) => i.kind !== 'image'), block: null, mark, back: !mark && (area(box!) > 0.85 * page && items.every((i) => i.kind === 'shade' || (i.kind === 'path' && i.fill)) || items.every(unseen)), order: order.get(items[items.length - 1])! };
}
/** Takes nested drawings in one piece when all of what they show belongs together. */
function whole(items: (Path | Shade)[], total: Map<Part, number>, order: Map<PageItem, number>): Movable[] {
  const count = new Map<Part, number>(), out: Movable[] = [], forms = new Map<Part, Form>();
  for (const i of items) for (let p: Part | undefined = i.part; p?.from; p = p.from.part) count.set(p, (count.get(p) ?? 0) + 1);
  if (!count.size) return items;
  for (const i of [...items].sort((a, b) => order.get(a)! - order.get(b)!)) {
    let top: Part | null = null;
    for (let p: Part | undefined = i.part; p?.from; p = p.from.part) if (count.get(p) === total.get(p)) top = p;
    if (!top) { out.push(i); continue; }
    const f = top.from!, full = i.kind === 'path' ? i.full : i.box, old = forms.get(top);
    if (old) { old.box = join(old.box, i.box); old.full = join(old.full, full); continue; }
    const form: Form = { kind: 'form', inner: top, part: f.part, level: f.level, start: f.start, end: f.end, state: f.state, mark: null, hidden: false, box: i.box, full };
    forms.set(top, form);
    out.push(form);
  }
  for (const f of forms.values()) { const p = f.inner.start.clip; if (p) f.full = meet(f.full, p.own); }
  return out;
}

const white = (c: number): boolean => c >> 16 >= 0xfd && ((c >> 8) & 255) >= 0xfd && (c & 255) >= 0xfd;
/** White on white, or completely see-through. */
export const unseen = (i: PageItem): boolean => i.kind === 'path' && (!i.fill || i.state.fillAlpha === 0 || (white(i.state.fill.rgb) && !i.state.fill.pattern)) && (!i.stroke || i.state.strokeAlpha === 0 || (white(i.state.stroke.rgb) && !i.state.stroke.pattern));

/** The places a shape really covers: its area when filled, only its lines when not. */
function pieces(i: Path | Shade): Box[] {
  if (i.kind === 'shade') return [i.box];
  if (!i.lines.length || i.fill) return [i.box];
  const out: Box[] = [], w = Math.max(0.3, (i.state.lineWidth * Math.sqrt(Math.abs(i.state.ctm[0] * i.state.ctm[3] - i.state.ctm[1] * i.state.ctm[2]))) / 2);
  for (const l of i.lines) {
    const step = Math.max(1, Math.ceil(l.length / 2 / 60));
    for (let k = 0; k + 2 < l.length; k += 2 * step) {
      let b: Box = [l[k], l[k + 1], l[k], l[k + 1]];
      for (let j = k + 2; j <= Math.min(l.length - 2, k + 2 * step); j += 2) b = join(b, [l[j], l[j + 1], l[j], l[j + 1]]);
      out.push(grow(b, w));
    }
  }
  return out.length ? out : [i.box];
}

/** Shapes that touch each other, or were stored as one drawing, belong together. */
function clusters(shapes: (Path | Shade)[], page: number): (Path | Shade)[][] {
  const n = shapes.length, parent = new Int32Array(n).map((_, i) => i);
  const root = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const unite = (a: number, b: number): void => { const x = root(a), y = root(b); if (x !== y) parent[Math.max(x, y)] = Math.min(x, y); };
  const wide = shapes.map((s) => (s.kind === 'shade' || s.fill) && area(s.box) > 0.5 * page), plain = shapes.map(unseen);
  // Stored as one drawing.
  const homes = new Map<unknown, number>();
  shapes.forEach((s, i) => {
    if (wide[i]) return;
    const f = figureOf(s.mark), key = f ?? (s.part.from ? s.part : null);
    if (!key) return;
    const h = homes.get(key);
    if (h === undefined) homes.set(key, i); else unite(h, i);
  });
  // A drawing that spreads over most of the page is more likely a page background with many parts.
  for (const [key, i] of homes) {
    let b: Box | null = null;
    const r = root(i), all: number[] = [];
    for (let k = 0; k < n; k++) if (root(k) === r) { b = join(b, shapes[k].box); all.push(k); }
    if (b && area(b) > 0.6 * page) for (const k of all) parent[k] = k;
    void key;
  }
  // Touching.
  const cell = 24, grid = new Map<string, { i: number; b: Box }[]>();
  let count = 0;
  for (let i = 0; i < n && count < 120_000; i++) {
    if (wide[i] || plain[i]) continue;
    for (const p of pieces(shapes[i])) {
      const b = grow(p, 0.6);
      count++;
      for (let x = Math.floor(b[0] / cell); x <= Math.floor(b[2] / cell); x++) for (let y = Math.floor(b[1] / cell); y <= Math.floor(b[3] / cell); y++) {
        const k = `${x},${y}`;
        let l = grid.get(k);
        if (!l) grid.set(k, l = []);
        for (const o of l) if (root(o.i) !== root(i) && o.b[0] <= b[2] && b[0] <= o.b[2] && o.b[1] <= b[3] && b[1] <= o.b[3]) unite(o.i, i);
        if (l.length < 400) l.push({ i, b });
      }
    }
  }
  const sets = new Map<number, (Path | Shade)[]>();
  shapes.forEach((s, i) => { const r = root(i); let l = sets.get(r); if (!l) sets.set(r, l = []); l.push(s); });
  return [...sets.values()];
}
