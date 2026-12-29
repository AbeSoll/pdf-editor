// New things on a page: pictures, drawings, highlights. Each one is wrapped in a mark, so it can be
// picked up, moved, changed or removed as a whole later on.
import type { Change } from '../core/doc.ts';
import { deflate } from '../core/filters.ts';
import { ID, invert, type Box, type Mat } from '../core/matrix.ts';
import { Dict, Name, Stream, type Obj, type Ref } from '../core/objects.ts';
import { num } from '../core/writer.ts';
import { matText, type PageEdit, type Place } from './patch.ts';
import { GROUP_MARK } from './things.ts';

export type PictureData =
  | { kind: 'jpeg'; bytes: Uint8Array }
  | { kind: 'rgba'; width: number; height: number; data: Uint8Array | Uint8ClampedArray };

/** Stores a picture in the document. JPEG files go in as they are, without losing anything. */
export function addPicture(c: Change, p: PictureData): { ref: Ref; width: number; height: number } | null {
  if (p.kind === 'jpeg') {
    const h = jpegHead(p.bytes);
    if (!h) return null;
    const dict = Dict.of({
      Type: Name.of('XObject'), Subtype: Name.of('Image'), Width: h.width, Height: h.height, BitsPerComponent: h.bits,
      ColorSpace: Name.of(h.parts === 1 ? 'DeviceGray' : h.parts === 4 ? 'DeviceCMYK' : 'DeviceRGB'), Decode: h.parts === 4 && h.adobe ? [1, 0, 1, 0, 1, 0, 1, 0] : undefined, Filter: Name.of('DCTDecode'),
    });
    return { ref: c.add(new Stream(dict, p.bytes)), width: h.width, height: h.height };
  }
  const { width: w, height: h, data } = p, n = w * h;
  let gray = true, clear = false;
  for (let i = 0; i < n * 4; i += 4) { if (data[i + 3] !== 255) clear = true; if (gray && (data[i] !== data[i + 1] || data[i] !== data[i + 2])) gray = false; if (clear && !gray) break; }
  const parts = gray ? 1 : 3, raw = new Uint8Array(n * parts), soft = clear ? new Uint8Array(n) : null;
  for (let i = 0; i < n; i++) { raw[i * parts] = data[i * 4]; if (parts === 3) { raw[i * 3 + 1] = data[i * 4 + 1]; raw[i * 3 + 2] = data[i * 4 + 2]; } if (soft) soft[i] = data[i * 4 + 3]; }
  const image = (bytes: Uint8Array, k: number, space: string, mask?: Obj): Stream => new Stream(Dict.of({
    Type: Name.of('XObject'), Subtype: Name.of('Image'), Width: w, Height: h, BitsPerComponent: 8, ColorSpace: Name.of(space), SMask: mask,
    Filter: Name.of('FlateDecode'), DecodeParms: Dict.of({ Predictor: 15, Colors: k, BitsPerComponent: 8, Columns: w }),
  }), deflate(predict(bytes, w * k, k)));
  const mask = soft ? c.add(image(soft, 1, 'DeviceGray')) : undefined;
  return { ref: c.add(image(raw, parts, gray ? 'DeviceGray' : 'DeviceRGB', mask)), width: w, height: h };
}

/** Prepares picture rows so that they pack well (the way PNG does it). */
function predict(b: Uint8Array, row: number, step: number): Uint8Array {
  const rows = b.length / row, out = new Uint8Array(rows * (row + 1)), tries = [new Uint8Array(row), new Uint8Array(row), new Uint8Array(row), new Uint8Array(row)];
  for (let y = 0; y < rows; y++) {
    const at = y * row, sums = [0, 0, 0, 0];
    for (let x = 0; x < row; x++) {
      const v = b[at + x], a = x >= step ? b[at + x - step] : 0, up = y ? b[at + x - row] : 0, c = x >= step && y ? b[at + x - row - step] : 0;
      const e = a + up - c, da = Math.abs(e - a), du = Math.abs(e - up), dc = Math.abs(e - c), best = da <= du && da <= dc ? a : du <= dc ? up : c;
      const r = [v, v - a, v - up, v - best];
      for (let k = 0; k < 4; k++) { const q = r[k] & 255; tries[k][x] = q; sums[k] += q < 128 ? q : 256 - q; }
    }
    const k = sums.indexOf(Math.min(...sums));
    out[y * (row + 1)] = k === 3 ? 4 : k;
    out.set(tries[k], y * (row + 1) + 1);
  }
  return out;
}

/** Size and colour type of a JPEG file. */
export function jpegHead(b: Uint8Array): { width: number; height: number; parts: number; bits: number; adobe: boolean } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let adobe = false;
  for (let p = 2; p + 9 < b.length;) {
    if (b[p] !== 0xff) { p++; continue; }
    const m = b[p + 1];
    if (m === 0xff) { p++; continue; }
    if (m === 0xd8 || m === 1 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; }
    const len = (b[p + 2] << 8) | b[p + 3];
    if (m === 0xee && b[p + 4] === 65 && b[p + 5] === 100) adobe = true;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { bits: b[p + 4], height: (b[p + 5] << 8) | b[p + 6], width: (b[p + 7] << 8) | b[p + 8], parts: b[p + 9], adobe };
    p += 2 + len;
  }
  return null;
}

// ---- Drawing ------------------------------------------------------------------

export interface Ink {
  color: number;
  width: number;
  /** 1 is solid. */
  alpha?: number;
  /** Like a marker pen: what is under it stays readable. */
  marker?: boolean;
  /** Colour inside a shape; none when left out. */
  fill?: number | null;
  /** Leaves out the outline. */
  bare?: boolean;
}
export type ShapeKind = 'line' | 'arrow' | 'rect' | 'ellipse' | 'tick' | 'cross' | 'dot';

const rgbText = (c: number): string => [c >> 16, (c >> 8) & 255, c & 255].map((v) => num(v / 255, 4)).join(' ');
const pair = (x: number, y: number): string => `${num(x, 3)} ${num(y, 3)}`;

/** Puts instructions (in page coordinates) on the page as one new thing. */
export function addGroup(edit: PageEdit, body: string, at: Place = edit.end()): void {
  const back = invert(at.state.ctm) ?? ID;
  edit.insert(at, `/${GROUP_MARK} BMC\nq ${matText(back)} cm\n${body}\nQ EMC`);
}

function look(edit: PageEdit, at: Place, ink: Ink): string {
  const g = edit.look(at, { fillAlpha: ink.alpha ?? 1, strokeAlpha: ink.alpha ?? 1, blend: ink.marker ? Name.of('Multiply') : null, mask: null });
  return `${g}${rgbText(ink.color)} RG ${rgbText(ink.fill ?? ink.color)} rg ${num(ink.width, 3)} w 1 J 1 j `;
}

/** A smooth line through points given as x, y, x, y ... */
export function smooth(p: number[]): string {
  if (p.length < 4) return `${pair(p[0], p[1])} m ${pair(p[0] + 0.01, p[1])} l `;
  if (p.length === 4) return `${pair(p[0], p[1])} m ${pair(p[2], p[3])} l `;
  let t = `${pair(p[0], p[1])} m `, x0 = p[0], y0 = p[1];
  for (let i = 2; i < p.length - 2; i += 2) { // curves from middle to middle, bent towards the points
    const cx = p[i], cy = p[i + 1], last = i + 4 >= p.length, x = last ? p[i + 2] : (cx + p[i + 2]) / 2, y = last ? p[i + 3] : (cy + p[i + 3]) / 2;
    t += `${pair(x0 + (2 / 3) * (cx - x0), y0 + (2 / 3) * (cy - y0))} ${pair(x + (2 / 3) * (cx - x), y + (2 / 3) * (cy - y))} ${pair(x, y)} c `;
    x0 = x; y0 = y;
  }
  return t;
}

export function addStrokes(edit: PageEdit, strokes: number[][], ink: Ink): void {
  const at = edit.end();
  addGroup(edit, `${look(edit, at, ink)}${strokes.filter((s) => s.length >= 2).map((s) => `${smooth(s)}S`).join('\n')}`, at);
}

/** Marker over words: one box per line of text. */
export function addHighlight(edit: PageEdit, quads: number[][], color: number): void {
  const at = edit.end();
  addGroup(edit, `${look(edit, at, { color, width: 0, marker: true })}${quads.map((q) => `${pair(q[0], q[1])} m ${pair(q[2], q[3])} l ${pair(q[4], q[5])} l ${pair(q[6], q[7])} l h`).join(' ')} f`, at);
}

export function addShape(edit: PageEdit, kind: ShapeKind, p: [number, number, number, number], ink: Ink, m: Mat = ID): void {
  const at = edit.end();
  addGroup(edit, `${look(edit, at, ink)}${m === ID ? '' : `${matText(m)} cm `}${shapeText(kind, p, ink)}`, at);
}

function shapeText(kind: ShapeKind, [x0, y0, x1, y1]: [number, number, number, number], ink: Ink): string {
  const filled = ink.fill !== undefined && ink.fill !== null, paint = filled ? (ink.bare ? 'f' : 'B') : 'S';
  const w = x1 - x0, h = y1 - y0;
  switch (kind) {
    case 'line': return `${pair(x0, y0)} m ${pair(x1, y1)} l S`;
    case 'arrow': {
      const len = Math.hypot(w, h) || 1, head = Math.min(len * 0.6, Math.max(6, ink.width * 4)), ux = w / len, uy = h / len, bx = x1 - ux * head, by = y1 - uy * head, side = head * 0.42;
      return `${pair(x0, y0)} m ${pair(x1 - ux * head * 0.7, y1 - uy * head * 0.7)} l S ${rgbText(ink.color)} rg 0 w ${pair(x1, y1)} m ${pair(bx - uy * side, by + ux * side)} l ${pair(bx + uy * side, by - ux * side)} l h f`;
    }
    case 'rect': return `0 j ${num(x0, 3)} ${num(y0, 3)} ${num(w, 3)} ${num(h, 3)} re ${paint}`;
    case 'ellipse': case 'dot': {
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = w / 2, ry = h / 2, k = 0.5523;
      return `${pair(cx + rx, cy)} m ${pair(cx + rx, cy + k * ry)} ${pair(cx + k * rx, cy + ry)} ${pair(cx, cy + ry)} c ${pair(cx - k * rx, cy + ry)} ${pair(cx - rx, cy + k * ry)} ${pair(cx - rx, cy)} c ${pair(cx - rx, cy - k * ry)} ${pair(cx - k * rx, cy - ry)} ${pair(cx, cy - ry)} c ${pair(cx + k * rx, cy - ry)} ${pair(cx + rx, cy - k * ry)} ${pair(cx + rx, cy)} c h ${kind === 'dot' ? 'f' : paint}`;
    }
    case 'tick': return `${num(Math.abs(w) * 0.13, 3)} w ${pair(x0 + 0.08 * w, y0 + 0.5 * h)} m ${pair(x0 + 0.38 * w, y0 + 0.14 * h)} l ${pair(x0 + 0.94 * w, y0 + 0.88 * h)} l S`;
    case 'cross': return `${num(Math.abs(w) * 0.13, 3)} w ${pair(x0 + 0.12 * w, y0 + 0.12 * h)} m ${pair(x0 + 0.88 * w, y0 + 0.88 * h)} l ${pair(x0 + 0.12 * w, y0 + 0.88 * h)} m ${pair(x0 + 0.88 * w, y0 + 0.12 * h)} l S`;
  }
}

/** Puts a picture on the page. m takes the unit square to where the picture goes. */
export function addImage(edit: PageEdit, ref: Obj, m: Mat): void {
  const at = edit.end();
  addGroup(edit, `${matText(m)} cm ${edit.name(at.part, 'XObject', ref)} Do`, at);
}

/** A plain box, for covering something. */
export function addCover(edit: PageEdit, b: Box, color: number): void {
  const at = edit.end();
  addGroup(edit, `${rgbText(color)} rg ${num(b[0], 3)} ${num(b[1], 3)} ${num(b[2] - b[0], 3)} ${num(b[3] - b[1], 3)} re f`, at);
}
