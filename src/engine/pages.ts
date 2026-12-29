// Whole pages: moving, turning, copying, deleting, and bringing them in from other files.
import type { Change, Doc, PageEntry } from './core/doc.ts';
import { asArray, asDict, asName, Dict, Name, PdfError, PdfString, Ref, resolve, Stream, text, type Obj, type Resolver } from './core/objects.ts';
import { places, target } from './core/places.ts';
import { latin1, toLatin1 } from './core/bytes.ts';
import { layers } from './content/read.ts';
import { addFields, alone, fieldOf, formOf, freeName, fullName, setForm, takenNames } from './forms/tree.ts';
import { objText } from './core/writer.ts';

/** Puts pages together at a new place: in front of another page, or at the end. */
export function movePages(c: Change, ids: number[], before: number | null): void {
  const s = new Set(ids), mine = c.pages.filter((p) => s.has(p.id)), rest = c.pages.filter((p) => !s.has(p.id));
  // Dropped onto one of the moved pages: the next page that stays is meant.
  let at = before === null ? -1 : c.pages.findIndex((p) => p.id === before);
  while (at >= 0 && at < c.pages.length && s.has(c.pages[at].id)) at++;
  const to = at < 0 || at >= c.pages.length ? rest.length : rest.indexOf(c.pages[at]);
  c.pages = [...rest.slice(0, to), ...mine, ...rest.slice(to)];
}
export function turnPages(c: Change, ids: number[], by: number): void {
  for (const p of c.pages.filter((x) => ids.includes(x.id))) c.setPage(p.num, { Rotate: (((c.doc.shape(p.num).rotate + by) % 360) + 360) % 360 });
}
export function deletePages(c: Change, ids: number[]): void {
  const left = c.pages.filter((p) => !ids.includes(p.id));
  if (!left.length) throw new PdfError('A PDF needs at least one page.');
  c.pages = left;
}
function entry(c: Change, page: Dict): PageEntry {
  return { id: c.doc.newId(), num: c.add(page.with({ Type: Name.of('Page') })).num, rev: c.doc.newRev() };
}
/** Puts new pages after another one (null: at the front). */
function place(c: Change, list: PageEntry[], after: number | null): number[] {
  const at = after === null ? 0 : c.pages.findIndex((p) => p.id === after) + 1 || c.pages.length;
  c.pages = [...c.pages.slice(0, at), ...list, ...c.pages.slice(at)];
  return list.map((p) => p.id);
}
export function addBlank(c: Change, after: number | null, width: number, height: number): number {
  return place(c, [entry(c, Dict.of({ MediaBox: [0, 0, width, height], Resources: new Dict() }))], after)[0];
}

/** A blank page of the same size, turned the same way. */
export function addLike(c: Change, after: number, num: number): number {
  const p = c.page(num);
  return place(c, [entry(c, Dict.of({ MediaBox: p.get('MediaBox'), CropBox: p.get('CropBox'), Rotate: p.get('Rotate'), UserUnit: p.get('UserUnit'), Resources: new Dict() }))], after)[0];
}

/** Copies of pages, each right behind the last one that was picked. */
export function copyPages(c: Change, ids: number[]): number[] {
  const from = c.pages.filter((p) => ids.includes(p.id)), taken = takenNames(c, c.doc.root), out: PageEntry[] = [];
  for (const p of from) {
    const page = c.page(p.num), e = entry(c, page.with({ StructParents: undefined, B: undefined, Annots: undefined, Parent: undefined }));
    const notes = copyNotes(c, c, c.doc.root, page, new Ref(e.num), (o) => o, taken);
    if (notes.length) c.put(e.num, asDict(c, new Ref(e.num))!.with({ Annots: notes }));
    out.push(e);
  }
  return place(c, out, from.at(-1)?.id ?? null);
}

/** Notes, links and form boxes of a page, as copies of their own. Form fields get names of their own too. */
function copyNotes(c: Change, src: Resolver, root: Ref, page: Dict, now: Ref, copy: (o: Obj) => Obj, taken: Set<string>): Ref[] {
  const list = (asArray(src, page.get('Annots')) ?? []).flatMap((a) => { const d = asDict(src, a); return d ? [{ a, d, ref: new Ref(c.doc.newNum()) }] : []; });
  const moved = new Map<number, Ref>(), fields = new Map<Dict, { place: Obj; boxes: typeof list }>(), form = formOf(src, root), fresh: Ref[] = [];
  for (const x of list) if (x.a instanceof Ref) moved.set(x.a.num, x.ref);
  const near = (o: Obj | undefined): Ref | undefined => (o instanceof Ref ? moved.get(o.num) : undefined);
  for (const x of list) {
    const d = new Dict(), field = asName(src, x.d.get('Subtype')) === 'Widget' && (src !== c || form);
    for (const [k, v] of x.d.map) {
      if (k === 'P' || k === 'StructParent') continue;
      const v2 = k === 'Popup' || k === 'IRT' || (k === 'Parent' && !field) ? near(v) : k === 'Parent' || (field && k === 'Kids') ? undefined : copy(v);
      if (v2 !== undefined) d.set(k, v2);
    }
    d.set('P', now);
    c.put(x.ref.num, d);
    if (!field) continue;
    const f = fieldOf(src, x.a), had = fields.get(f.dict);
    if (had) had.boxes.push(x); else fields.set(f.dict, { place: f.place, boxes: [x] });
  }
  for (const [f, { boxes }] of fields) {
    const own = alone(src, f), sign = asName(src, own.get('FT')) === 'Sig';
    if (!own.has('DA')) own.set('DA', form?.get('DA'));
    if (!own.has('Q')) own.set('Q', form?.get('Q'));
    const all = new Dict([...own.map].map(([k, v]) => [k, copy(v)] as const)).set('T', text(freeName(taken, fullName(src, f))));
    if (sign) all.set('V', undefined); // a signature only counts on the page that was signed
    if (f === boxes[0].d) { // the box is the field
      const d = asDict(c, boxes[0].ref)!;
      c.put(boxes[0].ref.num, d.with(Object.fromEntries(all.map)));
      fresh.push(boxes[0].ref);
    } else {
      for (const k of ['AA', 'TM', 'Lock']) if (f.has(k)) all.set(k, copy(f.get(k)!));
      const ref = c.add(all.set('Kids', boxes.map((b) => b.ref)));
      for (const b of boxes) c.put(b.ref.num, asDict(c, b.ref)!.with({ Parent: ref, T: undefined }));
      fresh.push(ref);
    }
  }
  addFields(c, fresh);
  return list.map((x) => x.ref);
}

/** Brings pages of another file into this one, with everything they need. */
export function bringPages(c: Change, from: Doc, pages: readonly PageEntry[], after: number | null): number[] {
  const root = from.root, cat = from.catalog, find = places(from, root), taken = takenNames(c, c.doc.root);
  const moved = new Map<number, Ref | null>(), wait: [number, Obj][] = [], out: PageEntry[] = [];
  for (const p of from.state.pages) moved.set(p.num, null); // pages that stay behind
  moved.set(root.num, null);
  for (const p of pages) { const e = entry(c, new Dict()); moved.set(p.num, new Ref(e.num)); out.push(e); }
  const copy = (o: Obj): Obj => {
    if (o instanceof Ref) {
      const known = moved.get(o.num);
      if (known !== undefined) return known;
      const v = from.get(o.num), type = v instanceof Dict ? asName(from, v.get('Type')) : null;
      if (v === null || type === 'Pages' || type === 'StructTreeRoot' || type === 'StructElem') { moved.set(o.num, null); return null; }
      const ref = new Ref(c.doc.newNum());
      moved.set(o.num, ref);
      wait.push([ref.num, v]);
      return ref;
    }
    if (Array.isArray(o)) return o.map(copy);
    if (o instanceof Dict) return new Dict([...o.map].map(([k, v]) => [k, copy(v)] as const));
    if (o instanceof Stream) return new Stream(copy(o.dict) as Dict, o.raw);
    return o;
  };
  const settle = (): void => { while (wait.length) { const [n, o] = wait.pop()!; c.put(n, copy(o)); } };

  pages.forEach((p, i) => {
    const page = from.page(p.num), d = new Dict(), now = new Ref(out[i].num);
    for (const [k, v] of page.map) if (!['Parent', 'Annots', 'StructParents', 'B', 'Type'].includes(k)) d.set(k, copy(v));
    // Links lead to pages that came along; the others are left out.
    const annots = (asArray(from, page.get('Annots')) ?? []).flatMap((a): Obj[] => {
      const n = asDict(from, a);
      if (!n) return [];
      const goes = asName(from, n.get('Subtype')) === 'Link' ? target(from, n) : undefined;
      if (goes === undefined) return [a];
      const to = find(goes);
      if (!to || !(to[0] instanceof Ref) || !moved.get(to[0].num)) return [];
      const plain = resolve(from, goes);
      return [Array.isArray(plain) ? a : n.with({ A: undefined, Dest: to })];
    });
    const notes = copyNotes(c, from, root, page.with({ Annots: annots }), now, copy, taken);
    c.put(now.num, d.with({ Type: Name.of('Page'), Annots: notes.length ? notes : undefined }));
    settle();
  });
  joinFonts(c, from, out, copy);
  joinLayers(c, from, cat, moved);
  settle();
  return place(c, out, after);
}

/** The typefaces that form fields name in their settings live in one list for the whole document. */
function joinFonts(c: Change, from: Doc, pages: PageEntry[], copy: (o: Obj) => Obj): void {
  const fonts = asDict(from, asDict(from, formOf(from, from.root)?.get('DR'))?.get('Font'));
  if (!fonts) return;
  const form = (): Dict => formOf(c, c.doc.root) ?? new Dict();
  const names = new Map<string, string>();
  const use = (name: string): string => {
    let now = names.get(name);
    if (now !== undefined) return now;
    const f = fonts.get(name), dr = asDict(c, form().get('DR')) ?? new Dict(), have = asDict(c, dr.get('Font')) ?? new Dict(), there = have.get(name);
    now = name;
    if (f !== undefined) {
      const flat = (r: Resolver, x: Obj | undefined): string => { const v = resolve(r, x); return v instanceof Stream ? '' : objText(v); };
      const same = (a: Dict | null, b: Dict | null): boolean => !!a && !!b && ['BaseFont', 'Subtype', 'Encoding'].every((k) => flat(c, a.get(k)) === flat(from, b.get(k))) && !a.has('FontDescriptor') && !b.has('FontDescriptor');
      if (there === undefined || !same(asDict(c, there), asDict(from, f))) {
        for (let i = 2; have.has(now); i++) now = `${name}_${i}`;
        setForm(c, { DR: dr.with({ Font: have.with({ [now]: copy(f) }) }) });
      }
    }
    names.set(name, now);
    return now;
  };
  const fix = (o: Obj): void => {
    const d = asDict(c, o), da = resolve(c, d?.get('DA'));
    if (!d || !(o instanceof Ref) || !(da instanceof PdfString)) return;
    const was = toLatin1(da.bytes), now = was.replace(/\/([^\s/()<>[\]{}%]+)(?=\s+[-\d.]+\s+Tf)/g, (_, n: string) => `/${use(n)}`);
    if (now !== was) c.put(o.num, d.with({ DA: new PdfString(latin1(now)) }));
  };
  for (const p of pages) for (const a of asArray(c, c.page(p.num).get('Annots')) ?? []) { fix(a); fix(asDict(c, a)?.get('Parent') ?? null); }
}

/** Layers that were hidden in the other file stay hidden here. */
function joinLayers(c: Change, from: Doc, cat: Dict, moved: Map<number, Ref | null>): void {
  const theirs = asDict(from, cat.get('OCProperties')), seen = layers(from, cat);
  const came = (asArray(from, theirs?.get('OCGs')) ?? []).flatMap((o) => { const now = o instanceof Ref ? moved.get(o.num) : null; return now ? [{ o, now }] : []; });
  if (!came.length) return;
  const root = asDict(c, c.doc.root)!, own = asDict(c, root.get('OCProperties')), d = asDict(c, own?.get('D')) ?? new Dict();
  const hidden = came.filter((x) => !seen(x.o)).map((x) => x.now), add = (k: string, list: Ref[]): Obj | undefined => (list.length ? [...(asArray(c, d.get(k)) ?? []), ...list] : d.get(k));
  const baseOff = asName(c, d.get('BaseState')) === 'OFF', shown = baseOff ? came.filter((x) => seen(x.o)).map((x) => x.now) : [];
  const next = (own ?? new Dict()).with({ OCGs: [...(asArray(c, own?.get('OCGs')) ?? []), ...came.map((x) => x.now)], D: d.with({ OFF: add('OFF', hidden), ON: add('ON', shown) }) });
  c.put(c.doc.root.num, root.with({ OCProperties: next }));
}

