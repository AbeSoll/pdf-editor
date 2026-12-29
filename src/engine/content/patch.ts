// Changes a page by rewriting only the bytes that have to change. Everything else stays exactly as it was.
import { concat, latin1, toLatin1 } from '../core/bytes.ts';
import type { Change } from '../core/doc.ts';
import { EOF, isRegular, Lexer } from '../core/lexer.ts';
import { boxOf, grow, growth, ID, inside, invert, join, mul, tx, ty, type Box, type Mat } from '../core/matrix.ts';
import { asDict, asNums, asStream, Dict, Keyword, Name, PdfString, Ref, resolve, Stream, type Obj, type Resolver } from '../core/objects.ts';
import { nameText, num, objText, stringText } from '../core/writer.ts';
import { FIRST_STATE, inlineImage, type Clip, type Form, type Glyph, type GState, type Level, type Mark, type Movable, type PageContent, type PageItem, type Paint, type Part, type Path, type Show } from './read.ts';

interface Patch { start: number; end: number; text: string | Uint8Array; seq: number }

/** A spot between two instructions, and the state things are in there. */
export interface Place {
  part: Part;
  at: number;
  state: GState;
  atEnd?: boolean;
  /** Levels that are left before drawing here, and the instructions that go back into them. */
  leave?: number;
  back?: string;
}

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
    if (p.atEnd) this.tail += `${text}\n`;
    else this.put(p.part, p.at, p.at, p.leave ? `\n${'Q '.repeat(p.leave)}\n${text}\n${p.back}` : `\n${text}\n`);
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
  deleteItem(i: PageItem | Form): void {
    if (i.kind === 'text') this.removeGlyphs(i.glyphs);
    else if (i.kind === 'path') this.put(i.part, i.end - i.op.length, i.end, 'n'); // the outline may still be needed for clipping
    else this.put(i.part, i.start, i.end, '');
  }
  /** Puts instructions right before and after an item. */
  around(i: PageItem | Form, before: string, after: string): void { this.put(i.part, i.start, i.start, before); this.put(i.part, i.end, i.end, after); }
  /** Removes everything between a mark and its end. Only for marks this program made. */
  deleteMark(m: Mark): void { this.put(m.part, m.start, m.close, ''); }
  /** Removes a whole nested drawing. */
  deletePart(p: Part): void { if (p.from) this.put(p.from.part, p.from.start, p.from.end, ''); }

  // ---- Moving -----------------------------------------------------------------

  /** Moves, turns or resizes a picture or shape. Lines keep their thickness when `thin` is set. */
  transform(i: Movable, t: Mat, thin = false): void {
    const full = fullBox(i), inv = invert(i.state.ctm), after = boxOf(t, full);
    if (!inv) return;
    // Outlines, masks and patterns that belong to the thing have to move along with it.
    const alone = i.kind !== 'shade' && !i.state.mask && !cuts(i.state.clip, full) && !cuts(i.state.clip, this.onPaper(after)) && !(i.kind === 'path' && hasPattern(i));
    const clean = i.kind === 'path' && !i.clips && onlyOutline(i), only = (t[0] === 1 && t[1] === 0 && t[2] === 0 && t[3] === 1) || (thin && i.kind === 'path' && i.stroke);
    if (alone && clean && only) { this.put(i.part, i.start, i.outlineEnd, movedOutline(toLatin1(i.part.data, i.start, i.outlineEnd), mul(mul(i.state.ctm, t), inv), growth(i.state.ctm))); return; }
    const w = alone ? this.wrapOf(i.part, i.level, i.start, i.end) : null;
    if (w) { this.moveWrap(w, i.state.ctm, t); return; }
    if (alone && (i.kind !== 'path' || clean)) {
      this.put(i.part, i.start, i.start, `q ${matText(mul(mul(i.state.ctm, t), inv))} cm `);
      this.put(i.part, i.end, i.end, ' Q');
      return;
    }
    this.deleteItem(i);
    const p = this.placeFrom(i.part, i.level, i.end, (i.kind === 'path' && i.after) || i.state, after);
    this.insert(p, this.copyOf(p, i, t));
  }

  /** Moves the points of an outline one by one: `by` says how far each point of the page goes. False when that cannot be done. */
  reshape(i: Path, by: (x: number, y: number) => readonly [number, number]): boolean {
    const ctm = i.state.ctm, inv = invert(ctm), full = fullBox(i), after = grow(boxOfPoints(i.lines, by) ?? full, 1);
    if (!inv || !i.lines.length) return false;
    const alone = !i.state.mask && !cuts(i.state.clip, full) && !cuts(i.state.clip, this.onPaper(after));
    if (alone && !i.clips && onlyOutline(i)) { this.put(i.part, i.start, i.outlineEnd, bentOutline(toLatin1(i.part.data, i.start, i.outlineEnd), ctm, inv, by)); return true; }
    this.deleteItem(i);
    const p = this.placeFrom(i.part, i.level, i.end, i.after || i.state, after);
    this.insert(p, this.copyOf(p, i, ID, by));
    return true;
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

  /** Moves a drawing this program added: everything in it sits behind one "cm". */
  moveMark(m: Mark, any: Movable, t: Mat): boolean {
    let level: Level | null = any.level, part: Part = any.part;
    while (part !== m.part && part.from) { level = part.from.level; part = part.from.part; }
    for (; level?.parent; level = level.parent) if (level.start >= m.end && level.start <= m.end + 3) break;
    if (!level?.parent) return false;
    const old = /^q ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) cm/.exec(toLatin1(m.part.data, level.start, Math.min(level.start + 200, level.end))), inv = invert(level.outside.ctm);
    if (!old || !inv) return false;
    const now = mul(mul(old.slice(1, 7).map(Number) as unknown as Mat, level.outside.ctm), t);
    this.put(m.part, level.start, level.start + old[0].length, `q ${matText(mul(now, inv))} cm`);
    return true;
  }

  /** Instructions that draw the item at a place, moved by t, together with the outlines that cut it off. */
  copyOf(p: Place, i: Movable, t: Mat, by?: (x: number, y: number) => readonly [number, number]): string {
    const back = invert(p.state.ctm) ?? ID, clip = this.cutOut(p, i.state.clip, i.kind === 'shade' ? null : fullBox(i), t, by);
    let body: string;
    const inv = by && invert(i.state.ctm);
    if (i.kind === 'path') body = `${inv ? bentOutline(outlineOf(i), i.state.ctm, inv, by) : outlineOf(i)} ${i.op}`;
    else if (i.kind === 'image') body = i.obj ? `${this.name(p.part, 'XObject', i.obj)} Do` : toLatin1(i.part.data, i.start, i.end);
    else if (i.kind === 'form') body = `${this.name(p.part, 'XObject', asDict(this.change, i.part.resources.get('XObject'))?.get(i.inner.from!.name) ?? null)} Do`;
    else body = `${this.name(p.part, 'Shading', i.obj)} sh`;
    return `q ${clip}${this.replay(p, this.seenFrom(i, p.part), false, t, i.part)}${matText(mul(mul(i.state.ctm, t), back))} cm ${body} Q`;
  }
  /** The outlines that cut something off, moved by t. Without its box: all of them. */
  cutOut(p: Place, first: Clip | null, full: Box | null, t: Mat, by?: (x: number, y: number) => readonly [number, number]): string {
    const back = invert(p.state.ctm) ?? ID, chain: Clip[] = [];
    let out = '';
    for (let c = first; c; c = c.parent) {
      if (c.text || (full && !cutsOne(c, full))) continue;
      if (!chain.some((o) => c!.rect && o.rect && inside(o.own, c!.own))) chain.push(c); // a smaller one does it already
    }
    for (const c of chain.reverse()) {
      const m = mul(mul(c.ctm, t), back), undo = invert(m), own = `${cleanOutline(toLatin1(c.part.data, c.start, c.end))} ${c.rule}`, home = by && invert(c.ctm);
      if (undo && c.rule) out += `${matText(m)} cm ${home ? bentOutline(own, c.ctm, home, by) : own} n ${matText(undo)} cm `;
    }
    return out;
  }
  /** The state of an item, with what the drawings around it add when it is taken out of them. */
  private seenFrom(i: Movable, to: Part): GState {
    let s = i.state;
    for (let part = i.part; part !== to && part.from; part = part.from.part) {
      if (!part.group) continue;
      const o = part.from.state;
      s = { ...s, fillAlpha: s.fillAlpha * o.fillAlpha, strokeAlpha: s.strokeAlpha * o.fillAlpha, blend: s.blend ?? o.blend, mask: s.mask ?? o.mask, maskAt: s.mask ? s.maskAt : o.maskAt };
    }
    return s;
  }

  // ---- Finding a spot ---------------------------------------------------------

  /** The first spot after an item where nothing cuts off the given area. */
  placeAfter(i: PageItem, need: Box, old?: Box): Place {
    return i.kind === 'text' ? this.placeFrom(i.part, i.object.level, i.object.end, i.object.after, need, old) : this.placeFrom(i.part, i.level, i.end, (i.kind === 'path' && i.after) || i.state, need, i.box);
  }
  placeFrom(part: Part, level: Level, at: number, state: GState, need: Box, old?: Box): Place {
    const first = part, seen = this.onPaper(need);
    for (;;) {
      if (!cuts(state.clip, seen, 1) || (first === part && old && inside(need, old, 1) && !hasTextClip(state.clip))) return { part, at, state };
      // Leave the levels with the outlines that are in the way, draw, and go back in: so the order of things stays.
      const levels: Level[] = [];
      let s = state;
      for (let l: Level | null = level; l && cuts(s.clip, seen, 1); l = l.parent) { levels.unshift(l); s = l.parent ? l.outside : outside(part); }
      const back = this.goBack(levels, at);
      if (back !== null) {
        if (levels[0] === part.root) { if (part.from) this.unrolled.set(part, join(this.unrolled.get(part) ?? null, seen)); else this.wrap = true; }
        return { part, at, state: s, leave: levels.length, back };
      }
      if (level.parent && level.closed) { at = level.end; state = level.outside; level = level.parent; continue; }
      if (part.from) { const f: NonNullable<Part['from']> = part.from; part = f.part; at = f.end; state = f.state; level = f.level; continue; }
      return this.end();
    }
  }
  /** The part of an area that lies on the paper: only that has to stay visible. */
  private onPaper(b: Box): Box {
    const p = (this.paper ??= this.change.doc.shape(this.num).box);
    return [Math.max(b[0], p[0]), Math.max(b[1], p[1]), Math.min(b[2], p[2]), Math.min(b[3], p[3])];
  }
  private paper: Box | null = null;

  /** Instructions that enter levels again, the way they were at a spot inside them. */
  private goBack(levels: Level[], at: number): string | null {
    let out = '';
    for (let i = 0; i < levels.length; i++) {
      const l = levels[i], text = stateSoFar(this.change, l.part, l.parent ? l.start + 1 : 0, i + 1 < levels.length ? levels[i + 1].start : at);
      if (text === null) return null;
      out += `${!l.parent && l.part.from ? EDGE : 'q'} ${text}\n`;
    }
    return out;
  }
  /** Nested drawings in which something now lies outside their frame: the area it needs on the page. */
  private readonly unrolled = new Map<Part, Box>();

  /** The very start of the page, behind everything. */
  get bottom(): Place { return { part: this.content.parts[0], at: 0, state: FIRST_STATE }; }
  /** The very end of the page, on top of everything. */
  end(): Place {
    const p = this.content.parts[0], s = p.finish;
    const clean = !p.missing && !p.extra.length && s.ctm.every((v, i) => v === ID[i]) && !s.clip && s.fillAlpha === 1 && s.strokeAlpha === 1 && !s.blend && !s.mask;
    if (!clean) this.wrap = true;
    return { part: p, at: p.data.length, state: clean ? s : FIRST_STATE, atEnd: true };
  }

  // ---- Writing the state things were drawn in -----------------------------------

  /** Instructions that turn the state at a place into the state an item needs. */
  replay(p: Place, s: GState, text = false, moved: Mat = ID, from: Part = p.part): string {
    const o = p.state, still = moved === ID && from === p.part;
    const paint = (x: Paint): Paint => (x.pattern && !still ? { ...x, pattern: this.movedPattern(x.pattern, mul(mul(from.start.ctm, moved), invert(p.part.start.ctm) ?? ID)) } : x);
    let t = '';
    if (!samePaint(o.fill, s.fill) || (s.fill.pattern && !still)) t += this.paint(p.part, paint(s.fill), false);
    if (!samePaint(o.stroke, s.stroke) || (s.stroke.pattern && !still)) t += this.paint(p.part, paint(s.stroke), true);
    if (!text) {
      if (o.lineWidth !== s.lineWidth) t += `${num(s.lineWidth)} w `;
      if (o.cap !== s.cap) t += `${num(s.cap)} J `;
      if (o.join !== s.join) t += `${num(s.join)} j `;
      if (o.miter !== s.miter) t += `${num(s.miter)} M `;
      if (o.dash[1] !== s.dash[1] || o.dash[0].join() !== s.dash[0].join()) t += `[${s.dash[0].map((v) => num(v)).join(' ')}] ${num(s.dash[1])} d `;
    }
    if (!s.mask || (still && sameObj(o.mask, s.mask))) return t + this.look(p, s);
    // A mask lies where it was set.
    const there = mul(mul(s.maskAt, moved), invert(p.state.ctm) ?? ID), home = invert(there);
    return home ? `${t}${matText(there)} cm ${this.look({ ...p, state: { ...o, mask: null } }, s)}${matText(home)} cm ` : t + this.look(p, s);
  }
  /** See-through settings. */
  look(p: Place, s: Pick<GState, 'fillAlpha' | 'strokeAlpha' | 'blend' | 'mask'>): string {
    const o = p.state;
    if (o.fillAlpha === s.fillAlpha && o.strokeAlpha === s.strokeAlpha && sameObj(o.blend, s.blend) && sameObj(o.mask, s.mask)) return '';
    const d = Dict.of({ Type: Name.of('ExtGState'), ca: s.fillAlpha, CA: s.strokeAlpha, BM: s.blend ?? Name.of('Normal'), SMask: s.mask ?? Name.of('None') });
    return `${this.shared(p.part, 'ExtGState', d)} gs `;
  }
  /** Patterns are fixed to the paper: something that moves needs its own copy. */
  private movedPattern(o: Obj, t: Mat): Obj {
    const x = resolve(this.change, o), d = asDict(this.change, o);
    if (!d) return o;
    const m = (asNums(this.change, d.get('Matrix'), 6) as Mat | null) ?? ID, next = d.with({ Matrix: [...mul(m, t)].map((v) => Math.round(v * 1e7) / 1e7) });
    return this.change.add(x instanceof Stream ? new Stream(next, x.raw) : next);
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
      const p = parts[i], need = this.unrolled.get(p);
      if (!(touched.has(p) || need) || !p.from) continue;
      const f = p.from, original = asStream(c, f.num ? new Ref(f.num) : asDict(c, f.part.resources.get('XObject'))?.get(f.name));
      if (!original) continue;
      let data = this.apply(p), paper: Obj | undefined = original.dict.get('BBox'), spot: Place | null = null;
      if (need) {
        // The frame gets bigger, and what was inside keeps its old edges as an outline of its own.
        const inv = invert(p.start.ctm) ?? ID, b = p.paper;
        let edge = b ? `q ${num(b[0])} ${num(b[1])} ${num(b[2] - b[0])} ${num(b[3] - b[1])} re W n` : 'q';
        if (b) paper = [...join(b, boxOf(inv, need))];
        if (cuts(f.state.clip, need, 1)) {
          spot = this.placeFrom(f.part, f.level, f.start, f.state, need);
          if (spot.part !== f.part) spot = null;
          const left = new Set<Clip>();
          for (let k = spot?.state.clip ?? null; k; k = k.parent) left.add(k);
          for (let k = spot && f.state.clip; k && !left.has(k); k = k.parent) {
            const m = mul(k.ctm, inv), undo = invert(m);
            if (undo && k.rule) edge += ` ${matText(m)} cm ${toLatin1(k.part.data, k.start, k.end)} ${k.rule} n ${matText(undo)} cm`;
          }
        }
        data = concat([latin1(`${edge}\n`), latin1(toLatin1(data).replaceAll(EDGE, edge)), latin1(`\n${'Q '.repeat(p.missing + 1)}`)]);
      }
      const dict = original.dict.with({ Resources: this.resources(p), BBox: paper, Filter: undefined, DecodeParms: undefined, Length: undefined });
      const ref = c.add(new Stream(dict, data));
      // Every use of a drawing gets its own copy, so editing one never changes the others.
      let name = nameText(f.name);
      if (f.name.startsWith(PREFIX)) this.replaceName(f.part, 'XObject', f.name, ref);
      else name = this.name(f.part, 'XObject', ref);
      if (spot) this.put(f.part, f.start, f.end, `\n${'Q '.repeat(spot.leave ?? 0)}\nq ${this.replay(spot, f.state)}${matText(mul(f.state.ctm, invert(spot.state.ctm) ?? ID))} cm ${name} Do Q\n${spot.back ?? ''}`);
      else if (!f.name.startsWith(PREFIX)) this.put(f.part, f.start, f.end, `${name} Do`);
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
    if (p.from ? this.unrolled.has(p) : this.wrap) for (const [a, b] of p.extra) list.push({ start: a, end: b, text: '', seq: this.seq++ });
    if (!list.length) return p.data;
    const closing = (x: Patch): number => (x.text === ' Q' ? 0 : 1); // what ends an item comes before what starts the next
    list.sort((a, b) => a.start - b.start || a.end - b.end || closing(a) - closing(b) || a.seq - b.seq);
    const out: Uint8Array[] = [], gap = Uint8Array.of(32);
    let at = 0, before = 32;
    const push = (b: Uint8Array): void => { // two words must never run together
      if (!b.length) return;
      if (isRegular(before) && isRegular(b[0])) out.push(gap);
      out.push(b);
      before = b[b.length - 1];
    };
    for (const x of list) {
      const text = typeof x.text === 'string' ? latin1(x.text) : x.text;
      if (x.start < at) { if (x.start === x.end) push(text); continue; }
      push(p.data.subarray(at, x.start)); push(text);
      at = x.end;
    }
    push(p.data.subarray(at));
    return concat(out);
  }
}

export function matText(m: Mat): string {
  const fine = Math.max(Math.abs(m[0]), Math.abs(m[1]), Math.abs(m[2]), Math.abs(m[3])), places = fine < 0.05 ? 9 : 6; // tiny factors need more digits
  return `${num(m[0], places)} ${num(m[1], places)} ${num(m[2], places)} ${num(m[3], places)} ${num(m[4], places - 1)} ${num(m[5], places - 1)}`;
}
export const samePaint = (a: Paint, b: Paint): boolean => a === b || (sameObj(a.space, b.space) && sameObj(a.pattern, b.pattern) && a.v.length === b.v.length && a.v.every((x, i) => x === b.v[i]));
const sameObj = (a: Obj, b: Obj): boolean => a === b || (a instanceof Ref && b instanceof Ref && a.num === b.num);
/** Everything an item would cover if nothing cut it off. */
const fullBox = (i: Movable): Box => (i.kind === 'image' ? boxOf(i.state.ctm, [0, 0, 1, 1]) : i.kind === 'shade' ? i.box : i.full);
const hasPattern = (i: Path): boolean => (i.fill && !!i.state.fill.pattern) || (i.stroke && !!i.state.stroke.pattern);
/** The state around a whole stream of instructions: the empty page, or the place where a nested drawing is used. */
const outside = (p: Part): GState => (p.from ? { ...p.start, clip: null } : FIRST_STATE);
/** Stands for "enter the drawing inside its old edges" until those are known. */
const EDGE = '%PdfE-edge%';
const cutsOne = (c: Clip, b: Box, slack = 0.5): boolean => !c.rect || !inside(b, c.own, slack);
/** True when an area may be cut off by the outlines that are in force. */
function cuts(c: Clip | null, b: Box, slack = 0.5): boolean { for (; c; c = c.parent) if (cutsOne(c, b, slack)) return true; return false; }
const hasTextClip = (c: Clip | null): boolean => { for (; c; c = c.parent) if (c.text) return true; return false; };

/** An outline with every point moved. */
function movedOutline(text: string, t: Mat, grown: number): string {
  const places = Math.max(2, Math.min(9, Math.ceil(Math.log10(Math.max(grown, 1e-3) * 1000)))), args: number[] = [], level = Math.abs(t[1]) < 1e-9 && Math.abs(t[2]) < 1e-9;
  const pt = (x: number, y: number): string => `${num(tx(t, x, y), places)} ${num(ty(t, x, y), places)}`;
  let out = '';
  for (const w of text.split(/[\s\0]+/)) {
    if (!w) continue;
    if (!/^[a-z]/.test(w)) { args.push(Number.parseFloat(w) || 0); continue; }
    if (w === 're') {
      const [x, y, a, b] = args.slice(-4);
      out += level ? `${pt(x, y)} ${num(a * t[0], places)} ${num(b * t[3], places)} re ` : `${pt(x, y)} m ${pt(x + a, y)} l ${pt(x + a, y + b)} l ${pt(x, y + b)} l h `;
    } else {
      const n = w === 'c' ? 6 : w === 'v' || w === 'y' ? 4 : w === 'h' ? 0 : 2, v = args.slice(args.length - n);
      for (let i = 0; i < n; i += 2) out += `${pt(v[i], v[i + 1])} `;
      out += `${w} `;
    }
    args.length = 0;
  }
  return out;
}

/** An outline with every point moved by its own distance, measured on the page. */
function bentOutline(text: string, ctm: Mat, inv: Mat, by: (x: number, y: number) => readonly [number, number]): string {
  const places = Math.max(2, Math.min(9, Math.ceil(Math.log10(Math.max(growth(ctm), 1e-3) * 1000)))), args: number[] = [];
  const at = (x: number, y: number): [number, number] => { const px = tx(ctm, x, y), py = ty(ctm, x, y), [dx, dy] = by(px, py); return dx || dy ? [tx(inv, px + dx, py + dy), ty(inv, px + dx, py + dy)] : [x, y]; };
  const pt = (p: readonly [number, number]): string => `${num(p[0], places)} ${num(p[1], places)}`;
  let out = '';
  for (const w of text.replace(/%[^\r\n]*/g, ' ').split(/[\s\0]+/)) {
    if (!w) continue;
    if (!/^[a-zW]/.test(w)) { args.push(Number.parseFloat(w) || 0); continue; }
    if (w === 're') {
      const [x, y, a, b] = args.slice(-4), c = [at(x, y), at(x + a, y), at(x + a, y + b), at(x, y + b)], same = (i: number, j: number, k: 0 | 1): boolean => Math.abs(c[i][k] - c[j][k]) < 1e-4;
      out += same(0, 3, 0) && same(1, 2, 0) && same(0, 1, 1) && same(2, 3, 1) ? `${pt(c[0])} ${num(c[2][0] - c[0][0], places)} ${num(c[2][1] - c[0][1], places)} re ` : `${pt(c[0])} m ${pt(c[1])} l ${pt(c[2])} l ${pt(c[3])} l h `;
    } else {
      const n = w === 'c' ? 6 : w === 'v' || w === 'y' ? 4 : w === 'm' || w === 'l' ? 2 : 0, v = args.slice(args.length - n);
      for (let i = 0; i < n; i += 2) out += `${pt(at(v[i], v[i + 1]))} `;
      out += `${w} `;
    }
    args.length = 0;
  }
  return out;
}
function boxOfPoints(lines: readonly number[][], by: (x: number, y: number) => readonly [number, number]): Box | null {
  let b: Box | null = null;
  for (const l of lines) for (let i = 0; i < l.length; i += 2) { const [dx, dy] = by(l[i], l[i + 1]), x = l[i] + dx, y = l[i + 1] + dy; b = join(b, [x, y, x, y]); }
  return b;
}

// Instructions that set something, and what they set. A later one makes an earlier one pointless.
const SETS: Record<string, string> = { w: 'w', J: 'J', j: 'j', M: 'M', d: 'd', i: 'i', ri: 'ri', Tc: 'Tc', Tw: 'Tw', Tz: 'Tz', TL: 'TL', Tf: 'Tf', Tr: 'Tr', Ts: 'Ts' };
/** Everything set between two spots of the same level, without what is drawn there. Null when it cannot be repeated. */
function stateSoFar(r: Resolver, part: Part, from: number, to: number): string | null {
  const lx = new Lexer(part.data, from, to, false), list: { slot: string; text: string }[] = [];
  let depth = 0, at = -1, outline = -1, outlineEnd = 0, rule = '', args: Obj[] = [];
  const raw = (a: number, b: number): string => toLatin1(part.data, a, b);
  for (;;) {
    lx.skipSpace();
    const here = lx.pos, v = lx.next();
    if (!(v instanceof Keyword)) { if (at < 0) at = here; args.push(v); continue; }
    if (v === EOF) break;
    if (at < 0) at = here;
    const w = v.word, end = lx.pos, text = raw(at, end);
    if (w === 'BI') inlineImage(lx, r, part.resources);
    else if (w === 'q') depth++;
    else if (w === 'Q') { if (depth) depth--; }
    else if (!depth) {
      if (SETS[w]) { if (w === 'Tr' && Number(args[args.length - 1]) >= 4) return null; list.push({ slot: SETS[w], text }); }
      else if (w === 'cm') list.push({ slot: '', text });
      else if (w === 'gs') list.push({ slot: `gs ${text}`, text });
      else if (w === 'g' || w === 'rg' || w === 'k') list.push({ slot: 'fill', text });
      else if (w === 'G' || w === 'RG' || w === 'K') list.push({ slot: 'stroke', text });
      else if (w === 'cs' || w === 'CS') list.push({ slot: w === 'cs' ? 'fill:' : 'stroke:', text });
      else if (w === 'sc' || w === 'scn') list.push({ slot: 'fill+', text });
      else if (w === 'SC' || w === 'SCN') list.push({ slot: 'stroke+', text });
      else if (w === 'TD') list.push({ slot: 'TL', text: `${objText(-Number(args[args.length - 1] ?? 0))} TL` });
      else if (w === '"') list.push({ slot: 'Tw', text: `${objText(args[args.length - 3] ?? 0)} Tw` }, { slot: 'Tc', text: `${objText(args[args.length - 2] ?? 0)} Tc` });
      else if (w === 'W' || w === 'W*') rule = w;
      else if (OUTLINE.has(w)) { if (outline < 0) outline = at; outlineEnd = end; }
      else if (PAINTS.has(w)) { if (outline >= 0 && rule) list.push({ slot: '', text: `${raw(outline, outlineEnd)} ${rule} n` }); outline = -1; rule = ''; }
    } else if (PAINTS.has(w)) { outline = -1; rule = ''; }
    args = []; at = -1;
  }
  const done = new Set<string>(), out: string[] = [];
  for (let i = list.length - 1; i >= 0; i--) {
    const { slot, text } = list[i];
    if (slot) {
      if (done.has(slot)) continue;
      done.add(slot);
      const kind = slot.replace(/[+:]$/, '');
      // A new colour space alone does not change the colour in every reader, so the colour before it is kept as well.
      if (slot === kind) done.add(`${kind}+`).add(`${kind}:`); else if (slot === `${kind}:` && done.has(`${kind}+`)) done.add(kind);
    }
    out.push(text);
  }
  return out.reverse().join('\n');
}
const PAINTS = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'n']);
const OUTLINE = new Set(['m', 'l', 'c', 'v', 'y', 'h', 're', 'W', 'W*']);
/** True when nothing but the outline is written between its start and the painting instruction. */
const onlyOutline = (p: Path): boolean => isOutline(toLatin1(p.part.data, p.start, Math.min(p.end - p.op.length, p.start + 200_000)));
function isOutline(t: string): boolean {
  for (const w of t.match(/[A-Za-z*'"]+/g) ?? []) if (!OUTLINE.has(w)) return false;
  return true;
}

/** The instructions that make the outline, without anything else that stands between them. */
const outlineOf = (p: Path): string => cleanOutline(toLatin1(p.part.data, p.start, p.end - p.op.length));
function cleanOutline(text: string): string {
  if (isOutline(text)) return text.replace(/\bW\*?\s*$/, '');
  const args: string[] = [], out: string[] = [];
  for (const w of text.replace(/%[^\r\n]*/g, ' ').match(/[-+.\d]+|[A-Za-z*'"]+|\/[^\s/<>[\]()]+/g) ?? []) {
    if (/^[-+.\d]/.test(w)) { args.push(w); continue; }
    const n = ({ m: 2, l: 2, c: 6, v: 4, y: 4, h: 0, re: 4 } as Record<string, number>)[w];
    if (n !== undefined) out.push(...args.slice(args.length - n), w);
    args.length = 0;
  }
  return out.join(' ');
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
