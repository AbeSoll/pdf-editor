// Follows a page's drawing instructions and lists what they put on the paper:
// every letter, picture and shape, where it is, and which bytes drew it.
import { decodeStream } from '../core/filters.ts';
import { concat, decodeText } from '../core/bytes.ts';
import { EOF, isSpace, Lexer } from '../core/lexer.ts';
import { boxOf, growth, ID, invert, isEmpty, join, meet, mul, normal, tx, ty, type Box, type Mat } from '../core/matrix.ts';
import { asArray, asDict, asName, asNum, asNums, asStream, Dict, Keyword, Name, PdfString, Ref, resolve, Stream, type Obj, type Resolver } from '../core/objects.ts';
import { plainText } from '../fonts/names.ts';
import { loadFont, PdfFont } from '../fonts/pdffont.ts';
import { channels, colorOf } from './colors.ts';

export interface Paint {
  /** DeviceGray, DeviceRGB and DeviceCMYK are simply named; other colour spaces are kept as objects. */
  space: Obj;
  v: number[];
  /** Set when the "colour" is a pattern. */
  pattern: Obj;
  /** How it looks, 0xRRGGBB. */
  rgb: number;
}

export interface Clip {
  parent: Clip | null;
  part: Part;
  /** Bytes of the instructions that make the outline. Both 0 when "rule" holds the outline as well. */
  start: number;
  end: number;
  rule: string;
  ctm: Mat;
  /** What this outline covers, and what is left together with all earlier ones. */
  own: Box;
  box: Box;
  text: boolean;
  /** An upright rectangle: then "own" tells everything about it. */
  rect: boolean;
}

export interface GState {
  ctm: Mat;
  fill: Paint;
  stroke: Paint;
  clip: Clip | null;
  lineWidth: number;
  cap: number;
  join: number;
  miter: number;
  dash: [number[], number];
  fillAlpha: number;
  strokeAlpha: number;
  blend: Obj;
  mask: Obj;
  /** The transform that was in force when the mask was set: the mask stays there. */
  maskAt: Mat;
  font: PdfFont | null;
  /** The font as listed in the resources. */
  fontObj: Obj;
  size: number;
  charSpace: number;
  wordSpace: number;
  stretch: number;
  leading: number;
  rise: number;
  mode: number;
}

/** What lies between a "q" and its "Q". */
export interface Level {
  part: Part;
  parent: Level | null;
  start: number;
  /** Just after the closing Q (or the end of the data). */
  end: number;
  closed: boolean;
  /** The state that comes back after the Q. */
  outside: GState;
}

/** One stream of instructions: the page itself, or a drawing it uses (form). */
export interface Part {
  index: number;
  data: Uint8Array;
  resources: Dict;
  /** The instruction that draws this part, and in which other part it is. */
  from: { part: Part; start: number; end: number; name: string; num: number; level: Level; state: GState } | null;
  start: GState;
  finish: GState;
  root: Level;
  /** "Q"s without a "q", and "q"s without a "Q". */
  extra: [number, number][];
  missing: number;
  /** Painted as one picture before it lands on the page: see-through settings start afresh inside. */
  group: boolean;
  /** Its paper size, in its own coordinates. */
  paper: Box | null;
}

export interface Mark {
  parent: Mark | null;
  part: Part;
  tag: string;
  props: Dict | null;
  start: number;
  end: number;
  /** Just after the instruction that ends the mark. */
  close: number;
  /** Letters inside, only kept when the mark says what they mean together (ActualText). */
  letters: Glyph[] | null;
}

export interface TextObject { part: Part; level: Level; start: number; end: number; after: GState; mark: Mark | null }

interface Item {
  part: Part;
  level: Level;
  start: number;
  end: number;
  state: GState;
  mark: Mark | null;
  /** On a layer that is switched off. */
  hidden: boolean;
}

export interface Glyph {
  show: Show;
  index: number;
  code: number;
  /** Bytes used by the code. */
  size: number;
  text: string;
  /** Where the letter stands on the page. */
  x: number;
  y: number;
  /** Width for a font size of 1. */
  w: number;
}

export interface Show extends Item {
  kind: 'text';
  op: string;
  font: PdfFont;
  /** From a font size of 1 to the page, without the position. */
  m: Mat;
  glyphs: Glyph[];
  object: TextObject;
}

export interface Image extends Item {
  kind: 'image';
  /** The picture as listed in the resources, or null when it is stored inside the instructions. */
  obj: Obj;
  dict: Dict;
  box: Box;
}

export interface Path extends Item {
  kind: 'path';
  /** End of the outline, where the painting instruction starts. */
  outlineEnd: number;
  op: string;
  fill: boolean;
  stroke: boolean;
  /** Also used as a clipping outline, and the state after that. */
  clips: string;
  after: GState | null;
  box: Box;
  /** The whole shape, hidden parts included. */
  full: Box;
  /** Set when the outline is one upright rectangle. */
  rect: Box | null;
  /** The outline as lines, for finding out what is under the mouse. Empty when very long. */
  lines: number[][];
}

export interface Shade extends Item { kind: 'shade'; obj: Obj; box: Box }

export type PageItem = Show | Image | Path | Shade;

/** A nested drawing, handled as one thing. */
export interface Form extends Item { kind: 'form'; inner: Part; box: Box; full: Box }
export type Movable = Image | Path | Shade | Form;

export interface PageContent {
  parts: Part[];
  items: PageItem[];
  /** The drawing went on for too long and was cut off. */
  cut: boolean;
}

const GRAY = Name.of('DeviceGray'), RGB = Name.of('DeviceRGB'), CMYK = Name.of('DeviceCMYK');
export const BLACK: Paint = { space: GRAY, v: [0], pattern: null, rgb: 0 };
export const FIRST_STATE: GState = {
  ctm: ID, fill: BLACK, stroke: BLACK, clip: null, lineWidth: 1, cap: 0, join: 0, miter: 10, dash: [[], 0],
  fillAlpha: 1, strokeAlpha: 1, blend: null, mask: null, maskAt: ID,
  font: null, fontObj: null, size: 0, charSpace: 0, wordSpace: 0, stretch: 1, leading: 0, rise: 0, mode: 0,
};
const EVERYWHERE: Box = [-1e9, -1e9, 1e9, 1e9];
const MAX_ITEMS = 400_000;
const MAX_POINTS = 3000;

export function pageData(r: Resolver, page: Dict): Uint8Array {
  const c = resolve(r, page.get('Contents'));
  if (c instanceof Stream) return decodeStream(r, c).data;
  if (!Array.isArray(c)) return new Uint8Array(0);
  const out: Uint8Array[] = [];
  for (const o of c) { const s = asStream(r, o); if (s) out.push(decodeStream(r, s).data, Uint8Array.of(10)); }
  return concat(out);
}

export function readContent(r: Resolver, page: Dict, visible: (oc: Obj | undefined) => boolean): PageContent {
  const out: PageContent = { parts: [], items: [], cut: false };
  new Reader(r, out, visible).part(pageData(r, page), asDict(r, page.get('Resources')) ?? new Dict(), FIRST_STATE, null, null, false, [], false, null);
  return out;
}

class Reader {
  private readonly r: Resolver;
  private readonly out: PageContent;
  private readonly visible: (oc: Obj | undefined) => boolean;
  constructor(r: Resolver, out: PageContent, visible: (oc: Obj | undefined) => boolean) { this.r = r; this.out = out; this.visible = visible; }

  part(data: Uint8Array, resources: Dict, start: GState, from: Part['from'], outerMark: Mark | null, outerHidden: boolean, inside: number[], group: boolean, paper: Box | null): Part {
    const { r, out } = this;
    const part = { index: out.parts.length, data, resources, from, start, finish: start, extra: [], missing: 0, group, paper } as unknown as Part;
    out.parts.push(part);
    part.root = { part, parent: null, start: 0, end: data.length, closed: true, outside: start };
    const found = (category: string, name: string): Obj | undefined => asDict(r, resources.get(category))?.get(name);
    const space = (name: string): Obj => { const o = found('ColorSpace', name); return o === undefined ? Name.of(name) : o; };

    let s: GState = start, shared = true;
    const edit = (): GState => { if (shared) { s = { ...s }; shared = false; } return s; };
    const snap = (): GState => { shared = true; return s; };
    let level = part.root;
    let mark = outerMark, hidden = outerHidden;
    const hiddenStack: boolean[] = [];

    let text: TextObject | null = null, tm: Mat = ID, line: Mat = ID;
    let clipLetters: Box | null = null;

    // The outline being drawn.
    let from0 = -1, to0 = 0, box: Box | null = null, lines: number[][] = [], current: number[] = [], points = 0, clipRule = '', px = 0, py = 0, sx = 0, sy = 0, rects = 0, segments = 0, rectBox: Box | null = null;
    const point = (x: number, y: number): void => {
      const m = s.ctm, X = tx(m, x, y), Y = ty(m, x, y);
      box = box ? [Math.min(box[0], X), Math.min(box[1], Y), Math.max(box[2], X), Math.max(box[3], Y)] : [X, Y, X, Y];
      if (points++ < MAX_POINTS) current.push(X, Y);
      px = x; py = y;
    };
    const begin = (at: number): void => { if (from0 < 0) { from0 = at; box = null; lines = []; current = []; points = 0; clipRule = ''; rects = 0; segments = 0; rectBox = null; } };
    const move = (x: number, y: number): void => { if (current.length > 2) lines.push(current); current = []; point(x, y); sx = x; sy = y; };
    /** Readers place an outline where the paper is when it gets painted, not when it was begun. */
    const follow = (old: Mat): void => {
      const inv = from0 < 0 || old === s.ctm ? null : invert(old);
      if (!inv) return;
      const t = mul(inv, s.ctm);
      for (const l of [...lines, current]) for (let i = 0; i < l.length; i += 2) { const x = l[i], y = l[i + 1]; l[i] = tx(t, x, y); l[i + 1] = ty(t, x, y); }
      if (box) box = boxOf(t, box);
      if (rectBox) rectBox = t[1] === 0 && t[2] === 0 ? normal(boxOf(t, rectBox)) : null;
    };
    const curve = (a: number, b: number, c: number, d: number, e: number, f: number): void => {
      const x0 = px, y0 = py;
      for (let i = 1; i <= 8; i++) { const t = i / 8, u = 1 - t; point(u * u * u * x0 + 3 * u * u * t * a + 3 * u * t * t * c + t * t * t * e, u * u * u * y0 + 3 * u * u * t * b + 3 * u * t * t * d + t * t * t * f); }
      segments += 2;
    };
    const paint = (end: number, op: string, fill: boolean, stroke: boolean, close: boolean): void => {
      if (from0 >= 0) {
        if (close) point(sx, sy);
        if (current.length > 2) lines.push(current);
        const b = box;
        let item: Path | null = null;
        const straight = rects === 1 && segments === 0 ? rectBox : lines.length === 1 ? asRect(lines[0]) : null;
        if (b && (fill || stroke)) {
          const w = stroke ? (Math.max(s.lineWidth, 0) * growth(s.ctm)) / 2 : 0;
          const grown: Box = [b[0] - w, b[1] - w, b[2] + w, b[3] + w];
          const seen = s.clip ? meet(grown, s.clip.box) : grown;
          if (seen[2] >= seen[0] && seen[3] >= seen[1]) this.add(item = {
            kind: 'path', part, level, start: from0, outlineEnd: to0, end, op, fill, stroke, clips: clipRule, after: null, state: snap(), mark, hidden,
            box: seen, full: grown, rect: straight, lines: points <= MAX_POINTS ? lines : [],
          });
        }
        if (clipRule) {
          const own = b ?? [0, 0, 0, 0], before = s.clip;
          edit().clip = { parent: before, part, start: from0, end: to0, rule: clipRule, ctm: s.ctm, own, box: before ? meet(own, before.box) : own, text: false, rect: !!straight || !b };
          if (item) (item as Path).after = snap();
        }
      }
      from0 = -1;
    };

    const show = (at: number, end: number, op: string, list: Obj[]): void => {
      const st = snap(), font = st.font ?? fallback(r);
      const tfs = st.size, th = st.stretch;
      const object = text ?? { part, level, start: at, end, after: st, mark };
      const m0 = mul([tfs * th, 0, 0, tfs, 0, 0], [tm[0], tm[1], tm[2], tm[3], 0, 0]);
      const lin = mul(m0, [st.ctm[0], st.ctm[1], st.ctm[2], st.ctm[3], 0, 0]);
      const item: Show = { kind: 'text', part, level, start: at, end, op, font, state: st, mark, hidden, m: lin, glyphs: [], object };
      const whole = mul(tm, st.ctm); // changes with every letter only by moving along
      let ox = 0, oy = 0; // how far the pen is from the start, in text space
      for (const e of list) {
        if (typeof e === 'number') { if (font.vertical) oy -= (e / 1000) * tfs; else ox -= (e / 1000) * tfs * th; continue; }
        if (!(e instanceof PdfString)) continue;
        const b = e.bytes;
        for (let i = 0; i < b.length;) {
          const { code, len } = font.read(b, i);
          if (len <= 0) break;
          const w = font.width(code);
          let gx = ox, gy = oy + st.rise, step = w;
          if (font.vertical) { const v = font.tallMetrics(code); gx -= v[1] * tfs * th; gy -= v[2] * tfs; step = v[0]; }
          font.learn(code);
          const t = font.text(code, len);
          item.glyphs.push({ show: item, index: item.glyphs.length, code, size: len, text: t, x: tx(whole, gx, gy), y: ty(whole, gx, gy), w: font.vertical ? w : font.room(code, t) });
          const extra = st.charSpace + (len === 1 && b[i] === 32 ? st.wordSpace : 0);
          if (font.vertical) oy += step * tfs + extra; else ox += (step * tfs + extra) * th;
          i += len;
        }
      }
      tm = mul([1, 0, 0, 1, ox, oy], tm);
      if (item.glyphs.length) this.add(item);
      if (mark?.letters) mark.letters.push(...item.glyphs);
      if (st.mode >= 4) for (const g of item.glyphs) clipLetters = join(clipLetters, boxOf([lin[0], lin[1], lin[2], lin[3], g.x, g.y], [0, -0.25, Math.max(g.w, 0.1), 1]));
    };

    const color = (stroke: boolean, sp: Obj, v: number[], pattern: Obj): void => {
      const p: Paint = { space: sp, v, pattern, rgb: pattern ? 0x808080 : colorOf(r, sp, v) };
      if (stroke) edit().stroke = p; else edit().fill = p;
    };
    const setFont = (o: Obj | undefined, size: number): void => {
      const d = asDict(r, o), e = edit();
      e.font = d ? loadFont(r, d) : null; e.fontObj = d ? o! : null; e.size = size;
    };

    const lx = new Lexer(data, 0, data.length, false);
    let args: Obj[] = [], at = -1;
    const n = (i: number): number => { const v = args[args.length - i]; return typeof v === 'number' ? v : 0; }; // counted from the end: broken writers leave extra values in front
    for (;;) {
      lx.skipSpace();
      const here = lx.pos, v = lx.next();
      if (!(v instanceof Keyword)) { if (at < 0) at = here; args.push(v); if (args.length > 200) { args.shift(); } continue; }
      if (v === EOF) break;
      if (at < 0) at = here;
      const end = lx.pos;
      switch (v.word) {
        // Outlines
        case 'm': begin(at); move(n(2), n(1)); to0 = end; break;
        case 'l': begin(at); point(n(2), n(1)); segments++; to0 = end; break;
        case 'c': begin(at); curve(n(6), n(5), n(4), n(3), n(2), n(1)); to0 = end; break;
        case 'v': begin(at); curve(px, py, n(4), n(3), n(2), n(1)); to0 = end; break;
        case 'y': begin(at); curve(n(4), n(3), n(2), n(1), n(2), n(1)); to0 = end; break;
        case 'h': begin(at); if (current.length) point(sx, sy); to0 = end; break;
        case 're': {
          begin(at);
          const [x, y, w, h] = [n(4), n(3), n(2), n(1)];
          move(x, y); point(x + w, y); point(x + w, y + h); point(x, y + h); point(x, y);
          rects++;
          const m = s.ctm;
          rectBox = (m[1] === 0 && m[2] === 0) || (m[0] === 0 && m[3] === 0) ? normal(boxOf(m, [x, y, x + w, y + h])) : null;
          to0 = end;
          break;
        }
        case 'S': paint(end, 'S', false, true, false); break;
        case 's': paint(end, 's', false, true, true); break;
        case 'f': case 'F': case 'f*': paint(end, v.word, true, false, false); break;
        case 'B': case 'B*': paint(end, v.word, true, true, false); break;
        case 'b': case 'b*': paint(end, v.word, true, true, true); break;
        case 'n': paint(end, 'n', false, false, false); break;
        case 'W': case 'W*': clipRule = v.word; break;
        // Text
        case 'Tj': show(at, end, 'Tj', args.slice(-1)); break;
        case 'TJ': { const a = args[args.length - 1]; show(at, end, 'TJ', Array.isArray(a) ? a : args.slice(-1)); break; }
        case "'": line = mul([1, 0, 0, 1, 0, -s.leading], line); tm = line; show(at, end, "'", args.slice(-1)); break;
        case '"': { const e = edit(); e.wordSpace = n(3); e.charSpace = n(2); line = mul([1, 0, 0, 1, 0, -s.leading], line); tm = line; show(at, end, '"', args.slice(-1)); break; }
        case 'Td': line = mul([1, 0, 0, 1, n(2), n(1)], line); tm = line; break;
        case 'TD': edit().leading = -n(1); line = mul([1, 0, 0, 1, n(2), n(1)], line); tm = line; break;
        case 'Tm': line = [n(6), n(5), n(4), n(3), n(2), n(1)]; tm = line; break;
        case 'T*': line = mul([1, 0, 0, 1, 0, -s.leading], line); tm = line; break;
        case 'Tf': { const f = args[args.length - 2]; if (f instanceof Name) setFont(found('Font', f.name), n(1)); break; }
        case 'Tc': edit().charSpace = n(1); break;
        case 'Tw': edit().wordSpace = n(1); break;
        case 'Tz': edit().stretch = n(1) / 100; break;
        case 'TL': edit().leading = n(1); break;
        case 'Ts': edit().rise = n(1); break;
        case 'Tr': edit().mode = n(1); break;
        case 'BT': text = { part, level, start: at, end: data.length, after: s, mark }; tm = line = ID; clipLetters = null; break;
        case 'ET': {
          if (text) { text.end = end; text.after = snap(); text = null; }
          if (clipLetters) { const before = s.clip; edit().clip = { parent: before, part, start: 0, end: 0, rule: 'W', ctm: ID, own: clipLetters, box: before ? meet(clipLetters, before.box) : clipLetters, text: true, rect: false }; clipLetters = null; }
          break;
        }
        // State
        case 'q': level = { part, parent: level, start: at, end: data.length, closed: false, outside: snap() }; break;
        case 'Q': {
          const old = s.ctm;
          if (level.parent) { s = level.outside; shared = true; level.end = end; level.closed = true; level = level.parent; follow(old); }
          else part.extra.push([at, end]);
          break;
        }
        case 'cm': { const old = s.ctm; edit().ctm = mul([n(6), n(5), n(4), n(3), n(2), n(1)], s.ctm); follow(old); break; }
        case 'w': edit().lineWidth = n(1); break;
        case 'J': edit().cap = n(1); break;
        case 'j': edit().join = n(1); break;
        case 'M': edit().miter = n(1); break;
        case 'd': { const a = asNums(r, args[args.length - 2]); edit().dash = [a ?? [], n(1)]; break; }
        case 'gs': {
          const name = asName(r, args[args.length - 1]), d = name === null ? null : asDict(r, found('ExtGState', name));
          if (!d) break;
          const e = edit();
          for (const [k, x] of d.map) {
            if (k === 'ca') e.fillAlpha = asNum(r, x, 1);
            else if (k === 'CA') e.strokeAlpha = asNum(r, x, 1);
            else if (k === 'BM') { const b = asArray(r, x)?.[0] ?? resolve(r, x); e.blend = b instanceof Name && (b.name === 'Normal' || b.name === 'Compatible') ? null : b; }
            else if (k === 'SMask') { e.mask = resolve(r, x) instanceof Dict ? x : null; e.maskAt = e.ctm; }
            else if (k === 'LW') e.lineWidth = asNum(r, x, 1);
            else if (k === 'LC') e.cap = asNum(r, x, 0);
            else if (k === 'LJ') e.join = asNum(r, x, 0);
            else if (k === 'ML') e.miter = asNum(r, x, 10);
            else if (k === 'D') { const a = asArray(r, x); if (a) e.dash = [asNums(r, a[0]) ?? [], asNum(r, a[1], 0)]; }
            else if (k === 'Font') { const a = asArray(r, x); if (a) setFont(a[0], asNum(r, a[1], 1)); }
          }
          break;
        }
        // Colours
        case 'g': color(false, GRAY, [n(1)], null); break;
        case 'G': color(true, GRAY, [n(1)], null); break;
        case 'rg': color(false, RGB, [n(3), n(2), n(1)], null); break;
        case 'RG': color(true, RGB, [n(3), n(2), n(1)], null); break;
        case 'k': color(false, CMYK, [n(4), n(3), n(2), n(1)], null); break;
        case 'K': color(true, CMYK, [n(4), n(3), n(2), n(1)], null); break;
        case 'cs': case 'CS': {
          const name = asName(r, args[args.length - 1]) ?? 'DeviceGray', sp = space(name), count = channels(r, sp);
          color(v.word === 'CS', sp, name === 'DeviceCMYK' ? [0, 0, 0, 1] : isSeparation(r, sp) ? new Array<number>(count).fill(1) : new Array<number>(count).fill(0), null);
          break;
        }
        case 'sc': case 'scn': case 'SC': case 'SCN': {
          const stroke = v.word[0] === 'S', last = args[args.length - 1];
          color(stroke, (stroke ? s.stroke : s.fill).space, args.filter((x): x is number => typeof x === 'number'), last instanceof Name ? found('Pattern', last.name) ?? null : null);
          break;
        }
        // Pictures and nested drawings
        case 'Do': {
          const name = asName(r, args[args.length - 1]);
          if (name === null) break;
          const ref = found('XObject', name), x = asStream(r, ref), num = ref instanceof Ref ? ref.num : 0;
          if (!x) break;
          const off = hidden || (x.dict.has('OC') && !this.visible(x.dict.get('OC')));
          const sub = asName(r, x.dict.get('Subtype'));
          if (sub === 'Form' || (sub === null && x.dict.has('BBox'))) {
            if (inside.length > 12 || (num && inside.includes(num)) || out.cut) break;
            const m = (asNums(r, x.dict.get('Matrix'), 6) as Mat | null) ?? ID, ctm = mul(m, s.ctm);
            const bbox = asNums(r, x.dict.get('BBox'), 4), own = bbox ? boxOf(ctm, normal(bbox as unknown as Box)) : EVERYWHERE;
            const state = snap();
            const clip: Clip = { parent: state.clip, part, start: 0, end: 0, rule: bbox ? `${bbox[0]} ${bbox[1]} ${bbox[2] - bbox[0]} ${bbox[3] - bbox[1]} re W` : '', ctm, own, box: state.clip ? meet(own, state.clip.box) : own, text: false, rect: !bbox || (ctm[1] === 0 && ctm[2] === 0) || (ctm[0] === 0 && ctm[3] === 0) };
            const group = asName(r, asDict(r, x.dict.get('Group'))?.get('S')) === 'Transparency';
            const start: GState = group ? { ...state, ctm, clip, fillAlpha: 1, strokeAlpha: 1, blend: null, mask: null } : { ...state, ctm, clip };
            this.part(decodeStream(r, x).data, asDict(r, x.dict.get('Resources')) ?? resources, start, { part, start: at, end, name, num, level, state }, mark, off, num ? [...inside, num] : inside, group, bbox ? normal(bbox as unknown as Box) : null);
          } else if (sub === 'Image' || x.dict.has('Width')) this.image(part, level, at, end, snap(), mark, off, ref!, x.dict);
          break;
        }
        case 'sh': {
          const name = asName(r, args[args.length - 1]);
          if (name !== null) this.add({ kind: 'shade', part, level, start: at, end, state: snap(), mark, hidden, obj: found('Shading', name) ?? null, box: s.clip?.box ?? EVERYWHERE });
          break;
        }
        case 'BI': {
          const d = inlineImage(lx, r, resources);
          this.image(part, level, at, lx.pos, snap(), mark, hidden, null, d);
          break;
        }
        // Marks and layers
        case 'BDC': case 'BMC': {
          const withProps = v.word === 'BDC', tag = asName(r, args[withProps ? args.length - 2 : args.length - 1]) ?? '';
          const p = withProps ? args[args.length - 1] : null, props = p instanceof Name ? asDict(r, found('Properties', p.name)) : asDict(r, p);
          mark = { parent: mark, part, tag, props, start: at, end, close: data.length, letters: props?.has('ActualText') ? [] : null };
          hiddenStack.push(hidden);
          if (tag === 'OC' && !this.visible(p instanceof Name ? found('Properties', p.name) : p)) hidden = true;
          break;
        }
        case 'EMC':
          if (!mark || mark === outerMark) break;
          if (mark.letters) meaning(r, mark);
          mark.close = end;
          mark = mark.parent;
          hidden = hiddenStack.pop() ?? outerHidden;
          break;
        default: break;
      }
      args = [];
      at = -1;
      if (out.cut) break;
    }
    if (text) { text.after = snap(); text = null; }
    part.finish = snap();
    for (let l: Level | null = level; l?.parent; l = l.parent) part.missing++;
    return part;
  }

  private add(i: PageItem): void {
    if (this.out.items.length >= MAX_ITEMS) { this.out.cut = true; return; }
    this.out.items.push(i);
  }

  private image(part: Part, level: Level, start: number, end: number, state: GState, mark: Mark | null, hidden: boolean, obj: Obj, dict: Dict): void {
    const whole = boxOf(state.ctm, [0, 0, 1, 1]), box = state.clip ? meet(whole, state.clip.box) : whole;
    if (!isEmpty(box)) this.add({ kind: 'image', part, level, start, end, state, mark, hidden, obj, dict, box });
  }
}

const isSeparation = (r: Resolver, o: Obj): boolean => { const n = asName(r, asArray(r, o)?.[0]); return n === 'Separation' || n === 'DeviceN'; };

/** A mark can say which text its letters stand for. */
function meaning(r: Resolver, mark: Mark): void {
  const v = resolve(r, mark.props!.get('ActualText')), g = mark.letters!;
  if (!(v instanceof PdfString)) return;
  const chars = [...decodeText(v.bytes)].map((c) => (c < ' ' ? (/\s/.test(c) ? ' ' : '') : c));
  if (g.length === 1) g[0].text = plainText(chars.join(''));
  else if (g.length === chars.length && (g.some((x) => !x.text) || mark.props!.has('PdfE'))) g.forEach((x, i) => { x.text = plainText(chars[i]); });
}

let plain: PdfFont | null = null;
/** Used when a page names a font that does not exist. */
const fallback = (r: Resolver): PdfFont => (plain ??= loadFont(r, Dict.of({ Type: Name.of('Font'), Subtype: Name.of('Type1'), BaseFont: Name.of('Helvetica'), Encoding: Name.of('WinAnsiEncoding') })));

/** The rectangle drawn by four straight lines, if that is what they are. */
function asRect(p: number[]): Box | null {
  if (p.length !== 8 && p.length !== 10) return null;
  if (p.length === 10 && (Math.abs(p[0] - p[8]) > 0.01 || Math.abs(p[1] - p[9]) > 0.01)) return null;
  const e = 0.01, near = (a: number, b: number): boolean => Math.abs(a - b) < e;
  const flat = near(p[1], p[3]) && near(p[2], p[4]) && near(p[5], p[7]) && near(p[6], p[0]);
  const tall = near(p[0], p[2]) && near(p[3], p[5]) && near(p[4], p[6]) && near(p[7], p[1]);
  return flat || tall ? normal([p[0], p[1], p[4], p[5]]) : null;
}

const SHORT: Record<string, string> = { W: 'Width', H: 'Height', BPC: 'BitsPerComponent', CS: 'ColorSpace', F: 'Filter', DP: 'DecodeParms', D: 'Decode', IM: 'ImageMask', I: 'Interpolate' };
const SHORT_VALUES: Record<string, string> = {
  G: 'DeviceGray', RGB: 'DeviceRGB', CMYK: 'DeviceCMYK', I: 'Indexed',
  AHx: 'ASCIIHexDecode', A85: 'ASCII85Decode', LZW: 'LZWDecode', Fl: 'FlateDecode', RL: 'RunLengthDecode', CCF: 'CCITTFaxDecode', DCT: 'DCTDecode',
};

/** Reads a picture that is written straight into the instructions, and moves past it. */
export function inlineImage(lx: Lexer, r: Resolver, resources: Dict): Dict {
  const d = new Dict(), b = lx.b;
  for (;;) {
    const k = lx.next();
    if (k === EOF) return d;
    if (k instanceof Keyword) { if (k.word === 'ID') break; continue; }
    if (!(k instanceof Name)) continue;
    const v = lx.next();
    if (v instanceof Keyword) { if (v.word === 'ID') break; continue; }
    const key = SHORT[k.name] ?? k.name;
    const long = (o: Obj): Obj => (o instanceof Name ? Name.of(SHORT_VALUES[o.name] ?? o.name) : Array.isArray(o) ? o.map(long) : o);
    d.set(key, key === 'ColorSpace' || key === 'Filter' ? long(v) : v);
  }
  const cs = asName(r, d.get('ColorSpace'));
  if (cs) { const own = asDict(r, resources.get('ColorSpace'))?.get(cs); if (own !== undefined) d.set('ColorSpace', own); }
  let p = lx.pos;
  if (p < b.length && isSpace(b[p])) p++;
  const start = p;
  if (!d.has('Filter')) { // the size is known
    const bits = d.get('ImageMask') === true ? 1 : asNum(r, d.get('BitsPerComponent'), 8) * channels(r, d.get('ColorSpace'));
    p += Math.ceil((asNum(r, d.get('Width'), 0) * bits) / 8) * asNum(r, d.get('Height'), 0);
    if (p > lx.end) p = start;
  }
  for (; p < lx.end - 1; p++) {
    if (b[p] !== 69 || b[p + 1] !== 73) continue; // EI
    if (p > start && !isSpace(b[p - 1]) && d.has('Filter')) continue;
    if (p + 2 < lx.end && !isSpace(b[p + 2])) continue;
    let ok = true;
    for (let q = p + 2; q < Math.min(p + 14, lx.end); q++) if (b[q] > 126 || (b[q] < 32 && !isSpace(b[q]))) { ok = false; break; }
    if (ok) break;
  }
  d.set('$start', start).set('$end', Math.max(start, Math.min(p, lx.end)));
  lx.pos = Math.min(p + 2, lx.end);
  return d;
}

/** Which layers are switched on. Follows the same rules as the part that draws the page. */
export function layers(r: Resolver, catalog: Dict): (oc: Obj | undefined) => boolean {
  const props = asDict(r, catalog.get('OCProperties')), d = asDict(r, props?.get('D'));
  if (!props) return () => true;
  const numbers = (o: Obj | undefined): Set<number> => new Set((asArray(r, o) ?? []).filter((x): x is Ref => x instanceof Ref).map((x) => x.num));
  const base = asName(r, d?.get('BaseState')) !== 'OFF', on = numbers(d?.get('ON')), off = numbers(d?.get('OFF'));
  const group = (o: Obj): boolean => {
    const view = asDict(r, asDict(r, asDict(r, o)?.get('Usage'))?.get('View'))?.get('ViewState');
    if (view !== undefined) return asName(r, view) !== 'OFF';
    return o instanceof Ref ? !off.has(o.num) && (base || on.has(o.num)) : true;
  };
  const rule = (o: Obj, depth: number): boolean => { // "all of", "any of", "not"
    const a = asArray(r, o);
    if (!a) return group(o);
    const op = asName(r, a[0]), rest = a.slice(1);
    if (depth > 20) return false;
    if (op === 'Not') return !rule(rest[0] ?? null, depth + 1);
    return op === 'Or' ? rest.some((x) => rule(x, depth + 1)) : rest.every((x) => rule(x, depth + 1));
  };
  return (oc) => {
    const x = asDict(r, oc);
    if (!x) return true;
    if (asName(r, x.get('Type')) !== 'OCMD') return group(oc as Obj);
    if (asArray(r, x.get('VE'))) return rule(x.get('VE')!, 0);
    const list = (asArray(r, x.get('OCGs')) ?? (x.get('OCGs') instanceof Ref ? [x.get('OCGs')!] : [])).filter((o) => asDict(r, o));
    if (!list.length) return true;
    const p = asName(r, x.get('P')) ?? 'AnyOn', states = list.map(group);
    return p === 'AllOn' ? states.every(Boolean) : p === 'AnyOff' ? states.some((v) => !v) : p === 'AllOff' ? states.every((v) => !v) : states.some(Boolean);
  };
}

/** A page with nothing on it. */
export function emptyPage(): PageContent {
  const part = { index: 0, data: new Uint8Array(0), resources: new Dict(), from: null, start: FIRST_STATE, finish: FIRST_STATE, extra: [], missing: 0, group: false, paper: null } as unknown as Part;
  part.root = { part, parent: null, start: 0, end: 0, closed: true, outside: FIRST_STATE };
  return { parts: [part], items: [], cut: false };
}
