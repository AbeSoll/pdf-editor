// Moving, copying, deleting and recolouring things that are already on a page.
import { ID, invert, type Mat } from '../core/matrix.ts';
import { Name } from '../core/objects.ts';
import { num } from '../core/writer.ts';
import { cutInto, emitText, moveVertical, replaceParts, replaceText } from '../text/emit.ts';
import { flowOf, layOut, linesOf } from '../text/flow.ts';
import { moveFlow } from '../text/session.ts';
import type { TextBlock } from '../text/model.ts';
import { matText, type PageEdit, type Place } from './patch.ts';
import type { Movable } from './read.ts';
import { GROUP_MARK, type Thing } from './things.ts';

export function deleteThings(edit: PageEdit, things: Thing[]): void {
  for (const t of things) {
    if (t.block) { if (t.block.vertical) edit.removeGlyphs(t.block.glyphs); else replaceText(edit, t.block, null); }
    else if (t.mark) edit.deleteMark(t.mark);
    else for (const i of t.items) edit.deleteItem(i);
  }
}

export function moveThings(edit: PageEdit, things: Thing[], t: Mat): void {
  for (const x of things) {
    if (x.block) moveText(edit, x.block, t);
    else if (x.mark && edit.moveMark(x.mark, x.items[0], t)) continue;
    else for (const i of x.items) edit.transform(i, t, x.items.length === 1);
  }
}
function moveText(edit: PageEdit, b: TextBlock, t: Mat, at?: Place): void {
  if (b.vertical) { moveVertical(edit, b, t, at); return; }
  const m = moveFlow(flowOf(b), b.frame, t);
  replaceText(edit, b, m.flow, m.frame, at, (p) => cutInto(edit, p, b, t));
}

/** Moves some lines of a text further than others. They become texts of their own. */
export function moveLines(edit: PageEdit, b: TextBlock, parts: readonly { from: number; to: number; t: Mat }[]): void {
  replaceParts(edit, b, parts.map(({ from, to, t }) => { const l = linesOf(b, from, to); return { ...moveFlow(flowOf(l), b.frame, t), cut: (p: Place) => cutInto(edit, p, l, t) }; }));
}

/** Brings things in front of everything else, or puts them behind: at a given spot, or at the very start. */
export function arrangeThings(edit: PageEdit, things: Thing[], to: 'front' | 'back', floor?: Place): void {
  const at = to === 'front' ? edit.end() : floor ?? edit.bottom, text = drawThings(edit, things, ID, at);
  deleteThings(edit, things);
  if (text) edit.insert(at, text);
  for (const t of things) if (t.block?.vertical) moveVertical(edit, t.block, ID, at);
}

/** Draws copies of things, which may come from another page. */
export function copyThings(edit: PageEdit, things: Thing[], t: Mat): void {
  const at = edit.end();
  edit.insert(at, drawThings(edit, things, t, at, true));
  for (const x of things) if (x.block?.vertical) moveVertical(edit, x.block, t, at);
}
/** Copies are marked as things of their own, so they do not grow together with what they lie on. */
function drawThings(edit: PageEdit, things: Thing[], t: Mat, at: Place, copy = false): string {
  const out: string[] = [];
  for (const x of things) {
    if (x.block && !x.block.vertical) { const m = moveFlow(flowOf(x.block), x.block.frame, t); const cut = cutInto(edit, at, x.block, t), text = emitText(edit, at, m.frame, m.flow, layOut(m.flow)); out.push(cut ? `q ${cut}\n${text}\nQ` : text); continue; }
    if (x.block) continue;
    const body = x.items.map((i) => edit.copyOf(at, i, t)).join('\n');
    out.push(x.mark || (copy && x.kind === 'shape') ? `/${GROUP_MARK} BMC\nq ${matText(ID)} cm\n${body}\nQ EMC` : body);
  }
  return out.join('\n');
}

export interface ShapeLook { stroke?: number; fill?: number | null; width?: number; alpha?: number }

/** Gives shapes another colour or line thickness. */
export function recolor(edit: PageEdit, items: Movable[], look: ShapeLook): void {
  const rgb = (c: number, op: string): string => `${[c >> 16, (c >> 8) & 255, c & 255].map((v) => num(v / 255, 4)).join(' ')} ${op} `;
  for (const i of items) {
    if (i.kind !== 'path') continue;
    let set = '';
    if (look.stroke !== undefined && i.stroke) set += rgb(look.stroke, 'RG');
    if (look.fill !== undefined && look.fill !== null && i.fill) set += rgb(look.fill, 'rg');
    if (look.width !== undefined && i.stroke) { const inv = invert(i.state.ctm); set += `${num(look.width * (inv ? Math.sqrt(Math.abs(inv[0] * inv[3] - inv[1] * inv[2])) : 1), 4)} w `; }
    if (look.alpha !== undefined) set += edit.look({ part: i.part, at: i.start, state: { ...i.state, fillAlpha: -1 } }, { fillAlpha: look.alpha, strokeAlpha: look.alpha, blend: i.state.blend ?? Name.of('Normal'), mask: i.state.mask });
    if (set) edit.around(i, `q ${set}`, ' Q');
  }
}
