// Small pictures of all pages: click to go there, drag to put them in another order.
import { useEffect, useRef, useState, type PointerEvent as Press } from 'react';
import { FileInput, ImagePlus, Plus, SquarePlus } from 'lucide-react';
import type { PageInfo } from '../engine/editor.ts';
import { paint } from './canvas.ts';
import { later } from './engine.ts';
import { pickFiles } from './files.ts';
import { addBlankPage, addPages, movePagesTo, pickPages, useApp, view } from './store.ts';
import { Pop } from './ui.tsx';

const WIDE = 132;

export function PagesPanel() {
  const pages = useApp((s) => s.doc!.pages), current = useApp((s) => s.current), chosen = useApp((s) => s.pagesPicked), locked = useApp((s) => s.readOnly);
  const list = useRef<HTMLOListElement>(null), [drop, setDrop] = useState<number | null>(null), [lifted, setLifted] = useState<number[]>([]), press = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null), last = useRef(0);
  useEffect(() => { if (!press.current?.moved) list.current?.children[current]?.scrollIntoView({ block: 'nearest' }); }, [current]);

  /** The gap between two pages that is closest to the mouse. */
  const gapAt = (y: number): number => { const items = [...(list.current?.children ?? [])]; for (let i = 0; i < items.length; i++) { const r = items[i].getBoundingClientRect(); if (y < r.top + r.height / 2) return i; } return items.length; };
  const choose = (id: number, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): void => {
    const at = pages.findIndex((p) => p.id === id);
    if (e.shiftKey && chosen.length) { const from = pages.findIndex((p) => p.id === last.current); pickPages(pages.slice(Math.min(at, from), Math.max(at, from) + 1).map((p) => p.id)); return; }
    last.current = id;
    if (e.ctrlKey || e.metaKey) { pickPages(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]); return; }
    pickPages([id]);
    view.show?.(id);
  };
  const down = (e: Press, id: number): void => { if (e.button === 0 && e.pointerType === 'mouse' && !locked) press.current = { id, x: e.clientX, y: e.clientY, moved: false }; };
  const move = (e: Press): void => {
    const p = press.current;
    if (!p) return;
    if (!p.moved) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6) return;
      p.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      setLifted(chosen.includes(p.id) ? chosen : [p.id]);
    }
    const box = list.current!.parentElement!, r = box.getBoundingClientRect();
    if (e.clientY < r.top + 50) box.scrollTop -= 12; else if (e.clientY > r.bottom - 50) box.scrollTop += 12;
    setDrop(gapAt(e.clientY));
  };
  const up = (): void => {
    const p = press.current;
    if (p?.moved && drop !== null) { void movePagesTo(lifted, pages[drop]?.id ?? null); skip.current = true; setTimeout(() => { skip.current = false; }, 0); }
    press.current = null; setDrop(null); setLifted([]);
  };
  const skip = useRef(false);
  const outside = (e: React.DragEvent): boolean => e.dataTransfer.types.includes('Files') && !locked;
  return (
    <aside className="pages" aria-label="Pages"
      onDragOver={(e) => { if (outside(e)) { e.preventDefault(); e.stopPropagation(); setDrop(gapAt(e.clientY)); } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(null); }}
      onDrop={(e) => { if (!outside(e)) return; e.preventDefault(); e.stopPropagation(); const at = gapAt(e.clientY); setDrop(null); void addPages([...e.dataTransfer.files], pages[at - 1]?.id ?? null); }}>
      {!locked && <div className="add"><AddMenu /></div>}
      <ol ref={list} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { press.current = null; setDrop(null); setLifted([]); }}>
        {pages.map((p, i) => (
          <li key={p.id} className={`${drop === i ? 'drop' : ''}${drop === pages.length && i === pages.length - 1 ? 'drop-after' : ''}${lifted.includes(p.id) ? ' lifted' : ''}`}>
            <button type="button" className={`thumb${i === current ? ' on' : ''}${chosen.includes(p.id) ? ' chosen' : ''}`} aria-current={i === current ? 'page' : undefined} aria-pressed={chosen.includes(p.id)} aria-label={`Page ${i + 1}`}
              onPointerDown={(e) => down(e, p.id)} onClick={(e) => { if (!skip.current) choose(p.id, e); }}><Thumb page={p} /><span>{i + 1}</span></button>
          </li>
        ))}
      </ol>
    </aside>
  );
}

/** New pages go behind the picked one, or behind the page on the screen. */
function AddMenu() {
  const from = (accept: string) => async (): Promise<void> => { const f = await pickFiles(accept, true); if (f.length) await addPages(f); };
  return (
    <Pop label="Add pages" className="full" button={<><Plus size={18} /><span>Add pages</span></>}>
      {(close) => (
        <div className="menu">
          {([['An empty page', SquarePlus, addBlankPage], ['Pages from another PDF', FileInput, from('application/pdf,.pdf')], ['A picture as a page', ImagePlus, from('image/*')]] as const).map(([name, Icon, go]) => <button key={name} type="button" className="btn wide" onClick={() => { close(); void go(); }}><Icon size={18} /><span>{name}</span></button>)}
        </div>
      )}
    </Pop>
  );
}

function Thumb({ page }: { page: PageInfo }) {
  const ref = useRef<HTMLCanvasElement>(null), [seen, setSeen] = useState(false), h = Math.min(200, (WIDE * page.height) / page.width), w = (h * page.width) / page.height;
  useEffect(() => { const o = new IntersectionObserver(([e]) => setSeen(e.isIntersecting), { rootMargin: '400px' }); o.observe(ref.current!); return () => o.disconnect(); }, []);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    if (!seen) { c.width = c.height = 1; return; } // hundreds of pages would need too much memory
    let live = true;
    later(1, () => !live, 'draw', page.id, page.rev, (w / page.width) * Math.min(2, devicePixelRatio || 1)).then((p) => { if (live && p) paint(c, p); }, () => undefined);
    return () => { live = false; };
  }, [seen, page.id, page.rev, w, page.width]);
  return <canvas ref={ref} style={{ width: w, height: h }} />;
}
