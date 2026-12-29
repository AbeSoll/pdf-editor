// Changes a page by rewriting only the bytes that have to change. Everything else stays exactly as it was.
import { concat, latin1, toLatin1 } from '../core/bytes.ts';
import type { Change } from '../core/doc.ts';
import { Lexer } from '../core/lexer.ts';
import { boxOf, ID, inside, invert, mul, type Box, type Mat } from '../core/matrix.ts';
import { asDict, asStream, Dict, Name, PdfString, Ref, Stream, type Obj } from '../core/objects.ts';
import { nameText, num, objText, stringText } from '../core/writer.ts';
import { FIRST_STATE, type Clip, type Glyph, type GState, type Image, type Level, type Mark, type PageContent, type PageItem, type Paint, type Part, type Path, type Shade, type Show } from './read.ts';

interface Patch { start: number; end: number; text: string | Uint8Array; seq: number }

/** A spot between two instructions, and the state things are in there. */
export interface Place { part: Part; at: number; state: GState; atEnd?: boolean }

/** Names of things added by this program start with this. */
const PREFIX = 'PdfE';

export class PageEdit {
  readonly change: Change;
  readonly num: number;
  readonly content: PageContent;
  private readonly patches = new Map<Part, Patch[]>();
  private readonly added = new Map<Part, Map<string, Dict>>();
  private wrap = false;
  private seq = 0;

  constructor(change: Change, pageNum: number, content: PageContent) { this.change = change; this.num = pageNum; this.content = content; }

  private put(part: Part, start: number, end: number, text: string | Uint8Array): void {
    let l = this.patches.get(part);
    if (!l) this.patches.set(part, l = []);
    l.push({ start, end, text, seq: this.seq++ });
  }
  insert(p: Place, text: string): void {
    if (p.atEnd) this.tail += `${text}\n`; else this.put(p.part, p.at, p.at, `\n${text}\n`);
  }
  /** What is added after everything else on the page. */
  private tail = '';

  /** The name (with its slash) under which a part of the page can use an object. Adds it when needed. */
  name(part: Part, category: string, obj: Obj): string {
    const r = this.change;
    let cats = this.added.get(part);
    const dict = cats?.get(category) ?? asDict(r, part.resources.get(category)) ?? new Dict();
    for (const [k, v] of dict.map) if (v === obj || (v instanceof Ref && obj instanceof Ref && v.num === obj.num)) return nameText(k);
    let n = 1;
    while (dict.has(PREFIX + n)) n++;
    if (!cats) this.added.set(part, cats = new Map());
    cats.set(category, new Dict(dict.map).set(PREFIX + n, obj));
    return `/${PREFIX}${n}`;
  }

  // ---- Taking things away -----------------------------------------------------

  /** Letters to take out, collected first: one instruction may hold letters of several blocks. */
  private readonly gone = new Map<Show, Set<number>>();
  removeGlyphs(glyphs: Iterable<Glyph>): void {
    for (const g of glyphs) { let s = this.gone.get(g.show); if (!s) this.gone.set(g.show, s = new Set()); s.add(g.index); }
  }
  private takeOut(): void {
    for (const [s, gone] of this.gone) {
      this.put(s.part, s.start, s.end, withoutGlyphs(s, gone));
      // A mark that spells out these letters would still say the old words.
      for (let m = s.mark; m; m = m.parent) if (m.letters && m.part === s.part && !this.unmarked.has(m)) { this.unmarked.add(m); this.put(m.part, m.start, m.end, `${nameText(m.tag || 'Span')} BMC`); }
    }
    this.gone.clear();
  }
  private readonly unmarked = new Set<unknown>();

  /** Makes an item disappear without disturbing anything around it. */
  deleteItem(i: PageItem): void {
    if (i.kind === 'text') this.removeGlyphs(i.glyphs);
    else if (i.kind === 'path') this.put(i.part, i.end - i.op.length, i.end, 'n'); // the outline may still be needed for clipping
    else this.put(i.part, i.start, i.end, '');
  }
  /** Removes everything between a mark and its end. Only for marks this program made. */
  deleteMark(m: Mark): void { this.put(m.part, m.start, m.close, ''); }
  /** Removes a whole nested drawing. */
  deletePart(p: Part): void { if (p.from) this.put(p.from.part, p.from.start, p.from.end, ''); }

  // ---- Moving -----------------------------------------------------------------

  /** Moves, turns or resizes a picture or shape. */
  transform(i: Image | Path | Shade, t: Mat): void {
    const before = 'box' in i ? i.box : ([0, 0, 0, 0] as Box), after = boxOf(t, i.kind === 'image' ? boxOf(i.state.ctm, [0, 0, 1, 1]) : before);
    const inv = invert(i.state.ctm);
    if (!inv) return;
    const free = !i.state.clip || inside(after, i.state.clip.box, 0.5);
    const w = free ? this.wrapOf(i.part, i.level, i.start, i.end) : null;
    if (w) { this.moveWrap(w, i.state.ctm, t); return; }
    if (i.kind !== 'shade' && free && (i.kind === 'image' || onlyOutline(i))) {
      this.put(i.part, i.start, i.start, `q ${matText(mul(mul(i.state.ctm, t), inv))} cm `);
      this.put(i.part, i.end, i.end, ' Q');
      return;
    }
    this.deleteItem(i);
    this.addCopy(i, t);
  }

  /** The "q ... cm" put around something by an earlier move, if that is all there is around it. */
  wrapOf(part: Part, level: Level, start: number, end: number): Level | null {
    if (!level.parent || !level.closed || level.end !== end + 2) return null;
    return /^q [-\d. ]+ cm $/.test(toLatin1(part.data, level.start, start)) && toLatin1(part.data, end, level.end) === ' Q' ? level : null;
  }
  moveWrap(w: Level, ctm: Mat, t: Mat): void {
    const inv = invert(w.outside.ctm), text = toLatin1(w.part.data, w.start, Math.min(w.start + 200, w.end)), old = /^q [-\d. ]+ cm /.exec(text);
    if (inv && old) this.put(w.part, w.start, w.start + old[0].length, `q ${matText(mul(mul(ctm, t), inv))} cm `);
  }

  /** Draws the item again, moved by t, together with the outlines that cut it off. */
  addCopy(i: Image | Path | Shade, t: Mat): void {
    const whole = i.kind === 'image' ? boxOf(i.state.ctm, [0, 0, 1, 1]) : i.box, after = boxOf(t, whole);
    const p = this.placeAfter(i, after), back = invert(p.state.ctm) ?? ID;
    const kept = new Set<Clip>();
    for (let c = p.state.clip; c; c = c.parent) kept.add(c);
    let clip = '';
    const chain: Clip[] = [];
    for (let c = i.state.clip; c; c = c.parent) if (!kept.has(c)) chain.push(c);
    for (const c of chain.reverse()) {
      if (c.text || c.rule === 'BBox' || inside(whole, c.own, 0.5)) continue; // cannot be repeated, or cut nothing off
      const m = mul(mul(c.ctm, t), back), undo = invert(m);
      if (undo) clip += `${matText(m)} cm ${toLatin1(c.part.data, c.start, c.end)} ${c.rule} n ${matText(undo)} cm `;
    }
    let body: string;
    if (i.kind === 'path') body = `${toLatin1(i.part.data, i.start, i.end - i.op.length).replace(/\bW\*?\s*$/, '')} ${i.op}`;
    else if (i.kind === 'image') body = i.obj ? `${this.name(p.part, 'XObject', i.obj)} Do` : toLatin1(i.part.data, i.start, i.end);
    else body = `${this.name(p.part, 'Shading', i.obj)} sh`;
    this.insert(p, `q ${clip}${matText(mul(mul(i.state.ctm, t), back))} cm ${this.replay(p, i.state)}${body} Q`);
  }

  // ---- Finding a spot ---------------------------------------------------------

  /** The first spot after an item where nothing cuts off the given area. */
  placeAfter(i: PageItem, need: Box, old?: Box): Place {
    return i.kind === 'text' ? this.placeFrom(i.part, i.object.level, i.object.end, i.object.after, need, old) : this.placeFrom(i.part, i.level, i.end, i.state, need, i.box);
  }
  placeFrom(part: Part, level: Level, at: number, state: GState, need: Box, old?: Box): Place {
    const first = part, paper = this.paper;
    const seen: Box = [Math.max(need[0], paper[0]), Math.max(need[1], paper[1]), Math.min(need[2], paper[2]), Math.min(need[3], paper[3])];
    for (;;) {
      if ((!state.clip || inside(seen, state.clip.box, 1) || (first === part && old && inside(need, old, 1))) && !hasTextClip(state.clip)) return { part, at, state };
      if (level.parent && level.closed) { at = level.end; state = level.outside; level = level.parent; continue; }
      if (!level.parent && part.from) { const f: NonNullable<Part['from']> = part.from; part = f.part; at = f.end; state = f.state; level = f.level; continue; }
      return this.end();
    }
  }
  private get paper(): Box {
    const b = (this.change.doc.shape(this.num)).box;
    return b;
  }

  /** The very end of the page, on top of everything. */
  end(): Place {
    const p = this.content.parts[0], s = p.finish;
    const clean = !p.missing && !p.extra.length && s.ctm.every((v, i) => v === ID[i]) && !s.clip && s.fillAlpha === 1 && s.strokeAlpha === 1 && !s.blend && !s.mask;
    if (!clean) this.wrap = true;
    return { part: p, at: p.data.length, state: clean ? s : FIRST_STATE, atEnd: true };
  }

  // ---- Writing the state things were drawn in -----------------------------------

  /** Instructions that turn the state at a place into the state an item needs. */
  replay(p: Place, s: GState, text = false): string {
    const o = p.state;
    let t = '';
    if (!samePaint(o.fill, s.fill)) t += this.paint(p.part, s.fill, false);
    if (!samePaint(o.stroke, s.stroke)) t += this.paint(p.part, s.stroke, true);
    if (!text) {
      if (o.lineWidth !== s.lineWidth) t += `${num(s.lineWidth)} w `;
      if (o.cap !== s.cap) t += `${num(s.cap)} J `;
      if (o.join !== s.join) t += `${num(s.join)} j `;
      if (o.miter !== s.miter) t += `${num(s.miter)} M `;
      if (o.dash[1] !== s.dash[1] || o.dash[0].join() !== s.dash[0].join()) t += `[${s.dash[0].map((v) => num(v)).join(' ')}] ${num(s.dash[1])} d `;
    }
    return t + this.look(p, s);
  }
  /** See-through settings. */
  look(p: Place, s: Pick<GState, 'fillAlpha' | 'strokeAlpha' | 'blend' | 'mask'>): string {
    const o = p.state;
    if (o.fillAlpha === s.fillAlpha && o.strokeAlpha === s.strokeAlpha && sameObj(o.blend, s.blend) && sameObj(o.mask, s.mask)) return '';
    const d = Dict.of({ Type: Name.of('ExtGState'), ca: s.fillAlpha, CA: s.strokeAlpha, BM: s.blend ?? Name.of('Normal'), SMask: s.mask ?? Name.of('None') });
    return `${this.shared(p.part, 'ExtGState', d)} gs `;
  }
  private readonly looks = new Map<string, Dict>();
  private shared(part: Part, category: string, d: Dict): string {
    const key = category + objText(d), old = this.looks.get(key);
    if (!old) this.looks.set(key, d);
    // An equal entry may already be there from an earlier edit.
    const have = asDict(this.change, part.resources.get(category));
    if (have) for (const [k, v] of have.map) if (k.startsWith(PREFIX) && v instanceof Dict && objText(v) === objText(d)) return nameText(k);
    return this.name(part, category, old ?? d);
  }

  paint(part: Part, p: Paint, stroke: boolean): string {
    const v = p.v.map((x) => num(x, 4)).join(' '), n = p.space instanceof Name ? p.space.name : '';
    if (!p.pattern) {
      if (n === 'DeviceGray') return `${v || 0} ${stroke ? 'G' : 'g'} `;
      if (n === 'DeviceRGB') return `${v} ${stroke ? 'RG' : 'rg'} `;
      if (n === 'DeviceCMYK') return `${v} ${stroke ? 'K' : 'k'} `;
    }
    const space = n ? nameText(n) : this.name(part, 'ColorSpace', p.space);
    return `${space} ${stroke ? 'CS' : 'cs'} ${v}${p.pattern ? ` ${this.name(part, 'Pattern', p.pattern)}` : ''} ${stroke ? 'SCN' : 'scn'} `;
  }

  // ---- Putting it all together --------------------------------------------------

  /** Writes the changed page into the document. */
  finish(): void {
    this.takeOut();
    const c = this.change, touched = new Set<Part>([...this.patches.keys(), ...this.added.keys()]);
    const parts = this.content.parts;
    for (let i = parts.length - 1; i > 0; i--) {
      const p = parts[i];
      if (!touched.has(p) || !p.from) continue;
      const f = p.from, original = asStream(c, f.num ? new Ref(f.num) : asDict(c, f.part.resources.get('XObject'))?.get(f.name));
      if (!original) continue;
      const data = this.apply(p), dict = original.dict.with({ Resources: this.resources(p), Filter: undefined, DecodeParms: undefined, Length: undefined });
      const ref = c.add(new Stream(dict, data));
      // Every use of a drawing gets its own copy, so editing one never changes the others.
      if (f.name.startsWith(PREFIX)) this.replaceName(f.part, 'XObject', f.name, ref);
      else this.put(f.part, f.start, f.end, `${this.name(f.part, 'XObject', ref)} Do`);
      touched.add(f.part);
    }
    const page = parts[0];
    let data = this.apply(page);
    if (this.wrap) data = concat([latin1('q\n'), data, latin1(`\n${'Q '.repeat(page.missing + 1)}\n${this.tail}`)]);
    else if (this.tail) data = concat([data, latin1(`\n${this.tail}`)]);
    const own = asDict(c, c.page(this.num).get('Resources'));
    c.setPage(this.num, { Contents: c.add(new Stream(new Dict(), data)), Resources: this.added.has(page) || !own ? this.resources(page) : c.page(this.num).get('Resources') });
  }
  private replaceName(part: Part, category: string, name: string, obj: Obj): void {
    let cats = this.added.get(part);
    if (!cats) this.added.set(part, cats = new Map());
    const dict = cats.get(category) ?? asDict(this.change, part.resources.get(category)) ?? new Dict();
    cats.set(category, new Dict(dict.map).set(name, obj));
  }
  private resources(p: Part): Dict {
    const d = new Dict(p.resources.map);
    for (const [k, v] of this.added.get(p) ?? []) d.set(k, v);
    return d;
  }
  private apply(p: Part): Uint8Array {
    const list = [...(this.patches.get(p) ?? [])];
    if (this.wrap && !p.from) for (const [a, b] of p.extra) list.push({ start: a, end: b, text: '', seq: this.seq++ });
    if (!list.length) return p.data;
    const closing = (x: Patch): number => (x.text === ' Q' ? 0 : 1);
    list.sort((a, b) => a.start - b.start || a.end - b.end || closing(a) - closing(b) || a.seq - b.seq);
    const out: Uint8Array[] = [];
    let at = 0;
    for (const x of list) {
      if (x.start < at) { if (x.start === x.end) { out.push(typeof x.text === 'string' ? latin1(x.text) : x.text); } continue; }
      out.push(p.data.subarray(at, x.start), typeof x.text === 'string' ? latin1(x.text) : x.text);
      at = x.end;
    }
    out.push(p.data.subarray(at));
    return concat(out);
  }
}

export function matText(m: Mat): string {
  const fine = Math.max(Math.abs(m[0]), Math.abs(m[1]), Math.abs(m[2]), Math.abs(m[3])), places = fine < 0.05 ? 9 : 6; // tiny factors need more digits
  return `${num(m[0], places)} ${num(m[1], places)} ${num(m[2], places)} ${num(m[3], places)} ${num(m[4], places - 1)} ${num(m[5], places - 1)}`;
}
export const samePaint = (a: Paint, b: Paint): boolean => a === b || (sameObj(a.space, b.space) && sameObj(a.pattern, b.pattern) && a.v.length === b.v.length && a.v.every((x, i) => x === b.v[i]));
const sameObj = (a: Obj, b: Obj): boolean => a === b || (a instanceof Ref && b instanceof Ref && a.num === b.num);
const hasTextClip = (c: Clip | null): boolean => { for (; c; c = c.parent) if (c.text) return true; return false; };

const OUTLINE = new Set(['m', 'l', 'c', 'v', 'y', 'h', 're', 'W', 'W*']);
/** True when nothing but the outline is written between its start and the painting instruction. */
function onlyOutline(p: Path): boolean {
  const t = toLatin1(p.part.data, p.start, Math.min(p.end - p.op.length, p.start + 200_000));
  for (const w of t.match(/[A-Za-z*'"]+/g) ?? []) if (!OUTLINE.has(w)) return false;
  return true;
}

/** The same text instruction with some letters replaced by empty room of equal width. */
function withoutGlyphs(s: Show, gone: Set<number>): string {
  const st = s.state, args: Obj[] = [], lx = new Lexer(s.part.data, s.start, s.end, false);
  for (;;) { const v = lx.next(); if (v !== null && typeof v === 'object' && 'word' in v) break; args.push(v as Obj); }
  const last = args[args.length - 1], list = Array.isArray(last) ? last : [last ?? null];
  const out: (number | number[])[] = [];
  const skip = (n: number): void => { if (typeof out[out.length - 1] === 'number') out[out.length - 1] = (out[out.length - 1] as number) + n; else out.push(n); };
  let index = 0;
  for (const e of list) {
    if (typeof e === 'number') { skip(e); continue; }
    if (!(e instanceof PdfString)) continue;
    const b = e.bytes;
    for (let i = 0; i < b.length;) {
      const { code, len } = s.font.read(b, i);
      if (len <= 0) break;
      if (gone.has(index)) {
        const w = s.font.vertical ? s.font.tallMetrics(code)[0] : s.font.width(code), extra = st.charSpace + (len === 1 && b[i] === 32 ? st.wordSpace : 0);
        if (st.size) skip(-((w * st.size + extra) / st.size) * 1000);
      } else {
        let t = out[out.length - 1];
        if (!Array.isArray(t)) out.push(t = []);
        for (let k = 0; k < len; k++) t.push(b[i + k]);
      }
      index++;
      i += len;
    }
  }
  const body = out.map((x) => (typeof x === 'number' ? num(x, 3) : stringText(Uint8Array.from(x)))).join(' ');
  const start = s.op === "'" ? 'T* ' : s.op === '"' ? `${objText(args[args.length - 3] ?? 0)} Tw ${objText(args[args.length - 2] ?? 0)} Tc T* ` : '';
  return `${start}[${body}] TJ`;
}
