// The whole window: title bar, tools, options, pages, and the messages on top.
import { useEffect, useRef } from 'react';
import { Minus, PanelLeft, Plus, X } from 'lucide-react';
import { Desk, zooming } from './Desk.tsx';
import { Dialogs } from './Dialogs.tsx';
import { obey, startFile, useWindow } from './desktop-window.ts';
import { warmUp } from './engine.ts';
import { prepareSaving } from './files.ts';
import { FindBar } from './FindBar.tsx';
import { Options } from './Options.tsx';
import { PagesPanel } from './PagesPanel.tsx';
import { practicePdf } from './practice.ts';
import { Rail } from './Rail.tsx';
import { chooseFile, dismiss, get, openBytes, openFile, set, useApp } from './store.ts';
import { TopBar } from './TopBar.tsx';
import { useShortcuts } from './shortcuts.ts';
import { Tool } from './ui.tsx';

/** Starts with the file the program was opened for. Without one, or if it does not open, there is something to practise on. */
async function begin(): Promise<void> {
  const file = await startFile();
  if (file && await openFile(...file)) { obey(); return; }
  await openBytes('Practice page.pdf', practicePdf(), { practice: true });
  if (file) void openFile(...file);
  obey();
}

export function App() {
  const doc = useApp((s) => s.doc), panel = useApp((s) => s.panel), finding = useApp((s) => s.finding), first = useRef(true);
  useShortcuts();
  useWindow();
  useEffect(() => {
    if (!first.current) return;
    first.current = false;
    warmUp();
    void prepareSaving();
    void begin();
  }, []);
  useEffect(() => {
    const leave = (e: BeforeUnloadEvent): void => { const s = get(); if ((s.doc?.changed || s.text?.changed) && !s.practice) e.preventDefault(); };
    const over = (e: DragEvent): void => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
    const drop = (e: DragEvent): void => { if (e.defaultPrevented) return; const f = e.dataTransfer?.files[0]; if (f) { e.preventDefault(); void openFile(f); } };
    window.addEventListener('beforeunload', leave); window.addEventListener('dragover', over); window.addEventListener('drop', drop);
    return () => { window.removeEventListener('beforeunload', leave); window.removeEventListener('dragover', over); window.removeEventListener('drop', drop); };
  }, []);
  return (
    <div className={`app${panel ? ' with-pages' : ''}`}>
      <TopBar />
      <Options />
      <Rail />
      {panel && doc && <PagesPanel />}
      <main className="work">
        <Strips />
        {finding && doc && <FindBar />}
        <Desk />
        <Corner />
        <Busy />
      </main>
      <Toasts />
      <Dialogs />
    </div>
  );
}

/** Things that are good to know about the open file. */
function Strips() {
  const practice = useApp((s) => s.practice), warnings = useApp((s) => s.warnings), clear = (w: string): void => set((s) => ({ warnings: s.warnings.filter((x) => x !== w) }));
  return (
    <>
      {practice && <div className="strip"><p><b>This is a practice page.</b> Try anything: click the words, drag the picture.</p><button type="button" className="btn wide strong" onClick={() => void chooseFile()}>Open your own PDF</button></div>}
      {warnings.includes('signed') && <div className="strip"><p>This file has a digital signature. If you change the file, that signature is no longer valid.</p><Tool icon={<X size={18} />} label="Hide this message" onClick={() => clear('signed')} /></div>}
      {warnings.includes('locked') && <div className="strip"><p>The maker of this file locked it against changes.</p><button type="button" className="btn wide" onClick={() => set({ dialog: 'unlock' })}>Unlock with a password</button></div>}
      {warnings.includes('password') && !warnings.includes('locked') && <div className="strip"><p>This file has a password. The copy you save will not have one.</p><Tool icon={<X size={18} />} label="Hide this message" onClick={() => clear('password')} /></div>}
      {warnings.includes('xfa') && <div className="strip"><p>This is a special kind of form that only Adobe Reader can show correctly.</p><Tool icon={<X size={18} />} label="Hide this message" onClick={() => clear('xfa')} /></div>}
    </>
  );
}

/** Page number and zoom. */
function Corner() {
  const zoom = useApp((s) => s.zoom), fit = useApp((s) => s.fit), current = useApp((s) => s.current), count = useApp((s) => s.doc?.pages.length ?? 0), panel = useApp((s) => s.panel);
  const percent = Math.round((zoom / (96 / 72)) * 100);
  return (
    <div className="corner" role="group" aria-label="Pages and zoom">
      <button type="button" className={`btn wide${panel ? ' on' : ''}`} aria-pressed={panel} onClick={() => set({ panel: !panel })}><PanelLeft size={18} /><span>Page {Math.min(current + 1, count)} of {count}</span></button>
      <span className="split" />
      <Tool icon={<Minus size={18} />} label="Smaller" onClick={() => zooming.to?.(zoom / 1.2)} />
      <button type="button" className="btn wide percent" title={fit === 'width' ? 'Show the whole page' : 'Fit to the width'} onClick={() => set({ fit: fit === 'width' ? 'page' : 'width' })}>{percent}%</button>
      <Tool icon={<Plus size={18} />} label="Bigger" onClick={() => zooming.to?.(zoom * 1.2)} />
    </div>
  );
}

function Busy() {
  const busy = useApp((s) => s.busy), doc = useApp((s) => s.doc);
  if (!busy && doc) return null;
  return <div className={`busy${doc ? '' : ' first'}`} role="status"><span className="spin" /><span>{busy ? `${busy}…` : 'Getting ready…'}</span></div>;
}

function Toasts() {
  const toasts = useApp((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast${t.bad ? ' bad' : ''}`} role={t.bad ? 'alert' : undefined}>
          <p>{t.text}</p>
          {t.action && <button type="button" className="btn wide" onClick={() => { dismiss(t.id); t.action!.run(); }}>{t.action.label}</button>}
          <Tool icon={<X size={18} />} label="Close" onClick={() => dismiss(t.id)} />
        </div>
      ))}
    </div>
  );
}
