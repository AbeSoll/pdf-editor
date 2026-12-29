// Small PDFs made on the spot, and the editor to try them with.
import { readFile } from 'node:fs/promises';
import { Editor } from '../src/engine/editor.ts';
import { Library } from '../src/engine/fonts/library.ts';
import { Pdfium } from '../src/engine/render/pdfium.ts';

const wasm = await readFile(new URL('../node_modules/@embedpdf/pdfium/dist/pdfium.wasm', import.meta.url));
export const engine = await Pdfium.start(new Uint8Array(wasm).buffer as ArrayBuffer);
export const library = new Library(async (f) => new Uint8Array(await readFile(new URL(`../assets/fonts/${f}`, import.meta.url))));

/** A PDF with one object after the other, numbered from 1. Pages are written as their contents. */
export function makePdf(pages: string[], extra: { page?: string; catalog?: string; objects?: string[] } = {}): Uint8Array {
  const first = 4 + (extra.objects?.length ?? 0), objs = [
    `<</Type/Catalog/Pages 2 0 R${extra.catalog ?? ''}>>`,
    `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${first + i * 2} 0 R`).join(' ')}]>>`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>',
    ...(extra.objects ?? []),
    ...pages.flatMap((c, i) => [`<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 300]/Resources<</Font<</F1 3 0 R>>>>/Contents ${first + i * 2 + 1} 0 R${extra.page ?? ''}>>`, `<</Length ${c.length}>>\nstream\n${c}\nendstream`]),
  ];
  let s = '%PDF-1.7\n';
  const at = objs.map((o, i) => { const p = s.length; s += `${i + 1} 0 obj\n${o}\nendobj\n`; return p; }), start = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${start}\n%%EOF\n`;
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
export function open(bytes: Uint8Array): Editor {
  const ed = new Editor(engine, library), r = ed.open(bytes);
  if (!r.ok) throw new Error(r.reason);
  return ed;
}
/** All words of a page, as another program reads them from the saved file. */
export function wordsOf(bytes: Uint8Array, page = 0): string {
  const r = engine.open(bytes);
  if (!r.ok) throw new Error(r.reason);
  const fn = engine.fn as unknown as Record<string, (...a: number[]) => number>, t = fn.FPDFText_LoadPage(r.doc.page(page));
  let s = '';
  for (let i = 0, n = fn.FPDFText_CountChars(t); i < n; i++) s += String.fromCodePoint(fn.FPDFText_GetUnicode(t, i));
  fn.FPDFText_ClosePage(t);
  r.doc.close();
  return s.replace(/\s+/g, ' ').trim();
}
/** Share of dark pixels in a part of a page: x0, y0, x1, y1 in points. */
export function dark(ed: Editor, page: number, [x0, y0, x1, y1]: number[]): number {
  const p = ed.info().pages[page], pic = ed.draw(p.id, p.rev, 2)!;
  let n = 0, all = 0;
  for (let y = Math.round(y0 * 2); y < y1 * 2; y++) for (let x = Math.round(x0 * 2); x < x1 * 2; x++) { const i = (y * pic.width + x) * 4; all++; if (pic.data[i] + pic.data[i + 1] + pic.data[i + 2] < 384) n++; }
  return n / all;
}
