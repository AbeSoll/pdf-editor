// 2-D transforms: [a b c d e f] maps (x, y) to (a·x + c·y + e, b·x + d·y + f).
export type Mat = readonly [number, number, number, number, number, number];
export type Box = readonly [number, number, number, number]; // x0 y0 x1 y1

export const ID: Mat = [1, 0, 0, 1, 0, 0];

/** First m, then n. */
export function mul(m: Mat, n: Mat): Mat {
  return [
    m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}
export function invert(m: Mat): Mat | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-14) return null;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}
export const shift = (dx: number, dy: number): Mat => [1, 0, 0, 1, dx, dy];
export const scale = (sx: number, sy = sx): Mat => [sx, 0, 0, sy, 0, 0];
export function rotate(angle: number): Mat { const c = Math.cos(angle), s = Math.sin(angle); return [c, s, -s, c, 0, 0]; }
export const tx = (m: Mat, x: number, y: number): number => m[0] * x + m[2] * y + m[4];
export const ty = (m: Mat, x: number, y: number): number => m[1] * x + m[3] * y + m[5];
/** How much lengths grow, on average. */
export const growth = (m: Mat): number => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

export function boxOf(m: Mat, b: Box): Box {
  const xs = [tx(m, b[0], b[1]), tx(m, b[2], b[1]), tx(m, b[0], b[3]), tx(m, b[2], b[3])];
  const ys = [ty(m, b[0], b[1]), ty(m, b[2], b[1]), ty(m, b[0], b[3]), ty(m, b[2], b[3])];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
export const meet = (a: Box, b: Box): Box => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
export const join = (a: Box | null, b: Box): Box => (a ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : b);
export const isEmpty = (b: Box): boolean => !(b[2] > b[0] && b[3] > b[1]);
export const area = (b: Box): number => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
export const inside = (inner: Box, outer: Box, slack = 0): boolean =>
  inner[0] >= outer[0] - slack && inner[1] >= outer[1] - slack && inner[2] <= outer[2] + slack && inner[3] <= outer[3] + slack;
export const touches = (a: Box, b: Box): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
export const grow = (b: Box, by: number): Box => [b[0] - by, b[1] - by, b[2] + by, b[3] + by];
export const normal = (b: Box): Box => [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])];
