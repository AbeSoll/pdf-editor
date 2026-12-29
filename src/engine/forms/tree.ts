// The form fields of a document: what they are called and where they are shown.
import type { Change } from '../core/doc.ts';
import { asArray, asDict, asText, Dict, Ref, type Obj, type Resolver } from '../core/objects.ts';

/** What a field takes over from the fields it belongs to. */
const FROM_ABOVE = ['FT', 'Ff', 'V', 'DV', 'DA', 'Q', 'MaxLen', 'Opt', 'I', 'TI', 'TU', 'DS', 'RV'];

export const formOf = (r: Resolver, root: Ref): Dict | null => asDict(r, asDict(r, root)?.get('AcroForm'));

/** Looks for an entry in a field and in the fields above it. */
export function inherited(r: Resolver, d: Dict, key: string): Obj | undefined {
  let at: Dict | null = d;
  for (let i = 0; at && i < 32; i++) { const v = at.get(key); if (v !== undefined && v !== null) return v; at = asDict(r, at.get('Parent')); }
  return undefined;
}
/** The complete name: "address.street". */
export function fullName(r: Resolver, d: Dict): string {
  const out: string[] = [];
  let at: Dict | null = d;
  for (let i = 0; at && i < 32; i++) { if (at.has('T')) out.unshift(asText(r, at.get('T'))); at = asDict(r, at.get('Parent')); }
  return out.join('.');
}
/** The field a box on the page belongs to: often the box itself, otherwise the field above it. */
export function fieldOf(r: Resolver, box: Obj): { place: Obj; dict: Dict } {
  const d = asDict(r, box)!, up = d.get('Parent'), above = asDict(r, up);
  return d.has('T') || !above ? { place: box, dict: d } : { place: up!, dict: above };
}
/** A field standing on its own, with everything it used to take over from above. */
export function alone(r: Resolver, d: Dict): Dict {
  const out = new Dict();
  for (const k of FROM_ABOVE) out.set(k, inherited(r, d, k));
  return out;
}

/** Changes entries of the form all fields belong to. Makes one when there is none. */
export function setForm(c: Change, changes: Record<string, Obj | undefined>): void {
  const root = c.doc.root, cat = asDict(c, root)!, now = cat.get('AcroForm'), form = (asDict(c, now) ?? Dict.of({ Fields: [] })).with(changes);
  if (now instanceof Ref && asDict(c, now)) c.put(now.num, form); else c.put(root.num, cat.with({ AcroForm: form }));
}
export function addFields(c: Change, fields: Ref[]): void {
  if (fields.length) setForm(c, { Fields: [...(asArray(c, formOf(c, c.doc.root)?.get('Fields')) ?? []), ...fields] });
}
/** All top names that are taken. */
export function takenNames(r: Resolver, root: Ref): Set<string> {
  return new Set((asArray(r, formOf(r, root)?.get('Fields')) ?? []).map((f) => asText(r, asDict(r, f)?.get('T'))));
}
export function freeName(taken: Set<string>, wanted: string): string {
  const base = wanted.replaceAll('.', '_') || 'Field';
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base} ${i}`;
  taken.add(name);
  return name;
}
