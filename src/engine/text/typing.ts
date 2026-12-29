// Turns typed characters into letters of the right font, and changes how letters look.
import type { Doc } from '../core/doc.ts';
import { asDict, type Dict, type Obj } from '../core/objects.ts';
import { fontsOf, isTwin, similar, type Face, type FamilyId, type FontShelf, type Library } from '../fonts/library.ts';
import { loadFont, type PdfFont } from '../fonts/pdffont.ts';
import { isBlank, looks, paintOf, style, type Cell, type Rule, type Style } from './model.ts';

export interface StyleChange {
  /** One of our families, or the name of a font that is in the document. */
  family?: FamilyId | { name: string };
  size?: number;
  /** Makes everything bigger or smaller by a factor. */
  scale?: number;
  bold?: boolean;
  italic?: boolean;
  color?: number;
  under?: boolean;
  strike?: boolean;
}

interface Option { font: PdfFont; fontObj: Obj; ours: boolean }

/** Made-up bold: the outline of the letters is drawn as well. */
const THICK = 0.03, LEAN = 0.2126;
export const isBold = (s: Style): boolean => s.font.style.bold || (s.mode === 2 && s.outline > 0.012 * looks(s) && s.stroke.rgb === s.fill.rgb);
export const isItalic = (s: Style): boolean => s.font.style.italic || s.skew > 0.1;

export const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

export class Typist {
  private readonly doc: Doc;
  readonly library: Library;
  readonly shelf: FontShelf;
  constructor(doc: Doc, library: Library, shelf: FontShelf) { this.doc = doc; this.library = library; this.shelf = shelf; }

  // ---- Which fonts there are ---------------------------------------------------

  private known: { font: PdfFont; obj: Obj }[] | null = null;
  /** All fonts of the document. */
  get fonts(): { font: PdfFont; obj: Obj }[] {
    if (this.known) return this.known;
    const all = new Map<Dict, Obj>(), d = this.doc, seen = new Set<Dict>();
    for (const p of d.state.pages) fontsOf(d, asDict(d, d.page(p.num).get('Resources')), all, seen);
    const list: { font: PdfFont; obj: Obj }[] = [];
    for (const [dict, obj] of all) { try { list.push({ font: loadFont(d, dict), obj }); } catch { /* a broken font is of no use */ } }
    return (this.known = list);
  }
  /** Pages were added: look for their fonts again. */
  forget(): void { this.known = null; this.choices.clear(); }

  private async similar(s: Style, bold = isBold(s), italic = isItalic(s)): Promise<Face> {
    const id = similar(s.font.style, s.font.name);
    return this.library.face(id, bold, italic);
  }
  private readonly choices = new Map<PdfFont, Option[]>();
  /** Fonts to try for a letter, best first. Loads them when needed. */
  private async options(s: Style): Promise<Option[]> {
    const old = this.choices.get(s.font);
    if (old) return old;
    const f = s.font, list: Option[] = [{ font: f, fontObj: s.fontObj, ours: false }];
    const add = (font: PdfFont, fontObj: Obj, ours = false): void => { if (!list.some((o) => o.font === font)) list.push({ font, fontObj, ours }); };
    if (!f.type3 && !f.vertical) {
      for (const o of this.fonts) if (o.font.name === f.name && !o.font.type3 && !o.font.vertical) add(o.font, o.obj);
      for (const o of this.fonts) if (o.font.style.family === f.style.family && o.font.style.bold === f.style.bold && o.font.style.italic === f.style.italic && !o.font.type3 && !o.font.vertical) add(o.font, o.obj);
    }
    const plain = (n: string): string => n.toLowerCase().replace(/[^a-z\d]/g, '').replace(/mt$|regular$/g, '');
    for (const o of this.library.own) if (plain(o.font.style.family) === plain(f.style.family) && o.font.style.bold === f.style.bold && o.font.style.italic === f.style.italic) add(o.font, this.shelf.ref(o), true);
    const ours = this.shelf.faceOf(s.fontObj);
    if (ours) add(ours.font, s.fontObj, true);
    else { const face = await this.similar(s, f.style.bold, f.style.italic); add(face.font, this.shelf.ref(face), true); }
    this.choices.set(f, list);
    return list;
  }
  /** Fonts for signs that ordinary fonts do not have. */
  private async spare(): Promise<Option[]> {
    const faces = await Promise.all([this.library.face('sans'), this.library.face('symbols2'), this.library.face('symbols')]);
    return [...this.library.own, ...faces].map((f) => ({ font: f.font, fontObj: this.shelf.ref(f), ours: true }));
  }

  /** How our letters have to be stretched to be as wide as the document's. */
  private fit(from: Style, to: PdfFont): { size: number; stretch: number } {
    const f = from.font;
    if (f === to || isTwin(f.name)) return { size: from.size, stretch: from.stretch };
    let a = 0, b = 0, n = 0;
    for (const ch of 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPRSTUVW0123456789') {
      const x = f.encode(ch), y = to.encode(ch);
      if (!x || !y || !f.width(x.code)) continue;
      a += f.width(x.code); b += to.width(y.code); n++;
    }
    const k = n >= 4 && b ? a / b : 1;
    if (f.type3) return { size: n >= 4 ? from.size * k : looks(from), stretch: from.stretch };
    return { size: from.size, stretch: from.stretch * Math.max(0.7, Math.min(1.15, k)) };
  }
  private dressed(wish: Style, o: Option): Style {
    if (o.font === wish.font) return wish;
    const fit = o.ours ? this.fit(wish, o.font) : { size: wish.size, stretch: wish.stretch };
    // A real bold or italic font needs no made-up one.
    const lean = o.font.style.italic && !wish.font.style.italic ? 0 : wish.skew;
    return style({ ...wish, font: o.font, fontObj: o.fontObj, ...fit, skew: lean, wish });
  }

  // ---- Letters -----------------------------------------------------------------

  /** The letter in this look, taken from another font if need be. Null when no font has it. */
  async letter(t: string, wish: Style): Promise<Cell | null> {
    const list = await this.options(wish);
    for (const o of list) { const c = this.from(t, wish, o); if (c) return c; }
    for (const o of await this.spare()) { const c = this.from(t, wish, o); if (c) return c; }
    return null;
  }
  private from(t: string, wish: Style, o: Option): Cell | null {
    const e = o.font.encode(t);
    if (!e) return null;
    const s = this.dressed(wish, o);
    return { t, style: s, code: e.bytes, w: o.font.natural(e.code) * s.size * s.stretch + s.space, line: -1, index: -1, step: 0 };
  }

  /** A look that uses one of our fonts, with nothing special about it. */
  async plain(family: FamilyId, size: number, change: StyleChange = {}): Promise<Style> {
    const face = await this.library.face(family), black = paintOf(0);
    const s = style({ font: face.font, fontObj: this.shelf.ref(face), size, stretch: 1, skew: 0, rise: 0, space: 0, fill: black, stroke: black, mode: 0, outline: 0, fillAlpha: 1, strokeAlpha: 1, blend: null, mask: null, under: null, strike: null, twins: null });
    return this.change(s, change);
  }

  blank(s: Style, near: Cell | undefined): Cell {
    const e = s.font.encode(' ');
    if (near && near.style === s && !near.code && near.w > 0) return { t: ' ', style: s, code: null, w: near.w, line: -1, index: -1, step: 0 };
    if (e && s.font.width(e.code) > 0.05) return { t: ' ', style: s, code: e.bytes, w: s.font.width(e.code) * s.size * s.stretch + s.space, line: -1, index: -1, step: 0 };
    return { t: ' ', style: s, code: null, w: near && !near.code && near.w > 0 ? near.w * (looks(s) / looks(near.style)) : s.font.space * s.size * s.stretch + s.space, line: -1, index: -1, step: 0 };
  }

  /** Letters for typed or pasted text. Line ends become '\n' cells. */
  async cells(text: string, wish: Style, near?: Cell): Promise<{ cells: Cell[]; missing: string[] }> {
    const cells: Cell[] = [], missing: string[] = [];
    const clean = text.normalize('NFC').replace(/\r\n?|\u2028|\u2029/g, '\n').replace(/\t/g, '    ').replace(/[\0-\x09\x0b-\x1f\x7f\u200b-\u200f\u2060\ufeff\ufe0e\ufe0f]/g, '');
    for (const { segment } of segmenter.segment(clean)) {
      if (segment === '\n') { cells.push({ t: '\n', style: wish, code: null, w: 0, line: -1, index: -1, step: 0 }); continue; }
      if (segment === ' ' || segment === '\u00a0' || segment === '\u202f') { cells.push(this.blank(wish, near)); continue; }
      if (RTL.test(segment)) { missing.push(segment); continue; }
      const one = await this.letter(segment, wish);
      if (one) { cells.push(one); continue; }
      const parts = [...segment];
      const several = parts.length > 1 ? await Promise.all(parts.map((p) => this.letter(p, wish))) : [];
      if (several.length && several.every((c) => c)) cells.push(...(several as Cell[])); else missing.push(segment);
    }
    return { cells, missing };
  }

  // ---- Looks -------------------------------------------------------------------

  /** The look a letter was meant to have. */
  static wanted = (s: Style): Style => s.wish ?? s;

  /** The changed look, using a real bold or italic font where there is one. */
  async change(base: Style, c: StyleChange): Promise<Style> {
    let s: Style = { ...base, wish: undefined };
    const h = looks(base);
    if (c.family !== undefined || (c.bold !== undefined && c.bold !== isBold(base)) || (c.italic !== undefined && c.italic !== isItalic(base))) {
      const bold = c.bold ?? isBold(base), italic = c.italic ?? isItalic(base);
      const plain = { size: h, stretch: 1, skew: 0, mode: base.mode === 2 && !base.font.style.bold && isBold(base) ? 0 : base.mode };
      const find = (family: string): { font: PdfFont; obj: Obj } | undefined => this.fonts.find((o) => o.font.style.family === family && o.font.style.bold === bold && o.font.style.italic === italic && !o.font.type3 && !o.font.vertical);
      const family = c.family;
      if (typeof family === 'string') {
        const face = await this.library.face(family, bold, italic);
        s = { ...s, ...plain, font: face.font, fontObj: this.shelf.ref(face) };
        s = made(s, bold, italic);
      } else {
        const name = family?.name ?? base.font.style.family;
        const own = this.library.own.filter((f) => f.font.style.family === name), best = own.find((f) => f.font.style.bold === bold && f.font.style.italic === italic) ?? own[0];
        const hit = find(name), other = hit ? undefined : this.fonts.find((o) => o.font.style.family === name && !o.font.type3 && !o.font.vertical);
        if (best) s = made({ ...s, ...plain, font: best.font, fontObj: this.shelf.ref(best) }, bold, italic);
        else if (hit) s = { ...s, ...plain, stretch: family ? 1 : base.stretch, font: hit.font, fontObj: hit.obj };
        else if (family && other) s = made({ ...s, ...plain, font: other.font, fontObj: other.obj }, bold, italic);
        else if (isTwin(base.font.name) || (!bold && base.font.style.bold) || (!italic && base.font.style.italic)) {
          const face = await this.similar(base, bold, italic), fit = this.fit(base, face.font);
          s = { ...s, ...plain, ...fit, font: face.font, fontObj: this.shelf.ref(face) };
        } else s = made({ ...s, mode: plain.mode, skew: base.font.style.italic ? base.skew : 0 }, bold, italic);
      }
    }
    if (c.size !== undefined || c.scale !== undefined) {
      const k = c.scale ?? c.size! / shownSize(base), rule = (r: Rule | null): Rule | null => (r ? { ...r, dv: r.dv * k, thick: r.thick * k } : null);
      s = { ...s, size: s.size * k, space: s.space * k, rise: s.rise * k, outline: s.outline * k, under: rule(s.under), strike: rule(s.strike), twins: s.twins?.map((t) => ({ ...t, du: t.du * k, dv: t.dv * k })) ?? null };
    }
    if (c.color !== undefined) {
      const p = paintOf(c.color), rule = (r: Rule | null): Rule | null => (r && r.paint.rgb === base.fill.rgb ? { ...r, paint: p } : r);
      s = { ...s, fill: p, stroke: base.stroke.rgb === base.fill.rgb || base.mode === 1 ? p : s.stroke, under: rule(s.under), strike: rule(s.strike), twins: null };
    }
    const size = looks(s);
    if (c.under !== undefined) s = { ...s, under: c.under ? s.under ?? { dv: -0.115 * size, thick: 0.055 * size, paint: s.fill } : null };
    if (c.strike !== undefined) s = { ...s, strike: c.strike ? s.strike ?? { dv: 0.27 * size, thick: 0.055 * size, paint: s.fill } : null };
    return style(s);
  }

  /** The same letters in another look. Letters nobody can name keep their font. */
  async restyle(cells: readonly Cell[], c: StyleChange): Promise<Cell[]> {
    const looksNew = new Map<Style, Style>(), out: Cell[] = [], cache = new Map<string, Cell | null>();
    const ids = new Map<Style, number>();
    for (const x of cells) {
      const wish = Typist.wanted(x.style);
      let to = looksNew.get(wish);
      if (!to) { looksNew.set(wish, to = await this.change(wish, c)); ids.set(to, ids.size); }
      if (x.t === '\n') { out.push({ ...x, style: to }); continue; }
      const same = to.font === wish.font && to.stretch === wish.stretch, k = to.size / wish.size;
      if (isBlank(x)) {
        if (same || !x.code) out.push(same && k === 1 && x.style === wish ? { ...x, style: to } : { ...x, style: to, w: x.w * (looks(to) / looks(wish)), line: -1, index: -1, step: 0 });
        else out.push(this.blank(to, undefined));
        continue;
      }
      if (same && x.style === wish) { out.push(k === 1 ? { ...x, style: to } : { ...x, style: to, w: x.w * k, line: -1, index: -1, step: 0 }); continue; }
      const key = `${ids.get(to)}|${x.t}`;
      let n = cache.get(key);
      if (n === undefined) cache.set(key, n = x.t === '\ufffd' || !x.t ? null : await this.whole(x.t, to));
      if (n) out.push({ ...n, split: x.split });
      else out.push({ ...x, style: style({ ...to, font: x.style.font, fontObj: x.style.fontObj, size: x.style.size * k, stretch: x.style.stretch, wish: undefined }), w: x.w * k, line: -1, index: -1, step: 0 });
    }
    return out;
  }
  private async whole(t: string, wish: Style): Promise<Cell | null> {
    const one = await this.letter(t, wish);
    if (one || [...t].length < 2) return one;
    return null;
  }
}

/** The font size people know: joined with the scale the page is drawn at. */
export const shownSize = (s: Style): number => Math.round(looks(s) * 100) / 100;

/** Adds made-up bold or italic where the font itself is not. */
function made(s: Style, bold: boolean, italic: boolean): Style {
  let r = s;
  if (bold && !s.font.style.bold) r = { ...r, mode: 2, stroke: r.fill, strokeAlpha: r.fillAlpha, outline: THICK * looks(r) };
  if (italic && !s.font.style.italic) r = { ...r, skew: LEAN };
  return r;
}
