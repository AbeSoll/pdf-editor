// Finding words, and writing others in their place.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, CaseSensitive, X } from 'lucide-react';
import type { PageInfo } from '../engine/editor.ts';
import { foundList, get, replaceEverywhere, replaceFound, search, set, stepFound, useApp } from './store.ts';
import { Tool } from './ui.tsx';

/** Opens the bar, or goes back to it. Words that are selected in a text are looked for right away. */
export function openFind(words?: string): void {
  const w = words?.trim();
  if (w && !w.includes('\n') && w.length < 80) void search(w);
  set({ finding: true });
  const f = document.getElementById('find') as HTMLInputElement | null;
  f?.focus(); f?.select();
}

export function FindBar() {
  const { query, exact, hits, at, busy } = useApp((s) => s.find), pages = useApp((s) => s.doc!.pages), readOnly = useApp((s) => s.readOnly), [say, setSay] = useState(query), [words, setWords] = useState('');
  const field = useRef<HTMLInputElement>(null), wait = useRef<ReturnType<typeof setTimeout>>(undefined);
  const list = useMemo(() => foundList(pages, hits), [pages, hits]), n = at ? list.findIndex(([p, k]) => p === at[0] && k === at[1]) + 1 : 0;
  useEffect(() => { void search(); }, [pages]);
  useEffect(() => { setSay(query); }, [query]);
  useEffect(() => { field.current?.focus(); field.current?.select(); return () => clearTimeout(wait.current); }, []);
  const look = (v: string): void => { setSay(v); clearTimeout(wait.current); wait.current = setTimeout(() => void search(v), 220); };
  const now = (): boolean => { if (say === get().find.query) return true; clearTimeout(wait.current); void search(say); return false; };
  const close = (): void => set({ finding: false });
  const count = !say.trim() ? '' : list.length ? `${n || '–'} of ${list.length}${busy ? '…' : ''}` : busy || say !== query ? 'Looking…' : 'Not found';
  return (
    <div className="finder" role="search" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }}>
      <form onSubmit={(e) => { e.preventDefault(); if (now()) stepFound(1); }}>
        <input ref={field} id="find" type="text" aria-label="Find" placeholder="Find" value={say} autoComplete="off" spellCheck={false} onChange={(e) => look(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); if (now()) stepFound(-1); } }} />
        <span className="count" role="status">{count}</span>
        <Tool icon={<ArrowUp size={18} />} label="The one before" disabled={!list.length} onClick={() => stepFound(-1)} />
        <Tool icon={<ArrowDown size={18} />} label="The next one" disabled={!list.length} onClick={() => stepFound(1)} />
        <Tool icon={<CaseSensitive size={22} />} label="Capital letters matter" on={exact} onClick={() => void search(say, !exact)} />
      </form>
      {!readOnly && (
        <form onSubmit={(e) => { e.preventDefault(); if (now()) void replaceFound(words); }}>
          <input id="replace" type="text" aria-label="New words" placeholder="Replace with" value={words} autoComplete="off" onChange={(e) => setWords(e.target.value)} />
          <button type="submit" className="btn wide line" disabled={!list.length}>Replace</button>
          <button type="button" className="btn wide line" disabled={!list.length || busy || say !== query} onClick={() => void replaceEverywhere(words)}>Replace all</button>
        </form>
      )}
      <Tool icon={<X size={18} />} label="Close find" className="shut" onClick={close} />
    </div>
  );
}

/** Shows the found words on a page. */
export function Hits({ page, zoom }: { page: PageInfo; zoom: number }) {
  const list = useApp((s) => (s.finding ? s.find.hits[page.rev] : undefined)), at = useApp((s) => (s.find.at?.[0] === page.id ? s.find.at[1] : -1));
  if (!list?.length) return null;
  return (
    <svg className="hits" width={page.width * zoom} height={page.height * zoom} aria-hidden="true">
      {list.map((h, n) => h.areas.map((a, i) => <polygon key={`${n}-${i}`} className={n === at ? 'now' : undefined} points={a.map((v) => v * zoom).join(' ')} />))}
    </svg>
  );
}
