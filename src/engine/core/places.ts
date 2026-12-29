// Where links and bookmarks lead to.
import { asArray, asDict, asName, Dict, Name, PdfString, Ref, resolve, type Obj, type Resolver } from './objects.ts';

const key = (b: Uint8Array): string => { let s = ''; for (const c of b) s += String.fromCharCode(c); return s; };

/** Finds the page a link or bookmark goes to, also when it only names the place. */
export function places(r: Resolver, root: Ref): (o: Obj | undefined) => Obj[] | null {
  let named: Map<string, Obj> | null = null;
  const all = (): Map<string, Obj> => {
    const out = new Map<string, Obj>(), cat = asDict(r, root), old = asDict(r, cat?.get('Dests')), seen = new Set<Dict>();
    if (old) for (const [k, v] of old.map) out.set(k, v);
    const visit = (o: Obj | undefined, depth: number): void => {
      const d = asDict(r, o);
      if (!d || seen.has(d) || depth > 40) return;
      seen.add(d);
      const names = asArray(r, d.get('Names')) ?? [];
      for (let i = 0; i + 1 < names.length; i += 2) { const k = resolve(r, names[i]); if (k instanceof PdfString) out.set(key(k.bytes), names[i + 1]); }
      for (const k of asArray(r, d.get('Kids')) ?? []) visit(k, depth + 1);
    };
    visit(asDict(r, cat?.get('Names'))?.get('Dests'), 0);
    return out;
  };
  return (o) => {
    let v = resolve(r, o);
    for (let i = 0; i < 5; i++) {
      if (v instanceof Name) v = resolve(r, (named ??= all()).get(v.name));
      else if (v instanceof PdfString) v = resolve(r, (named ??= all()).get(key(v.bytes)));
      else if (v instanceof Dict) v = resolve(r, v.get('D'));
      else break;
    }
    return Array.isArray(v) && v.length ? v : null;
  };
}
/** The place inside this document that a link, bookmark or action leads to. */
export function target(r: Resolver, d: Dict): Obj | undefined {
  if (d.has('Dest')) return d.get('Dest');
  const a = asDict(r, d.get('A'));
  return a && asName(r, a.get('S')) === 'GoTo' ? a.get('D') : undefined;
}
