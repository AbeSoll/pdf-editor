// The drawn pages on the screen, so that finished text can be stamped on them without a flicker.
import type { Picture, TextUi } from '../engine/editor.ts';

export const papers = new Map<number, HTMLCanvasElement>();
export const typed: { page: number; base: HTMLCanvasElement | null } = { page: 0, base: null };

/** Most pixels one picture may have. Bigger ones are drawn in parts. */
export const MOST = 12_000_000;
export const drawScale = (w: number, h: number, wanted: number): number => Math.min(wanted, Math.sqrt(MOST / (w * h)));

export function paint(c: HTMLCanvasElement, p: Picture): void {
  c.width = p.width; c.height = p.height;
  c.getContext('2d')!.putImageData(new ImageData(p.data, p.width, p.height), 0, 0);
}

/** Puts the typed text on the picture of the page, until the page itself is drawn again. */
export function stamp(t: TextUi): void {
  const paper = papers.get(t.page), base = typed.page === t.page ? typed.base : null;
  if (!paper || !base?.width || !t.picture) return;
  const g = paper.getContext('2d')!, p = t.picture, k = paper.width / base.width;
  g.drawImage(base, 0, 0, paper.width, paper.height);
  const c = document.createElement('canvas');
  paint(c, p);
  const s = (base.width / Number(base.dataset.points)) * k;
  g.drawImage(c, p.x * s, p.y * s, (p.width / p.scale) * s, (p.height / p.scale) * s);
}
