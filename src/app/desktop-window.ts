// The window of the installed program: its title, what its menu asks for, and files opened from outside.
import { useEffect } from 'react';
import type { Opened } from '../../desktop/bridge.ts';
import { desktop, version } from './desktop.ts';
import { openFind } from './FindBar.tsx';
import { canPaste, get, openFile, redo, save, set, undo, useApp } from './store.ts';

const asFile = (f: Opened): [File, string] => [new File([f.bytes as Uint8Array<ArrayBuffer>], f.name, { type: 'application/pdf' }), f.id];

/** The file this window was opened for. */
export async function startFile(): Promise<[File, string] | null> {
  if (!desktop) return null;
  const s = await desktop.start();
  version.now = s.version;
  return s.file ? asFile(s.file) : null;
}

/** Does what the menu, a double click on a file, or closing the window asks for. */
export function obey(): void {
  // In a normal text field, undo belongs to that field.
  const inField = (): boolean => { const t = document.activeElement; return !!t?.matches('input, textarea') && !t.classList.contains('keys'); };
  desktop?.listen((o) => {
    if (o.do === 'open') void openFile(...asFile(o.file));
    else if (o.do === 'save' || o.do === 'save-as') void save(o.do === 'save-as');
    else if (o.do === 'save-and-close') void save().finally(() => desktop!.close(!get().doc?.changed && !get().text?.changed));
    else if (o.do === 'undo' || o.do === 'redo') { if (inField()) document.execCommand(o.do); else void (o.do === 'undo' ? undo() : redo()); }
    else if (o.do === 'find') openFind(get().text?.picked);
    else set({ dialog: 'help' });
  });
}

/** Tells the program what the window shows, for its title and for the question when it is closed. */
export function useWindow(): void {
  const id = useApp((s) => s.kept?.id ?? s.from), name = useApp((s) => s.name), changed = useApp((s) => !!(s.doc?.changed || s.text?.changed)), practice = useApp((s) => s.practice);
  useEffect(() => {
    if (!desktop || !name) return;
    document.title = `${changed && !practice ? '• ' : ''}${name.replace(/\.pdf$/i, '')} – PDF editor`;
    desktop.now({ id, name, changed, practice });
  }, [id, name, changed, practice]);
  // A right click on the page. Normal fields get their menu from the program itself.
  useEffect(() => {
    const menu = (e: MouseEvent): void => {
      const s = get(), t = e.target as HTMLElement;
      if (t.matches('input, textarea') && !t.classList.contains('keys')) return;
      e.preventDefault();
      if (!s.dialog && !s.readOnly && t.closest('.desk')) desktop!.menu({ copy: !!(s.text ? s.text.picked : s.picked), paste: !!s.text || canPaste() });
    };
    if (desktop) document.addEventListener('contextmenu', menu);
    return () => document.removeEventListener('contextmenu', menu);
  }, []);
}
