// Glyph names, standard encodings and standard widths, ready for use.
import { CFF_NAMES, ENCODINGS, GLYPHS, WIDTHS } from './data.ts';

export type EncodingName = keyof typeof ENCODINGS;

const encodings = new Map<EncodingName, readonly (string | null)[]>();
/** 256 glyph names, null where the encoding has nothing. */
export function encoding(name: EncodingName): readonly (string | null)[] {
  let e = encodings.get(name);
  if (!e) {
    const list = ENCODINGS[name].split(' ').map((n) => (n === '-' ? null : n));
    encodings.set(name, e = [...new Array<null>(32).fill(null), ...list]);
  }
  return e;
}

let glyphs: Map<string, string> | null = null;
function glyphMap(): Map<string, string> {
  if (glyphs) return glyphs;
  glyphs = new Map();
  for (const item of GLYPHS.split(' ')) {
    const at = item.lastIndexOf(':');
    glyphs.set(item.slice(0, at), item.slice(at + 1).split('_').map((h) => String.fromCodePoint(parseInt(h, 16))).join(''));
  }
  // The arrows, stars and ticks of Zapf Dingbats have names of their own (a1 ... a206).
  encoding('ZapfDingbats').forEach((n, c) => { if (n && n !== 'space') glyphs!.set(n, String.fromCodePoint(dingbat(c))); });
  return glyphs;
}
const DINGBATS: Record<number, number> = {
  0x25: 0x260e, 0x2a: 0x261b, 0x2b: 0x261e, 0x48: 0x2605, 0x6c: 0x25cf, 0x6e: 0x25a0, 0x73: 0x25b2, 0x74: 0x25bc, 0x75: 0x25c6, 0x77: 0x25d7,
  0xa8: 0x2663, 0xa9: 0x2666, 0xaa: 0x2665, 0xab: 0x2660, 0xd5: 0x2192, 0xd6: 0x2194, 0xd7: 0x2195,
};
function dingbat(c: number): number {
  if (DINGBATS[c]) return DINGBATS[c];
  if (c >= 0xac && c <= 0xb5) return 0x2460 + c - 0xac;
  if (c >= 0x80 && c <= 0x8d) return 0x2768 + c - 0x80;
  return 0x2700 + (c < 0x80 ? c - 0x20 : c - 0x40);
}

/** Joined letters have characters of their own; people type them as separate letters. */
const JOINED: Record<string, string> = { '\ufb00': 'ff', '\ufb01': 'fi', '\ufb02': 'fl', '\ufb03': 'ffi', '\ufb04': 'ffl', '\ufb05': 'st', '\ufb06': 'st' };
export const plainText = (s: string): string => (/[\ufb00-\ufb06]/.test(s) ? s.replace(/[\ufb00-\ufb06]/g, (c) => JOINED[c]) : s);

/** The text a glyph name stands for, or '' when the name says nothing. */
export function glyphText(name: string): string {
  const map = glyphMap();
  const hit = map.get(name);
  if (hit !== undefined) return hit;
  const base = name.split('.')[0];
  if (!base) return '';
  if (base !== name && map.has(base)) return map.get(base)!;
  if (base.includes('_')) { const parts = base.split('_').map(glyphText); return parts.every((p) => p) ? parts.join('') : ''; }
  let m = /^uni((?:[0-9A-Fa-f]{4})+)$/.exec(base);
  if (m) return m[1].match(/.{4}/g)!.map((h) => String.fromCharCode(parseInt(h, 16))).join('');
  m = /^u([0-9A-Fa-f]{4,6})$/.exec(base);
  if (m) { const c = parseInt(m[1], 16); return c <= 0x10ffff ? String.fromCodePoint(c) : ''; }
  // Made-up names that still tell the character: G41, c65, 65.
  m = /^G([0-9A-Fa-f]{2})$|^g([0-9A-Fa-f]{4})$/.exec(base);
  const code = m ? parseInt(m[1] ?? m[2], 16) : /^[cC]?\d{2,3}$/.test(base) ? Number(base.replace(/\D/, '')) : 0;
  return code >= 32 && code < 127 ? String.fromCharCode(code) : '';
}

const names = new Map<string, string>();
/** The usual glyph name for a character (space, A, eacute ...). */
export function glyphName(ch: string): string | undefined {
  if (!names.size) {
    for (const [n, t] of glyphMap()) {
      const old = names.get(t);
      if (old === undefined || n.length < old.length) names.set(t, n);
    }
    for (const e of ['Symbol', 'MacRoman', 'Standard', 'WinAnsi'] as const) for (const n of encoding(e)) if (n) { const t = glyphText(n); if (t) names.set(t, n); }
    names.set(' ', 'space'); names.set('-', 'hyphen'); names.set('\u2022', 'bullet');
  }
  return names.get(ch);
}

export type StandardFont = keyof typeof WIDTHS | 'Courier';
const widths = new Map<string, Map<string, number>>();
/** Width of a glyph in one of the 14 standard fonts, in thousandths. */
export function standardWidth(font: StandardFont, glyph: string): number | undefined {
  if (font === 'Courier') return 600;
  let w = widths.get(font);
  if (!w) widths.set(font, w = new Map(WIDTHS[font].split(' ').map((p) => { const at = p.lastIndexOf(':'); return [p.slice(0, at), Number(p.slice(at + 1))] as const; })));
  return w.get(glyph);
}

let cff: string[] | null = null;
export const cffNames = (): string[] => (cff ??= CFF_NAMES.split(' '));

/** The standard font a font name means, if it is one of the 14 or a common stand-in for one. */
export function standardFont(name: string): StandardFont | null {
  const n = name.replace(/[\s,_-]/g, '').toLowerCase();
  const bold = /bold|black|heavy/.test(n), italic = /ital|obli/.test(n);
  if (/^(arial|helvetica)(?!narrow|black|rounded|neue|unicode)/.test(n)) return bold ? 'Helvetica-Bold' : 'Helvetica';
  if (/^(timesnewroman|times)/.test(n)) return bold ? (italic ? 'Times-BoldItalic' : 'Times-Bold') : italic ? 'Times-Italic' : 'Times-Roman';
  if (/^courier/.test(n)) return 'Courier';
  if (/^symbol/.test(n)) return 'Symbol';
  if (/^zapfdingbats/.test(n)) return 'ZapfDingbats';
  return null;
}
