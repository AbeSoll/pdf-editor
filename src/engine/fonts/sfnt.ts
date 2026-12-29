// Reads TrueType and OpenType fonts, and cuts them down to the letters in use.
import { concat, latin1 } from '../core/bytes.ts';

export interface CharTable { platform: number; encoding: number; map: Map<number, number> }

export class Sfnt {
  readonly b: Uint8Array;
  private v: DataView;
  readonly tables = new Map<string, { at: number; length: number }>();
  readonly unitsPerEm: number;
  readonly glyphCount: number;
  private longLoca = false;
  private hMetrics = 0;
  private charTables: CharTable[] | null = null;

  constructor(b: Uint8Array) {
    this.b = b;
    this.v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let at = 0;
    if (this.tag(0) === 'ttcf') at = this.v.getUint32(12);
    const n = this.v.getUint16(at + 4);
    for (let i = 0; i < n; i++) {
      const p = at + 12 + i * 16;
      if (p + 16 > b.length) break;
      const off = this.v.getUint32(p + 8), length = this.v.getUint32(p + 12);
      if (off < b.length) this.tables.set(this.tag(p), { at: off, length: Math.min(length, b.length - off) });
    }
    const head = this.tables.get('head'), maxp = this.tables.get('maxp'), hhea = this.tables.get('hhea');
    this.unitsPerEm = head && head.length >= 54 ? this.v.getUint16(head.at + 18) || 1000 : 1000;
    this.longLoca = !!head && head.length >= 54 && this.v.getInt16(head.at + 50) === 1;
    this.glyphCount = maxp ? this.v.getUint16(maxp.at + 4) : 0;
    this.hMetrics = hhea && hhea.length >= 36 ? this.v.getUint16(hhea.at + 34) : 0;
  }

  private tag(p: number): string { return String.fromCharCode(this.b[p], this.b[p + 1], this.b[p + 2], this.b[p + 3]); }
  table(name: string): Uint8Array | null { const t = this.tables.get(name); return t ? this.b.subarray(t.at, t.at + t.length) : null; }
  has(name: string): boolean { return this.tables.has(name); }

  get ascent(): number { const t = this.tables.get('hhea'); return t ? this.v.getInt16(t.at + 4) / this.unitsPerEm : 0.9; }
  get descent(): number { const t = this.tables.get('hhea'); return t ? this.v.getInt16(t.at + 6) / this.unitsPerEm : -0.2; }
  get capHeight(): number {
    const t = this.tables.get('OS/2');
    const h = t && t.length >= 90 && this.v.getUint16(t.at) >= 2 ? this.v.getInt16(t.at + 88) / this.unitsPerEm : 0;
    return h > 0.3 ? h : 0.7;
  }
  get italicAngle(): number { const t = this.tables.get('post'); return t && t.length >= 8 ? this.v.getInt32(t.at + 4) / 65536 : 0; }
  /** Room taken by the largest letters, for a font size of 1: left, bottom, right, top. */
  get box(): number[] { const t = this.tables.get('head'); return t && t.length >= 44 ? [36, 38, 40, 42].map((o) => this.v.getInt16(t.at + o) / this.unitsPerEm) : [0, -0.2, 1, 0.9]; }
  /** The names of the font. */
  title(): { family: string; style: string; full: string; post: string } {
    const t = this.tables.get('name'), got = new Map<number, string>();
    if (t && t.length > 6) {
      const n = this.v.getUint16(t.at + 2), base = t.at + this.v.getUint16(t.at + 4);
      for (let i = 0; i < n; i++) {
        const p = t.at + 6 + i * 12;
        if (p + 12 > this.b.length) break;
        const platform = this.v.getUint16(p), lang = this.v.getUint16(p + 4), id = this.v.getUint16(p + 6), len = this.v.getUint16(p + 8), at = base + this.v.getUint16(p + 10);
        if (at + len > this.b.length || (platform === 3 && lang !== 0x409 && got.has(id))) continue;
        const raw = this.b.subarray(at, at + len);
        const text = platform === 1 ? String.fromCharCode(...raw) : Array.from({ length: len >> 1 }, (_, k) => String.fromCharCode((raw[k * 2] << 8) | raw[k * 2 + 1])).join('');
        if (platform === 3 || !got.has(id)) got.set(id, text);
      }
    }
    const family = got.get(16) ?? got.get(1) ?? 'Font', style = got.get(17) ?? got.get(2) ?? 'Regular';
    return { family, style, full: got.get(4) ?? `${family} ${style}`, post: (got.get(6) ?? `${family}-${style}`).replace(/[^\w-]/g, '') || 'Font' };
  }
  /** What the font maker allows: 2 means the font may not be put into documents. */
  get embeddingRights(): number { const t = this.tables.get('OS/2'); return t && t.length >= 10 ? this.v.getUint16(t.at + 8) & 0xf : 0; }

  /** Advance width in thousandths of the font size. */
  advance(gid: number): number {
    const t = this.tables.get('hmtx');
    if (!t || !this.hMetrics) return 0;
    const p = t.at + Math.min(gid, this.hMetrics - 1) * 4;
    return p + 2 <= t.at + t.length ? (this.v.getUint16(p) * 1000) / this.unitsPerEm : 0;
  }

  /** Where a glyph's outline sits in the glyf table. */
  private span(gid: number): [number, number] | null {
    const loca = this.tables.get('loca'), glyf = this.tables.get('glyf');
    if (!loca || !glyf || gid < 0 || gid >= this.glyphCount) return null;
    const size = this.longLoca ? 4 : 2, p = loca.at + gid * size;
    if (p + 2 * size > loca.at + loca.length) return null;
    const a = this.longLoca ? this.v.getUint32(p) : this.v.getUint16(p) * 2, b = this.longLoca ? this.v.getUint32(p + 4) : this.v.getUint16(p + 2) * 2;
    return a <= b && b <= glyf.length ? [glyf.at + a, glyf.at + b] : null;
  }
  /** True when the glyph draws something. */
  hasOutline(gid: number): boolean { const s = this.span(gid); return !!s && s[1] - s[0] > 10; }

  get chars(): CharTable[] {
    if (this.charTables) return this.charTables;
    const out: CharTable[] = [], t = this.tables.get('cmap');
    if (t && t.length >= 4) {
      const n = this.v.getUint16(t.at + 2);
      for (let i = 0; i < n; i++) {
        const p = t.at + 4 + i * 8;
        if (p + 8 > this.b.length) break;
        const map = new Map<number, number>();
        try { this.readChars(t.at + this.v.getUint32(p + 4), map); } catch { /* a damaged table is skipped */ }
        out.push({ platform: this.v.getUint16(p), encoding: this.v.getUint16(p + 2), map });
      }
    }
    return (this.charTables = out);
  }
  chart(platform: number, encoding?: number): Map<number, number> | null {
    return this.chars.find((c) => c.platform === platform && (encoding === undefined || c.encoding === encoding))?.map ?? null;
  }
  /** Unicode characters to glyphs. */
  get unicode(): Map<number, number> | null {
    return this.chart(3, 10) ?? this.chart(0, 4) ?? this.chart(3, 1) ?? this.chart(0);
  }

  private readChars(p: number, map: Map<number, number>): void {
    const v = this.v, format = v.getUint16(p);
    const add = (c: number, g: number): void => { if (g && g < 65535) map.set(c, g); };
    if (format === 0) { for (let c = 0; c < 256; c++) add(c, v.getUint8(p + 6 + c)); }
    else if (format === 4) {
      const seg = v.getUint16(p + 6) / 2, ends = p + 14, starts = ends + seg * 2 + 2, deltas = starts + seg * 2, offs = deltas + seg * 2;
      for (let i = 0; i < seg; i++) {
        const end = v.getUint16(ends + i * 2), start = v.getUint16(starts + i * 2), delta = v.getUint16(deltas + i * 2), off = v.getUint16(offs + i * 2);
        for (let c = start; c <= end && c < 0xffff; c++) {
          if (!off) { add(c, (c + delta) & 0xffff); continue; }
          const q = offs + i * 2 + off + (c - start) * 2;
          if (q + 2 > this.b.length) break;
          const g = v.getUint16(q);
          if (g) add(c, (g + delta) & 0xffff);
        }
      }
    } else if (format === 6) {
      const first = v.getUint16(p + 6), n = v.getUint16(p + 8);
      for (let i = 0; i < n; i++) add(first + i, v.getUint16(p + 10 + i * 2));
    } else if (format === 12) {
      const n = Math.min(v.getUint32(p + 12), 100000);
      for (let i = 0; i < n; i++) {
        const q = p + 16 + i * 12, a = v.getUint32(q), b = v.getUint32(q + 4), g = v.getUint32(q + 8);
        for (let c = a; c <= b && c - a < 70000; c++) add(c, g + c - a);
      }
    }
  }

  /** Glyph names, where the font has them. */
  names(): Map<string, number> {
    const out = new Map<string, number>(), t = this.tables.get('post');
    if (!t || t.length < 34 || this.v.getUint32(t.at) !== 0x00020000) return out;
    const n = this.v.getUint16(t.at + 32), end = t.at + t.length;
    const extra: string[] = [];
    for (let p = t.at + 34 + n * 2; p < end;) { const len = this.b[p]; extra.push(String.fromCharCode(...this.b.subarray(p + 1, Math.min(end, p + 1 + len)))); p += 1 + len; }
    for (let g = 0; g < n; g++) {
      const i = this.v.getUint16(t.at + 34 + g * 2);
      const name = i < 258 ? null : extra[i - 258];
      if (name && !out.has(name)) out.set(name, g);
    }
    return out;
  }

  /** A smaller font holding only some glyphs. They keep their numbers. */
  subset(glyphs: Iterable<number>): Uint8Array {
    const keep = new Set<number>([0]);
    const todo = [0, ...glyphs];
    while (todo.length) {
      const g = todo.pop()!;
      if (g >= this.glyphCount) continue;
      keep.add(g);
      const s = this.span(g);
      if (!s || s[1] - s[0] < 12 || this.v.getInt16(s[0]) >= 0) continue;
      for (let p = s[0] + 10; ;) { // a glyph made of other glyphs
        const flags = this.v.getUint16(p), part = this.v.getUint16(p + 2);
        if (!keep.has(part)) { keep.add(part); todo.push(part); }
        p += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
        if (!(flags & 0x20)) break;
      }
    }
    const top = Math.max(...keep) + 1;
    const loca = new Uint8Array((top + 1) * 4), lv = new DataView(loca.buffer), parts: Uint8Array[] = [];
    let at = 0;
    for (let g = 0; g < top; g++) {
      lv.setUint32(g * 4, at);
      const s = keep.has(g) ? this.span(g) : null;
      if (!s || s[0] === s[1]) continue;
      parts.push(this.b.subarray(s[0], s[1]));
      at += s[1] - s[0];
      const pad = (4 - (at & 3)) & 3;
      if (pad) { parts.push(new Uint8Array(pad)); at += pad; }
    }
    lv.setUint32(top * 4, at);
    const metrics = new Uint8Array(top * 4), mv = new DataView(metrics.buffer), hmtx = this.tables.get('hmtx')!;
    for (let g = 0; g < top; g++) {
      const long = Math.min(g, this.hMetrics - 1);
      mv.setUint16(g * 4, this.v.getUint16(hmtx.at + long * 4));
      const lsb = g < this.hMetrics ? hmtx.at + g * 4 + 2 : hmtx.at + this.hMetrics * 4 + (g - this.hMetrics) * 2;
      if (lsb + 2 <= hmtx.at + hmtx.length) mv.setInt16(g * 4 + 2, this.v.getInt16(lsb));
    }
    const edit = (name: string, f: (d: DataView) => void): Uint8Array => { const t = this.table(name)!.slice(); f(new DataView(t.buffer)); return t; };
    const out: [string, Uint8Array][] = [
      ['glyf', concat(parts)], ['loca', loca], ['hmtx', metrics],
      ['head', edit('head', (d) => { d.setInt16(50, 1); d.setUint32(8, 0); })],
      ['hhea', edit('hhea', (d) => d.setUint16(34, top))],
      ['maxp', edit('maxp', (d) => d.setUint16(4, top))],
    ];
    for (const n of ['cvt ', 'fpgm', 'prep']) { const t = this.table(n); if (t) out.push([n, t]); }
    return build(out);
  }
}

/** Puts tables together into a font file. */
function build(tables: [string, Uint8Array][]): Uint8Array {
  tables.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const n = tables.length, log = Math.floor(Math.log2(n)), head = new Uint8Array(12 + n * 16), v = new DataView(head.buffer);
  v.setUint32(0, 0x00010000);
  v.setUint16(4, n); v.setUint16(6, 16 << log); v.setUint16(8, log); v.setUint16(10, n * 16 - (16 << log));
  const parts: Uint8Array[] = [head];
  let at = head.length;
  tables.forEach(([name, data], i) => {
    const p = 12 + i * 16;
    head.set(latin1(name), p);
    let sum = 0;
    for (let k = 0; k < data.length; k += 4) sum = (sum + (((data[k] << 24) | ((data[k + 1] ?? 0) << 16) | ((data[k + 2] ?? 0) << 8) | (data[k + 3] ?? 0)) >>> 0)) >>> 0;
    v.setUint32(p + 4, sum); v.setUint32(p + 8, at); v.setUint32(p + 12, data.length);
    parts.push(data);
    const pad = (4 - (data.length & 3)) & 3;
    if (pad) parts.push(new Uint8Array(pad));
    at += data.length + pad;
  });
  return concat(parts);
}
