// When pages are deleted, everything that belongs to them has to go too: form fields, bookmarks, descriptions.
// Otherwise a "deleted" page would still be hiding in the saved file.
import { places, target } from './places.ts';
import { asArray, asDict, asName, asNum, Dict, isNum, Ref, resolve, type Obj, type Resolver } from './objects.ts';

export interface Pruned {
  root: Dict;
  /** Changed objects, by number. */
  put: Map<number, Obj>;
  /** Objects that must not be written. */
  skip: Set<number>;
}

export function prune(base: Resolver, rootRef: Ref, root: Dict, gone: ReadonlySet<number>, kept: readonly number[]): Pruned {
  const put = new Map<number, Obj>(), skip = new Set(gone);
  const r: Resolver = { get: (n) => put.get(n) ?? base.get(n) };
  if (!gone.size) return { root, put, skip };
  const notes = (num: number): Obj[] => asArray(base, asDict(base, new Ref(num))?.get('Annots')) ?? [];
  const dead = new Set<number>(), keys = new Set<number>();
  for (const n of gone) {
    const page = asDict(base, new Ref(n));
    if (isNum(page?.get('StructParents'))) keys.add(page!.get('StructParents') as number);
    for (const a of notes(n)) {
      if (a instanceof Ref) dead.add(a.num);
      const k = asDict(base, a)?.get('StructParent');
      if (isNum(k)) keys.add(k);
    }
  }
  for (const n of kept) for (const a of notes(n)) if (a instanceof Ref) dead.delete(a.num);
  for (const n of dead) skip.add(n);
  /** Stores a changed dictionary where it was, or gives it back when it has no number of its own. */
  const store = (o: Obj, d: Dict): Obj => { if (o instanceof Ref) { put.set(o.num, d); return o; } return d; };

  // Form fields
  const form = asDict(r, root.get('AcroForm'));
  if (form && dead.size) {
    const seen = new Set<Dict>();
    const field = (o: Obj, depth: number): Obj | undefined => {
      if (o instanceof Ref && dead.has(o.num)) return undefined;
      const d = asDict(r, o), kids = asArray(r, d?.get('Kids'));
      if (!d || !kids?.length || seen.has(d) || depth > 40) return o;
      seen.add(d);
      const left = kids.map((k) => field(k, depth + 1)).filter((k): k is Obj => k !== undefined);
      if (!left.length) { if (o instanceof Ref) skip.add(o.num); return undefined; }
      return left.length === kids.length && left.every((k, i) => k === kids[i]) ? o : store(o, d.with({ Kids: left }));
    };
    const live = (list: Obj | undefined): Obj[] | undefined => asArray(r, list)?.filter((x) => !(x instanceof Ref) || !skip.has(x.num));
    const fields = (asArray(r, form.get('Fields')) ?? []).map((f) => field(f, 0)).filter((f): f is Obj => f !== undefined);
    root = root.with({ AcroForm: store(root.get('AcroForm')!, form.with({ Fields: fields, CO: live(form.get('CO')) })) });
  }

  // Lists sorted by name or number
  const filterTree = (o: Obj | undefined, list: 'Names' | 'Nums', keep: (key: Obj, value: Obj) => boolean, depth = 0): Obj | undefined => {
    const d = asDict(r, o);
    if (!d || depth > 40) return o;
    const pairs = asArray(r, d.get(list)), kids = asArray(r, d.get('Kids'));
    let next = d;
    if (pairs) {
      const left: Obj[] = [];
      for (let i = 0; i + 1 < pairs.length; i += 2) if (keep(resolve(r, pairs[i]), pairs[i + 1])) left.push(pairs[i], pairs[i + 1]);
      if (left.length === pairs.length) return o;
      if (!left.length && depth) return undefined;
      next = next.with({ [list]: left, ...(d.has('Limits') ? { Limits: left.length ? [resolve(r, left[0]), resolve(r, left[left.length - 2])] : undefined } : {}) });
    }
    if (kids) {
      const left = kids.map((k) => filterTree(k, list, keep, depth + 1)).filter((k): k is Obj => k !== undefined);
      if (left.length === kids.length && left.every((k, i) => k === kids[i]) && next === d) return o;
      if (!left.length && depth) return undefined;
      next = next.with({ Kids: left });
    }
    return store(o!, next);
  };

  // Descriptions for reading aloud
  const tree = asDict(r, root.get('StructTreeRoot'));
  if (tree) {
    const isGone = (o: Obj | undefined, above: boolean): boolean => (o instanceof Ref ? gone.has(o.num) : above);
    const list = (k: Obj | undefined): Obj[] => { const v = resolve(r, k); return Array.isArray(v) ? v : k === undefined || v === null ? [] : [k]; };
    // Every part is looked at once, also when a broken file lists it in many places.
    const done = new Map<number, Obj | undefined>();
    const elem = (o: Obj, above: boolean, depth: number): Obj | undefined => {
      if (!(o instanceof Ref)) return look(o, above, depth);
      if (done.has(o.num)) return done.get(o.num);
      done.set(o.num, o);
      const v = look(o, above, depth);
      done.set(o.num, v);
      return v;
    };
    const look = (o: Obj, above: boolean, depth: number): Obj | undefined => {
      const v = resolve(r, o);
      if (typeof v === 'number') return above ? undefined : o;
      if (!(v instanceof Dict) || depth > 400) return o;
      const lost = isGone(v.get('Pg'), above), type = asName(r, v.get('Type'));
      if (type === 'MCR') return lost ? undefined : o;
      if (type === 'OBJR') { const x = v.get('Obj'); return lost || (x instanceof Ref && dead.has(x.num)) ? undefined : o; }
      const kids = list(v.get('K')), left = kids.map((k) => elem(k, lost, depth + 1)).filter((k): k is Obj => k !== undefined);
      if (!left.length && (kids.length || lost)) { if (o instanceof Ref) skip.add(o.num); return undefined; }
      const page = v.get('Pg') instanceof Ref && lost;
      return left.length === kids.length && left.every((k, i) => k === kids[i]) && !page ? o : store(o, v.with({ K: left, ...(page ? { Pg: undefined } : {}) }));
    };
    const kids = list(tree.get('K')).map((k) => elem(k, false, 0)).filter((k): k is Obj => k !== undefined);
    const parents = filterTree(tree.get('ParentTree'), 'Nums', (k) => !(typeof k === 'number' && keys.has(k)));
    const ids = filterTree(tree.get('IDTree'), 'Names', (_, o) => !(o instanceof Ref && skip.has(o.num)));
    root = root.with({ StructTreeRoot: store(root.get('StructTreeRoot')!, tree.with({ K: kids, ParentTree: parents, IDTree: ids })) });
  }

  // Bookmarks and named places
  const place = places(base, rootRef);
  const leadsAway = (o: Obj | undefined): boolean => { const p = o === undefined ? null : place(o)?.[0]; return p instanceof Ref && gone.has(p.num); };
  const marks = asDict(r, root.get('Outlines'));
  if (marks && root.get('Outlines') instanceof Ref) {
    const seen = new Set<number>();
    interface Mark { ref: Ref; dict: Dict; kids: Mark[]; lost: boolean }
    const read = (first: Obj | undefined, depth: number): Mark[] => {
      const out: Mark[] = [];
      for (let o = first; o instanceof Ref && !seen.has(o.num) && depth < 60;) {
        seen.add(o.num);
        const d = asDict(r, o);
        if (!d) break;
        const lost = leadsAway(target(r, d)), kids = read(d.get('First'), depth + 1);
        if (!lost || kids.length) out.push({ ref: o, dict: d, kids, lost }); else skip.add(o.num);
        o = d.get('Next') as Ref;
      }
      return out;
    };
    const count = (list: Mark[]): number => list.reduce((n, m) => n + 1 + (asNum(r, m.dict.get('Count'), 0) > 0 ? count(m.kids) : 0), 0);
    const write = (list: Mark[], parent: Ref): void => list.forEach((m, i) => {
      const open = asNum(r, m.dict.get('Count'), 0) > 0, n = count(m.kids);
      put.set(m.ref.num, m.dict.with({
        Parent: parent, Prev: list[i - 1]?.ref, Next: list[i + 1]?.ref, First: m.kids[0]?.ref, Last: m.kids.at(-1)?.ref,
        Count: m.kids.length ? (open ? n : -n) : undefined, ...(m.lost ? { Dest: undefined, A: undefined } : {}),
      }));
      write(m.kids, m.ref);
    });
    const top = read(marks.get('First'), 0), ref = root.get('Outlines') as Ref;
    if (top.length) {
      write(top, ref);
      put.set(ref.num, marks.with({ First: top[0].ref, Last: top.at(-1)!.ref, Count: asNum(r, marks.get('Count'), 0) > 0 ? count(top) : undefined }));
    } else root = root.with({ Outlines: undefined, ...(asName(r, root.get('PageMode')) === 'UseOutlines' ? { PageMode: undefined } : {}) });
  }
  const names = asDict(r, root.get('Names'));
  if (names?.has('Dests')) root = root.with({ Names: store(root.get('Names')!, names.with({ Dests: filterTree(names.get('Dests'), 'Names', (_, v) => !leadsAway(v)) })) });
  const old = asDict(r, root.get('Dests'));
  if (old) root = root.with({ Dests: store(root.get('Dests')!, new Dict([...old.map].filter(([, v]) => !leadsAway(v)))) });
  const start = resolve(r, root.get('OpenAction'));
  if (start && leadsAway(start instanceof Dict ? target(r, Dict.of({ A: start })) : start)) root = root.with({ OpenAction: undefined });
  return { root, put, skip };
}
