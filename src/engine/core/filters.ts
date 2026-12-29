// Unpacks (and packs) the compressed data inside PDF streams.
import { Inflate, inflateSync, unzlibSync, zlibSync } from 'fflate';
import { asArray, asDict, asName, asNum, Dict, Name, Stream, type Obj, type Resolver } from './objects.ts';
import { concat } from './bytes.ts';
import { isSpace } from './lexer.ts';

/** Filters whose output is an image, not plain bytes. */
const IMAGE_FILTERS = new Set(['DCTDecode', 'DCT', 'JPXDecode', 'CCITTFaxDecode', 'CCF', 'JBIG2Decode']);

export interface Decoded {
  data: Uint8Array;
  /** Set when an image filter is left that this module does not unpack. */
  imageFilter: string | null;
  imageParams: Dict | null;
}

export function decodeStream(r: Resolver, s: Stream): Decoded {
  const f = s.dict.get('Filter') ?? s.dict.get('F');
  const names = (asArray(r, f) ?? [f]).map((x) => asName(r, x as Obj)).filter((n): n is string => !!n);
  const p = s.dict.get('DecodeParms') ?? s.dict.get('DP');
  const params = asArray(r, p) ?? [p];
  let data = s.raw;
  for (let i = 0; i < names.length; i++) {
    const parm = asDict(r, params[i] as Obj);
    const n = names[i];
    if (IMAGE_FILTERS.has(n)) return { data, imageFilter: n, imageParams: parm };
    if (n === 'FlateDecode' || n === 'Fl') data = unpredict(r, inflate(data), parm);
    else if (n === 'LZWDecode' || n === 'LZW') data = unpredict(r, lzw(data, asNum(r, parm?.get('EarlyChange'), 1)), parm);
    else if (n === 'ASCII85Decode' || n === 'A85') data = ascii85(data);
    else if (n === 'ASCIIHexDecode' || n === 'AHx') data = asciiHex(data);
    else if (n === 'RunLengthDecode' || n === 'RL') data = runLength(data);
  }
  return { data, imageFilter: null, imageParams: null };
}

/** Inflates zlib data. Damaged data gives back everything up to the damage. */
export function inflate(data: Uint8Array): Uint8Array {
  if (!data.length) return data;
  try { return unzlibSync(data); } catch { /* try harder below */ }
  let start = 0;
  while (start < data.length && isSpace(data[start])) start++; // stray line break before the data
  if (start && start < data.length) { try { return unzlibSync(data.subarray(start)); } catch { start = 0; } }
  const partial = (raw: Uint8Array): Uint8Array => {
    const out: Uint8Array[] = [];
    const inf = new Inflate((chunk) => { out.push(chunk.slice()); });
    try { for (let i = 0; i < raw.length; i += 512) inf.push(raw.subarray(i, i + 512), i + 512 >= raw.length); } catch { /* keep what we have */ }
    return concat(out);
  };
  const a = partial(data.subarray(2));
  if (a.length) return a;
  try { return inflateSync(data); } catch { return partial(data); }
}

export const deflate = (data: Uint8Array, level: 1 | 6 | 9 = 6): Uint8Array => zlibSync(data, { level });

/** A new compressed stream. */
export function packed(data: Uint8Array, entries: Record<string, Obj | undefined> = {}): Stream {
  const z = data.length > 40 ? deflate(data) : data;
  if (z.length >= data.length) return new Stream(Dict.of({ ...entries, Length: data.length }), data);
  return new Stream(Dict.of({ ...entries, Filter: Name.of('FlateDecode'), Length: z.length }), z);
}

function unpredict(r: Resolver, data: Uint8Array, parm: Dict | null): Uint8Array {
  const predictor = asNum(r, parm?.get('Predictor'), 1);
  if (predictor <= 1) return data;
  const colors = asNum(r, parm!.get('Colors'), 1), bpc = asNum(r, parm!.get('BitsPerComponent'), 8), columns = asNum(r, parm!.get('Columns'), 1);
  const bpp = Math.max(1, (colors * bpc + 7) >> 3), row = (columns * colors * bpc + 7) >> 3;
  if (predictor === 2) {
    if (bpc !== 8) return data;
    const out = data.slice();
    for (let y = 0; y < out.length; y += row) for (let x = bpp; x < row && y + x < out.length; x++) out[y + x] = (out[y + x] + out[y + x - bpp]) & 255;
    return out;
  }
  const rows = Math.ceil(data.length / (row + 1));
  const out = new Uint8Array(rows * row);
  let len = 0;
  for (let y = 0; y < rows; y++) {
    const src = y * (row + 1), type = data[src], dst = y * row, n = Math.min(row, data.length - src - 1);
    for (let x = 0; x < n; x++) {
      const v = data[src + 1 + x];
      const a = x >= bpp ? out[dst + x - bpp] : 0, b = y ? out[dst + x - row] : 0, c = x >= bpp && y ? out[dst + x - row - bpp] : 0;
      let p = 0;
      if (type === 1) p = a;
      else if (type === 2) p = b;
      else if (type === 3) p = (a + b) >> 1;
      else if (type === 4) {
        const e = a + b - c, da = Math.abs(e - a), db = Math.abs(e - b), dc = Math.abs(e - c);
        p = da <= db && da <= dc ? a : db <= dc ? b : c;
      }
      out[dst + x] = (v + p) & 255;
    }
    len = dst + Math.max(0, n);
  }
  return out.subarray(0, len);
}

function lzw(data: Uint8Array, early: number): Uint8Array {
  const out: number[] = [];
  const prefix = new Uint16Array(4097), suffix = new Uint8Array(4097), length = new Uint16Array(4097);
  for (let i = 0; i < 256; i++) { suffix[i] = i; length[i] = 1; }
  let bits = 0, acc = 0, width = 9, next = 258, prev = -1, at = 0;
  const emit = (code: number): number => { // writes the string for a code, returns its first byte
    const n = length[code], start = out.length;
    for (let i = n - 1, c = code; i >= 0; i--) { out[start + i] = suffix[c]; c = prefix[c]; }
    return out[start];
  };
  for (;;) {
    while (bits < width && at < data.length) { acc = ((acc << 8) | data[at++]) >>> 0; bits += 8; if (bits > 24) break; }
    if (bits < width) break;
    const code = (acc >>> (bits - width)) & ((1 << width) - 1);
    bits -= width; acc &= (1 << bits) - 1;
    if (code === 256) { width = 9; next = 258; prev = -1; continue; }
    if (code === 257) break;
    if (prev < 0) { if (code > 255) break; emit(code); prev = code; continue; }
    let first: number;
    if (code < next) first = emit(code);
    else { first = emit(prev); out.push(first); }
    if (next < 4096) { prefix[next] = prev; suffix[next] = first; length[next] = length[prev] + 1; next++; }
    prev = code;
    width = next + early >= 2048 ? 12 : next + early >= 1024 ? 11 : next + early >= 512 ? 10 : 9;
  }
  return Uint8Array.from(out);
}

function ascii85(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let n = 0, v = 0;
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if (isSpace(c)) continue;
    if (c === 126) break; // ~>
    if (c === 122 && n === 0) { out.push(0, 0, 0, 0); continue; }
    if (c < 33 || c > 117) continue;
    v = v * 85 + c - 33;
    if (++n === 5) { out.push((v / 16777216) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); n = 0; v = 0; }
  }
  if (n > 1) {
    for (let i = n; i < 5; i++) v = v * 85 + 84;
    const b = [(v / 16777216) & 255, (v >>> 16) & 255, (v >>> 8) & 255];
    out.push(...b.slice(0, n - 1));
  }
  return Uint8Array.from(out);
}

function asciiHex(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let hi = -1;
  for (const c of data) {
    if (c === 62) break;
    const v = c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
    if (v < 0) continue;
    if (hi < 0) hi = v; else { out.push(hi * 16 + v); hi = -1; }
  }
  if (hi >= 0) out.push(hi * 16);
  return Uint8Array.from(out);
}

function runLength(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < data.length;) {
    const n = data[i++];
    if (n === 128) break;
    if (n < 128) { for (let j = 0; j <= n && i < data.length; j++) out.push(data[i++]); }
    else { const v = data[i++]; for (let j = 0; j < 257 - n; j++) out.push(v); }
  }
  return Uint8Array.from(out);
}
