// Small helpers for bytes and text.

const enc = new TextEncoder();

/** ASCII/Latin-1 text to bytes, one byte per character. */
export function latin1(s: string): Uint8Array {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
}

export function toLatin1(b: Uint8Array, start = 0, end = b.length): string {
  let s = '';
  for (let i = start; i < end; i += 8192) s += String.fromCharCode(...b.subarray(i, Math.min(end, i + 8192)));
  return s;
}

export function concat(parts: readonly Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export const utf8 = (s: string): Uint8Array => enc.encode(s);

/** Characters 0x80-0x9F of PDFDocEncoding, and 0x18-0x1F. The rest equals Latin-1. */
const DOC_HIGH = '\u2022\u2020\u2021\u2026\u2014\u2013\u0192\u2044\u2039\u203a\u2212\u2030\u201e\u201c\u201d\u2018\u2019\u201a\u2122\ufb01\ufb02\u0141\u0152\u0160\u0178\u017d\u0131\u0142\u0153\u0161\u017e\ufffd\u20ac';
const DOC_LOW = '\u02d8\u02c7\u02c6\u02d9\u02dd\u02db\u02da\u02dc';

/** The text of a PDF text string (UTF-16, UTF-8 or PDFDocEncoding). */
export function decodeText(b: Uint8Array): string {
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
    let s = '';
    for (let i = 2; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]);
    return s;
  }
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) {
    let s = '';
    for (let i = 2; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i + 1] << 8) | b[i]);
    return s;
  }
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return new TextDecoder().decode(b.subarray(3));
  let s = '';
  for (const c of b) s += c >= 0x80 && c <= 0xa0 ? DOC_HIGH[c - 0x80] : c >= 0x18 && c <= 0x1f ? DOC_LOW[c - 0x18] : String.fromCharCode(c);
  return s;
}

/** Text to a PDF text string: plain bytes when possible, UTF-16 otherwise. */
export function encodeText(s: string): Uint8Array {
  if (/^[\x09\x0a\x0d\x20-\x7e]*$/.test(s)) return latin1(s);
  const b = new Uint8Array(2 + s.length * 2);
  b[0] = 0xfe; b[1] = 0xff;
  for (let i = 0; i < s.length; i++) { b[2 + i * 2] = s.charCodeAt(i) >> 8; b[3 + i * 2] = s.charCodeAt(i) & 255; }
  return b;
}

export function indexOf(hay: Uint8Array, needle: string, from = 0, to = hay.length): number {
  const first = needle.charCodeAt(0), n = needle.length;
  outer: for (let i = hay.indexOf(first, from); i >= 0 && i + n <= to; i = hay.indexOf(first, i + 1)) {
    for (let j = 1; j < n; j++) if (hay[i + j] !== needle.charCodeAt(j)) continue outer;
    return i;
  }
  return -1;
}

export function lastIndexOf(hay: Uint8Array, needle: string, from = hay.length): number {
  const first = needle.charCodeAt(0), n = needle.length;
  outer: for (let i = hay.lastIndexOf(first, Math.min(from, hay.length - n)); i >= 0; i = i > 0 ? hay.lastIndexOf(first, i - 1) : -1) {
    for (let j = 1; j < n; j++) if (hay[i + j] !== needle.charCodeAt(j)) continue outer;
    return i;
  }
  return -1;
}
