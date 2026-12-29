// Character maps: how bytes in a page become characters, and what text they stand for.
import { Keyword, Name, PdfString, Stream, asName, asStream, type Obj, type Resolver } from '../core/objects.ts';
import { latin1 } from '../core/bytes.ts';
import { decodeStream } from '../core/filters.ts';
import { EOF, Lexer } from '../core/lexer.ts';

const value = (b: Uint8Array): number => { let v = 0; for (const c of b) v = v * 256 + c; return v; };
const utf16 = (b: Uint8Array): string => {
  if (b.length === 1) return String.fromCharCode(b[0]);
  let s = '';
  for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]);
  return s;
};

/** Older national encodings: one byte for Latin letters, two for ideographs. */
const OLD_ENCODINGS: [RegExp, string, [number, number, number][]][] = [
  [/RKSJ/, 'shift_jis', [[1, 0, 0x80], [1, 0xa0, 0xdf], [2, 0x8140, 0x9ffc], [2, 0xe040, 0xfcfc]]],
  [/B5|ETen|HKscs/i, 'big5', [[1, 0, 0x80], [2, 0x8140, 0xfefe]]],
  [/KSC/, 'euc-kr', [[1, 0, 0x80], [2, 0x8141, 0xfefe]]],
  [/GB/, 'gb18030', [[1, 0, 0x80], [2, 0x8140, 0xfefe]]],
  [/EUC/, 'euc-jp', [[1, 0, 0x80], [2, 0x8ea0, 0x8edf], [2, 0xa1a1, 0xfefe]]],
];

export class CMap {
  vertical = false;
  /** Every code is two bytes and is its own character number. */
  identity = false;
  /** [bytes, lowest, highest] */
  spaces: [number, number, number][] = [];
  private single = new Map<number, number>();
  private ranges: [number, number, number][] = [];
  /** Set when the codes themselves are text in this charset (older Chinese, Japanese and Korean files). */
  charset: string | null = null;
  /** Number of the space character in the big Asian character sets; the other Latin letters follow it. */
  private latin = 1;

  /** Reads one code. */
  read(b: Uint8Array, at: number): { code: number; len: number } {
    if (this.identity) return { code: at + 1 < b.length ? (b[at] << 8) | b[at + 1] : b[at], len: Math.min(2, b.length - at) };
    let code = 0;
    for (let len = 1; len <= 4 && at + len <= b.length; len++) {
      code = code * 256 + b[at + len - 1];
      for (const [n, lo, hi] of this.spaces) {
        if (n !== len) continue;
        let ok = true; // every byte must be in range by itself
        for (let k = 0, l = lo, h = hi, c = code; k < n; k++) { if ((c & 255) < (l & 255) || (c & 255) > (h & 255)) { ok = false; break; } c = Math.floor(c / 256); l = Math.floor(l / 256); h = Math.floor(h / 256); }
        if (ok) return { code, len };
      }
    }
    const len = Math.min(this.spaces.length ? Math.min(...this.spaces.map((s) => s[0])) : 2, b.length - at);
    return { code: value(b.subarray(at, at + len)), len };
  }

  cid(code: number): number {
    if (this.identity) return code;
    if (this.charset && code >= 32 && code < 127) return code - 32 + this.latin;
    const one = this.single.get(code);
    if (one !== undefined) return one;
    for (const [lo, hi, cid] of this.ranges) if (code >= lo && code <= hi) return cid + code - lo;
    return this.charset || !this.single.size && !this.ranges.length ? code : 0;
  }

  /** How many bytes it takes to write a code. */
  size(code: number): number {
    if (this.identity) return 2;
    let best = 0;
    for (const [n, lo, hi] of this.spaces) {
      let ok = code < 256 ** n;
      for (let i = 0, k = 1; ok && i < n; i++, k *= 256) { const b = Math.floor(code / k) % 256; ok = b >= Math.floor(lo / k) % 256 && b <= Math.floor(hi / k) % 256; }
      if (ok && (!best || n < best)) best = n;
    }
    return best || (this.spaces.length ? Math.min(...this.spaces.map((s) => s[0])) : 2);
  }

  static load(r: Resolver, o: Obj | undefined, depth = 0): CMap {
    const name = asName(r, o);
    if (name !== null) return CMap.named(name);
    const m = new CMap();
    const s = asStream(r, o);
    if (!s || depth > 5) { m.identity = true; return m; }
    if (s.dict.get('WMode') === 1) m.vertical = true;
    const base = s.dict.get('UseCMap');
    if (base) m.inherit(CMap.load(r, base, depth + 1));
    m.parse(decodeStream(r, s).data);
    if (!m.spaces.length) m.spaces.push([2, 0, 0xffff]);
    return m;
  }

  static named(name: string): CMap {
    const m = new CMap();
    m.vertical = /-V$/.test(name);
    if (/^Identity/.test(name)) { m.identity = true; return m; }
    m.spaces = [[2, 0, 0xffff]];
    m.latin = /HW-/.test(name) ? (/KS/.test(name) ? 8094 : 231) : /^GBK2K|^GBK-|^GB-|^GBpc/.test(name) ? 814 : /^(90ms|83pv|90pv|Add|Ext)-?RKSJ/.test(name) && !/msp/.test(name) ? 231 : /^ETen-|^B5pc|^HKscs/.test(name) ? 13648 : /^KSC-/.test(name) ? 8094 : 1;
    if (/UCS2|UTF16/.test(name)) { m.charset = 'utf-16be'; return m; }
    if (/UTF8/.test(name)) { m.charset = 'utf-8'; m.spaces = [[1, 0, 0x7f], [2, 0xc280, 0xdfbf], [3, 0xe08080, 0xefbfbf]]; return m; }
    const old = OLD_ENCODINGS.find(([test]) => test.test(name));
    m.charset = old ? old[1] : 'utf-16be';
    if (old) m.spaces = old[2];
    return m;
  }

  /** Text for a code when the encoding itself says so. */
  text(code: number, len: number): string {
    if (!this.charset) return '';
    const b = new Uint8Array(len);
    for (let i = len - 1, c = code; i >= 0; i--) { b[i] = c & 255; c = Math.floor(c / 256); }
    try { return new TextDecoder(this.charset).decode(b).replace(/\ufffd/g, ''); } catch { return ''; }
  }

  private inherit(o: CMap): void {
    if (o.identity) { this.spaces.push([2, 0, 0xffff]); this.ranges.push([0, 0xffff, 0]); }
    this.spaces.push(...o.spaces);
    this.ranges.push(...o.ranges);
    for (const [k, v] of o.single) this.single.set(k, v);
    this.charset = o.charset;
    this.latin = o.latin;
    if (o.vertical) this.vertical = true;
  }

  private parse(data: Uint8Array): void {
    const lx = new Lexer(data, 0, data.length, false);
    let prev: Obj | Keyword = null;
    for (;;) {
      const v = lx.next();
      if (v === EOF) return;
      if (v instanceof Keyword) {
        if (v.word === 'usecmap' && prev instanceof Name) this.inherit(CMap.named(prev.name));
        else if (v.word === 'begincodespacerange') pairs(lx, 2, ([lo, hi]) => { if (lo instanceof PdfString && hi instanceof PdfString) this.spaces.push([lo.bytes.length, value(lo.bytes), value(hi.bytes)]); });
        else if (v.word === 'begincidchar') pairs(lx, 2, ([c, id]) => { if (c instanceof PdfString && typeof id === 'number') this.single.set(value(c.bytes), id); });
        else if (v.word === 'begincidrange') pairs(lx, 3, ([lo, hi, id]) => { if (lo instanceof PdfString && hi instanceof PdfString && typeof id === 'number') this.ranges.push([value(lo.bytes), value(hi.bytes), id]); });
      } else if (prev instanceof Name && prev.name === 'WMode' && typeof v === 'number') this.vertical = v === 1;
      prev = v;
    }
  }
}

/** Reads groups of n values until the matching "end..." word. */
function pairs(lx: Lexer, n: number, f: (group: Obj[]) => void): void {
  let g: Obj[] = [];
  for (;;) {
    const v = lx.next();
    if (v instanceof Keyword) return;
    g.push(v);
    if (g.length === n) { f(g); g = []; }
  }
}

/** The text each code stands for, from a font's /ToUnicode. */
export function readToUnicode(r: Resolver, o: Obj | undefined): Map<number, string> | null {
  const s = asStream(r, o);
  if (!(s instanceof Stream)) return null;
  const out = new Map<number, string>();
  const lx = new Lexer(decodeStream(r, s).data, 0, undefined, false);
  for (;;) {
    const v = lx.next();
    if (v === EOF) break;
    if (!(v instanceof Keyword)) continue;
    if (v.word === 'beginbfchar') pairs(lx, 2, ([c, t]) => {
      if (!(c instanceof PdfString)) return;
      if (t instanceof PdfString) out.set(value(c.bytes), utf16(t.bytes));
    });
    else if (v.word === 'beginbfrange') pairs(lx, 3, ([lo, hi, t]) => {
      if (!(lo instanceof PdfString) || !(hi instanceof PdfString)) return;
      const a = value(lo.bytes), b = Math.min(value(hi.bytes), a + 0xffff);
      if (Array.isArray(t)) { for (let i = 0; i < t.length && a + i <= b; i++) { const x = t[i]; if (x instanceof PdfString) out.set(a + i, utf16(x.bytes)); } return; }
      if (!(t instanceof PdfString)) return;
      const s0 = utf16(t.bytes), head = s0.slice(0, -1), last = s0.charCodeAt(s0.length - 1);
      const pair = s0.length >= 2 && last >= 0xdc00 && last <= 0xdfff;
      for (let i = 0; a + i <= b; i++) out.set(a + i, pair ? s0.slice(0, -2) + String.fromCodePoint(s0.codePointAt(s0.length - 2)! + i) : head + String.fromCharCode(last + i));
    });
  }
  for (const [k, t] of out) if (!t || t === '\0') out.delete(k);
  return out;
}

/** Writes such a table for two-byte codes, or adds letters to one that is there. It lets people search and copy the text later. */
export function writeToUnicode(names: Map<number, string>, old = ''): Uint8Array {
  const hex = (n: number): string => n.toString(16).toUpperCase().padStart(4, '0'), list = [...names].sort((a, b) => a[0] - b[0]), end = old.lastIndexOf('endcmap');
  let t = '';
  for (let i = 0; i < list.length; i += 100) {
    const part = list.slice(i, i + 100);
    t += `${part.length} beginbfchar\n${part.map(([g, s]) => `<${hex(g)}> <${Array.from({ length: s.length }, (_, k) => hex(s.charCodeAt(k))).join('')}>`).join('\n')}\nendbfchar\n`;
  }
  if (end >= 0) return latin1(`${old.slice(0, end)}\n${t}${old.slice(end)}`);
  const head = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n';
  return latin1(`${head}${t}endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`);
}
