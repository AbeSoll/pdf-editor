// An open document: the file as it was, plus every change made since.
// Changes never touch old versions, so any earlier state can be brought back (undo).
import { concat } from './bytes.ts';
import { decodeStream } from './filters.ts';
import { PdfFile } from './file.ts';
import { isEmpty, meet, normal, type Box, type Mat } from './matrix.ts';
import { asArray, asDict, asName, asNum, asNums, asStream, Dict, Name, PdfError, PdfString, Ref, resolve, Stream, type Obj, type Resolver } from './objects.ts';
import { prune } from './prune.ts';
import { writePdf } from './writer.ts';

export interface PageEntry {
  /** Stays the same while the page exists. */
  readonly id: number;
  /** Object number of the page. */
  readonly num: number;
  /** Changes whenever the page looks different; undo brings the old number back. */
  readonly rev: number;
}

export interface DocState {
  readonly objects: ReadonlyMap<number, Obj>;
  readonly pages: readonly PageEntry[];
}

export interface PageShape {
  /** Visible area in the page's own coordinates (y up). */
  box: Box;
  rotate: 0 | 90 | 180 | 270;
  /** Size on screen, in points. */
  width: number;
  height: number;
  /** Page coordinates to screen coordinates (y down). */
  toView: Mat;
}

const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate'] as const;
const LETTER: Box = [0, 0, 612, 792];
// Counted on from file to file, so that nothing drawn for one file is ever taken for another.
let nextId = 1, nextRev = 1;

export class Doc implements Resolver {
  readonly file: PdfFile;
  state: DocState;
  private readonly first: DocState;
  private nextNum: number;
  /** Page dictionaries with everything they inherit filled in. */
  private filled = new Map<number, Dict>();

  constructor(bytes: Uint8Array) {
    this.file = new PdfFile(bytes);
    if (this.file.encrypted) throw new PdfError('locked');
    this.nextNum = this.file.maxNum + 1;
    const objects = new Map<number, Obj>();
    this.first = this.state = { objects, pages: [] };
    const pages = this.readPages(objects);
    if (!pages.length) throw new PdfError('This PDF has no pages.');
    this.first = this.state = { objects, pages };
  }

  get(num: number): Obj { return this.state.objects.get(num) ?? this.file.get(num); }

  get root(): Ref { return this.file.trailer.get('Root') as Ref; }
  get catalog(): Dict { return asDict(this, this.root)!; }

  private readPages(objects: Map<number, Obj>): PageEntry[] {
    const f = this.file, out: PageEntry[] = [], seen = new Set<Obj>();
    const visit = (o: Obj, parent: Dict | null, depth: number): void => {
      const d = asDict(f, o);
      if (!d || depth > 100) return;
      const got = new Dict();
      for (const k of INHERITED) got.set(k, d.get(k) ?? parent?.get(k));
      const kids = asArray(f, d.get('Kids'));
      if (kids && asName(f, d.get('Type')) !== 'Page') {
        if (seen.has(d)) return;
        seen.add(d);
        for (const k of kids) visit(k, got, depth + 1);
        return;
      }
      let num: number;
      if (o instanceof Ref && !seen.has(d)) num = o.num;
      else { num = this.nextNum++; objects.set(num, d); } // a page listed twice, or not an object of its own
      seen.add(d);
      let full = d;
      for (const k of INHERITED) if (!d.has(k) && got.has(k)) full = full.with({ [k]: got.get(k) });
      if (full !== d) this.filled.set(num, full);
      out.push({ id: nextId++, num, rev: nextRev++ });
    };
    visit(this.catalog.get('Pages') ?? null, null, 0);
    return out;
  }

  /** A page's dictionary, with inherited values filled in. */
  page(num: number, r: Resolver = this): Dict {
    const now = asDict(r, new Ref(num));
    const original = this.first?.objects.get(num) ?? this.file.get(num);
    return (now === original ? this.filled.get(num) : null) ?? now ?? new Dict();
  }

  shape(num: number): PageShape { return shapeOf(this, this.page(num)); }
  /** Whether a page has form boxes: those have to be drawn in a special way. */
  hasBoxes(num: number): boolean { return !!asArray(this, this.page(num).get('Annots'))?.some((o) => { const d = asDict(this, o); return asName(this, d?.get('Subtype')) === 'Widget' && d!.has('AP'); }); }

  /** Starts a change. Nothing happens to the document until the change is applied. */
  change(): Change { return new Change(this); }
  apply(c: Change): DocState { return (this.state = c.finish()); }

  newNum(): number { return this.nextNum++; }
  newId(): number { return nextId++; }
  newRev(): number { return nextRev++; }

  /** The whole document as a file. */
  save(): Uint8Array {
    const { state, first } = this, pages = state.pages.map((p) => p.num), kept = new Set(pages);
    const gone = new Set(first.pages.filter((p) => !kept.has(p.num)).map((p) => p.num));
    for (const [n, o] of state.objects) if (o instanceof Dict && o.get('Type') === Name.of('Page') && !kept.has(n)) gone.add(n);
    const sameOrder = pages.length === first.pages.length && pages.every((n, i) => n === first.pages[i].num);
    const { root: left, put: extra, skip } = prune(this, this.root, this.catalog, gone, pages);
    let root = left;
    if (!sameOrder || first.objects.size) {
      const tree = this.nextNum++;
      extra.set(tree, Dict.of({ Type: Name.of('Pages'), Count: pages.length, Kids: pages.map((n) => new Ref(n)) }));
      for (const n of pages) extra.set(n, this.page(n).with({ Type: Name.of('Page'), Parent: new Ref(tree) }));
      root = root.with({ Pages: new Ref(tree), ...(sameOrder ? {} : { PageLabels: undefined }) });
    }
    if (root !== this.catalog) extra.set(this.root.num, root);
    const r: Resolver = { get: (n) => extra.get(n) ?? this.get(n) };
    const info = this.file.trailer.get('Info');
    const version = this.file.version > '1.5' ? this.file.version : '1.5';
    return writePdf(r, this.root, { version, info: info instanceof Ref ? info : undefined, id: this.newFileId(), skip, pages: kept });
  }

  private newFileId(): Obj {
    const old = asArray(this, this.file.trailer.get('ID'));
    const fresh = new Uint8Array(16);
    globalThis.crypto.getRandomValues(fresh);
    const now = new PdfString(fresh, true);
    return [old?.[0] ?? now, now];
  }

  /** A tiny file with just one page, for drawing. */
  onePage(num: number, r: Resolver = this, page: Dict = this.page(num, r)): Uint8Array {
    const base = this.nextNum + 10;
    const catalog = asDict(r, this.root) ?? new Dict();
    const form = asDict(r, catalog.get('AcroForm'));
    const keep = new Dict();
    for (const k of ['MediaBox', 'CropBox', 'Rotate', 'Resources', 'Contents', 'Group', 'UserUnit']) keep.set(k, page.get(k));
    // The drawing engine leaves form boxes out, so here they pretend to be stamps.
    const annots = asArray(r, page.get('Annots'))?.map((o) => {
      const d = asDict(r, o);
      if (!d || asName(r, d.get('Subtype')) !== 'Widget') return o;
      const n = asDict(r, d.get('AP'))?.get('N'), look = asStream(r, n) ? n : asDict(r, n)?.get(asName(r, d.get('AS')) ?? '');
      return Dict.of({ Type: Name.of('Annot'), Subtype: Name.of('Stamp'), Rect: d.get('Rect'), F: d.get('F'), OC: d.get('OC'), AP: Dict.of({ N: look }) });
    });
    if (annots?.length) keep.set('Annots', annots);
    const temp = new Map<number, Obj>([
      [base, Dict.of({
        Type: Name.of('Catalog'), Pages: new Ref(base + 1), OCProperties: catalog.get('OCProperties'),
        AcroForm: form ? form.with({ Fields: [], XFA: undefined, CO: undefined }) : undefined,
      })],
      [base + 1, Dict.of({ Type: Name.of('Pages'), Count: 1, Kids: [new Ref(num)] })],
      [num, keep.set('Type', Name.of('Page')).set('Parent', new Ref(base + 1))],
    ]);
    const skip = new Set<number>();
    for (const p of this.state.pages) if (p.num !== num) skip.add(p.num);
    for (const p of this.first.pages) if (p.num !== num) skip.add(p.num);
    return writePdf({ get: (n) => temp.get(n) ?? r.get(n) }, new Ref(base), { plain: true, skip });
  }
}

/** A set of edits being prepared. Reads see the new values straight away. */
export class Change implements Resolver {
  readonly doc: Doc;
  readonly objects: Map<number, Obj>;
  pages: PageEntry[];
  constructor(doc: Doc) { this.doc = doc; this.objects = new Map(doc.state.objects); this.pages = [...doc.state.pages]; }

  get(num: number): Obj { return this.objects.get(num) ?? this.doc.file.get(num); }

  add(o: Obj): Ref { const n = this.doc.newNum(); this.objects.set(n, o); return new Ref(n); }
  put(num: number, o: Obj): void { this.objects.set(num, o); }

  page(num: number): Dict { return this.doc.page(num, this); }
  /** Changes entries of a page and marks it as looking different. */
  setPage(num: number, changes: Record<string, Obj | undefined>): void {
    this.objects.set(num, this.page(num).with(changes));
    this.touch(num);
  }
  touch(num: number): void {
    this.pages = this.pages.map((p) => (p.num === num ? { ...p, rev: this.doc.newRev() } : p));
  }
  finish(): DocState { return { objects: this.objects, pages: this.pages }; }
}

export function shapeOf(r: Resolver, page: Dict): PageShape {
  const read = (k: string): Box | null => {
    const n = asNums(r, page.get(k), 4);
    if (!n) return null;
    const b = normal(n as unknown as Box);
    return isEmpty(b) ? null : b;
  };
  const media = read('MediaBox') ?? LETTER;
  let box = read('CropBox') ?? media;
  if (!isEmpty(meet(box, media))) box = meet(box, media);
  const rotate = (((Math.round(asNum(r, page.get('Rotate'), 0) / 90) * 90) % 360 + 360) % 360) as PageShape['rotate'];
  const w = box[2] - box[0], h = box[3] - box[1];
  const toView: Mat =
    rotate === 90 ? [0, 1, 1, 0, -box[1], -box[0]]
    : rotate === 180 ? [-1, 0, 0, 1, box[2], -box[1]]
    : rotate === 270 ? [0, -1, -1, 0, box[3], box[2]]
    : [1, 0, 0, -1, -box[0], box[3]];
  return { box, rotate, width: rotate % 180 ? h : w, height: rotate % 180 ? w : h, toView };
}

/** All the drawing instructions of a page, unpacked and joined. */
export function pageContent(r: Resolver, page: Dict): Uint8Array {
  const c = resolve(r, page.get('Contents'));
  const list = c instanceof Stream ? [c] : (asArray(r, c) ?? []).map((x) => asStream(r, x)).filter((s): s is Stream => !!s);
  const parts: Uint8Array[] = [];
  const gap = Uint8Array.of(10);
  for (const s of list) { if (parts.length) parts.push(gap); parts.push(decodeStream(r, s).data); }
  return parts.length === 1 ? parts[0] : concat(parts);
}
