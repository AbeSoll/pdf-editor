// The text being typed: cursor, selection, frame with handles, and a live picture of the words.
import { useEffect, useRef, type PointerEvent as Press } from 'react';
import { drawScale, paint, typed } from './canvas.ts';
import type { Spot } from './Desk.tsx';
import { later, Skipped } from './engine.ts';
import { presses } from './hit.ts';
import { keys } from './Keys.tsx';
import { density } from './PageView.tsx';
import { type, useApp } from './store.ts';
import { useSteady } from './ui.tsx';

const path = (p: readonly number[], z: number): string => { let s = ''; for (let i = 0; i < p.length; i += 2) s += `${i ? 'L' : 'M'}${p[i] * z} ${p[i + 1] * z}`; return `${s}Z`; };

export function TextLayer({ spot, zoom }: { spot: Spot; zoom: number }) {
  const ui = useApp((s) => s.text)!, base = useRef<HTMLCanvasElement>(null), over = useRef<HTMLCanvasElement>(null), changed = ui.changed, steady = useSteady();
  const { page } = spot, scale = drawScale(page.width, page.height, zoom * density()), { step } = ui.below, key = `${page.id}/${page.rev}/${scale}`;
  /** What the picture of the page behind the text shows: for which page and size, and how often other things had made room. */
  const behind = useRef({ key: '', step: -1 }), wanted = useRef(''), late = useRef<ReturnType<typeof setTimeout>>(undefined);
  wanted.current = key;

  // The page without this text, drawn ahead of time so the first key shows at once. When other things make room for the text, it is drawn again.
  useEffect(() => {
    let live = true;
    typed.page = page.id;
    if (behind.current.key !== key) typed.base = null;
    later(20, () => !live, 'textBase', scale).then((p) => {
      const c = base.current;
      if (wanted.current !== key || !p || !c) return;
      paint(c, p); c.dataset.points = String(page.width);
      typed.base = c; behind.current = { key, step: p.step };
      show();
    }, (e) => { if (!(e instanceof Skipped)) console.error(e); });
    return () => { live = false; };
  }, [key, step]); // eslint-disable-line
  useEffect(() => () => { wanted.current = ''; clearTimeout(late.current); }, []);
  // A new zoom needs a new picture of the text.
  useEffect(() => { if (useApp.getState().text?.changed) type(); }, [scale]);

  const show = (hurry = false): void => {
    const t = useApp.getState().text, c = over.current, p = t?.picture;
    clearTimeout(late.current);
    if (!c || !base.current) return;
    const on = !!t?.changed && behind.current.key === wanted.current;
    base.current.style.visibility = on ? 'visible' : 'hidden';
    // Longer text waits a moment for the things below it, so that both are seen to move together.
    if (on && !hurry && behind.current.step < t.below.step) { late.current = setTimeout(() => show(true), 200); return; }
    c.style.visibility = on ? 'visible' : 'hidden';
    if (!on || !p) return;
    paint(c, p);
    const z = useApp.getState().zoom / p.scale;
    Object.assign(c.style, { left: `${p.x * p.scale * z}px`, top: `${p.y * p.scale * z}px`, width: `${p.width * z}px`, height: `${p.height * z}px` });
  };
  useEffect(() => show(), [ui.picture, changed, zoom]); // eslint-disable-line

  // ---- Mouse and finger ----
  const drag = useRef<{ kind: 'mark' | 'move' | 'left' | 'right'; x: number; y: number; unit: 'letter' | 'word' | 'paragraph' } | null>(null);
  const place = (e: Press): [number, number] => { const r = (e.currentTarget as SVGElement).ownerSVGElement!.getBoundingClientRect(); return [(e.clientX - r.left) / zoom, (e.clientY - r.top) / zoom]; };
  const down = (kind: 'mark' | 'move' | 'left' | 'right') => (e: Press): void => {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault(); e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const [x, y] = place(e), n = presses(e), unit = n >= 3 ? 'paragraph' : n === 2 ? 'word' : 'letter';
    drag.current = { kind, x, y, unit };
    if (kind === 'mark') type({ do: 'point', x, y, extend: e.shiftKey, unit });
    keys.focus();
  };
  const move = (e: Press): void => {
    const d = drag.current;
    if (!d) return;
    const [x, y] = place(e);
    if (d.kind === 'mark') { if (Math.hypot(x - d.x, y - d.y) * zoom > 3) type({ do: 'point', x, y, extend: true, unit: d.unit }); return; }
    if (d.kind === 'move') { if (x !== d.x || y !== d.y) type({ do: 'shift', dx: x - d.x, dy: y - d.y }); d.x = x; d.y = y; return; }
    type({ do: 'edge', side: d.kind, x, y });
  };
  const up = (): void => { drag.current = null; keys.focus(); };
  const act = { onPointerMove: move, onPointerUp: up, onPointerCancel: up };

  const b = ui.box, z = zoom, pad = 5, ax = b[2] - b[0], ay = b[3] - b[1], len = Math.hypot(ax, ay) || 1, dx = ax / len, dy = ay / len, bx = b[6] - b[0], by = b[7] - b[1], tall = Math.hypot(bx, by) || 1, ux = bx / tall, uy = by / tall;
  const at = (i: number, sx: number, sy: number): number[] => [b[i * 2] * z + (dx * sx + ux * sy) * pad, b[i * 2 + 1] * z + (dy * sx + uy * sy) * pad];
  const frame = [...at(0, -1, -1), ...at(1, 1, -1), ...at(2, 1, 1), ...at(3, -1, 1)], c = ui.caret, wide = Math.max(1.5, Math.min(3, zoom * 0.9));
  const mid = (i: number, j: number): [number, number] => [(frame[i * 2] + frame[j * 2]) / 2, (frame[i * 2 + 1] + frame[j * 2 + 1]) / 2], [lx, ly] = mid(0, 3), [rx, ry] = mid(1, 2);
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI, gx = frame[0] + dx * 13 + ux * -13, gy = frame[1] + dy * 13 + uy * -13;
  const beyond = ui.below.full ? Math.max(b[5], b[7]) - page.height : 0; // so far the text runs past the end of the page
  return (
    <div className="typing">
      <canvas ref={base} className="paper" style={{ visibility: 'hidden' }} />
      {beyond > 0 && <span className="longer" style={{ height: (beyond + 16) * z }} />}
      <canvas ref={over} className="words" style={{ visibility: 'hidden' }} />
      <svg className="marks" width="100%" height="100%">
        {ui.marks.map((m, i) => <path key={i} d={path(m, z)} className="marked" />)}
        <path d={path(frame, 1)} className="hit" style={{ cursor: 'text' }} onPointerDown={down('mark')} {...act} />
        <path d={path(frame, 1)} className="frame" />
        <g ref={steady}>
          <path d={path(frame, 1)} className="grab" onPointerDown={down('move')} {...act} />
          <g transform={`translate(${gx} ${gy}) rotate(${angle})`} className="mover" onPointerDown={down('move')} {...act} role="button" aria-label="Move this text">
            <rect x={-13} y={-10} width={34} height={20} rx={3} />
            <path d="M-4 0h16M4 -6v12M-1.500 -3.500L-5 0l3.500 3.500M9.500 -3.500L13 0l-3.500 3.500M1.500 -4L4 -6.500l2.500 2.500M1.500 4L4 6.500l2.500 -2.500" />
          </g>
          {[['left', lx, ly], ['right', rx, ry]].map(([side, hx, hy]) => (
            <g key={side as string} transform={`translate(${hx} ${hy}) rotate(${angle})`} className="side" onPointerDown={down(side as 'left' | 'right')} {...act} role="button" aria-label={`Drag the ${side} edge to change the width`}>
              <rect className="big" x={-12} y={-18} width={24} height={36} /><rect className="bar" x={-3} y={-10} width={6} height={20} rx={3} />
            </g>
          ))}
        </g>
        {ui.a === ui.f && <line key={`${ui.f}/${ui.length}`} className="caret" x1={c[0] * z} y1={c[1] * z} x2={c[2] * z} y2={c[3] * z} strokeWidth={wide} />}
      </svg>
    </div>
  );
}
