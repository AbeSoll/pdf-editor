// When a paragraph gets longer, what stands below it goes down: words, pictures, table rows, boxes to fill in.
// Boxes around the paragraph get longer with it. Page numbers and the like stay where they are.
import type { PageShape } from '../core/doc.ts';
import { area, boxOf, growth, ID, inside, invert, join, mul, tx, ty, type Box, type Mat } from '../core/matrix.ts';
import { emitText, replaceParts } from '../text/emit.ts';
import { cutFlow, linesOf, shiftLaid, type Flow, type Layout, type Walls } from '../text/flow.ts';
import { fromU, fromV, isBlank, looks, toU, toV, type Cell, type Frame, type TextBlock } from '../text/model.ts';
import { moveFlow } from '../text/session.ts';
import { copyThings, deleteThings, moveLines, moveThings } from './moves.ts';
import { shareOut, type Sheet, type Unit } from './over.ts';
import type { PageEdit } from './patch.ts';
import type { Movable, Path, Shade } from './read.ts';
import { cutRows, makeRoom, type Slab } from './room.ts';
import { unseen, type Thing } from './things.ts';

/** Where some lines of text are seen on the screen. */
export interface Ink { box: Box; /** Height of one line. */ line: number; lines: number; size: number }

/** The place the letters take up. Null when the text does not run level from left to right. */
export function inkOf(view: Mat, f: Frame, cells: readonly Cell[], lines: readonly { from: number; to: number; v: number }[], u0: number, u1: number): Ink | null {
  const k = growth(view) || 1, up = -f.flip * f.s, high = f.flip * f.c;
  if ((view[0] * f.c + view[2] * f.s) / k < 0.9998 || (view[1] * up + view[3] * high) / k > -0.9998 || !lines.length) return null;
  const tall = (n: number): number => {
    let s = 0;
    for (let i = lines[n].from; i < lines[n].to; i++) if (!isBlank(cells[i])) s = Math.max(s, looks(cells[i].style));
    const near = cells[lines[n].from] ?? cells[lines[n].from - 1] ?? cells[cells.length - 1];
    return (s || (near ? looks(near.style) : 10)) * k;
  };
  const a = lines[0], z = lines[lines.length - 1], first = tall(0), last = tall(lines.length - 1), at = (g: (m: Mat, x: number, y: number) => number, u: number, v: number): number => g(view, fromU(f, u, v), fromV(f, u, v));
  return { box: [at(tx, u0, a.v), at(ty, u0, a.v) - 0.75 * first, at(tx, u1, a.v), at(ty, u0, z.v) + 0.21 * last], line: 1.15 * Math.max(first, last), lines: lines.length, size: first };
}

/** A note, link or box to fill in. Those that ride go where the words under them go. */
export interface Extra { id: number; box: Box; rides: boolean }

/** One piece that can move or get longer by itself. */
interface Piece {
  /** Where it was, and where it is now. */
  was: Box;
  box: Box;
  kind: 'text' | 'solid' | 'across' | 'bar' | 'rect';
  item: Path | Shade | null;
  /** For text: which lines of it, and how high they are. */
  lines?: { from: number; to: number };
  /** How far its upper and lower ends went down. */
  up: number;
  down: number;
}
interface Group {
  thing: Thing | null;
  note: number;
  kind: 'text' | 'solid' | 'line';
  ink: Ink | null;
  pieces: Piece[];
  /** Made of straight lines and boxes only, so it can be taken apart. */
  loose: boolean;
  /** White on white: goes where the things under it go. */
  rides: boolean;
}

const piece = (box: Box, kind: Piece['kind'], item: Piece['item'] = null): Piece => ({ was: box, box, kind, item, up: 0, down: 0 });
/** One piece for every paragraph: the rows of a table may be read as one block of text for each column. */
function paragraphs(view: Mat, b: TextBlock, all: Ink): Piece[] {
  const out: Piece[] = [];
  let from = 0;
  b.lines.forEach((l, i) => {
    if (i < b.lines.length - 1 && b.cells[l.to]?.t !== '\n') return;
    const own = b.lines.slice(from, i + 1), ink = from || i < b.lines.length - 1 ? inkOf(view, b.frame, b.cells, own, Math.min(...own.map((x) => x.u0)), Math.max(...own.map((x) => x.u1))) ?? all : all;
    out.push({ ...piece(ink.box, 'text'), lines: { from, to: i + 1 } });
    from = i + 1;
  });
  return out;
}
const boxOfAll = (g: Group): Box => { let b: Box | null = null; for (const p of g.pieces) b = join(b, p.box); return b!; };
const NUMBER = /^[^\p{L}\d]*(?:\p{L}{1,12}\.?\s*)?(?:[a-z]{1,3}[-\u2013.])?(?:\d{1,4}|[ivxlc]{1,7})(?:\s*(?:\/|\||[-\u2013]|\p{L}{2,8})\s*\d{1,4})?[^\p{L}\d]*$/iu;
const FOOT = /\u00a9|copyright|confidential|www\.|https?:|@|\bpage\s*\d/i;

export class Below {
  /** Room that was missing at the end of the page. */
  short = 0;
  private readonly view: Mat;
  private readonly height: number;
  private readonly width: number;
  private readonly groups: Group[] = [];
  /** What stays at the bottom of the page, and what stood just as low before. */
  private readonly foot = new Set<Group>();
  private readonly low: Box[] = [];
  private readonly deep: Box[] = [];
  private margin = 0;
  private gap = 0;
  /** A frame around the whole page ends here. */
  private frame = Infinity;

  constructor(shape: PageShape, things: readonly Thing[], extras: readonly Extra[]) {
    this.view = shape.toView; this.height = shape.height; this.width = shape.width;
    for (const t of things) {
      const plain = t.shapes.length > 0 && t.shapes.every(unseen);
      if ((t.back && (!plain || area(t.box) > 0.85 * area(shape.box))) || t.block?.invisible) continue;
      const box = boxOf(this.view, t.box);
      if (this.beside(box)) continue;
      const g: Group = { thing: t, note: 0, kind: 'solid', ink: null, pieces: [], loose: false, rides: false };
      if (t.block) {
        const b = t.block;
        g.ink = b.vertical ? null : inkOf(this.view, b.frame, b.cells, b.lines, b.u0, b.u1);
        if (g.ink) g.kind = 'text';
        g.pieces = g.ink ? paragraphs(this.view, b, g.ink) : [piece(box, 'text')];
      } else {
        const apart = t.kind === 'shape' && !t.mark ? piecesOf(t, this.view) : null;
        g.pieces = apart ?? [piece(box, 'solid')];
        g.loose = !!apart;
        g.rides = plain;
        if (box[3] - box[1] <= 2.5 && box[2] - box[0] > 3 * (box[3] - box[1])) g.kind = 'line';
      }
      this.groups.push(g);
    }
    for (const x of extras) this.groups.push({ thing: null, note: x.id, kind: 'solid', ink: null, pieces: [piece(x.box, 'solid')], loose: false, rides: x.rides });
    this.findFoot();
  }

  /** Marks for cutting the paper stand next to it. Nobody sees them, and they stay there. */
  private beside(b: Box): boolean { return b[2] < 1 || b[0] > this.width - 1 || b[3] < 0.5 || b[1] > this.height - 0.5; }

  /** A frame around the whole page. Smaller ones get longer with what is in them. */
  private wholePage(b: Box): boolean { return b[3] - b[1] > 0.72 * this.height && b[3] > 0.88 * this.height; }

  /** Finds page numbers and small print at the bottom. */
  private findFoot(): void {
    const H = this.height, all = this.groups.filter((g) => !g.rides).map((g) => ({ g, box: boxOfAll(g), kind: g.kind, line: g.ink?.line ?? 0, lines: g.ink?.lines ?? 0 }));
    let left = 40, count = new Map<number, number>(), body = 0, most = 0;
    for (const { g, box } of all) if (g.ink) { left = Math.min(left, box[0]); const s = Math.round(g.ink.size * 2) / 2, n = (count.get(s) ?? 0) + g.thing!.block!.cells.length; count.set(s, n); if (n > most) { most = n; body = s; } }
    const margin = Math.max(18, Math.min(40, left)), rows = cutRows(all.filter((x) => x.box[1] >= 0.86 * H && x.box[3] - x.box[1] <= 60), 12), low: Slab[] = [];
    let rowsLeft = rows.length, near = Infinity, before = 0;
    while (rowsLeft) {
      const r = rows[rowsLeft - 1], y0 = Math.min(...r.map((x) => x.box[1])), y1 = Math.max(...r.map((x) => x.box[3])), line = Math.max(6, ...r.map((x) => x.line)), size = Math.max(0, ...r.map((x) => x.g.ink?.size ?? 0));
      const above = Math.max(0, ...all.filter((x) => !r.includes(x) && !this.foot.has(x.g) && x.box[3] <= y0 + 2).map((x) => x.box[3])), ruled = rows[rowsLeft - 2]?.every((x) => x.kind === 'line') && y0 - above < 1.5 * line;
      // Text that comes from above and ends beside it: this is a line like any other. So is one in a box that starts higher up.
      if (all.some((x) => !r.includes(x) && !this.foot.has(x.g) && x.box[1] < y0 - 1 && x.box[3] > y0 + 0.5 * line && (x.g.ink || (x.box[3] - x.box[1] < 0.5 * H && x.box[3] >= y1 - 2 && r.some((y) => y.g.ink && x.box[0] <= y.box[0] + 1 && x.box[2] >= y.box[2] - 1))))) break;
      // The last row of a table stands right below another one that looks the same.
      const words0 = r.filter((x) => x.g.ink), higher = all.filter((x) => x.g.ink && !r.includes(x) && x.box[3] <= y0 + 2 && x.box[3] > y0 - 1.6 * line);
      if (words0.filter((x) => higher.some((o) => Math.min(Math.abs(o.box[0] - x.box[0]), Math.abs(o.box[2] - x.box[2]), Math.abs(o.box[0] + o.box[2] - x.box[0] - x.box[2]) / 2) < 1)).length > 1) break;
      let score = y0 >= H - margin ? 2 : 0;
      if (r.every((x) => x.kind === 'line')) score += near - y1 < 2.5 * line ? 2 : 0;
      else {
        const words = r.map((x) => (x.g.thing?.block?.cells ?? []).map((c) => c.t).join('').trim()).filter(Boolean);
        if (words.some((w) => NUMBER.test(w))) score += 2;
        if (words.some((w) => FOOT.test(w))) score++;
        if (size && size <= 0.9 * body) score++;
        if (y0 - above >= 1.8 * line) score++;
        if (y0 >= H - 50) score++;
        if (ruled) score++;
        if (near - y1 < 1.2 * line) score++;
      }
      if (score < 2) break;
      for (const x of r) { this.foot.add(x.g); low.push(x); }
      near = y0; before = above; rowsLeft--;
    }
    this.margin = margin; this.gap = low.length ? Math.max(2, Math.min(5, near - before)) : 0;
    for (const x of low) this.low.push(x.box);
    for (const x of all) if (!this.foot.has(x.g) && x.box[3] > H - margin - (low.length ? 60 : 0) && x.box[3] - x.box[1] < 0.72 * H) this.deep.push(x.box);
  }
  /** The text that gets longer stands in the margin itself, so it may use a bit more of it. */
  private tight = false;
  /** It is a page number or small print itself. Then the others like it make way too, down to the end of the paper. */
  private free = false;
  private stays(g: Group): boolean { return this.foot.has(g) && !this.free; }
  private inMargin(g: Group): boolean { return g.ink!.box[3] > this.height - this.margin - 0.5 * g.ink!.line; }
  /** Things may go down to here: to the page number, or to the margin. Where something reached lower already, down to there. */
  readonly floor = (b: Box): number => {
    if (this.free) return this.height - 2;
    const meets = (o: Box): boolean => o[0] < b[2] + 6 && o[2] > b[0] - 6;
    let v = this.height - (this.tight ? Math.min(14, this.margin) : this.margin);
    for (const o of this.low) if (meets(o)) v = Math.min(v, o[1] - this.gap);
    for (const o of this.deep) if (meets(o)) v = Math.max(v, Math.min(o[3], this.height));
    return v;
  };

  /** How far a text can go to the left and right before it runs into a line, a picture or other words. As seen on the screen. */
  walls(block: TextBlock): Walls | null {
    const own = this.groups.find((g) => g.thing?.block === block);
    if (!own?.ink) return null;
    const b = own.ink.box, em = own.ink.size, slack = 0.35 * own.ink.line, now = { left: -Infinity, right: Infinity }, hard = { left: false, right: false };
    // Things that stand on the left or on the right, at the height of the text. Words close by are part of the same sentence.
    const stop = (x0: number, x1: number, y0: number, y1: number, line: boolean, least: number): void => {
      if (Math.min(y1, b[3]) - Math.max(y0, b[1]) < slack) return;
      if (x0 >= b[2] + least && (x0 < now.right || (x0 === now.right && line))) { now.right = x0; hard.right = line; }
      if (x1 <= b[0] - least && (x1 > now.left || (x1 === now.left && line))) { now.left = x1; hard.left = line; }
    };
    for (const g of this.groups) if (g !== own && !g.rides) for (const p of g.pieces) {
      const c = p.was;
      if (p.kind === 'bar') stop((c[0] + c[2]) / 2, (c[0] + c[2]) / 2, c[1], c[3], true, -1);
      else if (p.kind === 'rect') for (const x of [c[0], c[2]]) stop(x, x, c[1], c[3], true, -1);
      else if (p.kind !== 'across') stop(c[0], c[2], c[1], c[3], false, p.kind === 'text' ? 0.9 * em : 0);
    }
    const near = Math.max(1.5, Math.min(0.6 * em, hard.left ? b[0] - now.left : 0.3 * em));
    return { left: now.left + (hard.left ? near : 0.6 * em), right: now.right - (hard.right ? near : 0.6 * em), cell: hard.left && hard.right };
  }

  /** Small print at the end of the page: how far it may reach down, and how far it may go up when that is not enough. */
  foothold(block: TextBlock): { down: number; up: number } | null {
    const own = this.groups.find((g) => g.thing?.block === block);
    if (!own?.ink || !this.foot.has(own)) return null;
    const b = own.ink.box, touch = 0.3 * own.ink.line;
    let low = b[3], top = 0;
    for (const g of this.groups) if (g !== own && !g.rides) for (const { was: c, kind } of g.pieces) {
      if (this.beside(c) || c[0] > b[2] + 1 || c[2] < b[0] - 1) continue;
      if (c[1] >= b[3] - touch) low = Math.max(low, c[3]);
      else if (c[3] <= b[1] + touch) top = Math.max(top, c[3]);
      else if (kind === 'rect' && c[1] <= b[1] + 1) top = Math.max(top, c[1]);
    }
    return { down: Math.max(0, this.height - 3 - low), up: Math.max(0, b[1] - top - touch) };
  }

  /** Back to how it all was. */
  reset(): void { this.short = 0; this.frame = Infinity; for (const g of this.groups) for (const p of g.pieces) { p.box = p.was; p.up = p.down = 0; } }

  /** This paragraph takes up more or less room now: whatever has to make way for it moves. On an endless page nothing stops at the lower end. */
  push(block: TextBlock, now: Ink, endless = false): void {
    const own = this.groups.find((g) => g.thing?.block === block);
    if (!own?.ink) return;
    if (own.pieces.length > 1) own.pieces = [{ ...piece(own.ink.box, 'text'), up: own.pieces[0].up, down: own.pieces[0].up, box: boxOfAll(own) }];
    const me = own.pieces[0], old = me.box, unit = Math.max(6, own.ink.line);
    this.free = this.foot.has(own); this.tight = this.inMargin(own);
    me.box = [now.box[0], Math.min(old[1], now.box[1]), now.box[2], now.box[3]];
    let open: Box = [Math.min(old[0], now.box[0]), old[1], Math.max(old[2], now.box[2]), old[3]], by = now.box[3] - old[3];
    if (by <= 0.01) return;
    const level = old[3], mid = (old[1] + old[3]) / 2, cx = (old[0] + old[2]) / 2, groups = this.groups.filter((g) => g !== own && !g.rides && !this.stays(g));
    const around = (b: Box): boolean => b[0] <= cx && b[2] >= cx && b[1] <= old[1] + 0.5 * unit && b[3] >= level - 0.5 * unit;
    const boxes = new Map(groups.map((g) => [g, boxOfAll(g)]));

    // Boxes and tables around the paragraph are taken apart, and so are boxes that stand next to its own box.
    const apart = new Set<Group>(), frames: Box[] = [];
    for (const g of groups) if (g.loose && around(boxes.get(g)!)) { apart.add(g); for (const p of g.pieces) if (p.kind === 'rect' && around(p.box)) frames.push(p.box); }
    if (frames.length) for (const g of groups) if (g.loose && !apart.has(g) && g.pieces.some((p) => p.kind === 'rect' && frames.some((f) => Math.abs(f[1] - p.box[1]) <= 3 && Math.abs(f[3] - p.box[3]) <= 1.5))) apart.add(g);

    // A label in a drawing: the drawing stays as it is.
    let skip: Box | null = null;
    if (own.ink.lines === 1 && block.cells.length < 40) for (const g of groups) if (g.kind === 'solid' && !g.loose && g.thing?.kind === 'shape' && g.thing.shapes.length > 8 && around(boxes.get(g)!)) skip = join(skip, boxes.get(g)!);
    if (skip) { by = now.box[3] + 0.3 * unit - skip[3]; open = skip; if (by <= 0.01) return; }

    let frame = Infinity;
    const slabs: Slab[] = [], go: ((d: number) => void)[] = [], bars: Piece[] = [];
    const add = (s: Slab, list: readonly Piece[], lower = false): void => { slabs.push(s); go.push((d) => { for (const p of list) { if (!lower) p.up += d; p.down += d; } }); };
    const flat = (b: Box, kind: 'line' | 'edge', pad?: number): Slab => { const y = Math.max((b[1] + b[3]) / 2, level + 0.01); return { box: [b[0], y, b[2], y], kind, line: 0, lines: 0, pad }; };
    for (const g of groups) {
      const b = boxes.get(g)!, x = (b[0] + b[2]) / 2, y = (b[1] + b[3]) / 2;
      if (skip && x > skip[0] && x < skip[2] && y > skip[1] && y < skip[3]) continue;
      if (g.thing?.block && !g.ink && b[1] < mid) continue; // words that run upwards next to the others
      if (g.loose && g.pieces.every((p) => p.kind === 'bar') && b[1] < mid) { bars.push(...g.pieces.filter((p) => p.box[3] > level - 0.6 * unit)); continue; }
      if (!apart.has(g)) {
        if (x > old[0] && x < old[2] && y > old[1] && y < level - 0.1 * unit && !around(b)) continue; // lies in the paragraph
        if (g.ink) for (const p of g.pieces) add({ box: p.box, kind: 'text', line: g.ink.line, lines: p.lines ? p.lines.to - p.lines.from : g.ink.lines }, [p]);
        else add({ box: b, kind: g.kind, line: 0, lines: 0 }, g.pieces);
        continue;
      }
      for (const p of g.pieces) {
        const c = p.box;
        if (this.beside(p.was)) continue;
        if (p.kind === 'bar') { if (c[3] > level - 0.6 * unit) bars.push(p); }
        else if (p.kind === 'across') { if (c[3] >= level - 0.3 * unit) add(flat(c, 'line'), [p]); }
        else if (p.kind === 'rect' && c[1] < mid && c[3] >= level - 0.5 * unit) {
          if (!around(c)) add(flat([c[0], c[3], c[2], c[3]], 'line'), [p], true);
          else if (this.wholePage(c)) frame = Math.min(frame, Math.max(level, c[3] - 6));
          else add(flat([c[0], c[3], c[2], c[3]], 'edge', Math.max(1.5, Math.min(2.5 * unit, this.headroom(c, groups, old)))), [p], true);
        } else if (c[1] >= mid) add({ box: c, kind: 'solid', line: 0, lines: 0 }, [p]);
      }
    }

    const sides = [...bars.map((p) => ({ x: (p.box[0] + p.box[2]) / 2, y0: p.box[1], y1: p.box[3] })), ...frames.filter((b) => !this.wholePage(b)).flatMap((b) => [{ x: b[0], y0: b[1], y1: b[3] }, { x: b[2], y0: b[1], y1: b[3] }])];
    const { far, short } = makeRoom(slabs, sides, { box: open, by, line: unit, lines: own.ink.lines }, (b) => (endless ? Infinity : Math.min(frame, this.floor(b))));
    this.short = Math.max(this.short, short); this.frame = frame;

    // Upright lines go along at both ends.
    const end = (x: number, y: number): number => {
      let best = 0, least = 2.01;
      slabs.forEach((s, i) => { const d = Math.abs(s.box[1] - y); if ((s.kind === 'line' || s.kind === 'edge') && d < least && x > s.box[0] - 2 && x < s.box[2] + 2) { least = d; best = far[i]; } });
      if (least < 2.01) return best;
      const beside = (b: Box): boolean => x > b[0] - 60 && x < b[2] + 60;
      least = 1.2 * unit;
      slabs.forEach((s, i) => { const d = s.box[1] - y; if (d >= -0.4 * unit && d < least && beside(s.box)) { least = d; best = far[i]; } });
      if (least < 1.2 * unit) return best;
      let low = -Infinity, lower = -Infinity;
      const count = (b: Box, d: number): void => { if (beside(b) && b[3] <= y + 0.4 * unit && b[3] > y - 1.2 * unit) { low = Math.max(low, b[3]); lower = Math.max(lower, b[3] + d); } };
      count(old, by); slabs.forEach((s, i) => count(s.box, far[i]));
      return low > -Infinity ? lower - low : 0;
    };
    const ends = bars.map((p): [number, number] => { const x = (p.box[0] + p.box[2]) / 2; return [p.box[1] > level - 0.6 * unit ? end(x, p.box[1]) : 0, end(x, p.box[3])]; });
    far.forEach((d, i) => go[i](d));
    bars.forEach((p, i) => { p.up += ends[i][0]; p.down += Math.max(ends[i][0], ends[i][1]); });
    for (const g of groups) for (const p of g.pieces) p.box = [p.was[0], p.was[1] + p.up, p.was[2], p.was[3] + p.down];
  }

  /** The room between the upper edge of a box and the first words in it. */
  private headroom(c: Box, groups: readonly Group[], old: Box): number {
    let y = old[1];
    for (const g of groups) if (g.kind === 'text') for (const { box: b } of g.pieces) if (b[1] >= c[1] && b[3] <= c[3] && b[0] >= c[0] - 1 && b[2] <= c[2] + 1) y = Math.min(y, b[1]);
    return y - c[1];
  }

  /** Says shortly what moved, to see whether something is different. */
  get key(): string { let s = ''; for (const g of this.groups) for (const p of g.pieces) if (p.up || p.down) s += `${p.up.toFixed(2)}/${p.down.toFixed(2)},`; return s; }
  /** Things that lie on others go where those go. */
  private ride(g: Group): number { return g.rides ? this.under(g)?.up ?? 0 : g.pieces[0].up; }
  /** What it lies on, or what stands next to it. */
  private under(g: Group): Piece | null { let p = this.lies.get(g); if (p === undefined) this.lies.set(g, p = this.findUnder(g)); return p; }
  private readonly lies = new Map<Group, Piece | null>();
  private findUnder(g: Group): Piece | null {
    const b = boxOfAll(g), tall = 2.5 * (b[3] - b[1]) + 4; // these never move by themselves
    let best: Piece | null = null, most = 0, least = 60, around: Piece | null = null;
    for (const o of this.groups) if (!o.rides) for (const p of o.pieces) {
      if ((p.kind === 'rect' || p.kind === 'bar') && p.was[3] - p.was[1] > tall) { if (p.kind === 'rect' && inside(b, p.was, 1) && (!around || area(p.was) < area(around.was))) around = p; continue; }
      const a = p.was, w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]), size = w > 0 && h > 0 ? w * h * (p.kind === 'text' ? 4 : 1) : 0;
      if (size > most && (p.kind !== 'rect' || inside(a, b, 1))) { most = size; best = p; }
      if (!most) { const d = Math.max(0, -h) + 0.2 * Math.max(0, -w); if (d < least) { least = d; best = p; } }
    }
    return best ?? around;
  }
  /** Something white that showed nothing would now hide words that moved under it. */
  private hides(g: Group, d: number): boolean {
    const b = boxOfAll(g), now: Box = [b[0], b[1] + d, b[2], b[3] + d], meets = (x: Box, y: Box): boolean => Math.min(x[2], y[2]) - Math.max(x[0], y[0]) > 1 && Math.min(x[3], y[3]) - Math.max(x[1], y[1]) > 1;
    const under = this.groups.filter((o) => o.thing && !o.rides && o.thing.order < g.thing!.order);
    return under.some((o) => o.pieces.some((p) => meets(now, p.box) && !meets(b, p.was))) && !under.some((o) => o.pieces.some((p) => meets(b, p.was)));
  }

  /** Moves on the screen as moves on the page. */
  private readonly onPage = (t: Mat): Mat => mul(mul(this.view, t), invert(this.view) ?? ID);
  private readonly down = (d: number): Mat => { const m = this.onPage([1, 0, 0, 1, 0, d]); return [1, 0, 0, 1, m[4], m[5]]; };

  /** Writes it all into the page. */
  carryOut(edit: PageEdit): void { for (const g of this.groups) if (g.thing) this.write(edit, g, g.thing); }
  private write(edit: PageEdit, g: Group, thing: Thing): void {
    const { down } = this;
    if (g.rides) { const d = this.ride(g); if (this.hides(g, d)) deleteThings(edit, [thing]); else if (Math.abs(d) > 0.005) moveThings(edit, [thing], down(d)); return; }
    const d = g.pieces[0].up;
    if (g.pieces.every((p) => Math.abs(p.up - d) < 0.005 && Math.abs(p.down - d) < 0.005)) { if (Math.abs(d) > 0.005) moveThings(edit, [thing], down(d)); return; }
    if (thing.block) {
      const parts: { from: number; to: number; d: number }[] = [];
      for (const p of g.pieces) { const z = parts.at(-1); if (z && Math.abs(z.d - p.up) < 0.005) z.to = p.lines!.to; else parts.push({ ...p.lines!, d: p.up }); }
      moveLines(edit, thing.block, parts.map((p) => ({ from: p.from, to: p.to, t: down(p.d) })));
      return;
    }
    for (const [i, list] of itemsOf(g)) this.stretch(edit, i, list);
  }
  private stretch(edit: PageEdit, i: Path | Shade, list: readonly Piece[]): void {
    const d = list[0].up;
    if (list.every((p) => Math.abs(p.up - d) < 0.005 && Math.abs(p.down - d) < 0.005)) { if (Math.abs(d) > 0.005) edit.transform(i as Movable, this.down(d), true); return; }
    if (i.kind === 'path' && edit.reshape(i, this.bend(list))) return;
    edit.transform(i as Movable, this.squash(list[0]), true);
  }
  /** How far each point of an outline goes. `now` can change the height where it ends up. */
  private bend(list: readonly Piece[], now = (y: number): number => y): (x: number, y: number) => readonly [number, number] {
    const move = this.down(1);
    return (x, y) => {
      const sx = tx(this.view, x, y), sy = ty(this.view, x, y);
      let best = 0, least = Infinity;
      for (const p of list) { const b = p.was, off = Math.max(0, b[0] - sx, sx - b[2]) + Math.max(0, b[1] - sy, sy - b[3]); if (off < least - 1e-6) { least = off; best = sy < (b[1] + b[3]) / 2 || b[3] - b[1] < 1e-3 ? p.up : p.down; } }
      const v = now(sy + best) - sy;
      return [v * move[4], v * move[5]];
    };
  }
  private squash(p: Piece, y0 = p.was[1] + p.up, y1 = p.was[3] + p.down): Mat {
    const b = p.was, h = b[3] - b[1], k = h > 0.01 ? (y1 - y0) / h : 1;
    return this.onPage([1, 0, 0, k, 0, y0 - b[1] * k]);
  }

  /** The page is full: shares out what stands on it over this page and new ones. */
  share(own: Laid, block: TextBlock): Shared {
    const units: Place[] = [], me = this.groups.find((g) => g.thing?.block === block)!, unit = me.ink!.line, frames: [Group, Piece][] = [];
    const add = (g: Group, p: Piece, n: number, s: Slab): void => { units.push({ ...s, g, p, n, page: 0, moves: g === me || p.up > 0.01 }); };
    // Lines that stand close touch a little.
    const line = (g: Group, p: Piece, n: number, k: Ink, d: number): void => add(g, p, n, { box: [k.box[0], k.box[1] + d + 0.1 * k.line, k.box[2], k.box[3] + d - 0.08 * k.line], kind: 'text', line: k.line, lines: 1 });
    for (const g of this.groups) {
      if (g.rides || this.stays(g)) continue;
      const b = g.thing?.block, now = g.pieces[0];
      if (g === me) own.lay.lines.forEach((l, n) => { const k = inkOf(this.view, own.frame, own.flow.cells, [l], l.u[0] ?? l.end, l.end); if (k) line(g, now, n, k, 0); });
      else if (b && g.ink) for (const p of g.pieces) for (let n = p.lines!.from; n < p.lines!.to; n++) { const l = b.lines[n], k = inkOf(this.view, b.frame, b.cells, [l], l.u0, l.u1); if (k) line(g, p, n, k, p.up); }
      else if (!g.loose) add(g, now, 0, { box: boxOfAll(g), kind: g.kind, line: 0, lines: 0 });
      else for (const p of g.pieces) if (p.kind === 'rect' && p.box[3] - p.box[1] > 3.5 * unit) frames.push([g, p]); else if (p.kind !== 'bar' && !this.beside(p.was)) add(g, p, 0, { box: p.box, kind: p.kind === 'across' ? 'line' : 'solid', line: 0, lines: 0 });
    }
    // Large boxes are cut where the things in them are cut. Empty ones stay in one piece.
    frames.sort((a, b) => area(a[1].box) - area(b[1].box));
    for (const [g, p] of frames) if (!units.some(({ box: b }) => inside([(b[0] + b[2]) / 2, (b[1] + b[3]) / 2, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2], p.box))) add(g, p, 0, { box: p.box, kind: 'solid', line: 0, lines: 0 });
    const start = Math.max(24, Math.min(0.12 * this.height, ...units.map((u) => u.box[1]))), pages = shareOut(units, (b) => Math.min(this.frame, this.floor(b)), start, this.height - Math.max(28, this.margin), 0.2 * this.height);
    const byGroup = new Map<Group, Place[]>(), byPiece = new Map<Piece, Place[]>(), into = <K>(m: Map<K, Place[]>, k: K, u: Place): void => { const l = m.get(k); if (l) l.push(u); else m.set(k, [u]); };
    for (const u of units) { into(byGroup, u.g, u); into(byPiece, u.p, u); }
    return { me, units, pages, byGroup, byPiece };
  }
  /** On which page something ends up, and how far down it goes there. */
  private goal(g: Group, s: Shared | null): Goal {
    if (!s) return { page: 0, d: this.ride(g) };
    const at = (u: Place | undefined, d: number): Goal => (u ? { page: u.page, d: u.p.up + s.pages[u.page].add } : { page: 0, d });
    if (!g.rides) return at(s.byGroup.get(g)?.[0], g.pieces[0].up);
    const p = this.under(g), near = p && s.byPiece.get(p), mid = (g.pieces[0].was[1] + g.pieces[0].was[3]) / 2, off = (u: Place): number => Math.abs((u.box[1] + u.box[3]) / 2 - u.p.up - mid);
    return at(near?.reduce((a, b) => (off(b) < off(a) ? b : a)), p?.up ?? 0);
  }
  /** Where the notes, links and boxes to fill in go. Those that stay are left out. */
  goals(s: Shared | null): Map<number, Goal> {
    const out = new Map<number, Goal>();
    for (const g of this.groups) if (!g.thing) { const at = this.goal(g, s); if (at.page || Math.abs(at.d) > 0.005) out.set(g.note, at); }
    return out;
  }

  /** Writes it onto this page and new ones. `sheet` gives the page to write on, 0 is this one; without an answer that part is left out. So is the text itself when it is not given: it is still being typed then, and drawn on top. */
  carryOver(s: Shared, own: Laid | null, block: TextBlock, sheet: (n: number) => PageEdit | null): void {
    const { me, units, pages, byGroup, byPiece } = s, last = pages.length - 1, first = sheet(0)!, shift = (u: Place): number => u.p.up + pages[u.page].add;

    /** The part of a frame, or of an upright line, that is seen on a page. */
    const seen = (p: Piece, n: number): [number, number] | null => {
      const y0 = p.was[1] + p.up, y1 = p.was[3] + p.down, s = pages[n];
      let high = s.from, low = -Infinity; // where the first and the last thing next to it end
      if (last) for (const u of units) if (u.page === n && u.box[0] < p.box[2] + 60 && u.box[2] > p.box[0] - 60) { high = Math.min(high, u.box[1] - 0.1 * u.line); low = Math.max(low, u.box[3] + 0.08 * u.line); }
      const from = n ? (s.ruled ? s.from : high - 4) : -Infinity, to = n === last ? Infinity : pages[n + 1].ruled ? s.to : low + 4;
      return y0 < to - 1 && y1 > from + 1 ? [from, to] : null;
    };
    for (const g of this.groups) {
      const { thing } = g, mine = byGroup.get(g) ?? [];
      if (!thing) continue;
      if (g === me) {
        if (!own) continue;
        const runs = joined(mine, (u) => pages[u.page].add), part = (r: (typeof runs)[number]) => {
          const t = this.down(r.d), c = cutFlow(own.flow, own.lay, r.from, r.to), m = moveFlow(c.flow, own.frame, t);
          return { flow: m.flow, frame: m.frame, lay: shiftLaid(c.lay, toU(m.frame, t[4], t[5]), toV(m.frame, t[4], t[5])) };
        };
        replaceParts(first, block, runs.filter((r) => !r.page).map(part));
        for (const r of runs) { const e = r.page ? sheet(r.page) : null; if (e) { const x = part(r); e.insert(e.end(), emitText(e, e.end(), x.frame, x.flow, x.lay)); } }
        continue;
      }
      if (this.stays(g)) {
        // Long text that is still being typed runs over the page number for a while.
        const b = boxOfAll(g);
        if (!own && units.some((u) => u.g === me && u.page && u.box[0] < b[2] && u.box[2] > b[0] && u.box[1] < b[3] && u.box[3] > b[1])) deleteThings(first, [thing]);
        continue;
      }
      if (g.rides) {
        const { page, d } = this.goal(g, s);
        if (page || this.hides(g, d)) deleteThings(first, [thing]); else if (Math.abs(d) > 0.005) moveThings(first, [thing], this.down(d));
        continue;
      }
      if (g.loose) {
        for (const [i, list] of itemsOf(g)) {
          const on = new Set<number>(), ends = new Map<Piece, ([number, number] | null)[]>();
          for (const p of list) {
            const u = byPiece.get(p)?.[0];
            const parts = pages.map((s, n): [number, number] | null => (u ? (u.page === n || (n && u.page === n - 1 && s.ruled && p.kind === 'across' && u.box[1] >= s.from - 0.5 && u.box[1] <= s.from + 2.5) ? [-Infinity, Infinity] : null) : seen(p, n)));
            ends.set(p, parts); parts.forEach((x, n) => { if (x) on.add(n); });
          }
          if (on.size === 1 && on.has(0)) { this.stretch(first, i, list); continue; }
          for (const n of on) {
            const e = sheet(n);
            if (!e) continue;
            const at = e.end(), { add: d } = pages[n], s = pages[n], from = n ? s.from : -Infinity, to = n === last ? Infinity : s.to;
            if (i.kind === 'path') {
              // Lines that are on another page now fall together with the edge of this one.
              const here = list.filter((p) => ends.get(p)![n]), lo = Math.max(from, Math.min(...here.map((p) => ends.get(p)![n]![0]))), hi = Math.min(to + 4, Math.max(...here.map((p) => ends.get(p)![n]![1])));
              const by = this.bend(list, (y) => Math.max(lo, Math.min(hi, y)) + d);
              if (n) e.insert(at, e.copyOf(at, i, ID, by)); else e.reshape(i, by);
            } else {
              const p = list[0], z = ends.get(p)![n]!, t = this.squash(p, Math.max(p.was[1] + p.up, z[0]) + d, Math.min(p.was[3] + p.down, z[1]) + d);
              if (n) e.insert(at, e.copyOf(at, i as Movable, t)); else e.transform(i as Movable, t, true);
            }
          }
          if (!on.has(0)) first.deleteItem(i);
        }
        continue;
      }
      if (thing.block && g.ink) {
        const b = thing.block, runs = joined(mine, shift);
        if (runs.every((r) => !r.page)) { this.write(first, g, thing); continue; }
        moveLines(first, b, runs.filter((r) => !r.page).map((r) => ({ from: r.from, to: r.to, t: this.down(r.d) })));
        for (const r of runs) { const e = r.page ? sheet(r.page) : null; if (e) copyThings(e, [{ ...thing, block: r.from || r.to < b.lines.length ? linesOf(b, r.from, r.to) : b }], this.down(r.d)); }
        continue;
      }
      const { page, d } = this.goal(g, s);
      if (page) { const e = sheet(page); if (e) copyThings(e, [thing], this.down(d)); deleteThings(first, [thing]); }
      else if (Math.abs(d) > 0.005) moveThings(first, [thing], this.down(d));
    }
  }
}

/** On which page something is now, and how far down it went. */
export interface Goal { page: number; d: number }
/** What stands where when one page has become several. */
export interface Shared { me: Group; units: Place[]; pages: Sheet[]; byGroup: Map<Group, Place[]>; byPiece: Map<Piece, Place[]> }
/** The edited text as it stands now. */
export interface Laid { flow: Flow; frame: Frame; lay: Layout }
interface Place extends Unit { g: Group; p: Piece; n: number }
/** Lines that go to the same place together. */
function joined(units: readonly Place[], shift: (u: Place) => number): { from: number; to: number; page: number; d: number }[] {
  const out: { from: number; to: number; page: number; d: number }[] = [];
  for (const u of units) { const d = shift(u), z = out.at(-1); if (z && z.page === u.page && Math.abs(z.d - d) < 0.005) z.to = u.n + 1; else out.push({ from: u.n, to: u.n + 1, page: u.page, d }); }
  return out;
}
function itemsOf(g: Group): Map<Path | Shade, Piece[]> {
  const items = new Map<Path | Shade, Piece[]>();
  for (const p of g.pieces) if (p.item) { const l = items.get(p.item); if (l) l.push(p); else items.set(p.item, [p]); }
  return items;
}

/** Takes a table or a box apart into its lines and boxes. Null when it is a drawing with other shapes in it. */
function piecesOf(t: Thing, view: Mat): Piece[] | null {
  const out: Piece[] = [];
  let odd = 0;
  for (const s of t.shapes) {
    if (s.kind === 'shade') { const b = boxOf(view, s.box); if (t.shapes.length > 1 && b[3] - b[1] < 4) odd++; out.push(piece(b, 'rect', s)); continue; }
    if (!s.lines.length) return null;
    for (const l of s.lines) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      const p: [number, number][] = [];
      for (let i = 0; i < l.length; i += 2) { const x = tx(view, l[i], l[i + 1]), y = ty(view, l[i], l[i + 1]); p.push([x, y]); x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      const w = x1 - x0, h = y1 - y0, box: Box = [x0, y0, x1, y1], slim = s.fill ? 2.5 : 1.2;
      if (h <= slim && w > 2 * h) { out.push(piece(box, 'across', s)); continue; }
      if (w <= slim && h > 2 * w) { out.push(piece(box, 'bar', s)); continue; }
      // A box, perhaps with round corners: between its ends there are only upright lines.
      const r = Math.min(0.35 * h, 30), end = (y: number): number => (y <= y0 + r ? 0 : y >= y1 - r ? 1 : 2);
      let straight = true;
      for (let i = 0; i < p.length && straight; i++) { const a = p[i], b = p[(i + 1) % p.length]; if (end(a[1]) === 2 || (end(a[1]) !== end(b[1]) && Math.abs(a[0] - b[0]) > 0.5)) straight = false; }
      if (straight) out.push(piece(box, 'rect', s));
      else { if (w > 40 || h > 40) return null; odd++; out.push(piece(box, 'solid', s)); }
      if (out.length > 4000) return null;
    }
  }
  return out.length && odd <= 0.15 * out.length ? out : null;
}
