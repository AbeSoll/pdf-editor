// One page on the desk: its picture, and whatever is being done on it.
import { useEffect, useRef, useState } from 'react';
import { drawScale, MOST, paint, papers } from './canvas.ts';
import type { Spot } from './Desk.tsx';
import { EditLayer } from './EditLayer.tsx';
import { later, Skipped } from './engine.ts';
import { FieldLayer } from './FieldLayer.tsx';
import { Hits } from './FindBar.tsx';
import { InkLayer } from './InkLayer.tsx';
import { loadThings, useApp } from './store.ts';
import { TextLayer } from './TextLayer.tsx';

interface Window { x: number; y: number; w: number; h: number }
export const density = (): number => Math.min(3, window.devicePixelRatio || 1);

export function PageView({ spot, seen, zoom, window: win }: { spot: Spot; seen: boolean; zoom: number; window: Window | null }) {
  const { page, x, y, w, h } = spot, canvas = useRef<HTMLCanvasElement>(null), [drawn, setDrawn] = useState({ rev: 0, scale: 0 });
  const tool = useApp((s) => s.tool), typing = useApp((s) => s.text?.page === page.id), readOnly = useApp((s) => s.readOnly);
  const wanted = drawScale(page.width, page.height, zoom * density());

  useEffect(() => { const c = canvas.current!; papers.set(page.id, c); return () => { papers.delete(page.id); }; }, [page.id]);
  useEffect(() => {
    if (drawn.rev === page.rev && Math.abs(drawn.scale - wanted) < 1e-3 * wanted) return;
    let live = true;
    const go = (): void => {
      later(seen ? 8 : 3, () => !live, 'draw', page.id, page.rev, wanted).then((p) => {
        if (!live || !p || !canvas.current) return;
        paint(canvas.current, p);
        setDrawn({ rev: page.rev, scale: wanted });
      }, (e) => { if (!(e instanceof Skipped)) console.error(e); });
    };
    // While zooming, wait until it stops; the old picture is stretched meanwhile.
    const t = drawn.rev === page.rev ? setTimeout(go, 140) : (go(), undefined);
    return () => { live = false; clearTimeout(t); };
  }, [page.id, page.rev, wanted, seen]); // eslint-disable-line
  useEffect(() => { if (seen && !readOnly) void loadThings(page.id, page.rev); }, [seen, page.id, page.rev, readOnly]);

  return (
    <div className="sheet" style={{ left: x, top: y, width: w, height: h }} data-page={page.id}>
      <canvas ref={canvas} className="paper" />
      {win && w * h * density() ** 2 > MOST && !typing && <Sharp page={page.id} rev={page.rev} scale={zoom * density()} zoom={zoom} win={win} w={w} h={h} />}
      {!readOnly && (tool === 'edit' ? <EditLayer spot={spot} zoom={zoom} drawn={drawn.rev} /> : <InkLayer spot={spot} zoom={zoom} drawn={drawn.rev} />)}
      {!readOnly && tool === 'edit' && <FieldLayer spot={spot} zoom={zoom} drawn={drawn.rev} />}
      {typing ? <TextLayer spot={spot} zoom={zoom} /> : <Hits page={page} zoom={zoom} />}
      {!drawn.rev && <span className="wait" aria-hidden="true" />}
    </div>
  );
}

/** The visible part of a page at full sharpness, for when it is enlarged a lot. */
function Sharp({ page, rev, scale, zoom, win, w, h }: { page: number; rev: number; scale: number; zoom: number; win: Window; w: number; h: number }) {
  const canvas = useRef<HTMLCanvasElement>(null), [at, setAt] = useState<{ key: string; x: number; y: number; w: number; h: number; zoom: number } | null>(null);
  const x0 = Math.max(0, Math.floor(win.x)), y0 = Math.max(0, Math.floor(win.y)), x1 = Math.min(w, win.x + win.w), y1 = Math.min(h, win.y + win.h), key = `${rev}/${scale}/${x0}/${y0}/${x1}/${y1}`;
  useEffect(() => {
    if (x1 <= x0 || y1 <= y0) return;
    let live = true;
    const t = setTimeout(() => {
      const d = density(), region = { x: Math.round(x0 * d), y: Math.round(y0 * d), width: Math.round((x1 - x0) * d), height: Math.round((y1 - y0) * d) };
      later(7, () => !live, 'draw', page, rev, scale, region).then((p) => { if (live && p && canvas.current) { paint(canvas.current, p); setAt({ key, x: x0, y: y0, w: x1 - x0, h: y1 - y0, zoom }); } }, () => undefined);
    }, 120);
    return () => { live = false; clearTimeout(t); };
  }, [key]); // eslint-disable-line
  const k = at ? zoom / at.zoom : 1, fresh = at?.key.startsWith(`${rev}/`);
  return <canvas ref={canvas} className="sharp" style={at && fresh ? { left: at.x * k, top: at.y * k, width: at.w * k, height: at.h * k } : { display: 'none' }} />;
}
