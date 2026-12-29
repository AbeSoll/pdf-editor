// Opens a PDF file and hands out its objects, reading each one only when it is needed.
import { indexOf, lastIndexOf } from './bytes.ts';
import { decodeStream } from './filters.ts';
import { isSpace, Lexer } from './lexer.ts';
import { asArray, asDict, asName, asNum, asNums, Dict, Keyword, Name, PdfError, Ref, Stream, type Obj, type Resolver } from './objects.ts';

type Entry = { at: number; gen: number } | { inside: number; index: number } | null; // null = deleted object

export class PdfFile implements Resolver {
  readonly bytes: Uint8Array;
  trailer = new Dict();
  /** True when the file's own index was damaged and had to be rebuilt. */
  repaired = false;
  private entries = new Map<number, Entry>();
  private cache = new Map<number, Obj>();
  private reading = new Set<number>();
  private packs = new Map<number, Map<number, Obj>>();
  private scanned: Map<number, Entry> | null = null;
  /** Bytes of junk before "%PDF-"; offsets in the file may or may not count them. */
  private shift = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    const head = indexOf(bytes, '%PDF-', 0, Math.min(bytes.length, 1024 + 5));
    this.shift = head > 0 ? head : 0;
    try {
      this.readIndex();
      if (!this.looksRight()) throw new PdfError('damaged index');
    } catch {
      this.rebuild();
      this.repaired = true;
      if (!this.looksRight()) throw new PdfError('This file is not a readable PDF.');
    }
  }

  get version(): string {
    const at = indexOf(this.bytes, '%PDF-', 0, 1100);
    const m = at < 0 ? null : /^\d\.\d/.exec(String.fromCharCode(...this.bytes.subarray(at + 5, at + 8)));
    const inCatalog = asName(this, asDict(this, this.trailer.get('Root'))?.get('Version'));
    return [m?.[0] ?? '1.4', inCatalog ?? '1.0'].sort().pop()!;
  }

  get encrypted(): boolean { return asDict(this, this.trailer.get('Encrypt')) !== null; }

  /** Highest object number in use. */
  get maxNum(): number {
    let m = Math.max(0, asNum(this, this.trailer.get('Size'), 1) - 1);
    if (m > 8388607 * 4) m = 0;
    for (const n of this.entries.keys()) if (n > m) m = n;
    return m;
  }

  get(num: number): Obj {
    const c = this.cache.get(num);
    if (c !== undefined) return c;
    const e = this.entries.get(num);
    if (!e || this.reading.has(num)) return null;
    this.reading.add(num);
    let o: Obj = null;
    try {
      if ('at' in e) o = this.readAt(e.at, num) ?? this.readScanned(num);
      else o = this.pack(e.inside).get(num) ?? null;
    } catch { o = null; } finally { this.reading.delete(num); }
    this.cache.set(num, o);
    return o;
  }

  /** True when at least one page can be reached: many damaged files break right there. */
  private looksRight(): boolean {
    const todo: Obj[] = [asDict(this, this.trailer.get('Root'))?.get('Pages') ?? null], seen = new Set<Dict>();
    while (todo.length && seen.size < 1000) {
      const d = asDict(this, todo.pop());
      if (!d || seen.has(d)) continue;
      seen.add(d);
      const kids = asArray(this, d.get('Kids'));
      if (!kids) return d.has('Contents') || d.has('MediaBox') || d.has('Resources') || asName(this, d.get('Type')) === 'Page';
      todo.push(...kids.slice(0, 1000).reverse());
    }
    return false;
  }

  // ---- The index ("xref") -------------------------------------------------

  private readIndex(): void {
    const at = lastIndexOf(this.bytes, 'startxref');
    if (at < 0) throw new PdfError('no index');
    const start = new Lexer(this.bytes, at + 9, this.bytes.length, false).value();
    if (typeof start !== 'number') throw new PdfError('no index');
    const todo = [start], seen = new Set<number>();
    let first = true;
    while (todo.length) {
      const off = todo.shift()!;
      if (seen.has(off)) continue;
      seen.add(off);
      const t = this.readSection(off);
      if (first) { this.trailer = t; first = false; }
      const hybrid = t.get('XRefStm'), prev = t.get('Prev');
      if (typeof hybrid === 'number') todo.unshift(hybrid);
      if (typeof prev === 'number') todo.push(prev);
    }
  }

  private readSection(off: number): Dict {
    for (const at of this.shift ? [off + this.shift, off] : [off]) {
      if (at < 0 || at >= this.bytes.length) continue;
      const lx = new Lexer(this.bytes, at);
      const w = lx.next();
      if (w instanceof Keyword && w.word === 'xref') return this.readTable(lx);
      if (typeof w === 'number') return this.readXrefStream(at);
    }
    throw new PdfError('damaged index');
  }

  private readTable(lx: Lexer): Dict {
    const b = this.bytes;
    for (;;) {
      const w = lx.next();
      if (w instanceof Keyword) {
        if (w.word !== 'trailer') throw new PdfError('damaged index');
        const t = lx.next();
        if (!(t instanceof Dict)) throw new PdfError('damaged index');
        return t;
      }
      const lexNum = new Lexer(b, lx.pos, b.length, false);
      const count = lexNum.next();
      if (typeof w !== 'number' || typeof count !== 'number') throw new PdfError('damaged index');
      let first = w;
      for (let i = 0; i < count; i++) {
        const save = lexNum.pos;
        const at = lexNum.next(), gen = lexNum.next(), kind = lexNum.next();
        if (typeof at !== 'number' || typeof gen !== 'number' || !(kind instanceof Keyword)) { lexNum.pos = save; break; }
        // A well-known mistake: the table says it starts at 1 but its first entry is the free entry 0.
        if (i === 0 && first === 1 && kind.word === 'f' && gen === 65535) first = 0;
        if (this.entries.has(first + i)) continue;
        if (kind.word === 'n') this.entries.set(first + i, { at, gen });
        else if (kind.word === 'f') this.entries.set(first + i, null);
        else throw new PdfError('damaged index');
      }
      lx.pos = lexNum.pos;
    }
  }

  private readXrefStream(at: number): Dict {
    const s = this.readAt(at, -1);
    if (!(s instanceof Stream)) throw new PdfError('damaged index');
    const d = s.dict, w = asNums(this, d.get('W'), 3);
    if (!w) throw new PdfError('damaged index');
    const data = decodeStream(this, s).data;
    const index = asNums(this, d.get('Index')) ?? [0, asNum(this, d.get('Size'), 0)];
    let p = 0;
    const field = (n: number): number => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + (data[p++] ?? 0); return v; };
    for (let i = 0; i + 1 < index.length; i += 2) {
      for (let j = 0; j < index[i + 1] && p < data.length; j++) {
        const type = w[0] ? field(w[0]) : 1, a = field(w[1]), b = field(w[2]), num = index[i] + j;
        if (this.entries.has(num)) continue;
        this.entries.set(num, type === 1 ? { at: a, gen: b } : type === 2 ? { inside: a, index: b } : null);
      }
    }
    return d;
  }

  // ---- Objects ------------------------------------------------------------

  /** Reads "12 0 obj ..." at an offset. num -1 accepts any number. */
  private readAt(offset: number, num: number): Obj | undefined {
    for (const at of this.shift ? [offset + this.shift, offset] : [offset]) {
      if (at < 0 || at >= this.bytes.length) continue;
      const lx = new Lexer(this.bytes, at, this.bytes.length, false);
      const n = lx.next(), g = lx.next(), w = lx.next();
      if (typeof n !== 'number' || typeof g !== 'number' || !(w instanceof Keyword) || !w.word.startsWith('obj')) continue;
      if (num >= 0 && n !== num) continue;
      if (w.word !== 'obj') lx.pos -= w.word.length - 3; // "obj" glued to the value
      return this.readBody(new Lexer(this.bytes, lx.pos));
    }
    return undefined;
  }

  /** For an object that is not where the index says: search the file for it. */
  private readScanned(num: number): Obj {
    if (this.repaired) return null;
    this.scanned ??= this.scan().entries;
    const e = this.scanned.get(num);
    return e && 'at' in e ? this.readAt(e.at, num) ?? null : null;
  }

  private readBody(lx: Lexer): Obj {
    const v = lx.next();
    if (v instanceof Keyword) return null;
    if (!(v instanceof Dict)) return v;
    const save = lx.pos;
    const w = lx.next();
    if (!(w instanceof Keyword) || !w.word.startsWith('stream')) { lx.pos = save; return v; }
    const b = this.bytes;
    let start = lx.pos - w.word.length + 6;
    if (b[start] === 32 && (b[start + 1] === 13 || b[start + 1] === 10)) start++;
    if (b[start] === 13 && b[start + 1] === 10) start += 2;
    else if (b[start] === 10 || b[start] === 13) start++;
    const length = asNum(this, v.get('Length'), -1);
    let end = start + length;
    if (length < 0 || end > b.length || !this.endsHere(end)) {
      end = indexOf(b, 'endstream', start);
      if (end < 0) end = indexOf(b, 'endobj', start);
      if (end < 0) end = b.length;
      if (end > start && b[end - 1] === 10) end--;
      if (end > start && b[end - 1] === 13) end--;
    }
    return new Stream(v, b.subarray(start, Math.max(start, end)));
  }

  private endsHere(p: number): boolean {
    const b = this.bytes;
    let i = p;
    while (i < b.length && i < p + 8 && isSpace(b[i])) i++;
    return indexOf(b, 'endstream', i, i + 9) === i || indexOf(b, 'endobj', i, i + 6) === i;
  }

  private pack(num: number): Map<number, Obj> {
    let m = this.packs.get(num);
    if (m) return m;
    this.packs.set(num, m = new Map());
    const s = this.get(num);
    if (!(s instanceof Stream)) return m;
    const data = decodeStream(this, s).data;
    const n = asNum(this, s.dict.get('N'), 0), first = asNum(this, s.dict.get('First'), 0);
    const head = new Lexer(data, 0, first || data.length, false);
    const at: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      const a = head.next(), b = head.next();
      if (typeof a !== 'number' || typeof b !== 'number') break;
      at.push([a, b]);
    }
    for (const [id, off] of at) if (!m.has(id)) m.set(id, new Lexer(data, first + off).value());
    return m;
  }

  // ---- Repair -------------------------------------------------------------

  /** Finds every object by looking through the whole file. The last one with a given number counts. */
  private scan(): { entries: Map<number, Entry>; trailers: Dict[]; packs: number[]; xrefs: Dict[] } {
    const b = this.bytes, entries = new Map<number, Entry>();
    const trailers: Dict[] = [], packs: number[] = [], xrefs: Dict[] = [];
    for (let i = 0; i < b.length;) {
      const o = indexOf(b, 'obj', i);
      const t = indexOf(b, 'trailer', i, o < 0 ? b.length : o);
      if (t >= 0) {
        const d = new Lexer(b, t + 7).next();
        if (d instanceof Dict) trailers.push(d);
        i = t + 7;
        continue;
      }
      if (o < 0) break;
      i = o + 3;
      // Walk back over "num gen ".
      let p = o - 1;
      while (p >= 0 && isSpace(b[p])) p--;
      const genEnd = p + 1;
      while (p >= 0 && b[p] >= 48 && b[p] <= 57) p--;
      const genStart = p + 1;
      if (genStart === genEnd || !isSpace(b[p])) continue;
      while (p >= 0 && isSpace(b[p])) p--;
      const numEnd = p + 1;
      while (p >= 0 && b[p] >= 48 && b[p] <= 57) p--;
      const numStart = p + 1;
      if (numStart === numEnd) continue;
      const num = Number(String.fromCharCode(...b.subarray(numStart, numEnd)));
      const gen = Number(String.fromCharCode(...b.subarray(genStart, genEnd)));
      entries.set(num, { at: numStart, gen });
      const lx = new Lexer(b, o + 3);
      const v = lx.next();
      if (!(v instanceof Dict)) { if (!(v instanceof Keyword)) i = Math.max(i, lx.pos); continue; }
      i = lx.pos;
      const w = lx.next();
      if (!(w instanceof Keyword) || !w.word.startsWith('stream')) continue;
      const len = v.get('Length');
      const type = v.get('Type');
      const kind = type instanceof Name ? type.name : '';
      if (kind === 'ObjStm') packs.push(num);
      if (kind === 'XRef') xrefs.push(v);
      if (typeof len === 'number' && len >= 0) {
        let s = lx.pos;
        if (b[s] === 13) s++;
        if (b[s] === 10) s++;
        if (this.endsHere(s + len)) { i = s + len; continue; }
      }
      const e = indexOf(b, 'endstream', lx.pos);
      if (e >= 0) i = e + 9;
    }
    return { entries, trailers, packs, xrefs };
  }

  private rebuild(): void {
    this.entries.clear(); this.cache.clear(); this.packs.clear(); this.reading.clear();
    this.shift = 0;
    this.repaired = true;
    const { entries, trailers, packs, xrefs } = this.scan();
    this.entries = entries;
    // Objects packed inside other objects. A loose object with the same number wins only if it comes later in the file.
    for (const p of packs) {
      const where = this.entries.get(p);
      const packAt = where && 'at' in where ? where.at : 0;
      let inner: Map<number, Obj>;
      try { inner = this.pack(p); } catch { continue; }
      let k = 0;
      for (const id of inner.keys()) {
        const e = this.entries.get(id);
        if (!e || !('at' in e) || e.at < packAt) this.entries.set(id, { inside: p, index: k });
        k++;
      }
    }
    this.cache.clear();
    const good = (d: Dict): boolean => asDict(this, asDict(this, d.get('Root'))?.get('Pages')) !== null;
    const best = [...trailers.reverse(), ...xrefs.reverse()].find(good);
    if (best) { this.trailer = best; return; }
    for (const num of this.entries.keys()) {
      const d = asDict(this, new Ref(num));
      if (d && asName(this, d.get('Type')) === 'Catalog' && asDict(this, d.get('Pages'))) { this.trailer = Dict.of({ Root: new Ref(num) }); }
    }
  }
}
