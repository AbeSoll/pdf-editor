// A font as a page uses it: turns bytes into letters with widths, and letters back into bytes.
import { decodeStream } from '../core/filters.ts';
import { ID, type Mat } from '../core/matrix.ts';
import { asArray, asDict, asName, asNum, asNums, asStream, Dict, Name, resolve, type Obj, type Resolver } from '../core/objects.ts';
import { CMap, readToUnicode } from './cmap.ts';
import { encoding, glyphText, plainText, standardFont, standardWidth, type EncodingName, type StandardFont } from './names.ts';
import { readProgram, type FontProgram } from './program.ts';

export interface FontStyle {
  /** A name people recognise, such as "Times New Roman". */
  family: string;
  bold: boolean;
  italic: boolean;
  serif: boolean;
  mono: boolean;
}

export interface Encoded { bytes: Uint8Array; code: number }

export class PdfFont {
  readonly dict: Dict;
  readonly type0: boolean;
  readonly type3: boolean;
  readonly vertical: boolean;
  /** Font name without the "ABCDEF+" that marks a cut-down copy. */
  readonly name: string;
  /** Only some letters are stored in the PDF. */
  readonly partial: boolean;
  readonly embedded: boolean;
  /** Glyph space to text space (only unusual for Type 3 fonts). */
  readonly matrix: Mat;
  readonly style: FontStyle;
  /** Height above and depth below the baseline, for a font size of 1. */
  readonly ascent: number;
  readonly descent: number;
  /** How tall letters look compared with the font size (Type 3 fonts use any units they like). */
  readonly em: number;
  /** Codes seen in the document: these letters are certainly in the font. */
  readonly used = new Set<number>();

  private readonly r: Resolver;
  private readonly descriptor: Dict | null;
  private readonly descendant: Dict | null = null;
  private readonly cmap: CMap | null = null;
  private readonly toUnicode: Map<number, string> | null;
  private readonly glyphs: (string | null)[] = [];
  private readonly named: boolean = false;
  private readonly widths = new Map<number, number>();
  private defaultWidth: number;
  private readonly tall = new Map<number, [number, number, number]>();
  private tallDefault: [number, number] = [0.88, -1];
  private readonly standard: StandardFont | null;
  private readonly symbolic: boolean;
  private programCache: FontProgram | null | undefined;
  private cidToGid: Uint8Array | null | undefined;
  private reverse: Map<string, number> | null = null;

  constructor(r: Resolver, dict: Dict) {
    this.r = r;
    this.dict = dict;
    const sub = asName(r, dict.get('Subtype'));
    this.type0 = sub === 'Type0';
    this.type3 = sub === 'Type3';
    if (this.type0) this.descendant = asDict(r, (asArray(r, dict.get('DescendantFonts')) ?? [])[0]);
    const main = this.descendant ?? dict;
    this.descriptor = asDict(r, main.get('FontDescriptor'));
    const full = asName(r, dict.get('BaseFont')) ?? asName(r, this.descriptor?.get('FontName')) ?? asName(r, dict.get('Name')) ?? 'Font';
    this.partial = /^[A-Z]{6}\+/.test(full);
    this.name = full.replace(/^[A-Z]{6}\+/, '');
    this.embedded = this.type3 || !!this.descriptor && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => asStream(r, this.descriptor!.get(k)) !== null);
    this.standard = this.embedded ? null : standardFont(this.name);
    this.toUnicode = readToUnicode(r, dict.get('ToUnicode'));
    const flags = asNum(r, this.descriptor?.get('Flags'), 0);
    this.symbolic = (flags & 4) !== 0 && (flags & 32) === 0;
    this.matrix = (this.type3 ? (asNums(r, dict.get('FontMatrix'), 6) as Mat | null) : null) ?? (this.type3 ? [0.001, 0, 0, 0.001, 0, 0] : ID);
    this.defaultWidth = asNum(r, this.descriptor?.get('MissingWidth'), 0) / 1000;

    if (this.type0) {
      this.cmap = CMap.load(r, dict.get('Encoding'));
      this.defaultWidth = asNum(r, this.descendant?.get('DW'), 1000) / 1000;
      this.readCidWidths();
    } else {
      const enc = resolve(r, dict.get('Encoding'));
      const baseName = enc instanceof Name ? enc.name : asName(r, asDict(r, enc)?.get('BaseEncoding'));
      const known: Record<string, EncodingName> = { WinAnsiEncoding: 'WinAnsi', MacRomanEncoding: 'MacRoman', MacExpertEncoding: 'MacExpert', StandardEncoding: 'Standard' };
      const base = baseName ? known[baseName] : undefined;
      this.named = base !== undefined;
      const own = this.standard === 'Symbol' ? 'Symbol' : this.standard === 'ZapfDingbats' ? 'ZapfDingbats' : 'Standard';
      if (base) this.glyphs = [...encoding(base)];
      else if (!this.embedded || (sub === 'TrueType' && !this.symbolic)) this.glyphs = [...encoding(own)];
      else { this.glyphs = new Array<string | null>(256).fill(null); if (!this.type3) this.program()?.encoding?.forEach((n, c) => { this.glyphs[c] = n; }); }
      const diff = asArray(r, asDict(r, enc)?.get('Differences'));
      if (diff) {
        let c = 0;
        for (const x of diff) { const v = resolve(r, x); if (typeof v === 'number') c = v; else if (v instanceof Name && c < 256) this.glyphs[c++] = v.name; }
      }
      const first = asNum(r, dict.get('FirstChar'), 0), w = asArray(r, dict.get('Widths'));
      const unit = this.type3 ? this.matrix[0] : 0.001;
      w?.forEach((x, i) => { const v = resolve(r, x); if (typeof v === 'number') this.widths.set(first + i, v * unit); });
      if (!w) for (let c = 0; c < 256; c++) {
        const v = this.standard && this.glyphs[c] ? standardWidth(this.standard, this.glyphs[c]!) : this.programWidth(c);
        if (v !== undefined) this.widths.set(c, v / 1000);
      }
    }
    this.vertical = this.cmap?.vertical ?? false;
    this.style = this.readStyle(flags);
    const box = this.type3 ? asNums(r, dict.get('FontBBox'), 4) : null;
    const tall = box ? Math.abs((box[3] - box[1]) * this.matrix[3]) : 0;
    const broad = [...this.widths.values()].filter((w) => w > 0).sort((a, b) => a - b), usual = broad.length ? broad[broad.length >> 1] * 2 : 0;
    this.em = !this.type3 ? 1 : tall > 0 && (!usual || (tall < 4 * usual && tall > usual / 4)) ? tall : usual || 1;
    const up = asNum(r, this.descriptor?.get('Ascent'), 0) / 1000, down = asNum(r, this.descriptor?.get('Descent'), 0) / 1000;
    this.ascent = up > 0.5 && up < 1.3 ? up : 0.9;
    this.descent = Math.abs(down) > 0.05 && Math.abs(down) < 0.6 ? -Math.abs(down) : -0.22;
  }

  private readStyle(flags: number): FontStyle {
    const n = this.name, low = n.toLowerCase();
    const weight = asNum(this.r, this.descriptor?.get('FontWeight'), 0), stem = asNum(this.r, this.descriptor?.get('StemV'), 0);
    const bold = /bold|black|heavy|demi(?!li)|[-,]bd\b|cmbx|sfbx|\bcmb\d|nimbusrom\w*-medi/i.test(n) || weight >= 600 || (flags & 262144) !== 0 || (!/light|regular|book|medium|roman/i.test(n) && stem >= 150);
    const italic = /ital|obli|slanted|cmti|cmsl/i.test(n) || (flags & 64) !== 0 || Math.abs(asNum(this.r, this.descriptor?.get('ItalicAngle'), 0)) > 3;
    const mono = /mono|courier|consol|typewriter|menlo|cmtt|inconsolata|lucidacons/i.test(n) || (flags & 1) !== 0;
    const sans = /sans|arial|helvet|calibri|verdana|tahoma|segoe|gothic|roboto|inter|lato|cmss/i.test(n);
    const serif = !sans && (/times|serif|georgia|garamond|cambria|palat|bookman|minion|caslon|baskerv|century|roman|didot|bodoni|^cm(r|bx|ti|sl|csc|b)\d|^sf(rm|bx|ti)|nimbusrom|mincho|song|ming/i.test(low) || (flags & 2) !== 0);
    return { family: prettyName(n), bold, italic, serif, mono };
  }

  private readCidWidths(): void {
    const r = this.r, d = this.descendant;
    const w = asArray(r, d?.get('W'));
    if (w) for (let i = 0; i < w.length;) {
      const c = asNum(r, w[i], -1), next = resolve(r, w[i + 1]);
      if (Array.isArray(next)) { next.forEach((x, k) => this.widths.set(c + k, asNum(r, x, 0) / 1000)); i += 2; }
      else { const last = asNum(r, next, -1), v = asNum(r, w[i + 2], 0) / 1000; for (let k = c; k <= last && k - c < 70000; k++) this.widths.set(k, v); i += 3; }
    }
    if (!this.cmap?.vertical) return;
    const dw2 = asNums(r, d?.get('DW2'), 2);
    if (dw2) this.tallDefault = [dw2[0] / 1000, dw2[1] / 1000];
    const w2 = asArray(r, d?.get('W2'));
    if (w2) for (let i = 0; i < w2.length;) {
      const c = asNum(r, w2[i], -1), next = resolve(r, w2[i + 1]);
      const n = (o: Obj): number => asNum(r, o, 0) / 1000;
      if (Array.isArray(next)) { for (let k = 0; k * 3 + 2 < next.length; k++) this.tall.set(c + k, [n(next[k * 3]), n(next[k * 3 + 1]), n(next[k * 3 + 2])]); i += 2; }
      else { const last = asNum(r, next, -1); for (let k = c; k <= last && k - c < 70000; k++) this.tall.set(k, [n(w2[i + 2]), n(w2[i + 3]), n(w2[i + 4])]); i += 5; }
    }
  }

  /** Reads the next letter's code. */
  read(b: Uint8Array, at: number): { code: number; len: number } {
    return this.cmap ? this.cmap.read(b, at) : { code: b[at], len: 1 };
  }

  private cid(code: number): number { return this.cmap ? this.cmap.cid(code) : code; }

  /** How far the pen moves, for a font size of 1. This is what viewers use. */
  width(code: number): number {
    const w = this.widths.get(this.cid(code));
    if (w !== undefined) return w;
    if (this.cmap?.charset && code < 128) return 0.5;
    return this.defaultWidth;
  }
  /** Vertical writing: [movement, origin x, origin y]. */
  tallMetrics(code: number): [number, number, number] {
    return this.tall.get(this.cid(code)) ?? [this.tallDefault[1], this.width(code) / 2, this.tallDefault[0]];
  }

  /** The text a code stands for. '' when nobody knows. */
  text(code: number, len = this.type0 ? 2 : 1): string {
    let t = this.texts.get(code);
    if (t === undefined) {
      t = plainText(this.findText(code, len)).replace(/[\0-\x1f]/g, '');
      if (t && !t.trim() && this.draws(code)) t = ''; // called a blank, but it is a symbol
      this.texts.set(code, t);
    }
    return t;
  }
  private readonly texts = new Map<number, string>();

  private findText(code: number, len: number): string {
    const t = this.toUnicode?.get(code);
    if (t !== undefined) return t;
    if (this.cmap) {
      const own = this.cmap.text(code, len);
      if (own) return own;
      const g = this.gid(code), found = this.fromGlyph(g);
      if (found || !this.usualOrder()) return found;
      return g >= 3 && g <= 97 ? String.fromCharCode(g + 29) : '';
    }
    const name = this.glyphs[code];
    if (name) { const g = glyphText(name); if (g) return g; }
    const p = this.embedded && !this.type3 ? this.program() : null;
    if (p?.sfnt) { const g = this.fromGlyph(this.gid(code)); if (g) return g; }
    if (code >= 32 && code < 256 && (!this.embedded || p?.kind === 'truetype') && !name) return glyphText(encoding('WinAnsi')[code] ?? '');
    return code >= 32 && code < 127 ? String.fromCharCode(code) : ''; // a guess, but usually right
  }

  /** False when other programs may not know the text of a code: letters the file did not use so far are often missing in its table. */
  told(code: number): boolean { return !this.type0 || !!this.toUnicode?.has(code) || !!this.cmap?.charset; }
  /** True when a letter nobody used so far has a wrong width in the file, although the font itself knows better. */
  short(code: number): boolean {
    if (this.type3 || this.vertical || this.used.has(code)) return false;
    const w = this.width(code), own = this.natural(code);
    return own > 0 && Math.abs(own - w) > 0.002;
  }
  /** True when the file can be told what is missing for a letter. */
  get teachable(): boolean { return this.type0 ? !!this.cmap?.identity : !this.type3 && !!asArray(this.r, this.dict.get('Widths')); }
  /** This font with widths for more letters. */
  widened(list: Iterable<[number, number]>, add: (o: Obj) => Obj): Dict {
    const r = this.r, size = (w: number): number => Math.round(w * 1e5) / 100;
    if (this.descendant) return this.dict.with({ DescendantFonts: [add(this.descendant.with({ W: [...(asArray(r, this.descendant.get('W')) ?? []), ...[...list].flatMap(([c, w]): Obj[] => [this.cid(c), [size(w)]])] }))] });
    const old = asArray(r, this.dict.get('Widths')) ?? [], from = asNum(r, this.dict.get('FirstChar'), 0), more = new Map(list), codes = [...more.keys()];
    const first = Math.min(from, ...codes), last = Math.max(from + old.length - 1, ...codes), missing = size(this.defaultWidth);
    return this.dict.with({ FirstChar: first, LastChar: last, Widths: Array.from({ length: last - first + 1 }, (_, i): Obj => { const c = first + i, w = more.get(c); return w !== undefined ? size(w) : old[c - from] ?? missing; }) });
  }

  /** False when the text of a code is only a guess. */
  private sure(code: number): boolean {
    if (this.type0 || !this.toUnicode?.size || this.toUnicode.has(code)) return true;
    const name = this.glyphs[code];
    return !!name && glyphText(name) !== '';
  }

  private usual: boolean | null = null;
  /** Many fonts keep their glyphs in the same order: space, !, ", # ... The widths show whether this one does. */
  private usualOrder(): boolean {
    if (this.usual !== null) return this.usual;
    const s = this.embedded ? this.program()?.sfnt : undefined;
    if (!s || !this.cmap?.identity) return (this.usual = false);
    const w = (c: string): number => { const g = c.charCodeAt(0) - 29; return s.hasOutline(g) ? s.advance(g) : 0; };
    const digits = [...'0123456789'].map(w).filter(Boolean), order = ['il', 'ftrj', 'aecsz', 'nuhbdpq', 'm'].map((g) => { const l = [...g].map(w).filter(Boolean); return l.length ? l.reduce((a, b) => a + b) / l.length : 0; }).filter(Boolean);
    const even = digits.length > 1 && Math.max(...digits) - Math.min(...digits) < 2, rising = order.length > 2 && order.every((v, i) => !i || v > order[i - 1]);
    return (this.usual = (even || digits.length < 2) && (rising || (even && order.length < 3)) && (even || rising));
  }

  private backwards: Map<number, string> | null = null;
  /** The character a glyph of an embedded font belongs to, when its own table tells. */
  private fromGlyph(gid: number): string {
    const s = this.embedded ? this.program()?.sfnt : undefined;
    if (!s || gid <= 0) return '';
    if (!this.backwards) {
      this.backwards = new Map();
      const m = s.unicode;
      if (m) for (const [c, g] of m) { const old = this.backwards.get(g); if (c >= 32 && (old === undefined || c < old.codePointAt(0)!)) this.backwards.set(g, String.fromCodePoint(c)); }
    }
    return this.backwards.get(gid) ?? '';
  }

  program(): FontProgram | null {
    if (this.programCache === undefined) this.programCache = this.type3 ? null : readProgram(this.r, this.descriptor);
    return this.programCache;
  }

  /** The glyph number a code draws, or -1. */
  gid(code: number): number {
    const p = this.program();
    if (!p) return -1;
    if (this.type0) {
      const cid = this.cid(code);
      if (p.cids) return p.cids.get(cid) ?? -1;
      if (this.cidToGid === undefined) { const s = asStream(this.r, this.descendant?.get('CIDToGIDMap')); this.cidToGid = s ? decodeStream(this.r, s).data : null; }
      if (this.cidToGid) return cid * 2 + 1 < this.cidToGid.length ? (this.cidToGid[cid * 2] << 8) | this.cidToGid[cid * 2 + 1] : -1;
      return cid;
    }
    const name = this.glyphs[code] ?? (p.encoding?.get(code) ?? null);
    if (p.kind !== 'truetype' || !p.sfnt) return name ? p.names?.get(name) ?? -1 : -1;
    const s = p.sfnt;
    if (name && (this.named || !this.symbolic)) {
      const u = glyphText(name).codePointAt(0);
      const a = u === undefined ? undefined : s.chart(3, 1)?.get(u) ?? s.chart(0)?.get(u);
      if (a) return a;
      const mac = encoding('MacRoman').indexOf(name), b = mac >= 0 ? s.chart(1, 0)?.get(mac) : undefined;
      if (b) return b;
      const c = s.names().get(name);
      if (c) return c;
    }
    const m = s.chart(3, 0);
    return m?.get(code) ?? m?.get(0xf000 + code) ?? s.chart(1, 0)?.get(code) ?? s.chart(3, 1)?.get(code) ?? -1;
  }

  private programWidth(code: number): number | undefined {
    const p = this.embedded ? this.program() : null;
    if (!p?.sfnt) return undefined;
    const g = this.gid(code);
    return g > 0 ? p.sfnt.advance(g) : undefined;
  }

  /** True when this font can really draw the letter with this code. */
  has(code: number): boolean {
    if (this.used.has(code)) return true;
    if (this.type3) { const n = this.glyphs[code]; return !!n && asStream(this.r, asDict(this.r, this.dict.get('CharProcs'))?.get(n)) !== null; }
    if (!this.embedded) return this.type0 ? false : !!this.glyphs[code];
    const p = this.program();
    if (!p) return false;
    const g = this.gid(code);
    return g > 0 && p.draws(g);
  }

  /** True when the letter certainly puts something on the paper. */
  private draws(code: number): boolean {
    const p = this.embedded && !this.type3 ? this.program() : null, g = p ? this.gid(code) : -1;
    return !!p && g > 0 && g < p.glyphCount && p.draws(g);
  }
  /** True when the letter is certainly just empty room. */
  isEmpty(code: number): boolean {
    const p = this.embedded && !this.type3 ? this.program() : null, g = p ? this.gid(code) : -1;
    return !!p && g > 0 && g < p.glyphCount && !p.draws(g);
  }

  /** The bytes that write a character in this font, or null when the font does not contain it. */
  encode(ch: string): Encoded | null {
    if (!this.reverse) {
      this.reverse = new Map();
      const add = (code: number): void => {
        const t = this.text(code);
        if (!t || !this.sure(code)) return;
        const old = this.reverse!.get(t);
        if (old === undefined || (this.used.has(code) && !this.used.has(old))) this.reverse!.set(t, code);
      };
      if (!this.type0) for (let c = 0; c < 256; c++) add(c);
      else if (this.toUnicode) for (const c of this.toUnicode.keys()) add(c);
    }
    let code = this.reverse.get(ch);
    if (code === undefined && this.type0 && this.cmap?.identity) {
      // Fully stored fonts can also tell which glyph belongs to a character.
      const s = this.program()?.sfnt, g = s?.unicode?.get(ch.codePointAt(0)!);
      if (g && this.gid(g) === g) code = g;
    }
    if (code === undefined) return null;
    if (this.natural(code) <= 0 && !/^\p{M}/u.test(ch)) return null; // nobody could say how much room it needs
    if (ch === ' ' ? this.width(code) <= 0 || !(this.used.has(code) || !this.embedded || this.gid(code) >= 0) : !this.has(code)) return null;
    return { code, bytes: this.bytes(code) };
  }
  private bytes(code: number): Uint8Array {
    if (!this.type0) return Uint8Array.of(code);
    const out = new Uint8Array(this.cmap?.size(code) ?? 2);
    for (let i = out.length - 1, c = code; i >= 0; i--) { out[i] = c & 255; c = Math.floor(c / 256); }
    return out;
  }
  /** Forget which codes go with which letters: called after more pages were read. */
  learn(code: number): void { if (!this.used.has(code)) { this.used.add(code); this.reverse = null; } }

  /** Natural width of a letter. Many files say 0, or nothing, for letters they never used, although the font does have them. */
  natural(code: number): number {
    const w = this.width(code);
    if (this.type3 || (w > 0 && this.widths.has(this.cid(code)))) return w;
    if (this.embedded) { const v = this.programWidth(code); return v ? v / 1000 : w; }
    const name = this.glyphs[code], v = this.standard && name ? standardWidth(this.standard, name) : undefined;
    return v ? v / 1000 : w;
  }
  /** Width a letter takes up on the paper. Accents that sit on another letter have none. */
  room(code: number, text: string): number {
    const w = this.width(code);
    if (this.type3 || (w !== 0 && this.widths.has(this.cid(code))) || !text || /^\p{M}/u.test(text) || this.isEmpty(code)) return w;
    return this.natural(code);
  }

  /** Width of a normal space, for a font size of 1. */
  get space(): number {
    const c = this.encode(' ');
    const w = c ? this.width(c.code) : 0;
    return w > 0.1 && w < 1.2 ? w : this.style.mono ? 0.6 : 0.26;
  }
}

/** "TimesNewRomanPS-BoldMT" to "Times New Roman". */
export function prettyName(n: string): string {
  let s = n.replace(/^[A-Z]{6}\+/, '').replace(/[,-].*$/, '').replace(/(PS)?MT$|PS$/, '').replace(/(Bold|Italic|Oblique|Regular)+$/, '');
  if (!s) s = n;
  return s.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim() || 'Font';
}

const fonts = new WeakMap<Dict, PdfFont>();
export function loadFont(r: Resolver, dict: Dict): PdfFont {
  let f = fonts.get(dict);
  if (!f) fonts.set(dict, f = new PdfFont(r, dict));
  return f;
}
