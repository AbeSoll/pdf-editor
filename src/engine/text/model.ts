// What a piece of text is made of while it is being looked at or edited.
import type { Glyph, Mark, Paint, Path } from '../content/read.ts';
import type { Mat } from '../core/matrix.ts';
import { Name, Ref, type Obj } from '../core/objects.ts';
import type { PdfFont } from '../fonts/pdffont.ts';

/** The direction text runs in. Along the line is "u", up from the line is "v". */
export interface Frame { c: number; s: number; flip: 1 | -1 }
export const LEVEL: Frame = { c: 1, s: 0, flip: 1 };
export const toU = (f: Frame, x: number, y: number): number => x * f.c + y * f.s;
export const toV = (f: Frame, x: number, y: number): number => (y * f.c - x * f.s) * f.flip;
export const fromU = (f: Frame, u: number, v: number): number => u * f.c - v * f.flip * f.s;
export const fromV = (f: Frame, u: number, v: number): number => u * f.s + v * f.flip * f.c;
/** (u, v) to the page. */
export const frameMat = (f: Frame): Mat => [f.c, f.s, -f.flip * f.s, f.flip * f.c, 0, 0];

/** A line drawn under or through letters. */
export interface Rule { dv: number; thick: number; paint: Paint }

export interface Style {
  font: PdfFont;
  /** The font as it is stored in the document. */
  fontObj: Obj;
  /** Height in points; widths are size × stretch. */
  size: number;
  stretch: number;
  /** Lean to the right (made-up italics). */
  skew: number;
  /** Raised (above 0) or lowered text. */
  rise: number;
  /** Extra room after every letter, in points. */
  space: number;
  fill: Paint;
  stroke: Paint;
  /** 0 filled, 1 outlined, 2 both, 3 invisible. */
  mode: number;
  /** Thickness of the outline, in points. */
  outline: number;
  fillAlpha: number;
  strokeAlpha: number;
  blend: Obj;
  mask: Obj;
  under: Rule | null;
  strike: Rule | null;
  /** Copies drawn a hair's breadth away to make letters look bolder or give them a shadow. */
  twins: { du: number; dv: number; fill: Paint }[] | null;
  /** The look that was wanted, when the letter had to be taken from another font. */
  wish?: Style;
}

export type Align = 'left' | 'center' | 'right' | 'justify';

export interface ParaShape {
  /** Where the first line and the other lines start, measured from the left edge of the block. */
  first: number;
  left: number;
}

export interface Cell {
  /** What it says: one character, sometimes several for joined letters. '\n' ends a paragraph. */
  t: string;
  style: Style;
  /** Bytes that draw it; null for a gap that only exists as empty room. */
  code: Uint8Array | null;
  /** Room it takes by itself, letter spacing included. */
  w: number;
  /** Where it stood in the original: line, place in the line, and distance to the next cell. */
  line: number;
  index: number;
  step: number;
  /** A hyphen that is only there because the word was split at the end of a line. */
  split?: boolean;
  /** For '\n': shape of the paragraph it ends. */
  para?: ParaShape;
}

export interface SourceLine {
  /** Range of cells, without the break or blank after it. */
  from: number;
  to: number;
  u0: number;
  u1: number;
  v: number;
  /** Starts of the cells. */
  at: number[];
  /** Where the line was meant to start (its middle or right end for centred and right-aligned text). */
  base: number;
}

export interface TextBlock {
  id: string;
  frame: Frame;
  cells: Cell[];
  lines: SourceLine[];
  align: Align;
  /** Left edge, and right edge where lines wrap (null: lines never wrap by themselves). */
  left: number;
  right: number | null;
  /** The middle of centred text, or the right end of right-aligned text. */
  axis: number;
  /** Shape of the last paragraph. */
  para: ParaShape;
  /** Distance between lines. */
  lead: number;
  /** Outer edges: u0, bottom, u1, top. */
  u0: number;
  u1: number;
  top: number;
  bottom: number;
  /** Every original letter that belongs to it. */
  glyphs: Glyph[];
  /** Lines under or through its letters. */
  rules: Path[];
  /** Text behind a scanned page, there only for searching. */
  invisible: boolean;
  /** Runs from top to bottom: can be moved or deleted but not typed in. */
  vertical: boolean;
}

const styleKeys = new Map<string, Style[]>();
const samePaint = (a: Paint, b: Paint): boolean => a === b || (a.space === b.space && a.pattern === b.pattern && a.v.length === b.v.length && a.v.every((x, i) => x === b.v[i]));
const sameRule = (a: Rule | null, b: Rule | null): boolean => a === b || (!!a && !!b && Math.abs(a.dv - b.dv) < 0.1 && Math.abs(a.thick - b.thick) < 0.05 && a.paint.rgb === b.paint.rgb);
const sameTwins = (a: Style['twins'], b: Style['twins']): boolean => a === b || (!!a && !!b && a.length === b.length && a.every((t, i) => Math.abs(t.du - b[i].du) < 0.05 && Math.abs(t.dv - b[i].dv) < 0.05 && t.fill.rgb === b[i].fill.rgb));

/** Gives back the same object for equal styles, so styles can be compared with ===. */
/** Our own fonts are shared by all open files, but have another number in each of them. */
const sameObj = (a: Obj, b: Obj): boolean => a === b || (a instanceof Ref && b instanceof Ref && a.num === b.num);

export function style(s: Style): Style {
  const key = `${s.font.name}|${s.size.toFixed(2)}|${s.fill.rgb}|${s.mode}`;
  let list = styleKeys.get(key);
  if (!list) { if (styleKeys.size > 5000) styleKeys.clear(); styleKeys.set(key, list = []); }
  for (const o of list) {
    if (o.font === s.font && sameObj(o.fontObj, s.fontObj) && Math.abs(o.size - s.size) < 0.005 && Math.abs(o.stretch - s.stretch) < 0.002 && Math.abs(o.skew - s.skew) < 0.005 && Math.abs(o.rise - s.rise) < 0.02
      && Math.abs(o.space - s.space) < 0.002 && samePaint(o.fill, s.fill) && o.mode === s.mode && (s.mode === 0 || (samePaint(o.stroke, s.stroke) && Math.abs(o.outline - s.outline) < 0.01))
      && o.fillAlpha === s.fillAlpha && o.strokeAlpha === s.strokeAlpha && o.blend === s.blend && o.mask === s.mask && sameRule(o.under, s.under) && sameRule(o.strike, s.strike) && sameTwins(o.twins, s.twins) && o.wish === s.wish) return o;
  }
  const n = { ...s };
  list.push(n);
  return n;
}

/** A colour, 0xRRGGBB, as paint. */
export function paintOf(rgb: number): Paint {
  let p = paints.get(rgb);
  if (!p) paints.set(rgb, p = { space: Name.of('DeviceRGB'), v: [rgb >> 16, (rgb >> 8) & 255, rgb & 255].map((x) => Math.round((x / 255) * 10000) / 10000), pattern: null, rgb });
  return p;
}
const paints = new Map<number, Paint>();

/** How tall letters look, whatever units the font uses. */
export const looks = (s: Style): number => s.size * s.font.em;
export const isBlank = (c: Cell): boolean => c.t === ' ' || c.t === '\u00a0' || c.t === '\t' || c.t === '\u2003' || c.t === '\u2002' || c.t === '\u2009' || c.t === '';

/** Shape of the paragraph that holds cell i. */
export function paraAt(cells: readonly Cell[], i: number, last: ParaShape): ParaShape {
  for (let k = i; k < cells.length; k++) if (cells[k].t === '\n') return cells[k].para ?? last;
  return last;
}

export const TEXT_MARK = 'PdfEText';
/** The note this program left around a block, if the item is part of one. */
export function noteOf(m: Mark | null): Mark | null {
  for (; m; m = m.parent) if (m.tag === TEXT_MARK) return m;
  return null;
}
