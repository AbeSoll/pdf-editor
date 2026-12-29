// Boxes to fill in: what they are, and how they look with an answer in them.
import type { Change } from '../core/doc.ts';
import { decodeText, latin1, toLatin1 } from '../core/bytes.ts';
import { decodeStream } from '../core/filters.ts';
import { EOF, Lexer } from '../core/lexer.ts';
import { tx, ty, type Mat } from '../core/matrix.ts';
import { asArray, asDict, asName, asNum, asNums, asText, Dict, isNum, Keyword, Name, PdfString, Ref, resolve, Stream, text, type Obj, type Resolver } from '../core/objects.ts';
import { num } from '../core/writer.ts';
import { cmyk, rgb } from '../content/colors.ts';
import { PageEdit } from '../content/patch.ts';
import { emptyPage, readContent, type Paint } from '../content/read.ts';
import { loadFont } from '../fonts/pdffont.ts';
import { emitText, storeFonts } from '../text/emit.ts';
import { layOut, type Flow, type Layout } from '../text/flow.ts';
import { isBlank, LEVEL, paintOf, style, type Cell, type Style } from '../text/model.ts';
import type { Typist } from '../text/typing.ts';
import { annotsOf, lookOf, putAnnots, rectOf, type Annot } from '../notes/annots.ts';
import { fieldOf, formOf, fullName, inherited, setForm } from './tree.ts';

export type FieldKind = 'text' | 'tick' | 'radio' | 'choice' | 'list' | 'sign';
export interface FieldView {
  id: number;
  kind: FieldKind;
  /** Four corners, the one at the top left of the answer first. */
  corners: number[];
  label: string;
  value: string;
  /** Chosen lines of a list. */
  chosen: string[];
  on: boolean;
  options: { value: string; label: string }[];
  /** Other words than the listed ones may be typed. */
  free: boolean;
  /** More than one line of text, or more than one choice. */
  many: boolean;
  max: number;
  comb: boolean;
  secret: boolean;
  size: number;
  align: 'left' | 'center' | 'right';
  color: number;
}
export type FieldValue = string | string[] | boolean;

const LINES = 1 << 12, SECRET = 1 << 13, RADIO = 1 << 15, PUSH = 1 << 16, COMBO = 1 << 17, FREE = 1 << 18, MANY = 1 << 21, COMB = 1 << 24, TOGETHER = 1 << 25;
const ALIGN = ['left', 'center', 'right'] as const;

interface Box { annot: Annot; page: number; place: Obj; field: Dict; kind: FieldKind; flags: number }
function boxOn(r: Resolver, page: number, a: Annot, o: Obj): Box | null {
  if (a.type !== 'Widget') return null;
  const { place, dict: field } = fieldOf(r, o), type = asName(r, inherited(r, a.dict, 'FT')), flags = asNum(r, inherited(r, a.dict, 'Ff'), 0);
  const kind: FieldKind | null = type === 'Tx' ? 'text' : type === 'Ch' ? (flags & COMBO ? 'choice' : 'list') : type === 'Sig' ? 'sign' : type === 'Btn' && !(flags & PUSH) ? (flags & RADIO ? 'radio' : 'tick') : null;
  return kind && { annot: a, page, place, field, kind, flags };
}
function boxesOn(r: Resolver, page: Dict, num: number): Box[] {
  const list = asArray(r, page.get('Annots')) ?? [];
  return annotsOf(r, page).flatMap((a) => boxOn(r, num, a, a.id > 0 ? new Ref(a.id) : list[-1 - a.id]) ?? []);
}

// ---- Reading ------------------------------------------------------------------

/** Quarter turns of the answer against the page, to the left. */
function turnOf(r: Resolver, d: Dict): number {
  let a = asNum(r, asDict(r, d.get('MK'))?.get('R'), NaN);
  if (Number.isNaN(a)) { const m = asNums(r, lookOf(r, d)?.stream.dict.get('Matrix'), 6); a = m ? (Math.atan2(m[1], m[0]) * 180) / Math.PI : 0; }
  return ((Math.round(a / 90) % 4) + 4) % 4;
}
function onState(r: Resolver, d: Dict): string | null {
  for (const k of asDict(r, asDict(r, d.get('AP'))?.get('N'))?.map.keys() ?? []) if (k !== 'Off') return k;
  for (const k of asDict(r, asDict(r, d.get('AP'))?.get('D'))?.map.keys() ?? []) if (k !== 'Off') return k;
  return null;
}
const stateOf = (r: Resolver, d: Dict): string => asName(r, d.get('AS')) ?? asName(r, inherited(r, d, 'V')) ?? 'Off';
function words(r: Resolver, o: Obj | undefined): string { const v = resolve(r, o); return v instanceof Stream ? decodeText(decodeStream(r, v).data) : v instanceof Name ? v.name : asText(r, v); }
function options(r: Resolver, d: Dict): { value: string; label: string }[] {
  return (asArray(r, inherited(r, d, 'Opt')) ?? []).map((o) => { const p = asArray(r, o); return p ? { value: words(r, p[0]), label: words(r, p[1] ?? p[0]) } : { value: words(r, o), label: words(r, o) }; });
}
function chosenOf(r: Resolver, d: Dict, all: { value: string }[]): string[] {
  const v = inherited(r, d, 'V'), list = asArray(r, v);
  if (list) return list.map((x) => words(r, x));
  const one = words(r, v);
  if (one) return [one];
  return (asNums(r, d.get('I')) ?? []).flatMap((i) => (all[i] ? [all[i].value] : []));
}

/** Font, size and colour an answer is written in. */
function handOf(r: Resolver, root: Ref, d: Dict): { font: string; size: number; paint: Paint } {
  const da = resolve(r, inherited(r, d, 'DA') ?? formOf(r, root)?.get('DA')), out = { font: '', size: 0, paint: paintOf(0) };
  if (!(da instanceof PdfString)) return out;
  const lx = new Lexer(da.bytes, 0, da.bytes.length, false);
  let args: Obj[] = [];
  for (let i = 0; i < 200; i++) {
    const v = lx.next();
    if (v === EOF) break;
    if (!(v instanceof Keyword)) { args.push(v as Obj); continue; }
    const n = args.filter(isNum);
    if (v.word === 'Tf') { const f = args.find((x) => x instanceof Name); if (f instanceof Name) out.font = f.name; out.size = Math.abs(n.at(-1) ?? 0); }
    if (v.word === 'g' && n.length) out.paint = { space: Name.of('DeviceGray'), v: n.slice(-1), pattern: null, rgb: rgb(n.at(-1)!, n.at(-1)!, n.at(-1)!) };
    if (v.word === 'rg' && n.length >= 3) { const c = n.slice(-3); out.paint = { space: Name.of('DeviceRGB'), v: c, pattern: null, rgb: rgb(c[0], c[1], c[2]) }; }
    if (v.word === 'k' && n.length >= 4) { const c = n.slice(-4); out.paint = { space: Name.of('DeviceCMYK'), v: c, pattern: null, rgb: cmyk(c[0], c[1], c[2], c[3]) }; }
    args = [];
  }
  return out;
}

export function fieldsOn(r: Resolver, root: Ref, page: Dict, num: number, toView: Mat): FieldView[] {
  const out: FieldView[] = [];
  for (const { annot: { id, dict: d, hidden }, field, kind, flags } of boxesOn(r, page, num)) {
    const b = rectOf(r, d);
    if (!b || hidden || b[2] - b[0] < 1 || b[3] - b[1] < 1) continue;
    const [x0, y0, x1, y1] = b, p = [x0, y1, x1, y1, x1, y0, x0, y0], k = ((4 - turnOf(r, d)) % 4) * 2, c = [...p.slice(8 - k), ...p.slice(0, 8 - k)], corners: number[] = [];
    for (let i = 0; i < 8; i += 2) corners.push(tx(toView, c[i], c[i + 1]), ty(toView, c[i], c[i + 1]));
    const opts = kind === 'choice' || kind === 'list' ? options(r, d) : [], hand = handOf(r, root, d), chosen = kind === 'choice' || kind === 'list' ? chosenOf(r, d, opts) : [];
    const h = Math.hypot(corners[6] - corners[0], corners[7] - corners[1]), many = !!(flags & (kind === 'text' ? LINES : MANY)), on = stateOf(r, d);
    out.push({
      id, kind, corners, label: asText(r, inherited(r, d, 'TU')) || asText(r, field.get('T')), value: kind === 'text' ? words(r, inherited(r, d, 'V')) : kind === 'sign' ? (inherited(r, d, 'V') ? 'signed' : '') : chosen[0] ?? '', chosen,
      on: (kind === 'tick' || kind === 'radio') && on !== 'Off' && (onState(r, d) ?? on) === on, options: opts, free: !!(flags & FREE), many, max: asNum(r, inherited(r, d, 'MaxLen'), 0), comb: !!(flags & COMB) && !(flags & (LINES | SECRET)), secret: !!(flags & SECRET),
      size: hand.size || (many || kind === 'list' ? 12 : autoSize(h)), align: ALIGN[asNum(r, inherited(r, d, 'Q') ?? formOf(r, root)?.get('Q'), 0)] ?? 'left', color: hand.paint.rgb,
    });
  }
  return out;
}
const autoSize = (h: number): number => Math.max(4, Math.min(24, (h - 2) / 1.32));

// ---- Drawing an answer ----------------------------------------------------------

const ops = (r: Resolver, o: Obj | undefined, stroke: boolean): string => { const c = asNums(r, o); return !c?.length ? '' : `${c.map((v) => num(v, 4)).join(' ')} ${(stroke ? ['', 'G', '', 'RG', 'K'] : ['', 'g', '', 'rg', 'k'])[c.length] ?? 'g'} `; };

/** Background and border of a box. */
function frame(r: Resolver, d: Dict, w: number, h: number, round: boolean): { text: string; wide: number } {
  const mk = asDict(r, d.get('MK')), bs = asDict(r, d.get('BS')), old = asNums(r, d.get('Border')), edge = ops(r, mk?.get('BC'), true), back = ops(r, mk?.get('BG'), false);
  const wide = Math.max(0, Math.min(asNum(r, bs?.get('W'), old?.[2] ?? 1), Math.min(w, h) / 4)), kind = asName(r, bs?.get('S')) ?? 'S', n = (v: number): string => num(v, 3);
  const line = (inset: number): string => {
    if (!round) return `${n(inset)} ${n(inset)} ${n(w - 2 * inset)} ${n(h - 2 * inset)} re`;
    return circle(w / 2, h / 2, Math.min(w, h) / 2 - inset);
  };
  let t = back ? `${back}${line(0)} f\n` : '';
  if (edge && wide) {
    if (kind === 'U') t += `${edge}${n(wide)} w 0 ${n(wide / 2)} m ${n(w)} ${n(wide / 2)} l S\n`;
    else t += `${edge}${n(wide)} w ${kind === 'D' ? `[${(asNums(r, bs?.get('D')) ?? [3]).map(n).join(' ')}] 0 d ` : ''}${line(wide / 2)} S\n`;
    if (!round && (kind === 'B' || kind === 'I')) {
      const a = wide, b = 2 * wide, [light, dark] = kind === 'B' ? ['1 g', '0.75 g'] : ['0.5 g', '0.75 g'];
      t += `${light} ${n(a)} ${n(a)} m ${n(a)} ${n(h - a)} l ${n(w - a)} ${n(h - a)} l ${n(w - b)} ${n(h - b)} l ${n(b)} ${n(h - b)} l ${n(b)} ${n(b)} l f ${dark} ${n(w - a)} ${n(h - a)} m ${n(w - a)} ${n(a)} l ${n(a)} ${n(a)} l ${n(b)} ${n(b)} l ${n(w - b)} ${n(b)} l ${n(w - b)} ${n(h - b)} l f\n`;
    }
  }
  return { text: t && `q\n${t}Q\n`, wide: edge ? (kind === 'B' || kind === 'I' ? 2 * wide : wide) : 0 };
}
function circle(x: number, y: number, r: number): string {
  const k = 0.5523 * r, n = (v: number): string => num(v, 3);
  return `${n(x + r)} ${n(y)} m ${n(x + r)} ${n(y + k)} ${n(x + k)} ${n(y + r)} ${n(x)} ${n(y + r)} c ${n(x - k)} ${n(y + r)} ${n(x - r)} ${n(y + k)} ${n(x - r)} ${n(y)} c ${n(x - r)} ${n(y - k)} ${n(x - k)} ${n(y - r)} ${n(x)} ${n(y - r)} c ${n(x + k)} ${n(y - r)} ${n(x + r)} ${n(y - k)} ${n(x + r)} ${n(y)} c`;
}
/** The sign in a ticked box, by the letter forms use for it. Drawn as a shape, so no font is needed. */
function tickMark(sign: string, w: number, h: number): string {
  const s = 0.72 * Math.min(w, h), x = (w - s) / 2, y = (h - s) / 2, at = (p: number[]): string => p.map((v, i) => num((i % 2 ? y : x) + v * s, 3)).join(' ');
  const poly = (...p: number[]): string => { let t = ''; for (let i = 0; i < p.length; i += 2) t += `${at([p[i], p[i + 1]])} ${i ? 'l' : 'm'} `; return `${t}f`; };
  if (sign === 'l') return `${circle(w / 2, h / 2, 0.25 * Math.min(w, h))} f`;
  if (sign === '8') return poly(0.12, 0, 0.5, 0.38, 0.88, 0, 1, 0.12, 0.62, 0.5, 1, 0.88, 0.88, 1, 0.5, 0.62, 0.12, 1, 0, 0.88, 0.38, 0.5, 0, 0.12);
  if (sign === 'n') return poly(0.1, 0.1, 0.9, 0.1, 0.9, 0.9, 0.1, 0.9);
  if (sign === 'u') return poly(0.5, 0, 0.95, 0.5, 0.5, 1, 0.05, 0.5);
  if (sign === 'H') { const p: number[] = []; for (let i = 0; i < 10; i++) { const a = (Math.PI * i) / 5 + Math.PI / 2, d = i % 2 ? 0.2 : 0.52; p.push(0.5 + Math.cos(a) * d, 0.5 + Math.sin(a) * d); } return poly(...p); }
  return poly(0.02, 0.45, 0.16, 0.58, 0.38, 0.3, 0.84, 0.98, 0.99, 0.88, 0.42, 0.02, 0.32, 0.02);
}

async function handStyle(c: Change, typist: Typist, d: Dict, hand: ReturnType<typeof handOf>, size: number): Promise<Style> {
  const lists = [lookOf(c, d)?.stream.dict.get('Resources'), formOf(c, c.doc.root)?.get('DR')], n = hand.font.toLowerCase();
  const family = /^(ti|times)|serif|roman|georgia/.test(n) ? 'serif' : /^co(ur|usine)|mono/.test(n) ? 'mono' : 'sans', bold = /bo?l?d?$|bold/.test(n) && n.length > 2 && /b/.test(n.slice(-3)), italic = /ob$|it$|ital|obli/.test(n);
  const base = await typist.plain(family, size, { bold: bold || undefined, italic: italic || undefined });
  for (const l of lists) {
    const obj = asDict(c, asDict(c, l)?.get('Font'))?.get(hand.font), f = asDict(c, obj);
    if (!f) continue;
    try { const font = loadFont(c, f); if (!font.type3 && !font.vertical) return style({ ...base, font, fontObj: obj!, size: size / font.em, stretch: 1, skew: 0, mode: 0, fill: hand.paint, stroke: hand.paint }); } catch { /* a broken font: use ours */ }
  }
  return style({ ...base, fill: hand.paint, stroke: hand.paint });
}

/** The instructions for an answer in a box, and the resources they use. */
async function writeAnswer(c: Change, typist: Typist, b: Box, w: number, h: number, wide: number): Promise<{ text: string; resources: Dict }> {
  const d = b.annot.dict, hand = handOf(c, c.doc.root, d), align = ALIGN[asNum(c, inherited(c, d, 'Q') ?? formOf(c, c.doc.root)?.get('Q'), 0)] ?? 'left', opts = options(c, d);
  const pad = 2 * Math.max(1, wide), temp = c.doc.newNum(), max = asNum(c, inherited(c, d, 'MaxLen'), 0), lines = b.kind === 'text' && !!(b.flags & LINES);
  let say = b.kind === 'text' ? words(c, inherited(c, d, 'V')) : '', extra = '';
  if (b.kind === 'choice') { const v = chosenOf(c, d, opts)[0] ?? ''; say = opts.find((o) => o.value === v)?.label ?? v; }
  if (b.flags & SECRET && b.kind === 'text') say = '*'.repeat([...say].length);
  if (!lines) say = say.replace(/\s*[\r\n]+\s*/g, ' ');
  let size = hand.size || (lines || b.kind === 'list' ? 12 : autoSize(h));
  const make = async (t: string, at: number): Promise<{ cells: Cell[]; s: Style }> => { const s = await handStyle(c, typist, d, hand, at); return { cells: (await typist.cells(t, s)).cells, s }; };
  let { cells, s } = await make(say, size), layout: Layout;
  const lead = (): number => Math.max(1.12, Math.min(1.4, s.font.ascent - s.font.descent)) * size, up = (): number => Math.min(1, s.font.ascent) * size;
  const flowFor = (top: number, right: number | null): Flow => ({ cells, lines: [], align, left: pad, right, axis: align === 'center' ? w / 2 : w - pad, para: { first: 0, left: 0 }, lead: lead(), v: top, base: Math.max(1, size), free: true });
  let flow: Flow;
  if (b.kind === 'list') {
    const on = new Set(chosenOf(c, d, opts)), from = asNum(c, inherited(c, d, 'TI'), 0), shown = opts.slice(from, from + Math.ceil(h / lead()) + 1);
    ({ cells, s } = await make(shown.map((o) => o.label).join('\n'), size));
    flow = { ...flowFor(h - wide - 1 - up(), null), align: 'left' };
    shown.forEach((o, i) => { if (on.has(o.value)) extra += `0.6 0.75686 0.8549 rg ${num(wide, 3)} ${num(h - wide - 1 - (i + 1) * lead(), 3)} ${num(w - 2 * wide, 3)} ${num(lead(), 3)} re f\n`; });
    layout = layOut(flow);
  } else if (lines) {
    flow = flowFor(h - pad - up(), w - pad); layout = layOut(flow);
    while (!hand.size && size > 4 && layout.bottom < wide) { size -= 0.5; ({ cells, s } = await make(say, size)); flow = flowFor(h - pad - up(), w - pad); layout = layOut(flow); }
  } else {
    const comb = !!(b.flags & COMB) && max > 0 && b.kind === 'text', total = (): number => cells.reduce((a, x) => a + x.w, 0);
    if (!hand.size && !comb && total() > w - 2 * pad) { size = Math.max(4, (size * (w - 2 * pad)) / total()); ({ cells, s } = await make(say, size)); }
    const cap = 0.7 * size, low = -s.font.descent * size, v = Math.max((h - cap) / 2, Math.min(low + wide, h - cap - wide));
    flow = flowFor(v, null); layout = layOut(flow);
    if (comb) { // one letter in every little box
      const step = w / max, skip = align === 'right' ? max - cells.length : align === 'center' ? Math.floor((max - cells.length) / 2) : 0;
      layout = { ...layout, lines: [{ ...layout.lines[0], from: 0, to: cells.length, u: cells.map((x, i) => (i + skip + 0.5) * step - x.w / 2), end: w, v }] };
    }
  }
  const e = new PageEdit(c, temp, emptyPage()), at = e.end();
  storeFonts(c, typist.shelf, flow);
  const drawn = cells.some((x) => x.code && !isBlank(x)) ? emitText(e, at, LEVEL, flow, layout, false) : '';
  e.insert(at, drawn);
  e.finish();
  const res = asDict(c, asDict(c, new Ref(temp))!.get('Resources')) ?? new Dict();
  c.objects.delete(temp);
  return { text: `/Tx BMC\nq\n${num(wide, 3)} ${num(wide, 3)} ${num(Math.max(0, w - 2 * wide), 3)} ${num(Math.max(0, h - 2 * wide), 3)} re W n\n${extra}${drawn}\nQ\nEMC\n`, resources: res };
}

/** Gives a box a new drawing with its present answer. */
async function dress(c: Change, typist: Typist, b: Box): Promise<Dict | null> {
  const d = b.annot.dict, rect = rectOf(c, d);
  if (!rect) return null;
  const turn = turnOf(c, d), W = rect[2] - rect[0], H = rect[3] - rect[1], w = turn % 2 ? H : W, h = turn % 2 ? W : H;
  const matrix = [undefined, [0, 1, -1, 0, W, 0], [-1, 0, 0, -1, W, H], [0, -1, 1, 0, 0, H]][turn];
  const form = (t: string, res: Dict | undefined): Stream => new Stream(Dict.of({ Type: Name.of('XObject'), Subtype: Name.of('Form'), BBox: [0, 0, w, h], Matrix: matrix, Resources: res ?? new Dict() }), latin1(t));
  const ap = asDict(c, d.get('AP')) ?? new Dict();
  if (b.kind === 'tick' || b.kind === 'radio') {
    const mk = asDict(c, d.get('MK')), sign = asText(c, mk?.get('CA')) || (b.kind === 'radio' ? 'l' : '4'), f = frame(c, d, w, h, b.kind === 'radio' && sign === 'l'), hand = handOf(c, c.doc.root, d), states = asDict(c, ap.get('N')) ?? new Dict(), on = onState(c, d) ?? 'Yes';
    const paint = ops(c, hand.paint.v, false);
    const next = states.with({ [on]: states.get(on) ?? c.add(form(`${f.text}q ${paint}${tickMark(sign, w, h)} Q\n`, undefined)), Off: states.get('Off') ?? c.add(form(f.text, undefined)) });
    return d.with({ AP: ap.with({ N: next }) });
  }
  // What the old drawing shows around the answer stays.
  const old = lookOf(c, d), box = old && asNums(c, old.stream.dict.get('BBox'), 4);
  if (old && box && box[2] - box[0] > 1 && box[3] - box[1] > 1) {
    const t = toLatin1(decodeStream(c, old.stream).data), a = t.search(/\/Tx\s+(BMC|(\/\S+|<<[^>]*>>)\s*BDC)/), z = t.lastIndexOf('EMC');
    if (a >= 0 && z > a) {
      const f = frame(c, d, w, h, false), n = await writeAnswer(c, typist, b, box[2] - box[0], box[3] - box[1], f.wide), res = asDict(c, old.stream.dict.get('Resources')) ?? new Dict(), all = new Dict(res.map);
      for (const [k, v] of n.resources.map) all.set(k, new Dict([...(asDict(c, res.get(k))?.map ?? []), ...(asDict(c, v)?.map ?? [])]));
      const shift = box[0] || box[1] ? `q 1 0 0 1 ${num(box[0])} ${num(box[1])} cm\n${n.text}Q\n` : n.text;
      return d.with({ AP: ap.with({ N: c.add(new Stream(old.stream.dict.with({ Resources: all, Filter: undefined, DecodeParms: undefined, Length: undefined }), latin1(`${t.slice(0, a)}${shift}${t.slice(z + 3)}`))) }) });
    }
  }
  const f = frame(c, d, w, h, false), n = await writeAnswer(c, typist, b, w, h, f.wide);
  return d.with({ AP: ap.with({ N: c.add(form(f.text + n.text, n.resources)) }) });
}

// ---- Filling in -------------------------------------------------------------------

/** Every box of the whole document that belongs to a field with this name. */
function sameField(c: Change, name: string): Box[] {
  return c.pages.flatMap((p) => boxesOn(c, c.page(p.num), p.num).filter((b) => fullName(c, b.annot.dict) === name));
}

export async function fillField(c: Change, typist: Typist, page: number, id: number, value: FieldValue): Promise<boolean> {
  const mine = boxesOn(c, c.page(page), page).find((b) => b.annot.id === id);
  if (!mine || mine.kind === 'sign') return false;
  const name = fullName(c, mine.annot.dict), all = name ? sameField(c, name) : [mine], d = mine.annot.dict;
  let V: Obj | undefined, I: Obj | undefined, state = 'Off';
  if (mine.kind === 'tick' || mine.kind === 'radio') { if (value) state = onState(c, d) ?? 'Yes'; V = Name.of(state); } else if (mine.kind === 'text') V = text(String(value));
  else {
    const list = (Array.isArray(value) ? value : value === '' ? [] : [String(value)]), opts = options(c, d), at = list.map((v) => opts.findIndex((o) => o.value === v)).filter((i) => i >= 0).sort((a, b) => a - b);
    V = list.length > 1 ? list.map(text) : list.length ? text(list[0]) : undefined; I = at.length ? at : undefined;
  }
  // The answer itself belongs to the field, which may be one step above its boxes.
  const done = new Set<number>(), same = mine.kind === 'radio' && !(mine.flags & TOGETHER) && all.filter((b) => onState(c, b.annot.dict) === state).length > 1;
  for (const b of all) if (b.place instanceof Ref && b.place.num !== b.annot.id && !done.has(b.place.num)) { done.add(b.place.num); c.put(b.place.num, asDict(c, b.place)!.with({ V, I, RV: undefined })); }
  const pages = new Map<number, Map<number, Dict>>();
  for (const b of all) {
    const above = b.place instanceof Ref && b.place.num !== b.annot.id;
    let n: Dict = b.annot.dict.with(above ? { V: undefined, I: undefined, RV: undefined } : { V, I, RV: undefined });
    if (b.kind === 'tick' || b.kind === 'radio') {
      const own = onState(c, n), it = b.annot.id === id && b.page === page;
      if (value && it && (!own || !asDict(c, asDict(c, n.get('AP'))?.get('N'))?.has(own))) n = (await dress(c, typist, { ...b, annot: { ...b.annot, dict: n } })) ?? n;
      n = n.with({ AS: Name.of(value && (it || (own === state && !same)) ? state : 'Off') });
    } else n = (await dress(c, typist, { ...b, annot: { ...b.annot, dict: n } })) ?? n;
    let p = pages.get(b.page);
    if (!p) pages.set(b.page, p = new Map());
    p.set(b.annot.id, n);
  }
  for (const [p, list] of pages) putAnnots(c, p, list);
  // The other description of the form would still hold the old answers.
  if (formOf(c, c.doc.root)?.has('XFA')) setForm(c, { XFA: undefined });
  return true;
}

/** Draws answers that are stored in a file without a picture of them. Gives true when there were any. */
export async function dressForms(c: Change, typist: Typist): Promise<boolean> {
  const form = formOf(c, c.doc.root);
  if (!form) return false;
  const all = resolve(c, form.get('NeedAppearances')) === true;
  let any = false;
  for (const { num: page } of c.pages) {
    const news = new Map<number, Dict>();
    for (const b of boxesOn(c, c.page(page), page)) {
      const d = b.annot.dict, look = lookOf(c, d);
      if (b.annot.hidden || b.kind === 'sign') continue;
      if (b.kind === 'tick' || b.kind === 'radio') {
        const on = stateOf(c, d);
        if (on !== 'Off' && !look && !onState(c, d)) { const n = await dress(c, typist, b); if (n) news.set(b.annot.id, n.with({ AS: Name.of('Yes') })); }
        continue;
      }
      const v = b.kind === 'text' ? words(c, inherited(c, d, 'V')) : chosenOf(c, d, options(c, d)).join('');
      if (b.kind === 'list' ? look : !v || (look && !(all && written(c, look.stream) === ''))) continue;
      const n = await dress(c, typist, b);
      if (n) news.set(b.annot.id, n);
    }
    if (news.size) { putAnnots(c, page, news); any = true; }
  }
  return any;
}
/** The words an appearance shows. */
function written(r: Resolver, s: Stream): string {
  const page = Dict.of({ Resources: Dict.of({ XObject: Dict.of({ X: s }) }), Contents: new Stream(new Dict(), latin1('/X Do')) });
  try { return readContent(r, page, () => true).items.map((i) => (i.kind === 'text' ? i.glyphs.map((g) => g.text).join('') : '')).join('').trim(); } catch { return '?'; }
}
