// Finds out what is under the mouse.
import type { ThingView } from '../engine/editor.ts';

export type Point = [number, number];

export function inPolygon(p: readonly number[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) if (p[i + 1] > y !== p[j + 1] > y && x < ((p[j] - p[i]) * (y - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) inside = !inside;
  return inside;
}
export function lineDistance(p: readonly number[], x: number, y: number, closed = false): number {
  let best = Infinity;
  for (let i = 0; i + (closed ? 1 : 3) < p.length; i += 2) {
    const k = (i + 2) % p.length, dx = p[k] - p[i], dy = p[k + 1] - p[i + 1], n = dx * dx + dy * dy, t = n ? Math.max(0, Math.min(1, ((x - p[i]) * dx + (y - p[i + 1]) * dy) / n)) : 0;
    best = Math.min(best, Math.hypot(x - p[i] - t * dx, y - p[i + 1] - t * dy));
  }
  return best;
}
export function boxOfCorners(c: readonly number[]): [number, number, number, number] {
  return [Math.min(c[0], c[2], c[4], c[6]), Math.min(c[1], c[3], c[5], c[7]), Math.max(c[0], c[2], c[4], c[6]), Math.max(c[1], c[3], c[5], c[7])];
}

function touches(t: ThingView, x: number, y: number, near: number): boolean {
  const [x0, y0, x1, y1] = boxOfCorners(t.corners);
  if (x < x0 - near || x > x1 + near || y < y0 - near || y > y1 + near) return false;
  if (t.kind === 'shape' && (t.lines || t.fills)) {
    const thick = near + (t.width ?? 0) / 2;
    if (t.fills?.some((f) => inPolygon(f, x, y) || lineDistance(f, x, y, true) < near)) return true;
    return !!t.lines?.some((l) => lineDistance(l, x, y) < thick);
  }
  return inPolygon(t.corners, x, y) || lineDistance(t.corners, x, y, true) < near;
}

/** The thing a click at this place means. Whole-page backgrounds only count when asked for. */
export function hitTest(list: readonly ThingView[], x: number, y: number, near: number, backs = false): ThingView | null {
  let best: ThingView | null = null, text: ThingView | null = null;
  for (const t of list) {
    if (t.hidden || (t.back && !backs) || !touches(t, x, y, near)) continue;
    if (!best || t.order > best.order) best = t;
    if (t.kind === 'text' && inPolygon(t.corners, x, y) && (!text || t.order > text.order)) text = t;
  }
  // Words behind a highlight or inside a frame are what people mean, unless a picture covers them.
  return text && best && best !== text && best.kind === 'shape' ? text : best;
}

/** Everything that lies inside a box, or at least with its middle in it. */
export function inBox(list: readonly ThingView[], box: readonly number[]): ThingView[] {
  return list.filter((t) => {
    if (t.hidden || t.back) return false;
    const [x0, y0, x1, y1] = boxOfCorners(t.corners), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    return cx >= box[0] && cx <= box[2] && cy >= box[1] && cy <= box[3];
  });
}

let last = { t: 0, x: 0, y: 0, n: 0 };
/** Counts quick presses on one spot. Browsers only do that for clicks, which come too late for dragging. */
export function presses(e: { timeStamp: number; clientX: number; clientY: number }): number {
  const again = e.timeStamp - last.t < 450 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 8;
  last = { t: e.timeStamp, x: e.clientX, y: e.clientY, n: again ? last.n + 1 : 1 };
  return last.n;
}
