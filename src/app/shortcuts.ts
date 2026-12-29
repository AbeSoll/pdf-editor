// Keys that work everywhere, as long as nothing is being typed.
import { useEffect } from 'react';
import { zooming } from './Desk.tsx';
import { openFind } from './FindBar.tsx';
import { keys } from './Keys.tsx';
import { canPaste, chooseFile, copyPicked, deletePages, get, insertPicture, movePicked, pasteText, pasteThings, pick, pickPages, redo, removePicked, save, set, shiftPages, undo } from './store.ts';

const typingIn = (e: Event): boolean => { const t = e.target as HTMLElement; return !!t.closest?.('input:not([type=checkbox]):not([type=color]), textarea, select, [contenteditable]') && !t.classList.contains('keys'); };

export function useShortcuts(): void {
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      const cmd = e.ctrlKey || e.metaKey, s = get(), k = e.key.toLowerCase(), now = document.activeElement;
      if (s.text && !s.dialog && (!now || now === document.body || now.classList.contains('desk')) && !/^(Shift|Control|Alt|Meta)$/.test(e.key)) {
        keys.focus(); // the cursor still stands in the text, so the keys belong there
        if (e.key.length > 1 || (cmd && 'abiu'.includes(k))) { e.preventDefault(); keys.field?.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey, bubbles: true, cancelable: true })); return; }
      }
      if (cmd && !e.altKey) {
        const go = (f: () => void): void => { e.preventDefault(); f(); };
        if (k === 's') { go(() => void save(e.shiftKey)); return; }
        if (k === 'o') { go(() => void chooseFile()); return; }
        if (k === 'f' && s.doc) { go(() => openFind(s.text?.picked)); return; }
        if (k === '=' || k === '+') { go(() => zooming.to?.(s.zoom * 1.2)); return; }
        if (k === '-') { go(() => zooming.to?.(s.zoom / 1.2)); return; }
        if (k === '0') { go(() => set({ fit: 'width' })); return; }
        if (typingIn(e)) return;
        if (k === 'z') { go(() => void (e.shiftKey ? redo() : undo())); return; }
        if (k === 'y') { go(() => void redo()); return; }
        if (s.text || s.dialog) return;
        if (k === 'a' && s.panel && document.activeElement?.closest('.pages')) { go(() => pickPages(s.doc!.pages.map((p) => p.id))); return; }
        if (k === 'a') { const p = s.doc?.pages[s.current]; if (p) go(() => void pick(p.id, (s.things[p.rev] ?? []).filter((t) => !t.back && !t.hidden).map((t) => t.id))); return; }
        if (k === 'd' && s.picked) { go(() => void copyPicked().then(pasteThings)); return; }
        return;
      }
      if (typingIn(e) || s.text || s.dialog) return;
      if (e.key === 'Escape') { if (s.finding) set({ finding: false }); else if (s.picked) void pick(0, []); else if (s.pagesPicked.length) set({ pagesPicked: [] }); else if (s.tool !== 'edit') set({ tool: 'edit' }); return; }
      if (!s.picked && s.pagesPicked.length && !s.readOnly && document.activeElement?.closest('.pages')) {
        if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); void deletePages(s.pagesPicked); }
        if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); void shiftPages(s.pagesPicked, e.key === 'ArrowUp' ? -1 : 1); }
        return;
      }
      if (!s.picked) return;
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); void removePicked(); return; }
      const d = e.shiftKey ? 10 : 1, by = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key];
      if (by) { e.preventDefault(); nudge(by[0], by[1]); }
    };
    const copy = (e: ClipboardEvent): void => {
      const s = get();
      if (typingIn(e) || s.text || s.dialog || !s.picked || String(window.getSelection())) return;
      e.preventDefault();
      e.clipboardData?.setData('text/plain', 'PDF editor');
      void copyPicked().then(() => { if (e.type === 'cut') void removePicked(); });
    };
    const paste = (e: ClipboardEvent): void => {
      const s = get(), pic = [...(e.clipboardData?.files ?? [])].find((f) => /^image\//.test(f.type)), text = e.clipboardData?.getData('text/plain') ?? '';
      if (typingIn(e) || s.text || s.dialog || !s.doc || s.readOnly) return;
      e.preventDefault();
      if (pic) void insertPicture(pic); else if (canPaste() && (!text || text === 'PDF editor')) void pasteThings(); else if (text) void pasteText(text);
    };
    document.addEventListener('keydown', key); document.addEventListener('copy', copy); document.addEventListener('cut', copy); document.addEventListener('paste', paste);
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('copy', copy); document.removeEventListener('cut', copy); document.removeEventListener('paste', paste); };
  }, []);
}

// Several presses of an arrow key become one step.
let dx = 0, dy = 0, timer: ReturnType<typeof setTimeout> | null = null;
function nudge(x: number, y: number): void {
  dx += x; dy += y;
  timer ??= setTimeout(() => { const t = [1, 0, 0, 1, dx, dy] as const; dx = dy = 0; timer = null; void movePicked([...t]); }, 90);
}
