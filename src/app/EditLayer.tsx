// Picking things up: words open for typing, pictures and shapes can be moved, resized and turned.
import { useEffect, useMemo, useRef, useState, type PointerEvent as Press } from 'react';
import type { ThingView } from '../engine/editor.ts';
import { ID, invert, mul, tx, ty, type Mat } from '../engine/core/matrix.ts';
import { papers } from './canvas.ts';
import type { Spot } from './Desk.tsx';
import { boxOfCorners, hitTest, inBox, presses } from './hit.ts';
import { keys } from './Keys.tsx';
import { closing, endText, get, loadThings, movePicked, pageOf, pick, startText, type, useApp } from './store.ts';
import { useSteady } from './ui.tsx';

const NONE: ThingView[] = [];
const path = (p: readonly number[], z: number): string => { let s = ''; for (let i = 0; i < p.length; i += 2) s += `${i ? 'L' : 'M'}${p[i] * z} ${p[i + 1] * z}`; return `${s}Z`; };
type Grip = 'move' | 'turn' | 0 | 1 | 2 | 3 | 'n' | 'e' | 's' | 'w';
interface Drag { grip: Grip; x: number; y: number; t: Mat; moved: boolean; guides: number[][] }
interface Lasso { x0: number; y0: number; x1: number; y1: number; add: string[] }

export function EditLayer({ spot, zoom, drawn }: { spot: Spot; zoom: number; drawn: number }) {
  const { page } = spot, things = useApp((s) => s.things[page.rev]) ?? NONE, picked = useApp((s) => (s.picked?.page === page.id ? s.picked.ids : null)), typing = useApp((s) => !!s.text);
  const [mouse, setMouse] = useState<[number, number] | null>(null), [drag, setDrag] = useState<Drag | null>(null), [lasso, setLasso] = useState<Lasso | null>(null), svg = useRef<SVGSVGElement>(null);
  const live = useRef<Drag | null>(null), press = useRef<{ x: number; y: number; touch: boolean; text: boolean; deep: boolean; frame: boolean; id: number } | null>(null), settle = useRef(0), waiting = useRef<(() => void)[]>([]);
  /** The button or finger that is down. Getting the page ready can take longer than a quick click. */
  const held = useRef<{ lifted: boolean; gone: boolean } | null>(null);
  const chosen = useMemo(() => (picked ? things.filter((t) => picked.includes(t.id)) : NONE), [picked, things]);
  const near = (touch: boolean): number => (touch ? 10 : 4) / zoom;
  const place = (e: { clientX: number; clientY: number }): [number, number] => { const r = svg.current!.getBoundingClientRect(); return [(e.clientX - r.left) / zoom, (e.clientY - r.top) / zoom]; };

  // ---- The box around what is selected ----
  const box = useMemo((): number[] | null => {
    if (!chosen.length) return null;
    if (chosen.length === 1) return chosen[0].corners;
    const b = chosen.map((t) => boxOfCorners(t.corners)), x0 = Math.min(...b.map((v) => v[0])), y0 = Math.min(...b.map((v) => v[1])), x1 = Math.max(...b.map((v) => v[2])), y1 = Math.max(...b.map((v) => v[3]));
    return [x0, y0, x1, y0, x1, y1, x0, y1];
  }, [chosen]);
  const words = chosen.some((t) => t.kind === 'text');

  const down = async (e: Press): Promise<void> => {
    if (e.button !== 0) return;
    if (!e.isPrimary) { cancel(); return; } // a second finger: zooming
    const touch = e.pointerType === 'touch', [x, y] = place(e), svgEl = svg.current!, pointer = e.pointerId, shift = e.shiftKey, deep = presses(e) > 1;
    if (touch) { press.current = { x, y, touch, text: false, deep, frame: false, id: pointer }; return; } // a finger may want to scroll: decide when it is lifted
    e.preventDefault();
    press.current = null;
    const mine = { lifted: false, gone: false };
    held.current = mine;
    const hit = ready() ? found(x, y, false, deep) : await foundLater(x, y, false, deep);
    if (held.current !== mine || mine.gone) return; // clicked again meanwhile
    if (mine.lifted) { choose(hit, x, y, shift, deep); return; }
    press.current = { x, y, touch, text: false, deep, frame: false, id: pointer };
    try { svgEl.setPointerCapture(pointer); } catch { /* the button is already up again */ }
    choose(hit, x, y, shift, deep);
    if (!hit) setLasso({ x0: x, y0: y, x1: x, y1: y, add: shift && get().picked?.page === page.id ? get().picked!.ids : [] });
    else if (hit.kind !== 'text' || !hit.editable) start('move', x, y);
  };
  const ready = (): boolean => !settle.current && !get().text && !closing() && !!get().things[pageOf(page.id)?.rev ?? 0];
  const found = (x: number, y: number, touch: boolean, deep: boolean): ThingView | null => hitTest(get().things[pageOf(page.id)?.rev ?? 0] ?? NONE, x, y, near(touch), deep);
  /** What lies at a place, once a move is finished, typed text is part of the page and the page has been read. */
  const foundLater = async (x: number, y: number, touch: boolean, deep: boolean): Promise<ThingView | null> => {
    if (settle.current) await new Promise<void>((done) => waiting.current.push(done));
    await endText();
    const now = pageOf(page.id);
    if (now) await loadThings(page.id, now.rev);
    return found(x, y, touch, deep);
  };
  const choose = (hit: ThingView | null, x: number, y: number, shift: boolean, deep: boolean, alone = false): void => {
    const mine = get().picked?.page === page.id ? get().picked!.ids : [];
    if (!hit) { if (!shift && get().picked) void pick(page.id, []); return; }
    if (shift) { void pick(page.id, mine.includes(hit.id) ? mine.filter((i) => i !== hit.id) : [...mine, hit.id]); return; }
    if (hit.kind === 'text' && hit.editable) { if (press.current) press.current.text = true; keys.focus(); void startText(page.id, hit.id, x, y, deep ? 'word' : 'letter'); return; }
    if (!mine.includes(hit.id) || (alone && mine.length > 1)) void pick(page.id, [hit.id]);
  };
  const start = (grip: Grip, x: number, y: number): void => { live.current = { grip, x, y, t: ID, moved: false, guides: [] }; };

  const move = (e: Press): void => {
    const [x, y] = place(e), p = press.current, d = live.current;
    if (!e.buttons && p && e.pointerType === 'mouse') { cancel(); return; } // let go outside the window
    if (!e.buttons && !p) { setMouse(e.pointerType === 'touch' ? null : [x, y]); return; }
    if (p?.text) { if (Math.hypot(x - p.x, y - p.y) * zoom > 4) type({ do: 'point', x, y, extend: true, unit: 'letter' }); return; }
    if (d) {
      if (!d.moved && Math.hypot(x - d.x, y - d.y) * zoom < 3) return;
      const now = get().picked?.page === page.id ? things.filter((t) => get().picked!.ids.includes(t.id)) : NONE;
      if (!now.length) return;
      live.current = { ...d, moved: true, ...transform(d, x, y, e.shiftKey, now) };
      setDrag(live.current);
      return;
    }
    if (lasso) setLasso({ ...lasso, x1: x, y1: y });
  };
  const transform = (d: Drag, x: number, y: number, shift: boolean, now: ThingView[]): Pick<Drag, 't' | 'guides'> => {
    const c = now.length === 1 ? now[0].corners : (box ?? now[0].corners), dx = x - d.x, dy = y - d.y;
    if (d.grip === 'move') {
      let mx = shift && Math.abs(dy) > Math.abs(dx) ? 0 : dx, my = shift && Math.abs(dx) >= Math.abs(dy) ? 0 : dy;
      const guides: number[][] = [];
      if (!shift) { const s = snap(boxOfCorners(c), mx, my, things.filter((t) => !now.includes(t) && !t.back && !t.hidden), page.width, page.height, 5 / zoom); mx = s.dx; my = s.dy; guides.push(...s.guides); }
      return { t: [1, 0, 0, 1, mx, my], guides };
    }
    const cx = (c[0] + c[4]) / 2, cy = (c[1] + c[5]) / 2;
    if (d.grip === 'turn') {
      let a = Math.atan2(y - cy, x - cx) - Math.atan2(d.y - cy, d.x - cx);
      const step = shift ? Math.PI / 12 : Math.PI / 2, round = Math.round(a / step) * step;
      if (shift || Math.abs(a - round) < 0.05) a = round;
      const k = Math.cos(a), s = Math.sin(a);
      return { t: mul(mul([1, 0, 0, 1, -cx, -cy], [k, s, -s, k, 0, 0]), [1, 0, 0, 1, cx, cy]), guides: [] };
    }
    // Resizing: the opposite corner or side stays where it is.
    const ux = c[2] - c[0], uy = c[3] - c[1], vx = c[6] - c[0], vy = c[7] - c[1], w = Math.hypot(ux, uy) || 1e-3, h = Math.hypot(vx, vy) || 1e-3, cos = ux / w, sin = uy / w, flip = ux * vy - uy * vx < 0 ? -1 : 1;
    const along = (dx * cos + dy * sin), down2 = (-dx * sin + dy * cos) * flip, g = d.grip;
    let sx = 1, sy = 1, ax = cx, ay = cy;
    if (typeof g === 'number') {
      const left = g === 0 || g === 3, top = g < 2, o = (g + 2) % 4;
      sx = (w + (left ? -along : along)) / w; sy = (h + (top ? -down2 : down2)) / h;
      ax = c[o * 2]; ay = c[o * 2 + 1];
      if (words || !shift) { const k = w * h > 0.01 && w > 1 && h > 1 ? (sx * w * w + sy * h * h) / (w * w + h * h) : w > h ? sx : sy; sx = sy = k; }
    } else if (g === 'e' || g === 'w') { sx = (w + (g === 'w' ? -along : along)) / w; const s = g === 'w' ? 2 : 0; ax = (c[s] + c[g === 'w' ? 4 : 6]) / 2; ay = (c[s + 1] + c[g === 'w' ? 5 : 7]) / 2; } else { sy = (h + (g === 'n' ? -down2 : down2)) / h; const s = g === 'n' ? 6 : 0; ax = (c[s] + c[g === 'n' ? 4 : 2]) / 2; ay = (c[s + 1] + c[g === 'n' ? 5 : 3]) / 2; }
    const least = 4 / zoom; sx = Math.max(least / Math.max(w, least), sx); sy = Math.max(least / Math.max(h, least), sy);
    if (words) sx = sy = Math.max(sx, sy, 0.05);
    const own: Mat = [cos, sin, -sin * flip, cos * flip, 0, 0]; // along the box's own edges
    return { t: mul(mul(mul(mul([1, 0, 0, 1, -ax, -ay], invert(own) ?? ID), [sx, 0, 0, sy, 0, 0]), own), [1, 0, 0, 1, ax, ay]), guides: [] };
  };

  const up = async (e: Press): Promise<void> => {
    const p = press.current, d = live.current;
    press.current = null; live.current = null;
    if (held.current) held.current.lifted = true;
    if (d?.moved) {
      settle.current = page.rev;
      const before = page.rev;
      await movePicked(d.t);
      if (pageOf(page.id)?.rev === before) rest();
      return;
    }
    if (lasso) {
      const b = [Math.min(lasso.x0, lasso.x1), Math.min(lasso.y0, lasso.y1), Math.max(lasso.x0, lasso.x1), Math.max(lasso.y0, lasso.y1)];
      setLasso(null);
      if ((b[2] - b[0] + b[3] - b[1]) * zoom > 8) void pick(page.id, [...new Set([...lasso.add, ...inBox(things, b).map((t) => t.id)])]);
      return;
    }
    if (p?.frame) { if (d?.grip === 'move') choose(found(p.x, p.y, p.touch, p.deep), p.x, p.y, e.shiftKey, p.deep, true); return; } // clicked inside the frame, nothing moved
    if (!p?.touch) return;
    const [x, y] = place(e);
    if (Math.hypot(x - p.x, y - p.y) * zoom >= 10) return;
    const words = (t: ThingView | null): boolean => t?.kind === 'text' && t.editable;
    let hit = found(p.x, p.y, true, p.deep);
    if (!ready()) {
      if (words(hit)) { keys.hold = true; keys.focus(); } // so that the keyboard of a phone stays open
      hit = await foundLater(p.x, p.y, true, p.deep);
      keys.hold = false;
      if (!words(hit)) keys.field?.blur();
    }
    choose(hit, p.x, p.y, false, p.deep);
  };
  const cancel = (): void => { if (held.current) held.current.gone = true; press.current = null; live.current = null; setLasso(null); if (!settle.current) setDrag(null); };
  // Moved things stay visible in their new place until the page is drawn again.
  const rest = (): void => { settle.current = 0; setDrag(null); for (const go of waiting.current.splice(0)) go(); };
  useEffect(() => { if (settle.current && drawn === page.rev && drawn !== settle.current) rest(); }, [drawn, page.rev]); // eslint-disable-line
  useEffect(() => { if (!settle.current) return; const t = setTimeout(rest, 2500); return () => clearTimeout(t); }, [drag, page.rev]); // eslint-disable-line

  const under = !typing && !drag && !lasso && mouse ? hitTest(things, mouse[0], mouse[1], near(false)) : null, hover = under && !chosen.includes(under) ? under : null, z = zoom;
  const t = drag?.t ?? ID, moved = box ? [0, 2, 4, 6].flatMap((i) => [tx(t, box[i], box[i + 1]), ty(t, box[i], box[i + 1])]) : null;
  return (
    <div className="editing">
      {drag && box && <Ghost page={page.id} box={box} t={t} zoom={z} />}
      <svg
        ref={svg} className="marks" width="100%" height="100%" style={{ cursor: hover ? (hover.kind === 'text' && hover.editable ? 'text' : 'move') : undefined }}
        onPointerDown={(e) => void down(e)} onPointerMove={move} onPointerUp={(e) => void up(e)} onPointerCancel={cancel} onPointerLeave={() => setMouse(null)}
      >
        {hover && <path d={path(hover.corners, z)} className="hover" />}
        {drag?.guides.map((g, i) => <line key={i} className="guide" x1={g[0] * z} y1={g[1] * z} x2={g[2] * z} y2={g[3] * z} />)}
        {!drag && chosen.length > 1 && chosen.map((c) => <path key={c.id} d={path(c.corners, z)} className="member" />)}
        {moved && !typing && <Handles c={moved} z={z} words={words} busy={!!drag} onDown={(g, e) => {
          if (e.button !== 0 || !e.isPrimary || settle.current) return;
          e.preventDefault(); e.stopPropagation();
          svg.current!.setPointerCapture(e.pointerId);
          const [x, y] = place(e);
          press.current = { x, y, touch: e.pointerType === 'touch', text: false, deep: presses(e) > 1, frame: true, id: e.pointerId };
          start(g, x, y);
        }} />}
        {lasso && <rect className="lasso" x={Math.min(lasso.x0, lasso.x1) * z} y={Math.min(lasso.y0, lasso.y1) * z} width={Math.abs(lasso.x1 - lasso.x0) * z} height={Math.abs(lasso.y1 - lasso.y0) * z} />}
      </svg>
    </div>
  );
}

function Handles({ c, z, words, busy, onDown }: { c: number[]; z: number; words: boolean; busy: boolean; onDown: (g: Grip, e: Press) => void }) {
  const steady = useSteady(), p = c.map((v) => v * z), w = Math.hypot(p[2] - p[0], p[3] - p[1]), h = Math.hypot(p[6] - p[0], p[7] - p[1]), a = (Math.atan2(p[3] - p[1], p[2] - p[0]) * 180) / Math.PI;
  const mid = (i: number, j: number): [number, number] => [(p[i * 2] + p[j * 2]) / 2, (p[i * 2 + 1] + p[j * 2 + 1]) / 2], n = mid(0, 1), up = h > 0.5 ? [(p[0] - p[6]) / h, (p[1] - p[7]) / h] : [(p[3] - p[1]) / (w || 1), -(p[2] - p[0]) / (w || 1)];
  const sides: [Grip, [number, number]][] = [['n', n], ['e', mid(1, 2)], ['s', mid(2, 3)], ['w', mid(3, 0)]], turn = [n[0] + up[0] * 30, n[1] + up[1] * 30];
  const arrows = (deg: number): string => ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][(((Math.round((a + deg) / 45) % 4) + 4) % 4)];
  return (
    <g ref={steady} className="handles">
      <path d={path(c, z)} className="grabbox" style={{ cursor: 'move' }} onPointerDown={(e) => onDown('move', e)} />
      <path d={path(c, z)} className="picked" />
      {!busy && <>
        <line className="stalk" x1={n[0]} y1={n[1]} x2={turn[0]} y2={turn[1]} />
        <g className="knob" style={{ cursor: 'grab' }} onPointerDown={(e) => onDown('turn', e)}><circle className="big" cx={turn[0]} cy={turn[1]} r={16} /><circle cx={turn[0]} cy={turn[1]} r={6.5} /></g>
        {!words && sides.map(([g, [x, y]]) => ((g === 'n' || g === 's' ? w : h) > 34 ? <g key={g as string} className="knob" style={{ cursor: arrows(g === 'n' || g === 's' ? 90 : 0) }} onPointerDown={(e) => onDown(g, e)}><rect className="big" x={x - 11} y={y - 11} width={22} height={22} /><rect x={x - 4} y={y - 4} width={8} height={8} transform={`rotate(${a} ${x} ${y})`} /></g> : null))}
        {([0, 1, 2, 3] as const).map((i) => <g key={i} className="knob" style={{ cursor: arrows(i % 2 ? -45 : 45) }} onPointerDown={(e) => onDown(i, e)}><rect className="big" x={p[i * 2] - 12} y={p[i * 2 + 1] - 12} width={24} height={24} /><rect x={p[i * 2] - 5.5} y={p[i * 2 + 1] - 5.5} width={11} height={11} transform={`rotate(${a} ${p[i * 2]} ${p[i * 2 + 1]})`} /></g>)}
      </>}
    </g>
  );
}

/** A copy of the picture of the things, following the mouse. */
function Ghost({ page, box, t, zoom }: { page: number; box: number[]; t: Mat; zoom: number }) {
  const ref = useRef<HTMLCanvasElement>(null), [x0, y0, x1, y1] = boxOfCorners(box), pad = 2 / zoom, x = x0 - pad, y = y0 - pad, w = x1 - x0 + 2 * pad, h = y1 - y0 + 2 * pad;
  useEffect(() => {
    const paper = papers.get(page), c = ref.current!, points = Number(paper?.parentElement?.clientWidth ?? 0) / zoom;
    if (!paper || !points) return;
    const k = paper.width / points;
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    const g = c.getContext('2d')!;
    // Only what lies inside the frame, also when that is turned.
    g.beginPath();
    for (let i = 0; i < 8; i += 2) g[i ? 'lineTo' : 'moveTo']((box[i] - x) * k + (box[i] > x0 + w / 2 ? 1 : -1), (box[i + 1] - y) * k + (box[i + 1] > y0 + h / 2 ? 1 : -1));
    g.closePath(); g.clip();
    g.drawImage(paper, -x * k, -y * k);
  }, []); // eslint-disable-line
  return <canvas ref={ref} className="ghost" style={{ left: 0, top: 0, width: w * zoom, height: h * zoom, transform: `matrix(${t[0]},${t[1]},${t[2]},${t[3]},${t[4] * zoom},${t[5] * zoom}) translate(${x * zoom}px,${y * zoom}px)` }} />;
}

/** Lines things up with their neighbours and with the middle of the page. */
function snap(b: readonly number[], dx: number, dy: number, others: ThingView[], w: number, h: number, near: number): { dx: number; dy: number; guides: number[][] } {
  const xs: [number, number, number][] = [[w / 2, 0, h]], ys: [number, number, number][] = [[h / 2, 0, w]];
  for (const o of others.slice(0, 400)) { const [x0, y0, x1, y1] = boxOfCorners(o.corners); xs.push([x0, y0, y1], [(x0 + x1) / 2, y0, y1], [x1, y0, y1]); ys.push([y0, x0, x1], [(y0 + y1) / 2, x0, x1], [y1, x0, x1]); }
  const best = (at: number[], list: [number, number, number][]): { d: number; line: [number, number, number] } | null => { let r: { d: number; line: [number, number, number] } | null = null; for (const l of list) for (const a of at) { const d = l[0] - a; if (Math.abs(d) < near && (!r || Math.abs(d) < Math.abs(r.d))) r = { d, line: l }; } return r; };
  const x = best([b[0] + dx, (b[0] + b[2]) / 2 + dx, b[2] + dx], xs), y = best([b[1] + dy, (b[1] + b[3]) / 2 + dy, b[3] + dy], ys), nx = dx + (x?.d ?? 0), ny = dy + (y?.d ?? 0), guides: number[][] = [];
  if (x) guides.push([x.line[0], Math.min(x.line[1], b[1] + ny), x.line[0], Math.max(x.line[2], b[3] + ny)]);
  if (y) guides.push([Math.min(y.line[1], b[0] + nx), y.line[0], Math.max(y.line[2], b[2] + nx), y.line[0]]);
  return { dx: nx, dy: ny, guides };
}
