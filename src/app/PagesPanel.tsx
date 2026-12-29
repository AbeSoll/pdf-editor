// Small pictures of all pages.
import { useEffect, useRef, useState } from 'react';
import type { PageInfo } from '../engine/editor.ts';
import { paint } from './canvas.ts';
import { later } from './engine.ts';
import { useApp, view } from './store.ts';

const WIDE = 132;

export function PagesPanel() {
  const pages = useApp((s) => s.doc!.pages), current = useApp((s) => s.current), list = useRef<HTMLOListElement>(null);
  useEffect(() => { list.current?.children[current]?.scrollIntoView({ block: 'nearest' }); }, [current]);
  return (
    <aside className="pages" aria-label="Pages">
      <ol ref={list}>
        {pages.map((p, i) => (
          <li key={p.id}><button type="button" className={`thumb${i === current ? ' on' : ''}`} aria-current={i === current ? 'page' : undefined} onClick={() => view.show?.(p.id)}><Thumb page={p} /><span>{i + 1}</span></button></li>
        ))}
      </ol>
    </aside>
  );
}

function Thumb({ page }: { page: PageInfo }) {
  const ref = useRef<HTMLCanvasElement>(null), [seen, setSeen] = useState(false), h = Math.min(220, (WIDE * page.height) / page.width), w = (h * page.width) / page.height;
  useEffect(() => { const o = new IntersectionObserver(([e]) => setSeen(e.isIntersecting), { rootMargin: '300px' }); o.observe(ref.current!); return () => o.disconnect(); }, []);
  useEffect(() => {
    if (!seen) return;
    let live = true;
    later(1, () => !live, 'draw', page.id, page.rev, (w / page.width) * Math.min(2, devicePixelRatio || 1)).then((p) => { if (live && p && ref.current) paint(ref.current, p); }, () => undefined);
    return () => { live = false; };
  }, [seen, page.id, page.rev, w, page.width]);
  return <canvas ref={ref} style={{ width: w, height: h }} />;
}
