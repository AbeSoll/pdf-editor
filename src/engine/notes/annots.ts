// Everything that lies on top of a page without being part of it: notes, links and form boxes.
import type { Change } from '../core/doc.ts';
import { boxOf, ID, normal, type Box, type Mat } from '../core/matrix.ts';
import { asArray, asDict, asName, asNum, asNums, asStream, Dict, Name, Ref, Stream, type Obj, type Resolver } from '../core/objects.ts';
import { matText, type PageEdit } from '../content/patch.ts';

const FORM = Name.of('Form');

export interface Annot {
  /** Its object number. Ones that are written straight into the list count from -1 down. */
  id: number;
  dict: Dict;
  type: string;
  /** Not shown on the screen. */
  hidden: boolean;
}

export function annotsOf(r: Resolver, page: Dict): Annot[] {
  return (asArray(r, page.get('Annots')) ?? []).flatMap((o, i): Annot[] => {
    const dict = asDict(r, o);
    return dict ? [{ id: o instanceof Ref ? o.num : -1 - i, dict, type: asName(r, dict.get('Subtype')) ?? '', hidden: (asNum(r, dict.get('F'), 0) & 0x22) !== 0 }] : [];
  });
}

/** Stores new versions of some of them, or takes them out (null). The page is marked as changed. */
export function putAnnots(c: Change, page: number, changes: ReadonlyMap<number, Dict | null>): void {
  const old = asArray(c, c.page(page).get('Annots')) ?? [];
  let list = false;
  const next = old.flatMap((o, i): Obj[] => {
    const id = o instanceof Ref ? o.num : -1 - i, d = changes.get(id);
    if (d === undefined) return [o];
    if (d === null) { list = true; return []; }
    if (o instanceof Ref) { c.put(id, d); return [o]; }
    list = true;
    return [c.add(d)];
  });
  if (list) c.setPage(page, { Annots: next.length ? next : undefined }); else c.touch(page);
}
export function addAnnots(c: Change, page: number, add: Dict[]): Ref[] {
  const refs = add.map((d) => c.add(d));
  c.setPage(page, { Annots: [...(asArray(c, c.page(page).get('Annots')) ?? []), ...refs] });
  return refs;
}

export const rectOf = (r: Resolver, d: Dict): Box | null => { const n = asNums(r, d.get('Rect'), 4); return n ? normal(n as unknown as Box) : null; };

/** Moves some of them: number → how far to the right and up. */
export function moveAnnots(c: Change, page: number, by: ReadonlyMap<number, readonly [number, number]>): void {
  const next = new Map<number, Dict>();
  for (const a of annotsOf(c, c.page(page))) {
    const d = by.get(a.id);
    if (!d) continue;
    const moved = (o: Obj | undefined): Obj | undefined => { const v = asArray(c, o); return v ? v.map((x, i) => { const list = asArray(c, x); return list ? moved(list)! : Math.round((asNum(c, x, 0) + d[i % 2]) * 1000) / 1000; }) : o; };
    next.set(a.id, a.dict.with(Object.fromEntries(['Rect', 'QuadPoints', 'Vertices', 'L', 'CL', 'InkList'].filter((k) => a.dict.has(k)).map((k) => [k, moved(a.dict.get(k))]))));
  }
  if (next.size) putAnnots(c, page, next);
}

/** Takes some of them over to another page. */
export function carryAnnots(c: Change, from: number, to: number, ids: ReadonlySet<number>): void {
  const list = annotsOf(c, c.page(from)).filter((a) => ids.has(a.id));
  if (!list.length) return;
  const refs = list.map((a) => { const d = a.dict.with({ P: new Ref(to) }); if (a.id < 0) return c.add(d); c.put(a.id, d); return new Ref(a.id); });
  putAnnots(c, from, new Map(list.map((a) => [a.id, null])));
  c.setPage(to, { Annots: [...(asArray(c, c.page(to).get('Annots')) ?? []), ...refs] });
}

/** The drawing that shows it: the ordinary one, or the one for its present state. */
export function lookOf(r: Resolver, d: Dict): { obj: Obj; stream: Stream } | null {
  const n = asDict(r, d.get('AP'))?.get('N'), one = asStream(r, n);
  if (one) return { obj: n!, stream: one };
  const states = asDict(r, n), state = asName(r, d.get('AS'));
  const obj = state ? states?.get(state) : undefined, s = asStream(r, obj);
  return s ? { obj: obj!, stream: s } : null;
}
/** How that drawing is placed on the page. */
export function lookMat(r: Resolver, d: Dict, s: Stream): Mat | null {
  const rect = rectOf(r, d), box = asNums(r, s.dict.get('BBox'), 4), m = (asNums(r, s.dict.get('Matrix'), 6) as Mat | null) ?? ID;
  if (!rect || !box) return null;
  const b = boxOf(m, normal(box as unknown as Box)), w = b[2] - b[0], h = b[3] - b[1];
  if (w <= 0 || h <= 0) return null;
  const sx = (rect[2] - rect[0]) / w, sy = (rect[3] - rect[1]) / h;
  return [sx, 0, 0, sy, rect[0] - b[0] * sx, rect[1] - b[1] * sy];
}

/** Makes it part of the page. Returns false when there is nothing to see. */
export function printAnnot(e: PageEdit, a: Annot): boolean {
  const c = e.change, look = lookOf(c, a.dict), m = look && lookMat(c, a.dict, look.stream);
  if (!look || !m || a.hidden) return false;
  let obj = look.obj;
  if (look.stream.dict.get('Subtype') === undefined) obj = c.add(new Stream(look.stream.dict.with({ Subtype: FORM }), look.stream.raw));
  else if (!(obj instanceof Ref)) obj = c.add(look.stream);
  const p = e.end();
  e.insert(p, `q ${matText(m)} cm ${e.name(p.part, 'XObject', obj)} Do Q`);
  return true;
}
