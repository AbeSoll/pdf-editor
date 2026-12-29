// Everything the screens can ask for: open, draw, change, undo, save.
// Places on a page are given the way a person sees the page: in points, from the top left corner, y down.
import { addCover, addHighlight, addImage, addPicture, addShape, addStrokes, type Ink, type PictureData, type ShapeKind } from './content/add.ts';
import { Below, inkOf, type Goal, type Shared } from './content/below.ts';
import { arrangeThings, copyThings, deleteThings, moveThings, recolor, type ShapeLook } from './content/moves.ts';
import { colorAround, eraseArea, type Pixels } from './content/erase.ts';
import { PageEdit } from './content/patch.ts';
import { addBlank, addLike, bringPages, copyPages, deletePages, movePages, turnPages } from './pages.ts';
import { emptyPage, layers, readContent, type Image, type PageContent } from './content/read.ts';
import { findThings, type Thing } from './content/things.ts';
import { dressForms, fieldsOn, fillField, type FieldValue, type FieldView } from './forms/fields.ts';
import { Doc, type Change, type DocState, type PageEntry, type PageShape } from './core/doc.ts';
import { area, boxOf, growth, ID, invert, mul, tx, ty, type Box, type Mat } from './core/matrix.ts';
import { asDict, asNum, Dict, Name, PdfError } from './core/objects.ts';
import { annotsOf, carryAnnots, moveAnnots, rectOf } from './notes/annots.ts';
import { FontShelf, Library, shownName, type FamilyId } from './fonts/library.ts';
import { type OpenResult, Pdfium, type PdfiumDoc, type Picture } from './render/pdfium.ts';
import { findBlocks } from './text/blocks.ts';
import { areaOf, emitText, replaceText, storeFonts } from './text/emit.ts';
import { type Flow } from './text/flow.ts';
import { fromU, fromV, looks, style, toU, toV, type Frame, type Style, type TextBlock } from './text/model.ts';
import { areasOf, findIn } from './text/find.ts';
import { TextSession, type Command, type LookView } from './text/session.ts';
import { Typist, type StyleChange } from './text/typing.ts';

export type { Picture } from './render/pdfium.ts';
export type { LookView } from './text/session.ts';
export type { FieldValue, FieldView } from './forms/fields.ts';
/** Some found words: an area for every line they stand on. Fixed ones can be seen but not changed. */
export interface FoundView { areas: number[][]; fixed: boolean }

export interface PageInfo { id: number; rev: number; width: number; height: number }
export interface DocInfo {
  pages: PageInfo[];
  /** What can be undone and redone, in words. */
  undo: string | null;
  redo: string | null;
  /** Something changed since the file was opened or saved. */
  changed: boolean;
  /** The page the last step was about. */
  at: number | null;
}
export interface Opened { ok: true; info: DocInfo; warnings: Warning[]; readOnly: boolean }
export type Warning = 'signed' | 'locked' | 'password' | 'xfa' | 'repaired';
export type OpenAnswer = Opened | { ok: false; reason: 'password' | 'unsupported' | 'damaged' };

/** Something that can be picked up on a page. */
export interface ThingView {
  id: string;
  kind: 'text' | 'image' | 'shape';
  /** Four corners, x and y, top left first. */
  corners: number[];
  back: boolean;
  order: number;
  /** Text that can be typed in. */
  editable: boolean;
  /** Text that is only there for searching, behind a photo of a page. */
  hidden: boolean;
  label: string;
  /** Lines and filled areas of a shape, for finding out what is under the mouse. Null: the whole box counts. */
  lines: number[][] | null;
  fills: number[][] | null;
  stroke: number | null;
  /** For text: the colour of the letters, or null when they have several. */
  fill: number | null;
  width: number | null;
}

export interface TextUi {
  page: number;
  thing: string | null;
  a: number;
  f: number;
  length: number;
  /** The cursor, from top to bottom. */
  caret: number[];
  /** The selected letters, one four-cornered area per line. */
  marks: number[][];
  /** The frame around the text. */
  box: number[];
  wraps: boolean;
  look: LookView;
  picked: string;
  canUndo: boolean;
  canRedo: boolean;
  changed: boolean;
  /** Typed letters that no font has. */
  missing: string[];
  /** What stands below made room. */
  below: {
    /** Goes up each time something else has moved: then the page behind the text needs a new picture. */
    step: number;
    /** There is not enough room on the page. */
    full: boolean;
    /** How far boxes to fill in went down. Null when they will be on a new page. */
    fields: Record<number, number | null>;
  };
  /** How it looks now, without the page behind it. Null as long as nothing changed. */
  picture: { x: number; y: number; scale: number; width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> } | null;
}
export type TextCommand = Command | { do: 'edge'; side: 'left' | 'right'; x: number; y: number } | { do: 'push'; on: boolean };
export interface NewLook { family: FamilyId; size: number; bold?: boolean; italic?: boolean; color?: number }

/** The answer to a change on a page: the new page list, and the things that were changed, as they are called now. */
export interface Done { info: DocInfo; picked: string[]; /** New pages for what did not fit any more. */ more?: number }
interface Wanted { kind: ThingView['kind']; corners: number[] }

/** A line of text for marking with the mouse: where it starts, which way it runs, and where each letter begins. */
export interface TextLine { block: number; x: number; y: number; dx: number; dy: number; ux: number; uy: number; up: number; down: number; at: number[]; text: string[] }

interface Step { state: DocState; label: string; page: number | null }
interface Model { rev: number; num: number; shape: PageShape; content: PageContent; blocks: TextBlock[]; things: Thing[]; view: ThingView[] }
interface Typing {
  entry: PageEntry; shape: PageShape; content: PageContent; thing: string | null; text: TextSession; base: PdfiumDoc | null;
  things: Thing[];
  /** What stands below goes down when the text gets longer. */
  push: boolean;
  below: Below | null;
  /** For which size of the text that was worked out, what came out, and how often it changed. */
  seen: string; key: string; step: number;
  /** The page is full: what stands where on this page and new ones. */
  over: Shared | null;
}

export class Editor {
  private readonly engine: Pdfium;
  readonly library: Library;
  private original: PdfiumDoc | null = null;
  private opened: Doc | null = null;
  private shelf!: FontShelf;
  private typist!: Typist;
  /** Pages nobody changed, by revision: where they are in the opened file. */
  private untouched = new Map<number, number>();
  private past: Step[] = [];
  private future: Step[] = [];
  private saved: DocState | null = null;
  private at: number | null = null;
  readOnly = false;

  constructor(engine: Pdfium, library: Library) { this.engine = engine; this.library = library; }

  get doc(): Doc { if (!this.opened) throw new PdfError('No file is open.'); return this.opened; }

  // ---- Opening and saving --------------------------------------------------------

  /** Reads a file. Locked and damaged ones are read from the clean copy the drawing engine makes. */
  private load(bytes: Uint8Array, password: string): { ok: true; drawn: PdfiumDoc; doc: Doc; repaired: boolean } | { ok: false; reason: 'password' | 'unsupported' | 'damaged' } {
    let r: OpenResult = this.engine.open(bytes, password), doc: Doc | null = null, repaired = false;
    if (!r.ok && r.reason === 'damaged') { // our own reader finds its way through more kinds of damage
      try { bytes = new Doc(bytes).save(); r = this.engine.open(bytes); repaired = true; } catch { /* nothing to be done */ }
      if (r.ok && !r.doc.pageCount) { r.doc.close(); return { ok: false, reason: 'damaged' }; }
    }
    if (!r.ok) return r;
    if (!r.doc.encrypted) { try { doc = new Doc(bytes); } catch { /* read the repaired copy below */ } }
    if (!doc || doc.state.pages.length !== r.doc.pageCount) {
      try { doc = new Doc(r.doc.copy()); } catch { r.doc.close(); return { ok: false, reason: 'damaged' }; }
      repaired ||= !r.doc.encrypted;
    }
    return { ok: true, drawn: r.doc, doc, repaired };
  }
  open(bytes: Uint8Array, password = ''): OpenAnswer {
    const l = this.load(bytes, password);
    if (!l.ok) return l;
    const { doc } = l, r = { doc: l.drawn }, warnings: Warning[] = l.repaired ? ['repaired'] : [];
    this.close();
    this.original = r.doc; this.opened = doc;
    this.readOnly = !r.doc.mayChange;
    if (this.readOnly) warnings.push('locked');
    if (password && r.doc.encrypted) warnings.push('password');
    this.shelf = new FontShelf(() => doc.newNum());
    this.typist = new Typist(doc, this.library, this.shelf);
    this.saved = doc.state;
    if (doc.state.pages.length === r.doc.pageCount) doc.state.pages.forEach((p, i) => { if (!doc.hasBoxes(p.num)) this.untouched.set(p.rev, i); });
    const form = asDict(doc, doc.catalog.get('AcroForm'));
    if (asNum(doc, form?.get('SigFlags'), 0) & 1) warnings.push('signed');
    if (form?.has('XFA') && doc.catalog.get('NeedsRendering') === true) warnings.push('xfa');
    return { ok: true, info: this.info(), warnings, readOnly: this.readOnly };
  }
  /** Unlocks a protected file for changes with the owner's password. */
  unlock(password: string): boolean {
    if (this.original?.unlockOwner(password)) this.readOnly = false;
    return !this.readOnly;
  }
  close(): void {
    this.typing?.base?.close(); this.typing = null;
    for (const m of this.minis.values()) m.close();
    this.minis.clear(); this.models.clear(); this.untouched.clear(); this.shapes.clear();
    this.original?.close();
    this.original = this.opened = this.saved = null; this.clip = null; this.past = []; this.future = []; this.at = null; this.readOnly = false;
  }

  /** The finished file. */
  save(): Uint8Array {
    const bytes = this.doc.save(), check = this.engine.open(bytes);
    // Nobody should ever get a file that does not open.
    if (!check.ok) throw new PdfError('The file could not be written.');
    const pages = check.doc.pageCount;
    check.doc.close();
    if (pages !== this.doc.state.pages.length) throw new PdfError('The file could not be written.');
    return bytes;
  }
  markSaved(): DocInfo { this.saved = this.doc.state; return this.info(); }

  private readonly shapes = new Map<number, PageShape>();
  shape(p: PageEntry): PageShape {
    let s = this.shapes.get(p.rev);
    if (!s) this.shapes.set(p.rev, s = this.doc.shape(p.num));
    return s;
  }
  info(): DocInfo {
    const s = this.doc.state;
    return {
      pages: s.pages.map((p) => { const { width, height } = this.shape(p); return { id: p.id, rev: p.rev, width, height }; }),
      undo: this.past.at(-1)?.label ?? null, redo: this.future.at(-1)?.label ?? null, changed: s !== this.saved, at: this.at,
    };
  }
  entry(id: number): PageEntry {
    const p = this.doc.state.pages.find((x) => x.id === id);
    if (!p) throw new PdfError('This page is gone.');
    return p;
  }

  // ---- History -------------------------------------------------------------------

  apply(c: Change, label: string, page: number | null): DocInfo {
    this.past.push({ state: this.doc.state, label, page });
    if (this.past.length > 300) this.past.shift();
    this.future = [];
    this.doc.apply(c);
    this.at = page;
    return this.info();
  }
  undo(): DocInfo { return this.step(this.past, this.future); }
  redo(): DocInfo { return this.step(this.future, this.past); }
  private step(from: Step[], to: Step[]): DocInfo {
    const s = from.pop();
    if (s) { to.push({ ...s, state: this.doc.state }); this.doc.state = s.state; this.at = s.page; }
    return this.info();
  }

  // ---- Drawing -------------------------------------------------------------------

  private readonly minis = new Map<number, PdfiumDoc>();
  private readonly KEEP = 6;
  private mini(p: PageEntry): PdfiumDoc {
    let d = this.minis.get(p.rev);
    if (d) { this.minis.delete(p.rev); this.minis.set(p.rev, d); return d; }
    d = this.small(this.doc.onePage(p.num));
    this.minis.set(p.rev, d);
    if (this.minis.size > this.KEEP) { const [old, gone] = this.minis.entries().next().value!; gone.close(); this.minis.delete(old); }
    return d;
  }
  private small(bytes: Uint8Array): PdfiumDoc {
    const r = this.engine.open(bytes);
    if (!r.ok) throw new PdfError('This page could not be drawn.');
    return r.doc;
  }
  /** A picture of a page or a part of it. Null when the page has changed in the meantime. */
  draw(id: number, rev: number, scale: number, region?: { x: number; y: number; width: number; height: number }): Picture | null {
    const p = this.doc.state.pages.find((x) => x.id === id);
    if (!p || p.rev !== rev) return null;
    const index = this.untouched.get(rev), o = { scale, region };
    if (index !== undefined && this.original) {
      const a = this.original.size(index), b = this.shape(p);
      if (Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1) return this.original.draw(index, o);
    }
    return this.mini(p).draw(0, o);
  }

  // ---- Whole pages ---------------------------------------------------------------------

  private pageStep(label: string, work: (c: Change) => number[] | void, at: number | null): { info: DocInfo; pages: number[] } {
    const c = this.doc.change(), pages = work(c) ?? [];
    return { info: this.apply(c, label, pages[0] ?? at), pages };
  }
  /** Puts pages in front of another page (null: at the end). */
  movePages(ids: number[], before: number | null): DocInfo { return this.pageStep(ids.length > 1 ? 'Move pages' : 'Move page', (c) => movePages(c, ids, before), ids[0]).info; }
  turnPages(ids: number[], by: number): DocInfo { return this.pageStep(ids.length > 1 ? 'Turn pages' : 'Turn page', (c) => turnPages(c, ids, by), ids[0]).info; }
  deletePages(ids: number[]): DocInfo {
    const all = this.doc.state.pages, last = all.findIndex((p) => ids.includes(p.id)), near = all.slice(last).find((p) => !ids.includes(p.id)) ?? all.slice(0, Math.max(0, last)).at(-1);
    return this.pageStep(ids.length > 1 ? 'Delete pages' : 'Delete page', (c) => deletePages(c, ids), near?.id ?? null).info;
  }
  copyPages(ids: number[]): { info: DocInfo; pages: number[] } { return this.pageStep(ids.length > 1 ? 'Copy pages' : 'Copy page', (c) => copyPages(c, ids), null); }
  /** An empty page behind another one, in the same size. */
  addBlank(after: number | null): { info: DocInfo; pages: number[] } {
    const all = this.doc.state.pages, near = this.shape(all.find((p) => p.id === after) ?? all[0]);
    return this.pageStep('Add page', (c) => [addBlank(c, after, near.width, near.height)], null);
  }
  /** Adds all pages of another PDF behind a page. */
  addPdf(bytes: Uint8Array, password: string, after: number | null): { ok: true; info: DocInfo; pages: number[] } | { ok: false; reason: 'password' | 'unsupported' | 'damaged' | 'locked' } {
    const l = this.load(bytes, password);
    if (!l.ok) return l;
    const allowed = l.drawn.mayChange;
    l.drawn.close();
    if (!allowed) return { ok: false, reason: 'locked' };
    const r = this.pageStep('Add pages', (c) => bringPages(c, l.doc, l.doc.state.pages, after), null);
    this.typist.forget();
    return { ok: true, ...r };
  }
  /** Turns a picture into a page of its own, the size of the page next to it. */
  addPicturePage(picture: PictureData, after: number | null): { info: DocInfo; pages: number[] } {
    const all = this.doc.state.pages, near = this.shape(all.find((p) => p.id === after) ?? all[0]);
    return this.pageStep('Add page', (c) => {
      const p = addPicture(c, picture);
      if (!p) throw new PdfError('This picture could not be read.');
      const long = Math.max(near.width, near.height), short = Math.min(near.width, near.height), wide = p.width > p.height, W = wide ? long : short, H = wide ? short : long, k = Math.min(W / p.width, H / p.height), w = p.width * k, h = p.height * k;
      const id = addBlank(c, after, W, H), num = c.pages.find((x) => x.id === id)!.num, e = new PageEdit(c, num, emptyPage());
      addImage(e, p.ref, [w, 0, 0, h, (W - w) / 2, (H - h) / 2]);
      e.finish();
      return [id];
    }, null);
  }
  /** A new file with only some of the pages. */
  extract(ids: number[]): Uint8Array {
    const d = this.doc, all = d.state;
    d.state = { ...all, pages: all.pages.filter((p) => ids.includes(p.id)) };
    try { return this.save(); } finally { d.state = all; }
  }

  // ---- What is on a page ------------------------------------------------------------

  private readonly models = new Map<number, Model>();
  model(p: PageEntry): Model {
    let m = this.models.get(p.rev);
    if (m) { this.models.delete(p.rev); this.models.set(p.rev, m); return m; }
    const d = this.doc, shape = this.shape(p), content = readContent(d, d.page(p.num), layers(d, d.catalog)), blocks = findBlocks(content, shape.box);
    for (const b of blocks) this.ownFonts(b);
    const things = findThings(content, blocks, shape.box);
    m = { rev: p.rev, num: p.num, shape, content, blocks, things, view: things.map((t) => viewOf(t, shape.toView)) };
    this.models.set(p.rev, m);
    if (this.models.size > 8) this.models.delete(this.models.keys().next().value!);
    return m;
  }
  /** Text written with our own fonts: the complete font instead of the few letters stored in the file. */
  private ownFonts(b: TextBlock): void {
    const known = new Map<Style, Style>();
    const whole = (s: Style): Style => {
      let n = known.get(s);
      if (!n) { const f = this.shelf.faceOf(s.fontObj); known.set(s, n = f && f.font !== s.font ? style({ ...s, font: f.font }) : s); }
      return n;
    };
    for (let i = 0; i < b.cells.length; i++) { const c = b.cells[i], s = whole(c.style); if (s !== c.style) b.cells[i] = { ...c, style: s }; }
  }
  things(id: number): ThingView[] { return this.model(this.entry(id)).view; }

  /** Runs a change of what is drawn on one page. */
  edit(id: number, label: string, work: (e: PageEdit, m: Model, c: Change) => void): DocInfo {
    const p = this.entry(id), m = this.model(p), c = this.doc.change(), e = new PageEdit(c, p.num, m.content);
    work(e, m, c);
    e.finish();
    return this.apply(c, label, id);
  }
  private picked(m: Model, ids: string[]): Thing[] { const s = new Set(ids); return m.things.filter((t) => s.has(t.id)); }
  /** A movement on the screen as a movement on the page. */
  private onPage(shape: PageShape, t: Mat): Mat { return mul(mul(shape.toView, t), invert(shape.toView) ?? ID); }

  /** Things get new names when a page changes. This finds them again by what they are and where they should be. */
  private refind(id: number, want: Wanted[]): string[] {
    const list = this.model(this.entry(id)).view, out: string[] = [];
    const size = (c: number[]): [number, number, number, number] => { const xs = [c[0], c[2], c[4], c[6]], ys = [c[1], c[3], c[5], c[7]], x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys); return [(x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0]; };
    for (const w of want) {
      const a = size(w.corners);
      let best: ThingView | null = null, least = 4 + 0.35 * Math.hypot(a[2], a[3]);
      for (const t of list) {
        if (t.kind !== w.kind || out.includes(t.id)) continue;
        const b = size(t.corners), d = Math.hypot(a[0] - b[0], a[1] - b[1]) + 0.15 * (Math.abs(a[2] - b[2]) + Math.abs(a[3] - b[3])) - 1e-4 * t.order;
        if (d < least) { least = d; best = t; }
      }
      if (best) out.push(best.id);
    }
    return out;
  }
  private wanted(m: Model, ids: string[], t: Mat = ID): Wanted[] { const s = new Set(ids); return m.view.filter((v) => s.has(v.id)).map((v) => ({ kind: v.kind, corners: flatten(t, v.corners) })); }
  /** The thing drawn last: what was just added. */
  private top(id: number): string[] { let best: ThingView | null = null; for (const t of this.model(this.entry(id)).view) if (!best || t.order > best.order) best = t; return best ? [best.id] : []; }

  deleteThings(id: number, ids: string[]): Done { return { info: this.edit(id, 'Delete', (e, m) => deleteThings(e, this.picked(m, ids))), picked: [] }; }
  moveThings(id: number, ids: string[], t: Mat): Done {
    const want = this.wanted(this.model(this.entry(id)), ids, t);
    return { info: this.edit(id, 'Move', (e, m) => moveThings(e, this.picked(m, ids), this.onPage(m.shape, t))), picked: this.refind(id, want) };
  }
  arrange(id: number, ids: string[], to: 'front' | 'back'): Done {
    const want = this.wanted(this.model(this.entry(id)), ids);
    return { info: this.edit(id, to === 'front' ? 'Bring to front' : 'Send to back', (e, m) => {
      const mine = this.picked(m, ids), low = Math.min(...mine.map((t) => t.order));
      // Behind everything, but still in front of what fills the whole page.
      const floor = m.things.filter((t) => t.back && t.order < low && t.items.length).sort((a, b) => b.order - a.order)[0], last = floor?.items[floor.items.length - 1];
      arrangeThings(e, mine, to, to === 'back' && last ? e.placeAfter(last as Image, m.shape.box) : undefined);
    }), picked: this.refind(id, want) };
  }
  recolor(id: number, ids: string[], look: ShapeLook): Done {
    const want = this.wanted(this.model(this.entry(id)), ids);
    return { info: this.edit(id, 'Change colour', (e, m) => recolor(e, this.picked(m, ids).flatMap((t) => t.shapes), look)), picked: this.refind(id, want) };
  }
  private clip: { from: number; model: Model; ids: string[]; times: number } | null = null;
  copyThings(id: number, ids: string[]): void { this.clip = { from: id, model: this.model(this.entry(id)), ids, times: 0 }; }
  pasteThings(id: number): Done {
    const c = this.clip;
    if (!c) return { info: this.info(), picked: [] };
    const step = c.from === id ? 12 * ++c.times : 0, t: Mat = [1, 0, 0, 1, step, step], shape = this.shape(this.entry(id));
    const move = mul(mul(c.model.shape.toView, t), invert(shape.toView) ?? ID), want = this.wanted(c.model, c.ids, t);
    return { info: this.edit(id, 'Paste', (e) => copyThings(e, this.picked(c.model, c.ids), move)), picked: this.refind(id, want) };
  }

  // ---- Find and replace -----------------------------------------------------------------------

  /** Where some words stand on a page. */
  findOn(id: number, query: string, exact: boolean): FoundView[] {
    const m = this.model(this.entry(id)), v = m.shape.toView;
    return m.blocks.flatMap((b) => findIn(b, query, exact).map((h) => ({ areas: areasOf(b, h.from, h.to).map((q) => flatten(v, q)), fixed: b.vertical || b.invisible })));
  }
  /** Writes other words in place of the found ones, all in one step. With `only`, just that one on the page. */
  async replaceFound(ids: number[], query: string, words: string, exact: boolean, only: number | null): Promise<{ info: DocInfo; done: number; left: number; missing: string[] }> {
    const c = this.doc.change(), missing: string[] = [];
    let done = 0, left = 0;
    for (const id of ids) {
      const p = this.entry(id), m = this.model(p), news: { block: TextBlock; text: TextSession }[] = [];
      let n = 0;
      for (const b of m.blocks) {
        const hits = findIn(b, query, exact).filter(() => { const k = n++; return only === null || k === only; });
        if (!hits.length) continue;
        if (b.vertical || b.invisible) { left += hits.length; continue; }
        const text = new TextSession(this.typist, b, m.shape.box);
        for (const h of hits.reverse()) { // from the back, so the places of the others stay right
          const say = h.pre + words + h.post;
          await text.run({ do: 'select', from: h.from, to: h.to });
          await text.run(say ? { do: 'insert', text: say } : { do: 'delete', unit: 'back' });
        }
        missing.push(...text.missing);
        done += hits.length;
        news.push({ block: b, text });
      }
      if (!news.length) continue;
      const e = new PageEdit(c, p.num, m.content);
      for (const { block, text } of news) { this.writeFonts(c, text.flow); replaceText(e, block, text.empty ? null : text.flow, text.frame); }
      e.finish();
    }
    return { info: done ? this.apply(c, done > 1 ? 'Replace words' : 'Replace word', ids[0]) : this.info(), done, left, missing };
  }

  // ---- Forms ----------------------------------------------------------------------------

  /** The boxes to fill in on a page. */
  fields(id: number): FieldView[] { const p = this.entry(id); return fieldsOn(this.doc, this.doc.root, this.doc.page(p.num), p.num, this.shape(p).toView); }
  async fill(id: number, field: number, value: FieldValue): Promise<DocInfo> {
    const c = this.doc.change();
    return (await fillField(c, this.typist, this.entry(id).num, field, value)) ? this.apply(c, 'Fill in', id) : this.info();
  }
  /** Some files hold answers without a picture of them. They get one when the file is opened. */
  async showAnswers(): Promise<DocInfo> {
    const c = this.doc.change();
    if (await dressForms(c, this.typist)) { this.doc.apply(c); this.saved = this.doc.state; }
    return this.info();
  }

  // ---- New things ----------------------------------------------------------------------

  private flat(shape: PageShape): (p: number[]) => number[] {
    const m = invert(shape.toView) ?? ID;
    return (p) => flatten(m, p);
  }
  strokes(id: number, lines: number[][], ink: Ink, label = 'Draw'): Done { return { info: this.edit(id, label, (e, m) => addStrokes(e, lines.map(this.flat(m.shape)), ink)), picked: this.top(id) }; }
  highlight(id: number, quads: number[][], color: number): Done { return { info: this.edit(id, 'Highlight', (e, m) => addHighlight(e, quads.map(this.flat(m.shape)), color)), picked: [] }; }
  addShape(id: number, kind: ShapeKind, p: [number, number, number, number], ink: Ink): Done {
    // Drawn upright as seen on the screen, whichever way the page is turned.
    const info = this.edit(id, 'Add shape', (e, m) => {
      const [x0, y0, x1, y1] = p, up = invert(m.shape.toView) ?? ID, line = kind === 'line' || kind === 'arrow';
      addShape(e, kind, line ? [x0, -y0, x1, -y1] : [Math.min(x0, x1), -Math.max(y0, y1), Math.max(x0, x1), -Math.min(y0, y1)], ink, mul([1, 0, 0, -1, 0, 0], up));
    });
    return { info, picked: this.top(id) };
  }
  /** Places a picture in a box on the screen: x, y, width, height. */
  addImage(id: number, picture: PictureData, at: [number, number, number, number], angle = 0, label = 'Add picture'): Done {
    const info = this.edit(id, label, (e, m, c) => {
      const p = addPicture(c, picture);
      if (!p) throw new PdfError('This picture could not be read.');
      const [x, y, w, h] = at, k = Math.cos(angle), s = Math.sin(angle), cx = x + w / 2, cy = y + h / 2;
      const seen: Mat = mul([w, 0, 0, -h, -w / 2, h / 2], [k, s, -s, k, cx, cy]);
      addImage(e, p.ref, mul(seen, invert(m.shape.toView) ?? ID));
    });
    return { info, picked: this.top(id) };
  }
  cover(id: number, box: Box, color: number): DocInfo { return this.edit(id, 'Cover', (e, m) => addCover(e, boxOf(invert(m.shape.toView) ?? ID, box), color)); }
  /** Really takes away everything inside a box on the screen: x0, y0, x1, y1. */
  async erase(id: number, box: Box): Promise<Done> {
    const p = this.entry(id), m = this.model(p), c = this.doc.change(), e = new PageEdit(c, p.num, m.content), area = boxOf(invert(m.shape.toView) ?? ID, box), scale = 2;
    const near = this.draw(id, p.rev, scale, { x: Math.floor(box[0] * scale) - 4, y: Math.floor(box[1] * scale) - 4, width: Math.ceil((box[2] - box[0]) * scale) + 8, height: Math.ceil((box[3] - box[1]) * scale) + 8 });
    const color = near ? colorAround(near, 4, 4, near.width - 5, near.height - 5) : 0xffffff;
    const left = await eraseArea(e, m.content, area, {
      color,
      pixels: (i) => this.pixels(i),
      store: async (x) => {
        let solid = true;
        for (let k = 3; k < x.data.length; k += 4) if (x.data[k] !== 255) { solid = false; break; }
        const jpeg = solid && x.width * x.height > 40_000 ? await toJpeg(x) : null;
        return addPicture(c, jpeg ? { kind: 'jpeg', bytes: jpeg } : { kind: 'rgba', ...x })!.ref;
      },
    });
    if (left) addCover(e, area, color);
    e.finish();
    return { info: this.apply(c, 'Erase', id), picked: [] };
  }
  /** A picture of the page by itself, with the size it is stored in. */
  private pixels(i: Image): Pixels | null {
    let w = asNum(this.doc, i.dict.get('Width') ?? i.dict.get('W'), 0), h = asNum(this.doc, i.dict.get('Height') ?? i.dict.get('H'), 0);
    if (!w || !h) return null;
    const k = Math.min(1, Math.sqrt(24e6 / (w * h)));
    w = Math.max(1, Math.round(w * k)); h = Math.max(1, Math.round(h * k));
    const c = this.doc.change(), num = c.add(new Dict()).num, e = new PageEdit(c, num, emptyPage()), at = e.end(), back = invert(i.state.ctm);
    if (!back) return null;
    // Without its frame and see-through settings: those are added again when it goes back on the page.
    e.insert(at, e.copyOf(at, { ...i, state: { ...i.state, clip: null, mask: null, blend: null, fillAlpha: 1, strokeAlpha: 1 } }, mul(back, [w, 0, 0, h, 0, 0])));
    c.put(num, Dict.of({ Type: Name.of('Page'), MediaBox: [0, 0, w, h] }));
    e.finish();
    const d = this.small(this.doc.onePage(num, c));
    try { return d.draw(0, { scale: 1, clear: true, annotations: false }); } finally { d.close(); }
  }
  /** Swaps a picture for another one in the same place, keeping its shape. */
  replaceImage(id: number, thing: string, picture: PictureData): Done {
    const info = this.edit(id, 'Replace picture', (e, m, c) => {
      const [t] = this.picked(m, [thing]), p = addPicture(c, picture);
      if (!t || !p) throw new PdfError('This picture could not be read.');
      const o = t.corners, w = Math.hypot(o[2] - o[0], o[3] - o[1]) || 1, h = Math.hypot(o[6] - o[0], o[7] - o[1]) || 1, k = Math.min(w / p.width, h / p.height) , a = (p.width * k) / w, b = (p.height * k) / h;
      const ux = o[2] - o[0], uy = o[3] - o[1], vx = o[0] - o[6], vy = o[1] - o[7], x = o[6] + (ux * (1 - a)) / 2 + (vx * (1 - b)) / 2, y = o[7] + (uy * (1 - a)) / 2 + (vy * (1 - b)) / 2;
      deleteThings(e, [t]);
      addImage(e, p.ref, [ux * a, uy * a, vx * b, vy * b, x, y]);
    });
    return { info, picked: this.top(id) };
  }

  // ---- Typing ----------------------------------------------------------------------------

  typing: Typing | null = null;

  /** Starts typing in a block of text, with the cursor at a place on the screen. */
  async textOpen(id: number, thing: string, x: number, y: number, unit: 'letter' | 'word' | 'paragraph' = 'letter', push = true): Promise<TextUi | null> {
    const p = this.entry(id), m = this.model(p), t = m.things.find((k) => k.id === thing);
    if (!t?.block || t.block.vertical) return null;
    this.typing?.base?.close();
    const below = this.belowOn({ entry: p, shape: m.shape, things: m.things }), w = below.walls(t.block), hold = push ? below.foothold(t.block) : null;
    const back = invert(m.shape.toView) ?? ID, f = t.block.frame, u = (x: number): number => (Number.isFinite(x) ? toU(f, tx(back, x, 0), ty(back, x, 0)) : x), v = (y: number): number => toV(f, tx(back, 0, y), ty(back, 0, y));
    this.typing = { entry: p, shape: m.shape, content: m.content, thing, text: new TextSession(this.typist, t.block, m.shape.box, w ? { left: u(w.left), right: u(w.right), cell: w.cell } : undefined, hold && { v: t.block.lines.at(-1)!.v + v(hold.down) - v(0), up: v(0) - v(hold.up) }), base: null, things: m.things, push, below, seen: '', key: '', step: 0, over: null };
    return this.textRun([{ do: 'point', x, y, extend: false, unit }], 1);
  }
  /** Starts new text at a place on the screen. */
  async textNew(id: number, x: number, y: number, look: NewLook, width: number | null = null): Promise<TextUi> {
    const p = this.entry(id), m = this.model(p), back = invert(m.shape.toView) ?? ID, px = tx(back, x, y), py = ty(back, x, y);
    const frame: Frame = { c: Math.round(back[0]), s: Math.round(back[1]), flip: 1 }, u = toU(frame, px, py), v = toV(frame, px, py) - 0.32 * look.size;
    const s = await this.typist.plain(look.family, look.size, { bold: look.bold || undefined, italic: look.italic || undefined, color: look.color });
    const flow: Flow = { cells: [], lines: [], align: 'left', left: u, right: width === null ? null : u + width, axis: u, para: { first: 0, left: 0 }, lead: 1.2 * look.size, v, base: look.size, free: false };
    this.typing?.base?.close();
    this.typing = { entry: p, shape: m.shape, content: m.content, thing: null, text: new TextSession(this.typist, { frame, flow, look: s }, m.shape.box), base: null, things: m.things, push: false, below: null, seen: '', key: '', step: 0, over: null };
    return this.textRun([], 1);
  }

  /** Runs commands on the open text. The answer holds a picture of it at the given scale (pixels per point). */
  async textRun(commands: TextCommand[], scale: number): Promise<TextUi> {
    const t = this.typing;
    if (!t) throw new PdfError('No text is open.');
    const back = invert(t.shape.toView) ?? ID;
    t.text.missing = [];
    for (const c of commands) {
      if (c.do === 'point') await t.text.run({ ...c, x: tx(back, c.x, c.y), y: ty(back, c.x, c.y) });
      else if (c.do === 'push') { if (t.text.block) t.push = c.on; }
      else if (c.do === 'shift') await t.text.run({ do: 'shift', dx: c.dx * back[0] + c.dy * back[2], dy: c.dx * back[1] + c.dy * back[3] });
      else if (c.do === 'edge') {
        const v = t.text.view(), u = toU(v.frame, tx(back, c.x, c.y), ty(back, c.x, c.y));
        await t.text.run({ do: 'width', left: c.side === 'left' ? Math.min(u, v.right - 4) : v.left, right: c.side === 'right' ? Math.max(u, v.left + 4) : v.right });
      } else await t.text.run(c);
    }
    return this.textUi(scale);
  }

  private textUi(scale: number): TextUi {
    const t = this.typing!, v = t.text.view(), m = t.shape.toView, f = v.frame;
    const at = (u: number, w: number): [number, number] => { const x = fromU(f, u, w), y = fromV(f, u, w); return [tx(m, x, y), ty(m, x, y)]; };
    const marks: number[][] = [], lo = Math.min(v.a, v.f), hi = Math.max(v.a, v.f);
    if (lo !== hi) for (const l of v.lines) {
      const a = Math.max(lo, l.from), b = Math.min(hi, l.to);
      if (a > b || (a === b && !(hi > l.to && lo <= l.to))) continue;
      const u0 = a < l.to ? l.u[a - l.from] : l.end, u1 = (b < l.to ? l.u[b - l.from] : l.end) + (hi > l.to && !l.soft ? 0.25 * (l.up - l.down) : 0); // a line end that is selected too shows a little extra
      marks.push([...at(u0, l.v + l.up), ...at(u1, l.v + l.up), ...at(u1, l.v + l.down), ...at(u0, l.v + l.down)]);
    }
    const c = v.caret, below = this.makeWay(t);
    return {
      page: t.entry.id, thing: t.thing, a: v.a, f: v.f, length: v.length,
      caret: [tx(m, c[0], c[1]), ty(m, c[0], c[1]), tx(m, c[2], c[3]), ty(m, c[2], c[3])], marks,
      box: [...at(v.left, v.top), ...at(v.right, v.top), ...at(v.right, v.bottom), ...at(v.left, v.bottom)],
      wraps: v.wraps, look: v.look, picked: v.picked, canUndo: v.canUndo, canRedo: v.canRedo, changed: v.changed, missing: t.text.missing,
      below: { step: t.step, full: (t.over?.pages.length ?? 0) > 1, fields: Object.fromEntries([...below?.goals(t.over) ?? []].map(([id, g]) => [id, g.page ? null : g.d])) },
      picture: v.changed ? this.textPicture(scale) : null,
    };
  }

  /** Works out what has to go down to make room for the open text. Null when nothing does. */
  private makeWay(t: Typing): Below | null {
    const { block, flow, frame, layout } = t.text, now = t.push && block && t.text.changed && !t.content.cut ? inkOf(t.shape.toView, frame, flow.cells, layout.lines, layout.u0, layout.u1) : null;
    // Text that was dragged somewhere else pushes nothing.
    const stays = !!now && frame === block!.frame && Math.abs(flow.v - t.text.lift - block!.lines[0].v) < 0.5 * now.line, seen = stays ? now.box.map((v) => Math.round(v * 5)).join() : '';
    if (seen !== t.seen) {
      t.seen = seen; t.over = null;
      if (stays) {
        t.below ??= this.belowOn(t);
        t.below.reset(); t.below.push(block!, now);
        if (t.below.short > 1 && t.shape.height > 160) {
          t.below.reset(); t.below.push(block!, now, true);
          t.over = t.below.share({ flow, frame, lay: layout }, block!);
        }
      }
      // The first lines that run past the end make the page number under them disappear, so they count too.
      const { over } = t, past = over?.units.filter((u) => u.page && u.g === over.me).length ?? 0, key = stays ? t.below!.key + (over ? `/${over.pages.length}/${Math.min(4, past)}` : '') : '';
      if (key !== t.key) { t.key = key; t.step++; t.base?.close(); t.base = null; }
    }
    return stays ? t.below : null;
  }
  private belowOn(t: Pick<Typing, 'entry' | 'shape' | 'things'>): Below {
    const v = t.shape.toView;
    return new Below(t.shape, t.things, annotsOf(this.doc, this.doc.page(t.entry.num)).flatMap((a) => { const b = rectOf(this.doc, a.dict); return b ? [{ id: a.id, box: boxOf(v, b), rides: a.type !== 'Widget' || a.hidden }] : []; }));
  }
  /** Moves what has to go down. */
  private carryOut(b: Below, e: PageEdit, shape: PageShape): void { b.carryOut(e); this.sink(e, shape, b.goals(null)); }
  /** Moves notes, links and boxes to fill in. */
  private sink(e: PageEdit, shape: PageShape, goals: ReadonlyMap<number, Goal>, far = (g: Goal): number => g.d): void {
    const back = invert(shape.toView) ?? ID;
    moveAnnots(e.change, e.num, new Map([...goals].map(([id, g]) => [id, [back[2] * far(g), back[3] * far(g)] as const])));
  }

  /** The open text by itself on clear paper. */
  textPicture(scale: number): TextUi['picture'] {
    const t = this.typing;
    if (!t || t.text.empty) return { x: 0, y: 0, scale, width: 1, height: 1, data: new Uint8ClampedArray(4) };
    const { flow, frame, layout } = t.text, c = this.doc.change(), num = t.entry.num;
    const e = new PageEdit(c, num, emptyPage());
    this.writeFonts(c, flow);
    e.insert(e.end(), emitText(e, e.end(), frame, flow, layout));
    e.finish();
    const pad = 0.4 * flow.base + 2, b = boxOf(t.shape.toView, areaOf(frame, layout)), { width } = t.shape, height = Math.max(t.shape.height, t.over ? b[3] + pad : 0);
    // On a full page the paper gets longer while somebody types.
    if (height > t.shape.height) { const longer = [...boxOf(invert(t.shape.toView) ?? ID, [0, 0, width, height])]; c.setPage(num, { MediaBox: longer, CropBox: longer }); }
    const doc = this.small(this.doc.onePage(num, c));
    const x0 = Math.floor(Math.max(0, b[0] - pad) * scale), y0 = Math.floor(Math.max(0, b[1] - pad) * scale);
    const x1 = Math.ceil(Math.min(width, b[2] + pad) * scale), y1 = Math.ceil(Math.min(height, b[3] + pad) * scale);
    if (x1 <= x0 || y1 <= y0) { doc.close(); return { x: 0, y: 0, scale, width: 1, height: 1, data: new Uint8ClampedArray(4) }; }
    const p = doc.draw(0, { scale, region: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, clear: true, annotations: false });
    doc.close();
    return { x: x0 / scale, y: y0 / scale, scale, ...p };
  }
  /** The page without the open text. */
  textBase(scale: number, region?: { x: number; y: number; width: number; height: number }): (Picture & { step: number }) | null {
    const t = this.typing;
    if (!t) return null;
    if (!t.base) {
      const c = this.doc.change(), e = new PageEdit(c, t.entry.num, t.content);
      if (t.text.block) replaceText(e, t.text.block, null);
      const way = this.makeWay(t);
      if (way && t.over) { // what will be on a new page is gone from here
        way.carryOver(t.over, null, t.text.block!, (n) => (n ? null : e));
        this.sink(e, t.shape, way.goals(t.over), (g) => (g.page ? 1e4 : g.d));
      } else if (way) this.carryOut(way, e, t.shape);
      e.finish();
      t.base = this.small(this.doc.onePage(t.entry.num, c));
    }
    return { ...t.base.draw(0, { scale, region }), step: t.step };
  }

  /** Ends typing. The changed text becomes part of the page. */
  textClose(keep = true): Done {
    const t = this.typing;
    this.typing = null;
    t?.base?.close();
    if (!t || !keep || !t.text.changed || (!t.text.block && t.text.empty)) return { info: this.info(), picked: t?.thing ? [t.thing] : [] };
    const area = this.textBox(t), way = this.makeWay(t);
    const { flow, frame, block, empty } = t.text, c = this.doc.change(), e = new PageEdit(c, t.entry.num, t.content);
    this.writeFonts(c, flow);
    let more = 0;
    if (way && t.over) more = this.carryOver(way, t, e);
    else {
      if (block) replaceText(e, block, empty ? null : flow, frame);
      else e.insert(e.end(), emitText(e, e.end(), frame, flow, t.text.layout));
      if (way) this.carryOut(way, e, t.shape);
      e.finish();
    }
    const info = this.apply(c, block ? (empty ? 'Delete text' : 'Edit text') : 'Add text', t.entry.id);
    return { info, more, picked: empty ? [] : this.refind(t.entry.id, [{ kind: 'text', corners: area }]) };
  }
  /** The page is too small for all of it: the last part goes onto new pages right after this one. Gives how many. */
  private carryOver(way: Below, t: Typing, e: PageEdit): number {
    const c = e.change, { block, flow, frame, layout } = t.text, own = { flow, frame, lay: layout }, edits = [e];
    let after = t.entry.id;
    const sheet = (n: number): PageEdit => {
      while (edits.length <= n) {
        after = addLike(c, after, e.num);
        const x = new PageEdit(c, c.pages.find((p) => p.id === after)!.num, emptyPage());
        copyThings(x, t.things.filter((k) => k.back && (k.kind === 'image' || (k.shapes.length < 4 && area(k.box) > 0.85 * area(t.shape.box)))), ID); // a coloured page stays coloured
        edits.push(x);
      }
      return edits[n];
    };
    const all = way.share(own, block!), goals = way.goals(all);
    way.carryOver(all, own, block!, sheet);
    for (const g of goals.values()) sheet(g.page);
    for (const x of edits) x.finish();
    this.sink(e, t.shape, goals);
    edits.forEach((x, n) => { if (n) carryAnnots(c, e.num, x.num, new Set([...goals].filter(([, g]) => g.page === n).map(([id]) => id))); });
    return edits.length - 1;
  }
  private textBox(t: Typing): number[] {
    const v = t.text.view(), f = v.frame, out: number[] = [];
    for (const [u, w] of [[v.left, v.top], [v.right, v.top], [v.right, v.bottom], [v.left, v.bottom]]) out.push(fromU(f, u, w), fromV(f, u, w));
    return flatten(t.shape.toView, out);
  }

  private writeFonts(c: Change, flow: Flow): void { storeFonts(c, this.shelf, flow); }

  /** Changes how whole blocks of text look, without opening them. */
  async restyle(id: number, ids: string[], change: StyleChange): Promise<Done> {
    const p = this.entry(id), m = this.model(p), want = this.wanted(m, ids), done: { block: TextBlock; flow: Flow; frame: Frame }[] = [];
    for (const t of this.picked(m, ids)) {
      if (!t.block || t.block.vertical) continue;
      const s = new TextSession(this.typist, t.block, m.shape.box);
      await s.run({ do: 'all' }); await s.run({ do: 'style', change });
      done.push({ block: t.block, flow: s.flow, frame: s.frame });
    }
    const info = this.edit(id, 'Change text', (e, _m, c) => { for (const d of done) { this.writeFonts(c, d.flow); replaceText(e, d.block, d.flow, d.frame); } });
    return { info, picked: this.refind(id, want) };
  }

  /** All lines of text on a page, for marking words with the mouse. */
  lines(id: number): TextLine[] {
    const m = this.model(this.entry(id)), v = m.shape.toView, out: TextLine[] = [];
    m.blocks.forEach((b, block) => {
      if (b.vertical) return;
      const f = b.frame, at = (u: number, w: number): [number, number] => { const x = fromU(f, u, w), y = fromV(f, u, w); return [tx(v, x, y), ty(v, x, y)]; };
      for (const l of b.lines) {
        if (l.to <= l.from) continue;
        const cells = b.cells.slice(l.from, l.to), [x, y] = at(l.at[0], l.v), [ax, ay] = at(l.at[0] + 1, l.v), [bx, by] = at(l.at[0], l.v + 1);
        let up = 0, down = 0;
        for (const c of cells) { const h = looks(c.style); up = Math.max(up, h * c.style.font.ascent); down = Math.min(down, h * c.style.font.descent); }
        out.push({ block, x, y, dx: ax - x, dy: ay - y, ux: bx - x, uy: by - y, up, down, at: [...l.at.map((u) => u - l.at[0]), l.u1 - l.at[0]], text: cells.map((c) => c.t) });
      }
    });
    return out;
  }

  /** Fonts found in the document, by the names people know. */
  fonts(): string[] {
    const names = new Set<string>();
    for (const f of this.typist.fonts) if (!f.font.type3 && f.font.style.family) names.add(shownName(f.font.style.family));
    for (const f of this.library.own) names.add(f.font.style.family);
    return [...names].sort((a, b) => a.localeCompare(b));
  }
  addFont(bytes: Uint8Array): string | null { const f = this.library.add(bytes); if (f) this.typist.forget(); return f?.font.style.family ?? null; }
}

/** Photos and scans stay small when they are stored the way a camera does it. */
async function toJpeg(p: Pixels): Promise<Uint8Array | null> {
  if (typeof OffscreenCanvas === 'undefined') return null;
  try {
    const c = new OffscreenCanvas(p.width, p.height);
    c.getContext('2d')!.putImageData(new ImageData(p.data as Uint8ClampedArray<ArrayBuffer>, p.width, p.height), 0, 0);
    return new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 })).arrayBuffer());
  } catch { return null; }
}

/** Moves a list of points: x, y, x, y ... */
function flatten(m: Mat, p: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < p.length; i += 2) out.push(tx(m, p[i], p[i + 1]), ty(m, p[i], p[i + 1]));
  return out;
}

function viewOf(t: Thing, m: Mat): ThingView {
  const flat = (p: number[]): number[] => flatten(m, p);
  let lines: number[][] | null = null, fills: number[][] | null = null, points = 0, stroke: number | null = null, fill: number | null = null, width: number | null = null;
  if (t.shapes.length) {
    lines = []; fills = [];
    for (const s of t.shapes) {
      if (s.kind === 'shade' || !s.lines.length) { points = Infinity; break; }
      for (const l of s.lines) { points += l.length; (s.fill ? fills : lines).push(flat(l)); if (s.fill && s.stroke) lines.push(flat(l)); }
      if (s.stroke) { stroke ??= s.state.stroke.rgb; width ??= s.state.lineWidth * growth(s.state.ctm); }
      if (s.fill) fill ??= s.state.fill.rgb;
      if (points > 6000) break;
    }
    if (points > 6000) lines = fills = null;
  }
  if (t.block) { const all = new Set(t.block.cells.filter((c) => c.t.trim()).map((c) => c.style.fill.rgb)); if (all.size === 1) [fill] = all; }
  let label = '';
  if (t.block) for (const c of t.block.cells) { label += c.t === '\n' ? ' ' : c.split ? '' : c.t; if (label.length > 80) break; }
  return { id: t.id, kind: t.kind, corners: flat(upright(t.corners, m)), back: t.back, order: t.order, editable: !!t.block && !t.block.vertical, hidden: !!t.block?.invisible, label, lines, fills, stroke, fill, width };
}
/** Boxes start at the corner that is seen at the top left, also on turned pages. */
function upright(c: number[], m: Mat): number[] {
  if (m[1] === 0 && m[2] === 0 && m[0] > 0) return c;
  const straight = c[1] === c[3] && c[2] === c[4];
  if (!straight) return c;
  let best = 0, low = Infinity;
  for (let i = 0; i < 4; i++) { const v = tx(m, c[i * 2], c[i * 2 + 1]) + ty(m, c[i * 2], c[i * 2 + 1]); if (v < low) { low = v; best = i; } }
  return [...c.slice(best * 2), ...c.slice(0, best * 2)];
}
