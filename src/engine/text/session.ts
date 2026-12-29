// Editing one block of text: cursor, selection, typing, looks, and its own undo.
import { isBold, isItalic, shownSize, Typist, type StyleChange } from './typing.ts';
import { flowOf, layOut, onPaper, type Flow, type LaidLine, type Layout, type Walls } from './flow.ts';
import type { Box, Mat } from '../core/matrix.ts';
import { shownName } from '../fonts/library.ts';
import { fromU, fromV, isBlank, looks, paraAt, style, toU, toV, type Align, type Cell, type Frame, type ParaShape, type Rule, type Style, type TextBlock } from './model.ts';

/** The cursor (f) and the other end of the selection (a), counted in letters. */
interface Sel { a: number; f: number; /** At the end of a full line instead of the start of the next. */ late: boolean }
interface Moment { flow: Flow; frame: Frame; sel: Sel; /** How far the text went up because the paper ends below it. Null when it was dragged. */ lift: number | null }
/** The lowest line of a text may get down to v. After that the text goes up, but no further than this. */
export interface Foothold { v: number; up: number }

export type Move = 'left' | 'right' | 'up' | 'down' | 'home' | 'end' | 'top' | 'bottom' | 'wordLeft' | 'wordRight';

export type Command =
  | { do: 'insert'; text: string }
  /** A word that is still being put together by the keyboard: it replaces what it was before. */
  | { do: 'compose'; text: string; done: boolean }
  | { do: 'delete'; unit: 'back' | 'forward' | 'wordBack' | 'wordForward' | 'lineBack' }
  | { do: 'move'; to: Move; extend: boolean }
  | { do: 'select'; from: number; to: number }
  | { do: 'all' }
  | { do: 'point'; x: number; y: number; extend: boolean; unit: 'letter' | 'word' | 'paragraph' }
  | { do: 'style'; change: StyleChange }
  | { do: 'align'; align: Align }
  | { do: 'spacing'; lead: number }
  | { do: 'width'; left: number; right: number }
  | { do: 'shift'; dx: number; dy: number }
  | { do: 'undo' }
  | { do: 'redo' };

export interface LineView { from: number; to: number; soft: boolean; v: number; up: number; down: number; u: number[]; end: number }
export interface LookView {
  family: string | null;
  size: number | null;
  bold: boolean | null;
  italic: boolean | null;
  under: boolean | null;
  strike: boolean | null;
  color: number | null;
  align: Align;
  lead: number;
}
export interface TextView {
  frame: Frame;
  lines: LineView[];
  /** Selection: other end, cursor. */
  a: number;
  f: number;
  /** The cursor as a line on the page: x0, y0, x1, y1. */
  caret: number[];
  /** Edges of the text along and across the line. */
  left: number; right: number; top: number; bottom: number;
  /** Lines wrap at this width. */
  wraps: boolean;
  look: LookView;
  /** The selected words. */
  picked: string;
  length: number;
  canUndo: boolean;
  canRedo: boolean;
  changed: boolean;
}

const LETTER = /[\p{L}\p{N}]/u, PICTURE = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u;

export class TextSession {
  /** The text on the page, or null for new text. */
  readonly block: TextBlock | null;
  private readonly typist: Typist;
  private readonly start: Moment;
  private past: Moment[] = [];
  private future: Moment[] = [];
  private now: Moment;
  private laid: Layout | null = null;
  /** Look of new text that has no letters yet. */
  private readonly first: Style | null = null;
  /** Look for the next letter when bold, colour and so on were changed without a selection. */
  private next: Style | null = null;
  /** Wanted place along the line while moving up and down. */
  private keepU: number | null = null;
  private lastKind = '';
  /** Characters no font could show, since the last look. */
  missing: string[] = [];

  private readonly hold: Foothold | null;

  constructor(typist: Typist, source: TextBlock | { frame: Frame; flow: Flow; look: Style }, page: Box, walls?: Walls, hold: Foothold | null = null) {
    this.typist = typist; this.hold = hold;
    if ('flow' in source) { this.block = null; this.now = { flow: onPaper(source.flow, source.frame, page), frame: source.frame, sel: { a: 0, f: 0, late: false }, lift: 0 }; this.next = this.first = source.look; }
    else { this.block = source; this.now = { flow: onPaper(flowOf(source), source.frame, page, walls), frame: source.frame, sel: { a: 0, f: 0, late: false }, lift: 0 }; }
    this.start = this.now;
  }

  get flow(): Flow { return this.now.flow; }
  get frame(): Frame { return this.now.frame; }
  get layout(): Layout { return (this.laid ??= layOut(this.now.flow)); }
  get changed(): boolean { return this.now.flow !== this.start.flow || this.now.frame !== this.start.frame; }
  /** How far it went up by itself. */
  get lift(): number { return this.now.lift ?? 0; }
  get empty(): boolean { return !this.now.flow.cells.some((c) => c.code); }

  async run(c: Command): Promise<void> {
    if (c.do !== 'move' || (c.to !== 'up' && c.to !== 'down')) this.keepU = null;
    if (c.do !== 'compose') this.open = null;
    switch (c.do) {
      case 'insert': return this.insert(c.text);
      case 'compose': return this.compose(c.text, c.done);
      case 'delete': return this.remove(c.unit);
      case 'move': this.move(c.to, c.extend); break;
      case 'select': this.select(c.from, c.to); break;
      case 'all': this.select(0, this.flow.cells.length); break;
      case 'point': this.point(c.x, c.y, c.extend, c.unit); break;
      case 'style': return this.restyle(c.change);
      case 'align': this.align(c.align); break;
      case 'spacing': this.set({ ...this.flow, lead: Math.max(0.5, c.lead) * this.flow.base, free: true }, this.now.sel, 'spacing'); break;
      case 'width': this.width(c.left, c.right); break;
      case 'shift': this.set(shiftFlow(this.flow, toU(this.frame, c.dx, c.dy), toV(this.frame, c.dx, c.dy)), this.now.sel, 'shift'); break;
      case 'undo': this.step(this.past, this.future); break;
      case 'redo': this.step(this.future, this.past); break;
    }
    if (c.do === 'move' || c.do === 'select' || c.do === 'all' || c.do === 'point') { this.next = null; this.lastKind = ''; }
  }

  // ---- Changing ----------------------------------------------------------------

  private set(flow: Flow, sel: Sel, kind: string): void {
    // Letters typed one after the other are undone together, word by word.
    if (!(kind && kind === this.lastKind && this.past.length)) this.past.push(this.now);
    if (this.past.length > 500) this.past.shift();
    this.future = [];
    this.lastKind = kind;
    let { lift } = this.now;
    if (kind === 'shift') lift = null;
    else if (this.hold && lift !== null) {
      const last = layOut(flow).lines.at(-1), up = last ? Math.min(this.hold.up, Math.max(0, this.hold.v - last.v + lift)) : 0;
      flow = shiftFlow(flow, 0, up - lift); lift = up;
    }
    this.now = { flow, frame: this.now.frame, sel, lift };
    this.laid = null;
  }
  private step(from: Moment[], to: Moment[]): void {
    const m = from.pop();
    if (!m) return;
    to.push(this.now);
    this.now = m; this.laid = null; this.next = null; this.lastKind = '';
  }

  private get range(): [number, number] { const { a, f } = this.now.sel; return a < f ? [a, f] : [f, a]; }

  private splice(from: number, to: number, cells: Cell[]): Flow {
    const f = this.flow, all = f.cells;
    let tail = all.slice(to), para = f.para;
    const firstBreak = all.slice(from, to).find((c) => c.t === '\n');
    if (firstBreak) { // paragraphs grow together: the shape of the first one stays
      const shape = firstBreak.para ?? f.para, i = tail.findIndex((c) => c.t === '\n');
      if (i < 0) para = shape; else tail = tail.map((c, k) => (k === i ? { ...c, para: shape } : c));
    }
    const shape: ParaShape = firstBreak ? firstBreak.para ?? f.para : paraAt(all, from, f.para);
    let first = true;
    const fresh = cells.map((c) => { if (c.t !== '\n') return c; const s = first ? shape : { first: shape.first, left: shape.left }; first = false; return { ...c, para: s }; });
    return { ...f, cells: [...all.slice(0, from), ...fresh, ...tail], para };
  }

  /** The look a letter typed at a place gets. */
  private lookAt(i: number): Style {
    if (this.next) return this.next;
    const c = this.flow.cells, before = i > 0 && c[i - 1].t !== '\n' ? i - 1 : -1;
    let k = before >= 0 ? before : i < c.length ? i : i - 1;
    if (k < 0) return this.start.flow.cells[0]?.style ?? this.first!;
    // After a little picture, go on with the look of the nearest letter.
    if (PICTURE.test(c[k].t)) for (let d = 1; d < 40; d++) { const n = [k - d, k + d].find((x) => LETTER.test(c[x]?.t ?? '')); if (n !== undefined) { k = n; break; } }
    // After a letter that had to come from another font, go on with the font of the text around it.
    const s = Typist.wanted(c[k].style);
    if (this.typist.shelf.faceOf(s.fontObj)) for (let d = 1; d < 12; d++) {
      for (const n of [k - d, k + d]) {
        const o = c[n]?.style, w = o && Typist.wanted(o);
        if (w && !this.typist.shelf.faceOf(w.fontObj) && isBold(w) === isBold(s) && isItalic(w) === isItalic(s) && Math.abs(looks(w) - looks(s)) < 0.03 * looks(s) && w.fill.rgb === s.fill.rgb && w.rise === s.rise) return w;
      }
    }
    return s;
  }

  private async insert(text: string): Promise<void> {
    const [from, to] = this.range, look = this.lookAt(from === to ? from : Math.min(from + 1, to));
    const all = this.flow.cells;
    let near: Cell | undefined;
    for (let d = 0; d < 40 && !near; d++) for (const c of [all[from - d], all[from + d]]) if (c && c.t === ' ' && !c.code && c.w > 0 && c.w < 0.6 * looks(look) && c.style === look) { near = c; break; }
    const { cells, missing } = await this.typist.cells(text, look, near);
    this.missing.push(...missing);
    if (!cells.length && from === to) return;
    const one = (cells.length === 1 && from === to) || this.open !== null, kind = one ? (isBlank(cells[0]) ? 'blank' : cells[0].t === '\n' ? '' : 'type') : '';
    // A word and the blank after it belong together.
    if (kind === 'blank' && this.lastKind === 'type') this.lastKind = 'blank';
    this.set(this.splice(from, to, cells), { a: from + cells.length, f: from + cells.length, late: false }, kind);
    this.next = null;
  }

  /** Where the unfinished word starts. */
  private open: number | null = null;
  private async compose(text: string, done: boolean): Promise<void> {
    if (this.open !== null) { const f = this.now.sel.f, style = this.open < f ? this.flow.cells[this.open].style : null; this.now = { ...this.now, sel: { a: this.open, f, late: false } }; if (style) this.next = Typist.wanted(style); }
    const from = this.range[0];
    if (text) await this.insert(text); else if (this.range[0] !== this.range[1]) this.remove('back');
    this.lastKind = 'type';
    this.open = done ? null : from;
  }

  private remove(unit: 'back' | 'forward' | 'wordBack' | 'wordForward' | 'lineBack'): void {
    let [from, to] = this.range;
    if (from === to) {
      const n = this.flow.cells.length;
      if (unit === 'back') from = Math.max(0, from - 1);
      else if (unit === 'forward') to = Math.min(n, to + 1);
      else if (unit === 'wordBack') from = this.word(from, -1);
      else if (unit === 'wordForward') to = this.word(to, 1);
      else from = this.line(from, false).from;
    }
    if (from === to) return;
    this.next = this.lookAt(from + 1);
    const style = this.next;
    this.set(this.splice(from, to, []), { a: from, f: from, late: false }, unit === 'back' || unit === 'forward' ? unit : '');
    this.next = style;
  }

  private async restyle(change: StyleChange): Promise<void> {
    const [from, to] = this.range, f = this.flow;
    if (from === to) { this.next = await this.typist.change(Typist.wanted(this.lookAt(from)), change); if (f.cells.length) return; }
    const cells = f.cells, whole = from === 0 && to === cells.length;
    if (!cells.length) return;
    const fresh = await this.typist.restyle(cells.slice(from, to), change);
    let next: Flow = { ...f, cells: [...cells.slice(0, from), ...fresh, ...cells.slice(to)] };
    if (whole && (change.size !== undefined || change.scale !== undefined)) {
      const base = Math.max(1, ...fresh.filter((c) => !isBlank(c) && c.t !== '\n').map((c) => looks(c.style))), k = base / f.base;
      next = { ...next, base, lead: f.lead * k, free: true };
    }
    this.set(next, this.now.sel, '');
  }

  private align(align: Align): void {
    const f = this.flow;
    if (f.align === align) return;
    const l = this.layout, left = f.right === null ? l.u0 : f.left, right = f.right ?? l.u1;
    this.set({ ...f, align, left, right: f.right ?? (align === 'justify' ? right : f.lines.length || f.cells.some((c) => c.t === '\n') ? right : null), axis: align === 'center' ? (left + right) / 2 : right, free: true }, this.now.sel, '');
  }

  private width(left: number, right: number): void {
    const f = this.flow, min = 1.2 * f.base;
    if (right - left < min) right = left + min;
    this.set({ ...f, left, right, axis: f.align === 'center' ? (left + right) / 2 : right, free: true }, this.now.sel, 'width');
  }

  // ---- Cursor ------------------------------------------------------------------

  private select(a: number, f: number): void {
    const n = this.flow.cells.length, clamp = (x: number): number => Math.max(0, Math.min(n, x));
    this.now = { ...this.now, sel: { a: clamp(a), f: clamp(f), late: false } };
  }
  private line(p: number, late: boolean): LaidLine {
    const l = this.layout.lines;
    for (let i = 0; i < l.length; i++) if (p >= l[i].from && (p < l[i].to || (p === l[i].to && (late || !l[i].soft || i === l.length - 1)))) return l[i];
    return l[l.length - 1];
  }
  private at(l: LaidLine, p: number): number { return p < l.to ? l.u[p - l.from] : l.end; }
  private lastSpot(l: LaidLine): Pick<Sel, 'f' | 'late'> {
    if (l.soft && l.to > l.from && isBlank(this.flow.cells[l.to - 1])) return { f: l.to - 1, late: false };
    return { f: l.to, late: l.soft };
  }

  private move(to: Move, extend: boolean): void {
    const s = this.now.sel, n = this.flow.cells.length;
    let f = s.f, late = false;
    if (!extend && s.a !== s.f && (to === 'left' || to === 'right')) f = to === 'left' ? Math.min(s.a, s.f) : Math.max(s.a, s.f);
    else switch (to) {
      case 'left': f = Math.max(0, f - 1); break;
      case 'right': f = Math.min(n, f + 1); break;
      case 'wordLeft': f = this.word(f, -1); break;
      case 'wordRight': f = this.word(f, 1); break;
      case 'home': f = this.line(f, s.late).from; break;
      case 'end': ({ f, late } = this.lastSpot(this.line(f, s.late))); break;
      case 'top': f = 0; break;
      case 'bottom': f = n; break;
      case 'up': case 'down': {
        const lines = this.layout.lines, i = lines.indexOf(this.line(f, s.late)), u = this.keepU ?? this.at(lines[i], f), j = i + (to === 'up' ? -1 : 1);
        this.keepU = u;
        if (j < 0) f = 0; else if (j >= lines.length) f = n; else ({ f, late } = this.near(lines[j], u));
      }
    }
    this.now = { ...this.now, sel: { a: extend ? s.a : f, f, late } };
  }

  /** The gap between letters closest to a place in a line. */
  private near(l: LaidLine, u: number): Pick<Sel, 'f' | 'late'> {
    let f = l.from;
    while (f < l.to) { const a = l.u[f - l.from], b = f + 1 < l.to ? l.u[f + 1 - l.from] : l.end; if (u < (a + b) / 2) break; f++; }
    if (f === l.to) return this.lastSpot(l);
    return { f, late: false };
  }
  private point(x: number, y: number, extend: boolean, unit: 'letter' | 'word' | 'paragraph'): void {
    const u = toU(this.frame, x, y), v = toV(this.frame, x, y);
    let best: LaidLine | null = null, dist = Infinity;
    for (const l of this.layout.lines) { const { up, down } = this.reach(l), d = v > l.v + up ? v - l.v - up : v < l.v + down ? l.v + down - v : 0; if (d < dist) { dist = d; best = l; } }
    if (!best) return;
    const p = this.near(best, u), s = this.now.sel;
    if (unit === 'letter') { this.now = { ...this.now, sel: { a: extend ? s.a : p.f, f: p.f, late: p.late } }; return; }
    let from: number, to: number;
    const c = this.flow.cells;
    if (unit === 'paragraph') { from = to = p.f; while (from > 0 && c[from - 1].t !== '\n') from--; while (to < c.length && c[to].t !== '\n') to++; }
    else { // the letter under the pointer, not the nearest gap
      let i = p.f;
      if (i > best.from && (i >= best.to || u < best.u[i - best.from])) i--;
      const k = kind(c[i]);
      from = i; to = Math.min(c.length, i + 1);
      while (from > 0 && c[from - 1].t !== '\n' && kind(c[from - 1]) === k) from--;
      while (to < c.length && c[to].t !== '\n' && kind(c[to]) === k) to++;
    }
    if (extend) { const a = Math.min(s.a, s.f), b = Math.max(s.a, s.f); this.now = { ...this.now, sel: from < a ? { a: b, f: from, late: false } : { a, f: to, late: false } }; } else this.now = { ...this.now, sel: { a: from, f: to, late: false } };
  }

  private word(p: number, dir: -1 | 1): number {
    const c = this.flow.cells;
    const at = (i: number): number => (dir < 0 ? i - 1 : i), ok = (i: number): boolean => (dir < 0 ? i > 0 : i < c.length);
    if (!ok(p)) return p;
    if (c[at(p)].t === '\n') return p + dir;
    if (dir > 0) { const k = kind(c[p]); while (ok(p) && c[p].t !== '\n' && kind(c[p]) === k && k !== 0) p++; while (ok(p) && kind(c[p]) === 0 && c[p].t !== '\n') p++; return p; }
    while (ok(p) && kind(c[p - 1]) === 0 && c[p - 1].t !== '\n') p--;
    if (!ok(p) || c[p - 1].t === '\n') return p;
    const k = kind(c[p - 1]);
    while (ok(p) && c[p - 1].t !== '\n' && kind(c[p - 1]) === k) p--;
    return p;
  }

  // ---- What it looks like ---------------------------------------------------------

  private reach(l: LaidLine): { up: number; down: number } {
    const c = this.flow.cells;
    let up = 0, down = 0;
    for (let k = l.from; k < l.to; k++) { const s = c[k].style, h = looks(s); up = Math.max(up, h * s.font.ascent + Math.max(0, s.rise)); down = Math.min(down, h * s.font.descent + Math.min(0, s.rise)); }
    if (!up) { const s = this.lookAt(l.from), h = looks(s); up = h * s.font.ascent; down = h * s.font.descent; }
    return { up, down };
  }

  /** Text of some letters, for copying. */
  text(from: number, to: number): string {
    const l = this.layout, c = this.flow.cells;
    let t = '';
    for (let i = from; i < to; i++) if (!c[i].split) t += c[i].t; else if (l.lines.some((x) => x.soft && x.to === i + 1) && i === to - 1) t += c[i].t;
    return t;
  }

  view(): TextView {
    const { sel, frame, flow } = this.now, lay = this.layout, [from, to] = this.range;
    const lines = lay.lines.map((l): LineView => ({ from: l.from, to: l.to, soft: l.soft, v: l.v, ...this.reach(l), u: l.u, end: l.end }));
    const line = this.line(sel.f, sel.late), u = this.at(line, sel.f), s = this.lookAt(sel.f), h = looks(s);
    const up = line.v + s.rise + h * s.font.ascent, down = line.v + s.rise + h * s.font.descent;
    const sideways = flow.align === 'center' || flow.align === 'right';
    return {
      frame, lines, a: sel.a, f: sel.f,
      caret: [fromU(frame, u, up), fromV(frame, u, up), fromU(frame, u, down), fromV(frame, u, down)],
      left: flow.right === null || sideways ? Math.min(lay.u0, flow.right === null ? Infinity : flow.left) : flow.left, right: flow.right ?? lay.u1, top: lay.top, bottom: lay.bottom,
      wraps: flow.right !== null, look: this.look(from, to), picked: from === to ? '' : this.text(from, Math.min(to, from + 200_000)), length: flow.cells.length,
      canUndo: this.past.length > 0, canRedo: this.future.length > 0, changed: this.changed,
    };
  }

  private look(from: number, to: number): LookView {
    const f = this.flow, styles = new Set<Style>();
    if (from === to) styles.add(Typist.wanted(this.lookAt(from)));
    else for (let i = from; i < to; i++) if (f.cells[i].t !== '\n' && !isBlank(f.cells[i])) styles.add(Typist.wanted(f.cells[i].style));
    if (!styles.size) styles.add(Typist.wanted(this.lookAt(from)));
    const same = <T>(get: (s: Style) => T): T | null => { let v: T | undefined; for (const s of styles) { const x = get(s); if (v === undefined) v = x; else if (v !== x) return null; } return v ?? null; };
    return {
      family: same((s) => shownName(s.font.style.family)), size: same((s) => Math.round(shownSize(s) * 10) / 10), bold: same(isBold), italic: same(isItalic),
      under: same((s) => !!s.under), strike: same((s) => !!s.strike), color: same((s) => s.fill.rgb), align: f.align, lead: Math.round((f.lead / f.base) * 100) / 100,
    };
  }
}

/** 0 blank, 1 letters and digits, 2 anything else, 3 Chinese and the like. */
const kind = (c: Cell | undefined): number => (!c || isBlank(c) ? 0 : /[\u2e80-\ud7ff\uf900-\ufaff]/.test(c.t) ? 3 : /[\p{L}\p{N}\p{M}_'\u2019]/u.test(c.t) || c.split ? 1 : 2);

/** Moves a block along and across its lines, and makes it bigger or smaller. */
export function shiftFlow(f: Flow, du: number, dv: number, k = 1): Flow {
  if (!du && !dv && k === 1) return f;
  const u = (x: number): number => x * k + du, styles = new Map<Style, Style>();
  const rule = (r: Rule | null): Rule | null => (r ? { ...r, dv: r.dv * k, thick: r.thick * k } : null);
  const grown = (s: Style): Style => {
    let n = styles.get(s);
    if (!n) styles.set(s, n = style({ ...s, size: s.size * k, space: s.space * k, rise: s.rise * k, outline: s.outline * k, under: rule(s.under), strike: rule(s.strike), twins: s.twins?.map((t) => ({ ...t, du: t.du * k, dv: t.dv * k })) ?? null, wish: s.wish && grown(s.wish) }));
    return n;
  };
  const para = (p: ParaShape): ParaShape => (k === 1 ? p : { first: p.first * k, left: p.left * k });
  return {
    ...f, left: u(f.left), right: f.right === null ? null : u(f.right), axis: u(f.axis), v: f.v * k + dv, lead: f.lead * k, base: f.base * k, para: para(f.para),
    cells: k === 1 ? f.cells : f.cells.map((c) => ({ ...c, style: grown(c.style), w: c.w * k, step: c.step * k, para: c.para && para(c.para) })),
    lines: f.lines.map((l) => ({ ...l, u0: u(l.u0), u1: u(l.u1), v: l.v * k + dv, at: l.at.map(u), base: u(l.base) })),
  };
}

/** Moves, turns or resizes a block. Only for transforms that keep letters in shape. */
export function moveFlow(f: Flow, frame: Frame, t: Mat): { flow: Flow; frame: Frame } {
  const k = Math.hypot(t[0], t[1]) || 1, c = t[0] / k, s = t[1] / k;
  const next: Frame = Math.abs(s) < 1e-9 && c > 0 ? frame : { c: frame.c * c - frame.s * s, s: frame.s * c + frame.c * s, flip: frame.flip };
  const flow = shiftFlow(f, toU(next, t[4], t[5]), toV(next, t[4], t[5]), Math.abs(k - 1) < 1e-9 ? 1 : k);
  return { flow: { ...flow, room: undefined }, frame: next };
}
