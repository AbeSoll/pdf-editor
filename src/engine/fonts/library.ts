// The fonts that come with the program. They are used for new text, and for letters that the
// document's own font does not contain (most PDFs only store the letters they needed).
import type { Change } from '../core/doc.ts';
import { latin1, toLatin1 } from '../core/bytes.ts';
import { decodeStream } from '../core/filters.ts';
import { asDict, asStream, Dict, Name, PdfString, Ref, Stream, type Obj, type Resolver } from '../core/objects.ts';
import { readToUnicode, writeToUnicode } from './cmap.ts';
import { loadFont, PdfFont, type FontStyle } from './pdffont.ts';
import { Sfnt } from './sfnt.ts';

export type FamilyId = 'sans' | 'serif' | 'mono' | 'humanist' | 'book' | 'hand' | 'script' | 'pen' | 'symbols' | 'symbols2';

interface Family {
  id: FamilyId;
  file: string;
  /** What people know it as. */
  label: string;
  serif: boolean;
  mono: boolean;
  /** Bold and italic files exist. */
  four: boolean;
}
const FAMILIES: Family[] = [
  { id: 'sans', file: 'Arimo', label: 'Arial', serif: false, mono: false, four: true },
  { id: 'serif', file: 'Tinos', label: 'Times New Roman', serif: true, mono: false, four: true },
  { id: 'humanist', file: 'EditHumanist', label: 'Calibri', serif: false, mono: false, four: true },
  { id: 'book', file: 'Caladea', label: 'Cambria', serif: true, mono: false, four: true },
  { id: 'mono', file: 'Cousine', label: 'Courier New', serif: true, mono: true, four: true },
  { id: 'hand', file: 'Caveat', label: 'Handwriting', serif: false, mono: false, four: false },
  { id: 'script', file: 'GreatVibes', label: 'Elegant script', serif: false, mono: false, four: false },
  { id: 'pen', file: 'HomemadeApple', label: 'Pen', serif: false, mono: false, four: false },
  { id: 'symbols', file: 'NotoSansSymbols', label: 'Symbols', serif: false, mono: false, four: false },
  { id: 'symbols2', file: 'NotoSansSymbols2', label: 'Symbols', serif: false, mono: false, four: false },
];
export const familyOf = (id: FamilyId): Family => FAMILIES.find((f) => f.id === id)!;
/** Fonts offered for new text. */
export const OFFERED: { id: FamilyId; label: string }[] = FAMILIES.filter((f) => !f.id.startsWith('symbols')).map(({ id, label }) => ({ id, label }));

/** The name people know for one of our fonts, found by the name stored in a document. */
export function shownName(family: string): string {
  const n = family.replace(/[\s_]/g, '').toLowerCase();
  return FAMILIES.find((f) => f.file.toLowerCase() === n)?.label ?? family;
}

/** A font file that can be typed with. Letters are numbered the way the file numbers them. */
export class Face {
  readonly key: string;
  readonly name: string;
  readonly sfnt: Sfnt;
  readonly look: Partial<FontStyle>;
  /** The complete font as if it were stored in a document. */
  readonly font: PdfFont;
  constructor(key: string, name: string, bytes: Uint8Array, look: Partial<FontStyle>) {
    this.key = key; this.name = name; this.look = look;
    const s = this.sfnt = new Sfnt(bytes);
    const all = new Map<number, Obj>([[1, new Stream(new Dict(), bytes)]]), r: Resolver = { get: (n) => all.get(n) ?? null };
    this.font = new PdfFont(r, fontDict(name, s, widthList(s, everyGlyph(s)), new Ref(1), null, look));
    Object.assign(this.font.style, look);
  }
}
const everyGlyph = (s: Sfnt): number[] => Array.from({ length: s.glyphCount }, (_, i) => i);

/** Loads font files when they are first needed. */
export class Library {
  private readonly load: (file: string) => Promise<Uint8Array>;
  private readonly faces = new Map<string, Promise<Face>>();
  private readonly ready = new Map<string, Face>();
  /** Font files the user added, by name. */
  readonly own: Face[] = [];
  constructor(load: (file: string) => Promise<Uint8Array>) { this.load = load; }

  static key(id: FamilyId, bold: boolean, italic: boolean): string {
    const f = familyOf(id);
    return `${f.file}-${f.four ? (bold ? (italic ? 'BoldItalic' : 'Bold') : italic ? 'Italic' : 'Regular') : 'Regular'}`;
  }
  face(id: FamilyId, bold = false, italic = false): Promise<Face> {
    const f = familyOf(id), key = Library.key(id, bold, italic);
    let p = this.faces.get(key);
    if (!p) {
      p = this.load(`${key}.ttf`).then((b) => { const face = new Face(key, key, b, { family: f.label, bold: bold && f.four, italic: italic && f.four, serif: f.serif, mono: f.mono }); this.ready.set(key, face); return face; });
      p.catch(() => this.faces.delete(key));
      this.faces.set(key, p);
    }
    return p;
  }
  /** The face if it is already loaded. */
  now(id: FamilyId, bold = false, italic = false): Face | null { return this.ready.get(Library.key(id, bold, italic)) ?? null; }

  /** Adds a font file from the user's computer. */
  add(bytes: Uint8Array): Face | null {
    let s: Sfnt;
    try { s = new Sfnt(bytes); } catch { return null; }
    if (!s.has('glyf') || !s.unicode || !s.glyphCount) return null;
    const n = s.title(), key = `own:${n.full}`;
    const old = this.own.find((f) => f.key === key);
    if (old) return old;
    const bold = /bold|black|heavy/i.test(n.style), italic = /ital|obli/i.test(n.style);
    const f = new Face(key, n.post, bytes, { family: n.family, bold, italic });
    this.own.push(f);
    return f;
  }
}

/** Which of our families looks most like a font. */
export function similar(s: FontStyle, name: string): FamilyId {
  const n = name.toLowerCase();
  if (/arimo/.test(n)) return 'sans';
  if (/tinos/.test(n)) return 'serif';
  if (s.mono || /cousine/.test(n)) return 'mono';
  if (/calibri|carlito|candara|corbel|edithumanist/.test(n)) return 'humanist';
  if (/cambria|caladea|constantia/.test(n)) return 'book';
  if (/greatvibes|script|vivaldi|zapfino|edwardian|brush/.test(n)) return 'script';
  if (/homemadeapple/.test(n)) return 'pen';
  if (/caveat|hand(?!book)|comic|segoeprint|ink/.test(n)) return 'hand';
  return s.serif ? 'serif' : 'sans';
}
/** True when our font has exactly the same letter widths as this one. */
export const isTwin = (name: string): boolean => /^(arial(?!narrow|black|rounded|unicode)|helvetica(?!neue|narrow|cond)|liberation(sans(?!narrow)|serif|mono)|arimo|tinos|cousine|times|nimbus(sans|roman|mono)|courier(new|std|ps|$|-|,)|calibri(?!light)|carlito|cambria(?!math)|caladea|edithumanist)/i.test(name.replace(/[\s_]/g, ''));

// ---- Putting our fonts into a document ----------------------------------------

/** Which letters a font object written by this program holds. */
const contents = new WeakMap<Dict, Set<number>>();

/** The object numbers our fonts got in a document. */
export class FontShelf {
  private readonly nums = new Map<string, Ref>();
  private readonly byNum = new Map<number, Face>();
  private readonly take: () => number;
  constructor(newNum: () => number) { this.take = newNum; }
  ref(face: Face): Ref {
    let r = this.nums.get(face.key);
    if (!r) { this.nums.set(face.key, r = new Ref(this.take())); this.byNum.set(r.num, face); }
    return r;
  }
  /** Our font behind an entry of a page's font list. */
  faceOf(o: Obj): Face | null { return o instanceof Ref ? this.byNum.get(o.num) ?? null : null; }

  /** Makes sure the document holds these letters. */
  write(c: Change, face: Face, glyphs: Iterable<number>): void {
    const ref = this.ref(face), old = asDict(c, ref), have = old ? contents.get(old) : undefined;
    const all = new Set(have);
    for (const g of glyphs) all.add(g);
    if (have && all.size === have.size) return;
    all.add(0);
    const list = [...all].sort((a, b) => a - b), s = face.sfnt;
    const file = c.add(new Stream(new Dict(), s.subset(list)));
    const names = new Map<number, string>();
    for (const [ch, g] of s.unicode!) if (all.has(g)) { const o = names.get(g); if (o === undefined || ch < o.codePointAt(0)!) names.set(g, String.fromCodePoint(ch)); }
    const d = fontDict(`${tag(list)}+${face.name}`, s, widthList(s, list), file, c.add(new Stream(new Dict(), writeToUnicode(names))), face.look, c);
    contents.set(d, all);
    c.put(ref.num, d);
  }
}

/** Completes a font of the document for letters it was not used for so far: what they mean, and how wide they are. */
export function teach(c: Change, num: number, font: PdfFont, letters: Iterable<number>): void {
  const old = asDict(c, new Ref(num));
  if (!old) return;
  const now = loadFont(c, old), codes = [...letters], wide = codes.filter((n) => font.short(n) && now.short(n)).map((n): [number, number] => [n, font.natural(n)]);
  let d = wide.length ? now.widened(wide, (o) => c.add(o)) : old;
  if (codes.some((n) => !now.told(n))) {
    const s = asStream(c, old.get('ToUnicode')), known = readToUnicode(c, s ?? undefined), table = known && s instanceof Stream ? toLatin1(decodeStream(c, s).data) : '', names = new Map<number, string>();
    for (const n of [...(known ? [] : font.used), ...codes]) { const t = font.text(n); if (t && !known?.has(n)) names.set(n, t); }
    if (!table.includes('endcmap')) for (const [n, t] of known ?? []) names.set(n, t);
    d = d.with({ ToUnicode: c.add(new Stream(new Dict(), writeToUnicode(names, table))) });
  }
  if (d !== old) c.put(num, d);
}

function tag(glyphs: number[]): string {
  let h = 7;
  for (const g of glyphs) h = (h * 31 + g) >>> 0;
  let t = '';
  for (let i = 0; i < 6; i++) { t += String.fromCharCode(65 + (h % 26)); h = Math.floor(h / 26) + 7 * (i + 1); }
  return t;
}

function fontDict(name: string, s: Sfnt, w: Obj[], file: Ref, unicode: Ref | null, look: Partial<FontStyle>, c?: Change): Dict {
  const k = 1000, flags = 4 | (look.mono ? 1 : 0) | (look.serif ? 2 : 0) | (s.italicAngle ? 64 : 0);
  const descriptor = Dict.of({
    Type: Name.of('FontDescriptor'), FontName: Name.of(name), Flags: flags, FontBBox: s.box.map((v) => Math.round(v * k)), ItalicAngle: s.italicAngle,
    Ascent: Math.round(s.ascent * k), Descent: Math.round(s.descent * k), CapHeight: Math.round(s.capHeight * k), StemV: /bold/i.test(name) ? 140 : 80, FontFile2: file,
  });
  const down = Dict.of({
    Type: Name.of('Font'), Subtype: Name.of('CIDFontType2'), BaseFont: Name.of(name),
    CIDSystemInfo: Dict.of({ Registry: new PdfString(latin1('Adobe')), Ordering: new PdfString(latin1('Identity')), Supplement: 0 }),
    FontDescriptor: c ? c.add(descriptor) : descriptor, CIDToGIDMap: Name.of('Identity'), DW: 0, W: w,
  });
  return Dict.of({ Type: Name.of('Font'), Subtype: Name.of('Type0'), BaseFont: Name.of(name), Encoding: Name.of('Identity-H'), DescendantFonts: [c ? c.add(down) : down], ToUnicode: unicode ?? undefined });
}

const round = (v: number): number => Math.round(v * 100) / 100;
/** Widths of glyphs in the form a PDF wants: runs of neighbours together. */
function widthList(s: Sfnt, glyphs: number[]): Obj[] {
  const out: Obj[] = [];
  for (let i = 0; i < glyphs.length;) {
    const run: number[] = [];
    let j = i;
    for (; j < glyphs.length && glyphs[j] === glyphs[i] + run.length; j++) run.push(round(s.advance(glyphs[j])));
    out.push(glyphs[i], run);
    i = j;
  }
  return out;
}

/** Every font a page can use, nested drawings included. */
export function fontsOf(r: Resolver, resources: Dict | null, out: Map<Dict, Obj>, seen = new Set<Dict>()): void {
  if (!resources || seen.has(resources) || seen.size > 2000) return;
  seen.add(resources);
  for (const [, o] of asDict(r, resources.get('Font'))?.map ?? []) { const d = asDict(r, o); if (d && !out.has(d)) out.set(d, o); }
  for (const [, o] of asDict(r, resources.get('XObject'))?.map ?? []) { const x = asStream(r, o); if (x?.dict.has('Resources')) fontsOf(r, asDict(r, x.dict.get('Resources')), out, seen); }
}
