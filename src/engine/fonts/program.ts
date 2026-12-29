// Looks inside a font stored in a PDF: which letters does it really contain?
import { decodeStream } from '../core/filters.ts';
import { indexOf, toLatin1 } from '../core/bytes.ts';
import { asNum, asName, asStream, type Dict, type Resolver } from '../core/objects.ts';
import { cffNames, encoding } from './names.ts';
import { Sfnt } from './sfnt.ts';

export interface FontProgram {
  kind: 'truetype' | 'cff' | 'type1';
  sfnt?: Sfnt;
  /** CFF fonts whose glyphs are numbered (CID) instead of named. */
  numbered?: boolean;
  /** Glyph name to glyph number. */
  names?: Map<string, number>;
  /** CID to glyph number, for numbered CFF fonts. */
  cids?: Map<number, number>;
  /** The font's own encoding: code to glyph name. */
  encoding?: Map<number, string>;
  /** True when the glyph is there and draws something. */
  draws(gid: number): boolean;
  glyphCount: number;
}

export function readProgram(r: Resolver, descriptor: Dict | null): FontProgram | null {
  if (!descriptor) return null;
  try {
    const f2 = asStream(r, descriptor.get('FontFile2'));
    if (f2) return trueType(decodeStream(r, f2).data);
    const f3 = asStream(r, descriptor.get('FontFile3'));
    if (f3) {
      const data = decodeStream(r, f3).data;
      if (asName(r, f3.dict.get('Subtype')) === 'OpenType' || data[0] === 0x4f || (data[0] === 0 && data[1] === 1 && data[2] === 0 && data[3] === 0)) return trueType(data);
      return cff(data);
    }
    const f1 = asStream(r, descriptor.get('FontFile'));
    if (f1) {
      const data = decodeStream(r, f1).data;
      if (data[0] === 1 && data[1] === 0) return cff(data); // CFF stored under the wrong name
      if (data[0] === 0 && data[1] === 1) return trueType(data);
      return type1(data, asNum(r, f1.dict.get('Length1'), 0));
    }
  } catch { /* a font we cannot read: treated as unknown */ }
  return null;
}

function trueType(b: Uint8Array): FontProgram | null {
  const s = new Sfnt(b);
  const inner = s.table('CFF ');
  if (inner) { const p = cff(inner); return p ? { ...p, sfnt: s } : null; }
  if (!s.has('glyf')) return null;
  return { kind: 'truetype', sfnt: s, draws: (g) => s.hasOutline(g), glyphCount: s.glyphCount };
}

// ---- CFF --------------------------------------------------------------------

function cff(b: Uint8Array): FontProgram | null {
  const u16 = (p: number): number => (b[p] << 8) | b[p + 1];
  const index = (p: number): { at: (i: number) => [number, number]; count: number; end: number } => {
    const count = u16(p);
    if (!count) return { at: () => [0, 0], count: 0, end: p + 2 };
    const size = b[p + 2], base = p + 3 + (count + 1) * size - 1;
    const off = (i: number): number => { let v = 0; for (let k = 0; k < size; k++) v = v * 256 + b[p + 3 + i * size + k]; return base + v; };
    return { at: (i) => [off(i), off(i + 1)], count, end: off(count) };
  };
  const names = index(b[2]), tops = index(names.end), strings = index(tops.end);
  const top = dict(b, ...tops.at(0));
  const charstrings = index(top.get(17)?.[0] ?? 0);
  const count = charstrings.count, std = cffNames();
  if (!count) return null;
  const sid = (i: number): string => { if (i < 391) return std[i] ?? ''; const [a, e] = strings.at(i - 391); return i - 391 < strings.count ? toLatin1(b, a, e) : ''; };
  const numbered = top.has(1230);
  const set = new Array<number>(count).fill(0);
  let p = top.get(15)?.[0] ?? 0;
  if (p > 2) {
    const format = b[p++];
    if (format === 0) for (let g = 1; g < count; g++, p += 2) set[g] = u16(p);
    else for (let g = 1; g < count;) { let id = u16(p), left = format === 1 ? b[p + 2] : u16(p + 2); p += format === 1 ? 3 : 4; for (; left >= 0 && g < count; left--) set[g++] = id++; }
  } else for (let g = 1; g < count; g++) set[g] = g;
  const draws = (g: number): boolean => { if (g < 0 || g >= count) return false; const [a, e] = charstrings.at(g); return paints(b, a, e); };
  if (numbered) return { kind: 'cff', numbered, cids: new Map(set.map((c, g) => [c, g] as const)), draws, glyphCount: count };
  const byName = new Map<string, number>();
  set.forEach((s, g) => { const n = g ? sid(s) : '.notdef'; if (n && !byName.has(n)) byName.set(n, g); });
  const enc = new Map<number, string>();
  let q = top.get(16)?.[0] ?? 0;
  if (q === 0) encoding('Standard').forEach((n, c) => { if (n && byName.has(n)) enc.set(c, n); });
  else if (q > 1) {
    const format = b[q++], n = b[q++];
    let g = 1;
    if ((format & 127) === 0) for (let i = 0; i < n; i++, g++) enc.set(b[q++], sid(set[g] ?? 0));
    else for (let i = 0; i < n; i++) { let c = b[q++], left = b[q++]; for (; left >= 0; left--, g++) enc.set(c++, sid(set[g] ?? 0)); }
    if (format & 128) { const m = b[q++]; for (let i = 0; i < m; i++, q += 3) enc.set(b[q], sid(u16(q + 1))); }
  }
  return { kind: 'cff', numbered, names: byName, encoding: enc, draws, glyphCount: count };
}

/** Reads a CFF dictionary. Two-byte operators get number 1200 + second byte. */
function dict(b: Uint8Array, from: number, to: number): Map<number, number[]> {
  const out = new Map<number, number[]>();
  let args: number[] = [];
  for (let p = from; p < to;) {
    const c = b[p++];
    if (c <= 21) { const op = c === 12 ? 1200 + b[p++] : c; out.set(op, args); args = []; }
    else if (c === 28) { args.push(((b[p] << 24) >> 16) | b[p + 1]); p += 2; }
    else if (c === 29) { args.push((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]); p += 4; }
    else if (c === 30) {
      let s = '';
      for (let done = false; !done && p < to; p++) for (const n of [b[p] >> 4, b[p] & 15]) { if (n === 15) { done = true; break; } s += '0123456789.EE -'[n] + (n === 12 ? '-' : ''); }
      args.push(parseFloat(s) || 0);
    } else if (c <= 246) args.push(c - 139);
    else if (c <= 250) args.push((c - 247) * 256 + b[p++] + 108);
    else if (c <= 254) args.push(-(c - 251) * 256 - b[p++] - 108);
  }
  return out;
}

// ---- Type 1 -----------------------------------------------------------------

function type1(raw: Uint8Array, length1: number): FontProgram | null {
  let b = raw;
  if (b[0] === 0x80) { // a .pfb file: take the segment headers out
    const parts: number[] = [];
    for (let p = 0; p + 6 <= b.length && b[p] === 0x80 && b[p + 1] !== 3;) { const n = b[p + 2] | (b[p + 3] << 8) | (b[p + 4] << 16) | (b[p + 5] << 24); for (let i = 0; i < n; i++) parts.push(b[p + 6 + i]); p += 6 + n; }
    b = Uint8Array.from(parts); length1 = 0;
  }
  let start = indexOf(b, 'eexec');
  if (start < 0) start = length1; else start += 5;
  while (start < b.length && (b[start] === 32 || b[start] === 10 || b[start] === 13 || b[start] === 9)) start++;
  let body = b.subarray(start);
  const hex = (c: number): number => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);
  if ([0, 1, 2, 3].every((i) => hex(body[i]) >= 0)) { const out: number[] = []; let hi = -1; for (const c of body) { const v = hex(c); if (v < 0) continue; if (hi < 0) hi = v; else { out.push(hi * 16 + v); hi = -1; } } body = Uint8Array.from(out); }
  const plain = new Uint8Array(body.length);
  for (let i = 0, key = 55665; i < body.length; i++) { plain[i] = body[i] ^ (key >> 8); key = ((body[i] + key) * 52845 + 22719) & 0xffff; }
  const names = new Map<string, number>(), sizes: number[] = [];
  let p = indexOf(plain, '/CharStrings');
  if (p < 0) return null;
  p += 12;
  for (;;) {
    p = plain.indexOf(47, p);
    if (p < 0) break;
    let q = p + 1;
    while (q < plain.length && plain[q] > 32) q++;
    const name = toLatin1(plain, p + 1, q);
    const m = /^\s*(\d+)\s+(RD|-\||\S+)\s/.exec(toLatin1(plain, q, q + 30));
    if (!m) { p = q; if (names.size) break; continue; }
    names.set(name, sizes.length);
    sizes.push(Number(m[1]));
    p = q + m[0].length + Number(m[1]);
  }
  const enc = new Map<number, string>(), head = toLatin1(b, 0, start);
  if (/\/Encoding\s+StandardEncoding/.test(head)) encoding('Standard').forEach((n, c) => { if (n && names.has(n)) enc.set(c, n); });
  else for (const m of head.matchAll(/dup\s+(\d+)\s*\/(\S+)\s+put/g)) enc.set(Number(m[1]), m[2]);
  return { kind: 'type1', names, encoding: enc, draws: (g) => (sizes[g] ?? 0) > 12, glyphCount: sizes.length };
}

/** True when a glyph's instructions draw a line or curve, and do not just move the pen. */
function paints(b: Uint8Array, at: number, end: number): boolean {
  let args = 0;
  for (let i = at; i < end;) {
    const c = b[i];
    if (c >= 32 || c === 28) { args++; i += c === 28 ? 3 : c < 247 ? 1 : c < 255 ? 2 : 5; continue; }
    if (c === 14) return args >= 4; // four numbers: built from two other letters
    if (c !== 1 && c !== 3 && c !== 4 && c !== 11 && c !== 18 && c !== 21 && c !== 22 && c !== 23) return true;
    args = 0;
    i++;
  }
  return false;
}
