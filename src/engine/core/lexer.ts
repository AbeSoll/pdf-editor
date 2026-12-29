// Reads PDF values from bytes. Used for whole files and for page content.
import { Dict, Keyword, Name, PdfString, Ref, type Obj } from './objects.ts';

// 1 = white space, 2 = delimiter, 0 = regular character
const KIND = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) KIND[c] = 1;
for (const c of '()<>[]{}/%') KIND[c.charCodeAt(0)] = 2;

export const isSpace = (c: number): boolean => KIND[c] === 1;
export const isRegular = (c: number): boolean => KIND[c] === 0;

const hexVal = (c: number): number => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);

/** Marks the end of an array, dictionary or the data. */
const END_ARRAY = new Keyword(']');
const END_DICT = new Keyword('>>');
export const EOF = new Keyword('');

const words = new Map<string, Keyword>();
function keyword(w: string): Keyword {
  let k = words.get(w);
  if (!k) { k = new Keyword(w); if (w.length <= 12) words.set(w, k); }
  return k;
}

export class Lexer {
  readonly b: Uint8Array;
  pos: number;
  readonly end: number;
  /** True while reading a file, where "12 0 R" is a reference. */
  readonly refs: boolean;
  constructor(b: Uint8Array, pos = 0, end = b.length, refs = true) { this.b = b; this.pos = pos; this.end = end; this.refs = refs; }

  skipSpace(): void {
    const { b, end } = this;
    let p = this.pos;
    for (; p < end; p++) {
      const c = b[p];
      if (KIND[c] === 1) continue;
      if (c !== 37) break; // % comment
      while (p < end && b[p] !== 10 && b[p] !== 13) p++;
    }
    this.pos = p;
  }

  /** The next value, or a Keyword (operator, end mark or EOF). */
  next(): Obj | Keyword {
    this.skipSpace();
    const { b, end } = this;
    const start = this.pos;
    if (start >= end) return EOF;
    const c = b[start];
    if ((c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46) return this.number();
    if (c === 47) return this.name();
    if (c === 40) return this.literal();
    if (c === 60) {
      if (b[start + 1] === 60) { this.pos += 2; return this.dict(); }
      return this.hex();
    }
    if (c === 91) { this.pos++; return this.array(); }
    if (c === 93) { this.pos++; return END_ARRAY; }
    if (c === 62 && b[start + 1] === 62) { this.pos += 2; return END_DICT; }
    if (KIND[c] === 2) { this.pos++; return keyword(String.fromCharCode(c)); } // stray { } ) >
    let p = start + 1;
    while (p < end && KIND[b[p]] === 0) p++;
    this.pos = p;
    let w = '';
    for (let i = start; i < p; i++) w += String.fromCharCode(b[i]);
    if (w === 'true') return true;
    if (w === 'false') return false;
    if (w === 'null') return null;
    return keyword(w);
  }

  /** Like next(), but anything that is not a value becomes null. */
  value(): Obj {
    const v = this.next();
    return v instanceof Keyword ? null : v;
  }

  private number(): Obj | Keyword {
    const { b, end } = this;
    const start = this.pos;
    let p = start, sign = 1, digits = 0;
    while (p < end && (b[p] === 43 || b[p] === 45)) { if (b[p] === 45) sign = -1; p++; } // "--5" happens in the wild
    let v = 0;
    while (p < end && b[p] >= 48 && b[p] <= 57) { v = v * 10 + b[p] - 48; p++; digits++; }
    const whole = p < end && b[p] !== 46;
    if (p < end && b[p] === 46) {
      p++;
      let scale = 1;
      while (p < end && ((b[p] >= 48 && b[p] <= 57) || b[p] === 45)) {
        if (b[p] === 45) { while (p < end && KIND[b[p]] === 0) p++; break; } // "0.-12" from broken writers
        scale *= 10; v = v * 10 + b[p] - 48; p++; digits++;
      }
      v /= scale;
    }
    if (digits === 0 || (p < end && KIND[b[p]] === 0)) {
      // Not a plain number. An exponent is read as one; "12abc" is a number followed by a word; anything else is a word.
      let q = p;
      while (q < end && KIND[b[q]] === 0) q++;
      if (digits === 0) {
        this.pos = q;
        if (q === p) return 0; // a lone "-" or "."
        let w = '';
        for (let i = start; i < q; i++) w += String.fromCharCode(b[i]);
        return keyword(w);
      }
      let w = '';
      for (let i = start; i < q; i++) w += String.fromCharCode(b[i]);
      if (/^[+-]?[\d.]+[eE][+-]?\d+$/.test(w)) { this.pos = q; return Number(w); }
    }
    this.pos = p;
    v *= sign;
    if (this.refs && whole && sign > 0 && p < end && KIND[b[p]] === 1) {
      // Could be "num gen R".
      let q = p;
      while (q < end && KIND[b[q]] === 1) q++;
      let gen = 0, gd = 0;
      while (q < end && b[q] >= 48 && b[q] <= 57 && gd < 6) { gen = gen * 10 + b[q] - 48; q++; gd++; }
      if (gd > 0 && q < end && KIND[b[q]] === 1) {
        while (q < end && KIND[b[q]] === 1) q++;
        if (b[q] === 82 && (q + 1 >= end || KIND[b[q + 1]] !== 0)) { this.pos = q + 1; return new Ref(v, gen); }
      }
    }
    return v;
  }

  private name(): Name {
    const { b, end } = this;
    let p = this.pos + 1, s = ''; // names stay as raw bytes, one character per byte, so they are written back unchanged
    while (p < end && KIND[b[p]] === 0) {
      let c = b[p];
      if (c === 35 && p + 2 < end && hexVal(b[p + 1]) >= 0 && hexVal(b[p + 2]) >= 0) { c = hexVal(b[p + 1]) * 16 + hexVal(b[p + 2]); p += 2; }
      s += String.fromCharCode(c);
      p++;
    }
    this.pos = p;
    return Name.of(s);
  }

  private literal(): PdfString {
    const { b, end } = this;
    let p = this.pos + 1, depth = 1;
    const out: number[] = [];
    while (p < end) {
      let c = b[p++];
      if (c === 40) depth++;
      else if (c === 41) { if (--depth === 0) break; }
      else if (c === 13) { if (b[p] === 10) p++; c = 10; }
      else if (c === 92) {
        c = b[p++];
        if (c === 110) c = 10;
        else if (c === 114) c = 13;
        else if (c === 116) c = 9;
        else if (c === 98) c = 8;
        else if (c === 102) c = 12;
        else if (c >= 48 && c <= 55) {
          let v = c - 48;
          for (let i = 0; i < 2 && b[p] >= 48 && b[p] <= 55; i++) v = v * 8 + b[p++] - 48;
          c = v & 255;
        } else if (c === 13) { if (b[p] === 10) p++; continue; }
        else if (c === 10) continue;
        else if (c === undefined) break;
      }
      out.push(c);
    }
    this.pos = p;
    return new PdfString(Uint8Array.from(out));
  }

  private hex(): PdfString {
    const { b, end } = this;
    let p = this.pos + 1, hi = -1;
    const out: number[] = [];
    for (; p < end && b[p] !== 62; p++) {
      const v = hexVal(b[p]);
      if (v < 0) continue;
      if (hi < 0) hi = v; else { out.push(hi * 16 + v); hi = -1; }
    }
    if (hi >= 0) out.push(hi * 16);
    this.pos = p + 1;
    return new PdfString(Uint8Array.from(out), true);
  }

  private array(): Obj[] {
    const a: Obj[] = [];
    for (;;) {
      const v = this.next();
      if (v === END_ARRAY || v === EOF) return a;
      if (v === END_DICT) { this.pos -= 2; return a; } // missing "]"
      if (v instanceof Keyword) { if (v.word === 'endobj' || v.word === 'endstream') { this.pos -= v.word.length; return a; } continue; }
      a.push(v);
    }
  }

  dict(): Dict {
    const d = new Dict();
    for (;;) {
      const k = this.next();
      if (k === END_DICT || k === EOF) return d;
      if (k instanceof Keyword && (k.word === 'endobj' || k.word === 'stream')) { this.pos -= k.word.length; return d; }
      if (!(k instanceof Name)) continue; // skip junk until the next key
      const save = this.pos;
      const v = this.next();
      if (v === END_DICT) { d.set(k.name, null); return d; }
      if (v === EOF) return d;
      if (v instanceof Keyword) { if (v.word === 'endobj' || v.word === 'stream') { this.pos = save; return d; } continue; }
      d.set(k.name, v);
    }
  }
}
