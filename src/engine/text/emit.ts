// Writes a block of text as page instructions, and reads its own notes back later.
import { matText, samePaint, type PageEdit, type Place } from '../content/patch.ts';
import { boxOf, growth, ID, invert, join, mul, type Box, type Mat } from '../core/matrix.ts';
import { encodeText } from '../core/bytes.ts';
import type { Change } from '../core/doc.ts';
import { Ref } from '../core/objects.ts';
import { hexText, num, stringText } from '../core/writer.ts';
import { teach, type FontShelf } from '../fonts/library.ts';
import type { PdfFont } from '../fonts/pdffont.ts';
import { layOut, type Flow, type LaidLine, type Layout } from './flow.ts';
import { frameMat, isBlank, noteOf, TEXT_MARK, type Cell, type Frame, type Rule, type Style, type TextBlock } from './model.ts';

/** Area of a laid-out block on the page. */
export const areaOf = (f: Frame, l: Layout): Box => boxOf(frameMat(f), [l.u0, l.bottom, l.u1, l.top]);

const LETTERS: Record<string, string> = { left: 'L', center: 'C', right: 'R', justify: 'J' };

export function emitText(edit: PageEdit, p: Place, frame: Frame, f: Flow, lay: Layout, notes = true): string {
  const back = invert(p.state.ctm) ?? ID, toContent = mul(frameMat(frame), back);
  const o = p.state;
  let out = '', last: Style | null = null, size = -1, font: unknown = null;
  if (o.charSpace) out += '0 Tc ';
  if (o.wordSpace) out += '0 Tw ';
  if (o.stretch !== 1) out += '100 Tz ';
  if (o.rise) out += '0 Ts ';
  let mode = o.mode, fill = o.fill, stroke = o.stroke;
  let look = edit.look(p, p.state);

  const run = (cells: Cell[], u: number[], v: number, s: Style): void => {
    const draw = (du: number, dv: number): void => {
      const wide = s.size * s.stretch, m: Mat = [s.stretch, 0, s.skew, 1, u[0] + du, v + s.rise + dv];
      out += `${matText(mul(m, toContent))} Tm [`;
      let pen = u[0], bytes: number[] = [];
      cells.forEach((c, i) => {
        const n = -((u[i] - pen) / wide) * 1000;
        if (Math.abs(n) > 0.4) {
          const t = num(n, 2);
          if (bytes.length) { out += stringText(Uint8Array.from(bytes)); bytes = []; }
          out += t;
          pen -= (Number(t) / 1000) * wide;
        }
        for (const b of c.code!) bytes.push(b);
        pen += widthOf(c) * wide;
      });
      out += `${stringText(Uint8Array.from(bytes))}] TJ\n`;
    };
    // Some fonts do not say which letters they hold; then the page has to.
    const odd = notes && !s.twins && cells.some((c) => { const n = codeNumber(c.code!); return c.t !== '\ufffd' && (s.font.text(n, c.code!.length) !== c.t || !(s.font.told(n) || canTeach(s))); });
    if (s !== last) {
      if (s.fontObj !== font || s.size !== size) { out += `${edit.name(p.part, 'Font', s.fontObj ?? s.font.dict)} ${num(s.size, 4)} Tf `; font = s.fontObj; size = s.size; }
      if (s.mode !== mode) { out += `${s.mode} Tr `; mode = s.mode; }
      const g = edit.look(p, s);
      if (g !== look) { out += g || edit.look({ ...p, state: { ...p.state, fillAlpha: -1 } }, p.state); look = g; }
      if (s.mode === 1 || s.mode === 2) {
        if (!samePaint(stroke, s.stroke)) { out += edit.paint(p.part, s.stroke, true); stroke = s.stroke; }
        out += `${num(s.outline * growth(back), 4)} w `;
      }
      last = s;
    }
    for (const t of s.twins ?? []) { if (!samePaint(fill, t.fill)) { out += edit.paint(p.part, t.fill, false); fill = t.fill; } draw(t.du, t.dv); }
    if (!samePaint(fill, s.fill)) { out += edit.paint(p.part, s.fill, false); fill = s.fill; }
    if (odd) out += `/Span <</PdfE 1 /ActualText ${hexText(encodeText(cells.map((c) => c.t).join('')))}>> BDC\n`;
    draw(0, 0);
    if (odd) out += 'EMC\n';
  };

  const bars: { u0: number; u1: number; v: number; rule: Rule }[] = [], counts: number[] = [];
  for (const l of lay.lines) {
    let cells: Cell[] = [], us: number[] = [], count = 0;
    const flush = (): void => { if (cells.length) run(cells, us, l.v, cells[0].style); cells = []; us = []; };
    for (let i = l.from; i < l.to; i++) {
      const c = f.cells[i];
      if (!shows(f, l, i)) continue;
      if (c.code) {
        if (cells.length && c.style !== cells[0].style) flush();
        cells.push(c); us.push(l.u[i - l.from]);
        count++;
      }
    }
    flush();
    counts.push(count);
    for (const kind of ['under', 'strike'] as const) lineBars(f, l, kind, bars);
  }
  let text = `BT\n${out}ET`;
  if (bars.length) {
    text += `\n${matText(toContent)} cm\n`;
    let paint: unknown = null;
    for (const b of bars) {
      if (b.rule.paint !== paint) { text += edit.paint(p.part, b.rule.paint, false); paint = b.rule.paint; }
      text += `${num(b.u0, 4)} ${num(b.v + b.rule.dv - b.rule.thick / 2, 4)} ${num(b.u1 - b.u0, 4)} ${num(b.rule.thick, 4)} re f\n`;
    }
  }
  if (!notes) return `q ${text}\nQ`;
  // Notes for later edits: what belongs together and where lines may wrap.
  const paras: number[] = [];
  for (const c of f.cells) if (c.t === '\n') paras.push(c.para?.first ?? 0, c.para?.left ?? 0);
  paras.push(f.para.first, f.para.left);
  const n = (v: number[]): string => v.map((x) => num(x, 3)).join(' ');
  const twins = f.cells.some((c) => c.style.twins);
  const shape = twins ? '' : `<</A /${LETTERS[f.align]} /E [${n([f.left, f.right ?? -1e6, f.axis])}] /D ${num(f.lead, 4)} /N [${counts.join(' ')}] /S [${lay.lines.map((l) => (l.soft ? 1 : 0)).join(' ')}] /V [${n(lay.lines.map((l) => l.v))}] /P [${n(paras)}] /F [${n([frame.c, frame.s, frame.flip])}]>>`;
  return `/${TEXT_MARK} ${shape ? `${shape} BDC` : 'BMC'}\nq ${text}\nQ EMC`;
}

const canTeach = (s: Style): boolean => s.font.teachable && s.fontObj instanceof Ref;

/** Stores the letters of our own fonts that a text uses, and what new letters of the document's fonts mean. */
export function storeFonts(c: Change, shelf: FontShelf, flow: Flow): void {
  const used = new Map<Style, Set<number>>(), more = new Map<number, { font: PdfFont; codes: Set<number> }>();
  for (const x of flow.cells) {
    if (!x.code) continue;
    const n = codeNumber(x.code), o = x.style.fontObj, f = x.style.font;
    if (shelf.faceOf(o)) {
      const s = used.get(x.style);
      if (s) s.add(n); else used.set(x.style, new Set([n]));
    } else if (canTeach(x.style) && ((!f.told(n) && f.text(n) === x.t) || f.short(n))) {
      const m = more.get((o as Ref).num);
      if (m) m.codes.add(n); else more.set((o as Ref).num, { font: f, codes: new Set([n]) });
    }
  }
  for (const [n, m] of more) teach(c, n, m.font, m.codes);
  const all = new Map<ReturnType<FontShelf['faceOf']>, Set<number>>();
  for (const [s, codes] of used) {
    const face = shelf.faceOf(s.fontObj);
    if (!face) continue;
    const have = all.get(face);
    if (have) for (const g of codes) have.add(g); else all.set(face, new Set(codes));
  }
  for (const [face, codes] of all) if (face) shelf.write(c, face, codes);
}

/** Hyphens of split words are only drawn at the end of a line. */
const shows = (f: Flow, l: LaidLine, i: number): boolean => !(f.cells[i].split && !(l.soft && i === l.to - 1));
/** How far the pen will move over a letter once the font is complete (see storeFonts). */
const widthOf = (c: Cell): number => { const f = c.style.font, n = codeNumber(c.code!); return canTeach(c.style) && f.short(n) ? f.natural(n) : f.width(n); };
const codeNumber = (b: Uint8Array): number => { let v = 0; for (const x of b) v = v * 256 + x; return v; };

function lineBars(f: Flow, l: LaidLine, kind: 'under' | 'strike', out: { u0: number; u1: number; v: number; rule: Rule }[]): void {
  let cur: (typeof out)[number] | null = null, last = l.to;
  while (!l.kept && last > l.from && isBlank(f.cells[last - 1])) last--; // blanks at the end of a line are not underlined
  for (let i = l.from; i < last; i++) {
    const c = f.cells[i], rule = c.style[kind], u0 = l.u[i - l.from], u1 = i + 1 < l.to ? l.u[i + 1 - l.from] : u0 + c.w - c.style.space;
    if (!rule || !shows(f, l, i)) { cur = null; continue; }
    if (cur && Math.abs(cur.rule.dv - rule.dv) < 0.05 && cur.rule.paint.rgb === rule.paint.rgb) { cur.u1 = u1; continue; }
    out.push(cur = { u0, u1, v: l.v, rule });
  }
}

/** Replaces a block by its edited version, or removes it. It stays at the same height in the pile unless a place is given. `cut` gives the outlines that cut it off. */
export function replaceText(edit: PageEdit, b: TextBlock, next: Flow | null, frame = b.frame, at?: Place, cut?: (p: Place) => string): void {
  replaceParts(edit, b, next ? [{ flow: next, frame, cut }] : [], at);
}
/** The same for a block that falls apart into several. With a layout, the lines stay exactly as they are there. */
export function replaceParts(edit: PageEdit, b: TextBlock, parts: readonly { flow: Flow; frame: Frame; lay?: Layout; cut?: (p: Place) => string }[], at?: Place): void {
  let last = b.glyphs[0].show;
  for (const g of b.glyphs) if (g.show.part.index > last.part.index || (g.show.part === last.part && g.show.start > last.start)) last = g.show;
  const note = noteOf(last.mark), own = note && b.glyphs.every((g) => noteOf(g.show.mark) === note) ? note : null;
  if (own) edit.deleteMark(own);
  else { edit.removeGlyphs(b.glyphs); for (const r of b.rules) edit.deleteItem(r); }
  const list = parts.filter((x) => x.flow.cells.some((c) => c.code)).map((x) => ({ ...x, lay: x.lay ?? layOut(x.flow) })), clip = last.state.clip;
  if (!list.length) return;
  const need = list.map((x) => areaOf(x.frame, x.lay)).reduce((a, c) => join(a, c));
  // Text that was partly hidden stays partly hidden, but only when all of it was cut off the same way.
  const old = b.glyphs.every((g) => g.show.state.clip === clip) ? boxOf(frameMat(b.frame), [b.u0, b.bottom, b.u1, b.top]) : undefined;
  const p = at ?? (own ? edit.placeFrom(own.part, last.level.parent!, own.close, last.level.outside, need, old) : edit.placeAfter(last, need, old));
  edit.insert(p, list.map((x) => { const outline = x.cut?.(p), text = emitText(edit, p, x.frame, x.flow, x.lay); return outline ? `q ${outline}\n${text}\nQ` : text; }).join('\n'));
}

/** The outlines that cut into the letters of a block, for when it is moved by t: letters can be cut to a shape, like a pattern in a box. */
export function cutInto(edit: PageEdit, p: Place, b: TextBlock, t: Mat): string {
  const { clip } = b.glyphs[0].show.state;
  if (!clip || !b.glyphs.every((g) => g.show.state.clip === clip)) return '';
  const size = Math.max(...b.cells.map((c) => c.style.size)), a = 0.12 * size, first = b.lines[0].v, last = b.lines[b.lines.length - 1].v;
  return edit.cutOut(p, clip, boxOf(frameMat(b.frame), [b.u0 + a, last + a, b.u1 - a, first + 0.6 * size]), t);
}

/** Moves, turns or resizes text that runs from top to bottom. The letters stay as they are. */
export function moveVertical(edit: PageEdit, b: TextBlock, t: Mat, at?: Place): void {
  let last = b.glyphs[0].show;
  for (const g of b.glyphs) if (g.show.part.index > last.part.index || (g.show.part === last.part && g.show.start > last.start)) last = g.show;
  if (!at) edit.removeGlyphs(b.glyphs);
  const p = at ?? edit.placeAfter(last, boxOf(t, boxOf(frameMat(b.frame), [b.u0, b.bottom, b.u1, b.top]))), back = invert(p.state.ctm) ?? ID;
  let out = 'q ', state: unknown = null;
  for (const g of b.glyphs) {
    const s = g.show, st = s.state, [, vx, vy] = s.font.tallMetrics(g.code), m = s.m;
    if (st !== state) { out += `${edit.replay(p, st, true)}${st.mode} Tr `; state = st; }
    const origin: Mat = [m[0], m[1], m[2], m[3], g.x + m[0] * vx + m[2] * vy, g.y + m[1] * vx + m[3] * vy];
    out += `BT ${edit.name(p.part, 'Font', st.fontObj ?? s.font.dict)} 1 Tf 0 Tc 0 Tw 100 Tz 0 Ts ${matText(mul(mul(origin, t), back))} Tm ${stringText(bytesOf(g.code, g.size))} Tj ET\n`;
  }
  edit.insert(p, `${out}Q`);
}
const bytesOf = (code: number, size: number): Uint8Array => { const b = new Uint8Array(size); for (let i = size - 1, c = code; i >= 0; i--) { b[i] = c & 255; c = Math.floor(c / 256); } return b; };
