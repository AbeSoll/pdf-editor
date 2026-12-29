// The eraser: really takes away what lies inside a box, instead of only covering it.
import { invert, meet, isEmpty, inside, tx, ty, type Box, type Mat } from '../core/matrix.ts';
import type { Obj } from '../core/objects.ts';
import type { PageEdit } from './patch.ts';
import type { Glyph, Image, PageContent, Path } from './read.ts';

/** A picture drawn by itself at its own size. */
export interface Pixels { width: number; height: number; data: Uint8ClampedArray }

export interface EraseTools {
  /** Colour around the box, 0xRRGGBB. */
  color: number;
  pixels: (i: Image) => Pixels | null;
  /** Stores a picture; gives its reference. */
  store: (p: Pixels) => Promise<Obj>;
}

const center = (g: Glyph): [number, number] => { const m = g.show.m, w = g.w / 2; return [g.x + m[0] * w + m[2] * 0.3, g.y + m[1] * w + m[3] * 0.3]; };
const within = (b: Box, x: number, y: number): boolean => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];

/** Does a line from a to b touch the box? */
function crosses(b: Box, x0: number, y0: number, x1: number, y1: number): boolean {
  let t0 = 0, t1 = 1;
  const dx = x1 - x0, dy = y1 - y0;
  for (const [p, q] of [[-dx, x0 - b[0]], [dx, b[2] - x0], [-dy, y0 - b[1]], [dy, b[3] - y0]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
  }
  return true;
}
function edgeInside(b: Box, p: Path): boolean {
  if (!p.lines.length) return true;
  const w = p.stroke ? (p.state.lineWidth * Math.sqrt(Math.abs(p.state.ctm[0] * p.state.ctm[3] - p.state.ctm[1] * p.state.ctm[2]))) / 2 : 0, wide: Box = [b[0] - w, b[1] - w, b[2] + w, b[3] + w];
  for (const l of p.lines) {
    const n = l.length;
    for (let i = 0; i + 3 < n; i += 2) if (crosses(wide, l[i], l[i + 1], l[i + 2], l[i + 3])) return true;
    if (p.fill && n > 4 && crosses(wide, l[n - 2], l[n - 1], l[0], l[1])) return true;
  }
  return false;
}

/** Removes everything in the box. True when what is left has to be covered as well. */
export async function eraseArea(edit: PageEdit, content: PageContent, b: Box, tools: EraseTools): Promise<boolean> {
  let cover = false;
  const letters: Glyph[] = [];
  for (const i of content.items) {
    if (i.hidden) continue;
    if (i.kind === 'text') { for (const g of i.glyphs) if (within(b, ...center(g))) letters.push(g); continue; }
    if (isEmpty(meet(i.box, b))) continue;
    if (inside(i.box, b, 0.5)) { edit.deleteItem(i); continue; }
    if (i.kind === 'path') { if (edgeInside(b, i)) cover = true; continue; }
    if (i.kind === 'shade') { if (!inside(b, i.box, 0)) cover = true; continue; }
    // A picture that reaches outside the box: its pixels inside the box are painted over for good.
    const m = i.state.ctm, back = invert(m), p = back && tools.pixels(i);
    if (!back || !p) { cover = true; continue; }
    paintOver(p, b, m, back, tools.color);
    const ref = await tools.store(p), at = edit.placeAfter(i, i.box);
    edit.insert(at, edit.copyOf(at, { ...i, obj: ref }, [1, 0, 0, 1, 0, 0]));
    edit.deleteItem(i);
  }
  edit.removeGlyphs(letters);
  return cover;
}

function paintOver(p: Pixels, b: Box, m: Mat, back: Mat, color: number): void {
  const r = color >> 16, g = (color >> 8) & 255, bl = color & 255, corners = [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]].map(([x, y]) => [tx(back, x, y) * p.width, (1 - ty(back, x, y)) * p.height]);
  const x0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[0])))), x1 = Math.min(p.width, Math.ceil(Math.max(...corners.map((c) => c[0])))), y0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[1])))), y1 = Math.min(p.height, Math.ceil(Math.max(...corners.map((c) => c[1]))));
  const straight = Math.abs(m[1]) + Math.abs(m[2]) < 1e-6 || Math.abs(m[0]) + Math.abs(m[3]) < 1e-6;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    if (!straight) { const u = (x + 0.5) / p.width, v = 1 - (y + 0.5) / p.height; if (!within(b, tx(m, u, v), ty(m, u, v))) continue; }
    const k = (y * p.width + x) * 4;
    p.data[k] = r; p.data[k + 1] = g; p.data[k + 2] = bl; p.data[k + 3] = 255;
  }
}

/** The most common colour of a strip of picture around a box. */
export function colorAround(p: Pixels, x0: number, y0: number, x1: number, y1: number): number {
  const seen = new Map<number, number>();
  const look = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= p.width || y >= p.height) return;
    const k = (y * p.width + x) * 4, c = ((p.data[k] >> 2) << 12) | ((p.data[k + 1] >> 2) << 6) | (p.data[k + 2] >> 2);
    seen.set(c, (seen.get(c) ?? 0) + 1);
  };
  for (let d = 1; d <= 3; d++) { for (let x = x0 - d; x <= x1 + d; x++) { look(x, y0 - d); look(x, y1 + d); } for (let y = y0 - d; y <= y1 + d; y++) { look(x0 - d, y); look(x1 + d, y); } }
  let best = 0x3ffff, most = 0;
  for (const [c, n] of seen) if (n > most) { most = n; best = c; }
  const full = (v: number): number => Math.round((v * 255) / 63);
  return (full(best >> 12) << 16) | (full((best >> 6) & 63) << 8) | full(best & 63);
}
