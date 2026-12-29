// Turns objects back into PDF bytes.
import { concat, latin1 } from './bytes.ts';
import { deflate } from './filters.ts';
import { Dict, Name, PdfString, Ref, Stream, type Obj, type Resolver } from './objects.ts';

/** A number the way PDF likes it: no exponent, no needless zeros. */
export function num(v: number, places = 5): string {
  if (!Number.isFinite(v)) return '0';
  if (Number.isInteger(v)) return Math.abs(v) < 1e15 ? String(v) : '0';
  const s = v.toFixed(places);
  let end = s.length;
  while (s.charCodeAt(end - 1) === 48) end--;
  if (s.charCodeAt(end - 1) === 46) end--;
  const t = s.slice(0, end);
  return t === '-0' || t === '' ? '0' : t;
}

export function nameText(n: string): string {
  let s = '/';
  for (let i = 0; i < n.length; i++) {
    const c = n.charCodeAt(i);
    s += c <= 32 || c >= 127 || '()<>[]{}/%#'.includes(n[i]) ? '#' + (c & 255).toString(16).padStart(2, '0') : n[i];
  }
  return s;
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase());
export function hexText(b: Uint8Array): string {
  let s = '<';
  for (const c of b) s += HEX[c];
  return s + '>';
}

export function stringText(b: Uint8Array): string {
  let s = '(';
  for (const c of b) {
    if (c === 40 || c === 41 || c === 92) s += '\\' + String.fromCharCode(c);
    else if (c === 13) s += '\\r';
    else if (c === 10) s += '\\n';
    else s += String.fromCharCode(c);
  }
  return s + ')';
}

/** Any object except a stream, as text with one character per byte. */
export function objText(o: Obj): string {
  if (o === null) return 'null';
  if (typeof o === 'number') return num(o, 6);
  if (typeof o === 'boolean') return o ? 'true' : 'false';
  if (o instanceof Name) return nameText(o.name);
  if (o instanceof Ref) return `${o.num} ${o.gen} R`;
  if (o instanceof PdfString) return o.hex ? hexText(o.bytes) : stringText(o.bytes);
  if (Array.isArray(o)) return '[' + o.map(objText).join(' ') + ']';
  if (o instanceof Dict) {
    let s = '<<';
    for (const [k, v] of o.map) { const t = objText(v); s += nameText(k) + (/^[/<([]/.test(t) ? '' : ' ') + t; }
    return s + '>>';
  }
  throw new Error('a stream cannot be written inside another object');
}

/** Calls back for every reference inside an object. */
export function eachRef(o: Obj, f: (r: Ref) => void): void {
  if (o instanceof Ref) f(o);
  else if (Array.isArray(o)) for (const x of o) eachRef(x, f);
  else if (o instanceof Dict) for (const x of o.map.values()) eachRef(x, f);
  else if (o instanceof Stream) for (const x of o.dict.map.values()) eachRef(x, f);
}

export interface WriteOptions {
  version?: string;
  info?: Ref;
  id?: Obj;
  /** Objects that must not end up in the file: references to them then mean "nothing". */
  skip?: Set<number>;
  /** All pages of the file. Others that something still points at were deleted before, and stay out. */
  pages?: Set<number>;
  /** Small, quick files for drawing: no packing of objects. */
  plain?: boolean;
}

const PAGE = Name.of('Page');

/** Writes a complete file with everything that can be reached from the root. */
export function writePdf(r: Resolver, root: Ref, opt: WriteOptions = {}): Uint8Array {
  const found = new Map<number, { gen: number; obj: Obj }>();
  const stack: Ref[] = [root];
  if (opt.info) stack.push(opt.info);
  while (stack.length) {
    const ref = stack.pop()!;
    if (found.has(ref.num) || opt.skip?.has(ref.num)) continue;
    const obj = r.get(ref.num);
    if (obj === null || (opt.pages && obj instanceof Dict && obj.get('Type') === PAGE && !opt.pages.has(ref.num))) continue;
    found.set(ref.num, { gen: 0, obj });
    eachRef(obj, (x) => { if (!found.has(x.num)) stack.push(x); });
  }
  const nums = [...found.keys()].sort((a, b) => a - b);
  let top = nums.length ? nums[nums.length - 1] : 0;

  const parts: Uint8Array[] = [];
  let at = 0;
  const put = (x: Uint8Array | string): void => { const b = typeof x === 'string' ? latin1(x) : x; parts.push(b); at += b.length; };
  put(`%PDF-${opt.version ?? '1.7'}\n%\xe2\xe3\xcf\xd3\n`);

  const where = new Map<number, [number, number, number]>(); // type, offset or pack number, index
  const small: { num: number; text: string }[] = [];
  const putStream = (n: number, s: Stream): void => {
    where.set(n, [1, at, 0]);
    put(`${n} 0 obj\n${fixGen(s.dict.with({ Length: s.raw.length }))}\nstream\n`);
    put(s.raw);
    put('\nendstream\nendobj\n');
  };
  for (const n of nums) {
    const { obj } = found.get(n)!;
    if (obj instanceof Stream) putStream(n, opt.plain ? obj : pack(obj));
    else if (opt.plain) { where.set(n, [1, at, 0]); put(`${n} 0 obj\n${fixGen(obj)}\nendobj\n`); }
    else small.push({ num: n, text: fixGen(obj) });
  }

  if (opt.plain) {
    const start = at;
    let t = 'xref\n0 1\n0000000000 65535 f \n';
    for (const n of nums) t += `${n} 1\n${String(where.get(n)![1]).padStart(10, '0')} 00000 n \n`;
    put(t + `trailer\n${objText(trailer(top + 1))}\nstartxref\n${start}\n%%EOF\n`);
    return concat(parts);
  }

  for (let i = 0; i < small.length; i += 200) {
    const group = small.slice(i, i + 200), n = ++top;
    let head = '', body = '';
    group.forEach((g, k) => { head += `${g.num} ${body.length} `; body += g.text + '\n'; where.set(g.num, [2, n, k]); });
    const data = latin1(head + '\n' + body), z = deflate(data);
    putStream(n, new Stream(Dict.of({ Type: Name.of('ObjStm'), N: group.length, First: head.length + 1, Filter: Name.of('FlateDecode') }), z));
  }

  const xref = ++top, start = at;
  where.set(xref, [1, start, 0]);
  where.set(0, [0, 0, 65535]);
  const all = [...where.keys()].sort((a, b) => a - b);
  const index: number[] = [];
  for (const n of all) {
    if (index.length && index[index.length - 2] + index[index.length - 1] === n) index[index.length - 1]++;
    else index.push(n, 1);
  }
  const wide = start > 0xffffffff ? 5 : 4;
  const rows = new Uint8Array(all.length * (3 + wide));
  all.forEach((n, i) => {
    const [t, a, b] = where.get(n)!, p = i * (3 + wide);
    rows[p] = t;
    let v = a;
    for (let k = wide; k > 0; k--) { rows[p + k] = v & 255; v = Math.floor(v / 256); }
    rows[p + wide + 1] = b >> 8; rows[p + wide + 2] = b & 255;
  });
  const z = deflate(rows);
  put(`${xref} 0 obj\n${objText(trailer(xref + 1).with({ Type: Name.of('XRef'), W: [1, wide, 2], Index: index, Filter: Name.of('FlateDecode'), Length: z.length }))}\nstream\n`);
  put(z);
  put(`\nendstream\nendobj\nstartxref\n${start}\n%%EOF\n`);
  return concat(parts);

  function trailer(size: number): Dict {
    return Dict.of({ Size: size, Root: new Ref(root.num), Info: opt.info && found.has(opt.info.num) ? new Ref(opt.info.num) : undefined, ID: opt.id });
  }
}

/** Compresses data that is still loose, except the description other programs like to read. */
function pack(s: Stream): Stream {
  if (s.raw.length < 100 || s.dict.has('Filter') || s.dict.get('Type') === Name.of('Metadata')) return s;
  const z = deflate(s.raw);
  return z.length < s.raw.length ? new Stream(s.dict.with({ Filter: Name.of('FlateDecode'), DecodeParms: undefined }), z) : s;
}

/** All objects are written with generation 0, so references must say 0 too. */
function fixGen(o: Obj): string {
  let odd = false;
  eachRef(o, (r) => { if (r.gen) odd = true; });
  return objText(odd ? zeroGen(o) : o);
}
function zeroGen(o: Obj): Obj {
  if (o instanceof Ref) return o.gen ? new Ref(o.num) : o;
  if (Array.isArray(o)) return o.map(zeroGen);
  if (o instanceof Dict) return new Dict([...o.map].map(([k, v]) => [k, zeroGen(v)] as const));
  return o;
}
