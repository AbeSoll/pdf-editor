// Drawing on a page with pen, marker and shapes, and choosing where new text goes.
import { useEffect, useRef, useState, type PointerEvent as Press } from 'react';
import type { TextLine } from '../engine/editor.ts';
import type { ShapeKind } from '../engine/content/add.ts';
import type { Spot } from './Desk.tsx';
import { ask } from './engine.ts';
import { keys } from './Keys.tsx';
import { addHighlight, addShape, addStrokes, eraseBox, get, startNewText, useApp } from './store.ts';

const css = (c: number): string => `#${c.toString(16).padStart(6, '0')}`;
const line = (p: readonly number[], z: number): string => {
  if (p.length < 6) return `M${p[0] * z} ${p[1] * z}L${(p[2] ?? p[0] + 0.01) * z} ${(p[3] ?? p[1]) * z}`;
  let s = `M${p[0] * z} ${p[1] * z}`;
  for (let i = 2; i + 3 < p.length; i += 2) s += `Q${p[i] * z} ${p[i + 1] * z} ${((p[i] + p[i + 2]) / 2) * z} ${((p[i + 1] + p[i + 3]) / 2) * z}`;
  return `${s}L${p[p.length - 2] * z} ${p[p.length - 1] * z}`;
};

/** Areas of the letters between two places, the way text is marked everywhere. */
function between(lines: TextLine[], a: [number, number], b: [number, number]): { quads: number[][]; text: string } | null {
  const spot = ([x, y]: [number, number]): { line: number; i: number; far: number } | null => {
    let best: { line: number; i: number; far: number } | null = null;
    lines.forEach((l, k) => {
      const px = x - l.x, py = y - l.y, u = px * l.dx + py * l.dy, v = px * l.ux + py * l.uy, end = l.at[l.at.length - 1];
      const dv = v > l.up ? v - l.up : v < l.down ? l.down - v : 0, du = u < 0 ? -u : u > end ? u - end : 0, far = Math.hypot(du, dv * 3);
      if (best && far >= best.far) return;
      let i = 0;
      while (i < l.at.length - 1 && u > (l.at[i] + l.at[i + 1]) / 2) i++;
      best = { line: k, i, far };
    });
    return best;
  };
  let p = spot(a), q = spot(b);
  if (!p || !q || p.far > 14) return null;
  if (p.line > q.line || (p.line === q.line && p.i > q.i)) [p, q] = [q, p];
  const quads: number[][] = [];
  let text = '';
  const one = lines[p.line].block, same = lines[q.line].block === one;
  for (let k = p.line; k <= q.line; k++) {
    const l = lines[k];
    if (same && l.block !== one) continue;
    const from = k === p.line ? p.i : 0, to = k === q.line ? q.i : l.at.length - 1;
    if (to <= from) continue;
    const at = (u: number, v: number): number[] => [l.x + l.dx * u + l.ux * v, l.y + l.dy * u + l.uy * v];
    quads.push([...at(l.at[from], l.up), ...at(l.at[to], l.up), ...at(l.at[to], l.down), ...at(l.at[from], l.down)]);
    text += `${text ? ' ' : ''}${l.text.slice(from, to).join('')}`;
  }
  return quads.length ? { quads, text } : null;
}

export function InkLayer({ spot, zoom, drawn }: { spot: Spot; zoom: number; drawn: number }) {
  const { page } = spot, tool = useApp((s) => s.tool), pen = useApp((s) => s.pen), marker = useApp((s) => s.marker), shape = useApp((s) => s.shape), svg = useRef<SVGSVGElement>(null);
  const [strokes, setStrokes] = useState<number[][]>([]), [drag, setDrag] = useState<[number, number, number, number] | null>(null), [quads, setQuads] = useState<number[][] | null>(null), [lines, setLines] = useState<TextLine[] | null>(null);
  const live = useRef<number[] | null>(null), wait = useRef<ReturnType<typeof setTimeout> | null>(null), all = useRef<number[][]>([]), sent = useRef(0);
  const place = (e: { clientX: number; clientY: number }): [number, number] => { const r = svg.current!.getBoundingClientRect(); return [(e.clientX - r.left) / zoom, (e.clientY - r.top) / zoom]; };

  useEffect(() => {
    if (tool !== 'highlight') return;
    let on = true;
    void ask('lines', page.id).then((l) => { if (on) setLines(l); }, () => undefined);
    return () => { on = false; };
  }, [tool, page.id, page.rev]);

  // Strokes made one after the other belong together: they are stored once the pen rests.
  const store = (): void => {
    if (wait.current) clearTimeout(wait.current);
    wait.current = null;
    if (!all.current.length) return;
    const done = all.current;
    all.current = []; sent.current = page.rev;
    void addStrokes(page.id, done, get().pen);
  };
  const storing = useRef(store);
  storing.current = store;
  useEffect(() => () => storing.current(), [tool, page.id]);
  useEffect(() => { if (sent.current && drawn === page.rev && drawn !== sent.current) { sent.current = 0; setStrokes(all.current); } }, [drawn, page.rev]);
  useEffect(() => { if (!sent.current && !live.current) setQuads(null); }, [drawn]);

  const down = (e: Press): void => {
    if (e.button !== 0) return;
    const [x, y] = place(e);
    if (tool === 'text') { e.preventDefault(); keys.focus(); void startNewText(page.id, x, y); return; }
    if (tool === 'fill') return;
    e.preventDefault();
    svg.current!.setPointerCapture(e.pointerId);
    if (tool === 'draw') { if (wait.current) clearTimeout(wait.current); live.current = [x, y]; setStrokes([...strokes, live.current]); return; }
    live.current = [x, y];
    setDrag([x, y, x, y]);
  };
  const move = (e: Press): void => {
    if (!live.current) return;
    if (tool === 'draw') {
      const more = (e.nativeEvent.getCoalescedEvents?.() ?? []).map(place), p = live.current;
      for (const [x, y] of more.length ? more : [place(e)]) if (Math.hypot(x - p[p.length - 2], y - p[p.length - 1]) * zoom > 1.2) p.push(x, y);
      setStrokes((s) => [...s.slice(0, -1), [...p]]);
      return;
    }
    let [x, y] = place(e);
    const [x0, y0] = live.current;
    if (e.shiftKey && tool === 'shape') { // straight lines, squares and circles
      if (shape.kind === 'line' || shape.kind === 'arrow') { const a = Math.round(Math.atan2(y - y0, x - x0) / (Math.PI / 4)) * (Math.PI / 4), d = Math.hypot(x - x0, y - y0); x = x0 + Math.cos(a) * d; y = y0 + Math.sin(a) * d; } else { const d = Math.max(Math.abs(x - x0), Math.abs(y - y0)); x = x0 + Math.sign(x - x0 || 1) * d; y = y0 + Math.sign(y - y0 || 1) * d; }
    }
    setDrag([x0, y0, x, y]);
    if (tool === 'highlight') setQuads(lines ? between(lines, [x0, y0], [x, y])?.quads ?? null : null);
  };
  const up = (): void => {
    const p = live.current, d = drag;
    live.current = null;
    if (!p) return;
    if (tool === 'draw') { all.current = [...all.current, p]; wait.current = setTimeout(() => storing.current(), 1100); return; }
    setDrag(null);
    if (!d) return;
    const small = Math.hypot(d[2] - d[0], d[3] - d[1]) * zoom < 5;
    if (tool === 'highlight') {
      if (small) { setQuads(null); return; }
      const free = quads ?? [[Math.min(d[0], d[2]), Math.min(d[1], d[3]), Math.max(d[0], d[2]), Math.min(d[1], d[3]), Math.max(d[0], d[2]), Math.max(d[1], d[3]), Math.min(d[0], d[2]), Math.max(d[1], d[3])]];
      setQuads(free);
      void addHighlight(page.id, free, marker);
    } else if (tool === 'shape') {
      const mark = shape.kind === 'tick' || shape.kind === 'cross' || shape.kind === 'dot', s = 14; // a click is enough for a tick
      if (small && !mark) return;
      void addShape(page.id, small ? [d[0] - s / 2, d[1] - s / 2, d[0] + s / 2, d[1] + s / 2] : d);
    } else if (tool === 'erase' && !small) void eraseBox(page.id, [Math.min(d[0], d[2]), Math.min(d[1], d[3]), Math.max(d[0], d[2]), Math.max(d[1], d[3])]);
  };
  const cancel = (): void => { live.current = null; setDrag(null); setQuads(null); setStrokes(all.current); };

  const z = zoom, cursor = tool === 'text' ? 'text' : tool === 'fill' ? 'default' : 'crosshair';
  return (
    <svg ref={svg} className={`marks ink ${tool}`} width="100%" height="100%" style={{ cursor }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel}>
      {strokes.map((p, i) => <path key={i} d={line(p, z)} fill="none" stroke={css(pen.color)} strokeWidth={pen.width * z} strokeLinecap="round" strokeLinejoin="round" />)}
      {quads?.map((q, i) => <polygon key={i} points={q.map((v) => v * z).join(' ')} fill={css(marker)} style={{ mixBlendMode: 'multiply' }} />)}
      {drag && tool === 'highlight' && !quads && <rect x={Math.min(drag[0], drag[2]) * z} y={Math.min(drag[1], drag[3]) * z} width={Math.abs(drag[2] - drag[0]) * z} height={Math.abs(drag[3] - drag[1]) * z} fill={css(marker)} style={{ mixBlendMode: 'multiply' }} />}
      {drag && tool === 'shape' && <ShapeSketch kind={shape.kind} p={drag.map((v) => v * z) as [number, number, number, number]} color={css(shape.color)} width={shape.width * z} fill={shape.fill === null ? 'none' : css(shape.fill)} />}
      {drag && tool === 'erase' && <rect className="lasso rub" x={Math.min(drag[0], drag[2]) * z} y={Math.min(drag[1], drag[3]) * z} width={Math.abs(drag[2] - drag[0]) * z} height={Math.abs(drag[3] - drag[1]) * z} />}
    </svg>
  );
}

function ShapeSketch({ kind, p, color, width, fill }: { kind: ShapeKind; p: [number, number, number, number]; color: string; width: number; fill: string }) {
  const [a, b, c, d] = p, x = Math.min(a, c), y = Math.min(b, d), w = Math.abs(c - a), h = Math.abs(d - b), pen = { stroke: color, strokeWidth: width, fill, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  if (kind === 'line') return <line x1={a} y1={b} x2={c} y2={d} {...pen} />;
  if (kind === 'arrow') { const t = Math.atan2(d - b, c - a), s = Math.max(9, width * 4), at = (k: number): string => `${c - s * Math.cos(t + k)} ${d - s * Math.sin(t + k)}`; return <g><line x1={a} y1={b} x2={c} y2={d} {...pen} /><path d={`M${at(0.45)}L${c} ${d}L${at(-0.45)}`} {...pen} fill="none" /></g>; }
  if (kind === 'ellipse') return <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} {...pen} />;
  if (kind === 'dot') return <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} fill={color} />;
  if (kind === 'tick') return <path d={`M${x} ${y + h * 0.55}L${x + w * 0.36} ${y + h * 0.92}L${x + w} ${y + h * 0.08}`} {...pen} fill="none" />;
  if (kind === 'cross') return <path d={`M${x} ${y}L${x + w} ${y + h}M${x + w} ${y}L${x} ${y + h}`} {...pen} fill="none" />;
  return <rect x={x} y={y} width={w} height={h} {...pen} />;
}
