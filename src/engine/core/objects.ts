// The basic values a PDF file is made of.
// Once an object is stored in a document it is never changed in place: edits store a new copy.
// That is what makes undo simple and safe.

import { decodeText, encodeText } from './bytes.ts';

export class Name {
  private static pool = new Map<string, Name>();
  readonly name: string;
  private constructor(name: string) { this.name = name; }
  static of(name: string): Name {
    let n = Name.pool.get(name);
    if (!n) Name.pool.set(name, n = new Name(name));
    return n;
  }
}

export class Ref {
  readonly num: number;
  readonly gen: number;
  constructor(num: number, gen = 0) { this.num = num; this.gen = gen; }
}

export class PdfString {
  readonly bytes: Uint8Array;
  readonly hex: boolean;
  constructor(bytes: Uint8Array, hex = false) { this.bytes = bytes; this.hex = hex; }
}

/** An operator or stray word: only seen while reading content streams. */
export class Keyword {
  readonly word: string;
  constructor(word: string) { this.word = word; }
}

export class Dict {
  readonly map: Map<string, Obj>;
  constructor(entries?: Iterable<readonly [string, Obj]>) { this.map = new Map(entries); }
  get(key: string): Obj | undefined { return this.map.get(key); }
  has(key: string): boolean { return this.map.has(key); }
  /** Only for dictionaries that are still being built. */
  set(key: string, value: Obj | undefined): this {
    if (value === undefined) this.map.delete(key); else this.map.set(key, value);
    return this;
  }
  /** A copy with some entries changed (undefined removes the entry). */
  with(changes: Record<string, Obj | undefined>): Dict {
    const d = new Dict(this.map);
    for (const [k, v] of Object.entries(changes)) d.set(k, v);
    return d;
  }
  static of(entries: Record<string, Obj | undefined>): Dict { return new Dict().with(entries); }
}

export class Stream {
  readonly dict: Dict;
  /** Bytes as stored in the file (still compressed when /Filter says so). */
  readonly raw: Uint8Array;
  constructor(dict: Dict, raw: Uint8Array) { this.dict = dict; this.raw = raw; }
}

export type Obj = null | boolean | number | Name | PdfString | Obj[] | Dict | Stream | Ref;

export class PdfError extends Error {}

/** Looks up references. Anything that can turn a Ref into the object it points at. */
export interface Resolver { get(num: number): Obj }

export function resolve(r: Resolver, o: Obj | undefined): Obj {
  for (let i = 0; o instanceof Ref; i++) {
    if (i > 32) return null;
    o = r.get(o.num);
  }
  return o === undefined ? null : o;
}

export const isNum = (o: unknown): o is number => typeof o === 'number';

export function asDict(r: Resolver, o: Obj | undefined): Dict | null {
  const v = resolve(r, o);
  return v instanceof Dict ? v : v instanceof Stream ? v.dict : null;
}
export function asStream(r: Resolver, o: Obj | undefined): Stream | null {
  const v = resolve(r, o);
  return v instanceof Stream ? v : null;
}
export function asArray(r: Resolver, o: Obj | undefined): Obj[] | null {
  const v = resolve(r, o);
  return Array.isArray(v) ? v : null;
}
export function asName(r: Resolver, o: Obj | undefined): string | null {
  const v = resolve(r, o);
  return v instanceof Name ? v.name : null;
}
export function asNum(r: Resolver, o: Obj | undefined, fallback: number): number {
  const v = resolve(r, o);
  return typeof v === 'number' ? v : fallback;
}
/** A list of numbers of the wanted length, or null when anything is missing. */
export function asNums(r: Resolver, o: Obj | undefined, length?: number): number[] | null {
  const a = asArray(r, o);
  if (!a || (length !== undefined && a.length < length)) return null;
  const out: number[] = [];
  for (const x of length === undefined ? a : a.slice(0, length)) {
    const v = resolve(r, x);
    if (typeof v !== 'number') return null;
    out.push(v);
  }
  return out;
}
/** Words in names, notes and form fields. */
export function asText(r: Resolver, o: Obj | undefined): string {
  const v = resolve(r, o);
  return v instanceof PdfString ? decodeText(v.bytes) : '';
}
export const text = (s: string): PdfString => new PdfString(encodeText(s));
