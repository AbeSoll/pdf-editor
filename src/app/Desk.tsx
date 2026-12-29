// The desk: all pages under each other, scrolling and zooming.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PageInfo } from '../engine/editor.ts';
import { Keys } from './Keys.tsx';
import { PageView } from './PageView.tsx';
import { endText, openFile, pick, set, useApp, view } from './store.ts';

export interface Spot { page: PageInfo; index: number; x: number; y: number; w: number; h: number }
const GAP = 24, SIDE = 28;
export const LOW = 0.15, HIGH = 8;

function spotsOf(pages: readonly PageInfo[], zoom: number, room: number): { list: Spot[]; width: number; height: number } {
  const side = room < 700 ? 12 : SIDE, widest = Math.max(1, ...pages.map((p) => p.width * zoom)), width = Math.max(room, widest + 2 * side);
  let y = GAP;
  const list = pages.map((page, index) => { const w = page.width * zoom, h = page.height * zoom, s = { page, index, x: Math.round((width - w) / 2), y, w, h }; y += Math.round(h) + GAP; return s; });
  return { list, width, height: y + 40 };
}

export function Desk() {
  const pages = useApp((s) => s.doc?.pages), zoom = useApp((s) => s.zoom), fit = useApp((s) => s.fit), panel = useApp((s) => s.panel);
  const box = useRef<HTMLDivElement>(null), [size, setSize] = useState({ w: 0, h: 0 }), [top, setTop] = useState(0), [left, setLeft] = useState(0);
  const { list, width, height } = useMemo(() => spotsOf(pages ?? [], zoom, size.w), [pages, zoom, size.w]);
  const now = useRef({ list, zoom, size });
  now.current = { list, zoom, size };

  useLayoutEffect(() => {
    const el = box.current!, ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // Fit the page to the screen.
  const first = pages?.[0];
  useEffect(() => {
    if (!fit || !size.w || !pages?.length) return;
    const p = pages[Math.min(useApp.getState().current, pages.length - 1)], side = size.w < 700 ? 12 : SIDE;
    const wide = (size.w - 2 * side) / p.width, z = fit === 'width' ? Math.min(wide, size.w < 700 ? 9 : 1.6) : Math.min(wide, (size.h - 2 * GAP) / p.height);
    set({ zoom: Math.max(LOW, Math.min(HIGH, z)) });
  }, [fit, size.w, size.h, first?.width, first?.height, panel]); // eslint-disable-line

  // Keep the same spot in view when the size changes.
  const anchor = useRef<{ x: number; y: number; page: number; px: number; py: number } | null>(null), old = useRef(zoom);
  const hold = useCallback((x: number, y: number): void => {
    const el = box.current!, cx = el.scrollLeft + x, cy = el.scrollTop + y, { list: l, zoom: z } = now.current;
    const s = l.reduce<Spot | null>((a, b) => (b.y <= cy ? b : a), null) ?? l[0];
    if (s) anchor.current = { x, y, page: s.page.id, px: (cx - s.x) / z, py: (cy - s.y) / z };
  }, []);
  useLayoutEffect(() => {
    const el = box.current!, a = anchor.current;
    if (old.current === zoom) return;
    old.current = zoom;
    const s = a && list.find((t) => t.page.id === a.page);
    if (a && s) { el.scrollLeft = s.x + a.px * zoom - a.x; el.scrollTop = s.y + a.py * zoom - a.y; }
    anchor.current = null;
  }, [zoom, list]);
  const zoomTo = useCallback((z: number, x?: number, y?: number): void => {
    const el = box.current;
    if (!el) return;
    hold(x ?? el.clientWidth / 2, y ?? el.clientHeight / 2);
    set({ zoom: Math.max(LOW, Math.min(HIGH, z)), fit: null });
  }, [hold]);
  useEffect(() => { zooming.to = zoomTo; return () => { zooming.to = null; }; }, [zoomTo]);

  useEffect(() => {
    const el = box.current!;
    const wheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomTo(now.current.zoom * Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.006), e.clientX - r.left, e.clientY - r.top);
    };
    // Two fingers on a phone or tablet.
    let start: { d: number; z: number } | null = null;
    const gap = (t: TouchList): number => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const down = (e: TouchEvent): void => { if (e.touches.length === 2) start = { d: gap(e.touches), z: now.current.zoom }; };
    const move = (e: TouchEvent): void => {
      if (!start || e.touches.length !== 2) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomTo(start.z * (gap(e.touches) / start.d), (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left, (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top);
    };
    const up = (e: TouchEvent): void => { if (e.touches.length < 2) start = null; };
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('touchstart', down, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', up); el.addEventListener('touchcancel', up);
    return () => { el.removeEventListener('wheel', wheel); el.removeEventListener('touchstart', down); el.removeEventListener('touchmove', move); el.removeEventListener('touchend', up); el.removeEventListener('touchcancel', up); };
  }, [zoomTo]);

  // Which page is in the middle.
  useEffect(() => {
    const mid = top + size.h * 0.4;
    let i = 0;
    for (const s of list) if (s.y <= mid) i = s.index;
    if (useApp.getState().current !== i) set({ current: i });
  }, [top, size.h, list]);
  useEffect(() => {
    view.middle = (p) => {
      const el = box.current!, s = now.current.list.find((t) => t.page.id === p.id), z = now.current.zoom;
      if (!s) return [p.width / 2, p.height / 2];
      const y0 = Math.max(s.y, el.scrollTop), y1 = Math.min(s.y + s.h, el.scrollTop + el.clientHeight), x0 = Math.max(s.x, el.scrollLeft), x1 = Math.min(s.x + s.w, el.scrollLeft + el.clientWidth);
      return [((x0 + x1) / 2 - s.x) / z, ((y0 + y1) / 2 - s.y) / z];
    };
    view.show = (page, y) => {
      const el = box.current!, s = now.current.list.find((t) => t.page.id === page), z = now.current.zoom;
      if (!s) return;
      const at = y === undefined ? s.y - GAP / 2 : s.y + y * z;
      if (y === undefined || at < el.scrollTop + 60 || at > el.scrollTop + el.clientHeight - 90) el.scrollTo({ top: y === undefined ? at : at - el.clientHeight / 3, behavior: Math.abs(at - el.scrollTop) < 4000 && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto' });
    };
    view.visible = (page) => { const el = box.current!, s = now.current.list.find((t) => t.page.id === page); return !!s && s.y < el.scrollTop + el.clientHeight - 80 && s.y + s.h > el.scrollTop + 80; };
    return () => { view.middle = view.show = view.visible = null; };
  }, []);

  const [drop, setDrop] = useState(false);
  return (
    <div
      ref={box} className={`desk${drop ? ' dropping' : ''}`} tabIndex={-1}
      onClick={(e) => { // beside the pages: done with what was open
        if (e.target !== e.currentTarget && !(e.target as Element).classList.contains('sheets')) return;
        const s = useApp.getState();
        if (s.text) void endText(); else if (s.picked) void pick(0, []);
      }}
      onScroll={(e) => { setTop(e.currentTarget.scrollTop); setLeft(e.currentTarget.scrollLeft); }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrop(true); } }}
      onDragLeave={(e) => { if (e.target === e.currentTarget || !e.currentTarget.contains(e.relatedTarget as Node)) setDrop(false); }}
      onDrop={(e) => { e.preventDefault(); setDrop(false); const f = e.dataTransfer.files[0]; if (f) void openFile(f); }}
    >
      <div className="sheets" style={{ width, height }}>
        {list.map((s) => {
          const far = Math.max(s.y - (top + size.h), top - (s.y + s.h));
          if (far > size.h * 1.2 + 200) return <div key={s.page.id} className="sheet" style={{ left: s.x, top: s.y, width: s.w, height: s.h }} />;
          return <PageView key={s.page.id} spot={s} seen={far < 0} zoom={zoom} window={far < 0 && s.w * s.h > 1e6 ? { x: left - s.x, y: top - s.y, w: size.w, h: size.h } : null} />;
        })}
        <Keys list={list} />
      </div>
    </div>
  );
}

/** Lets buttons and shortcuts change the zoom. */
export const zooming: { to: ((z: number, x?: number, y?: number) => void) | null } = { to: null };
