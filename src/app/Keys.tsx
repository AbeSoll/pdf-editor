// An invisible text field at the cursor. It takes the keys, so that phone keyboards, accents and paste all work.
import { useEffect, useRef } from 'react';
import type { Spot } from './Desk.tsx';
import { endText, insertPicture, say, styleText, type, useApp } from './store.ts';

const BLANK = '\u200b';
/** `hold` keeps it active for a moment while no text is open: on the way from one text to the next. */
export const keys: { field: HTMLTextAreaElement | null; hold: boolean; focus: () => void } = { field: null, hold: false, focus: () => { keys.field?.focus({ preventScroll: true }); } };

export function Keys({ list }: { list: Spot[] }) {
  const ref = useRef<HTMLTextAreaElement>(null), text = useApp((s) => s.text), zoom = useApp((s) => s.zoom), composing = useRef(false);
  const spot = text && list.find((s) => s.page.id === text.page), at = spot && text ? { left: spot.x + text.caret[0] * zoom, top: spot.y + text.caret[1] * zoom, height: Math.max(12, Math.abs(text.caret[3] - text.caret[1]) * zoom) } : { left: 0, top: 0, height: 12 };
  const open = !!text;
  useEffect(() => { keys.field = ref.current; const f = ref.current!; f.value = BLANK; return () => { keys.field = null; }; }, []);
  useEffect(() => { if (open) keys.focus(); else if (!keys.hold && document.activeElement === ref.current) ref.current?.blur(); composing.current = false; if (ref.current) ref.current.value = BLANK; }, [open]);
  // The view follows the cursor, so that a new line is seen at once.
  const pressed = useRef(0);
  useEffect(() => {
    const desk = ref.current?.closest('.desk');
    if (!open || !desk || performance.now() - pressed.current > 3000) return;
    const eye = window.visualViewport, high = Math.max(80, Math.min(desk.clientHeight, eye ? eye.offsetTop + eye.height - desk.getBoundingClientRect().top : Infinity)); // a keyboard on the screen may cover the lower part
    const room = Math.min(36, high / 8), low = at.top + at.height + room - high, right = at.left + room - desk.clientWidth;
    if (desk.scrollTop < low) desk.scrollTop = low; else if (desk.scrollTop > at.top - 8) desk.scrollTop = at.top - room;
    if (desk.scrollLeft < right) desk.scrollLeft = right; else if (desk.scrollLeft > at.left - 8) desk.scrollLeft = at.left - room;
  }, [open, at.top, at.left, at.height]);
  const clean = (): void => { const f = ref.current!; f.value = BLANK; f.setSelectionRange(1, 1); };

  return (
    <textarea
      ref={ref} className="keys" style={at} aria-label="Text on the page" autoComplete="off" autoCorrect="off" spellCheck={false} disabled={false} tabIndex={open ? 0 : -1}
      onInput={(e) => {
        const f = e.currentTarget, v = f.value;
        pressed.current = performance.now();
        if (!open) { clean(); return; }
        if (composing.current || (e.nativeEvent as InputEvent).isComposing) { type({ do: 'compose', text: v.replaceAll(BLANK, ''), done: false }); return; }
        if (!v.includes(BLANK) && !v) type({ do: 'delete', unit: 'back' }); else { const t = v.replaceAll(BLANK, ''); if (t) type({ do: 'insert', text: t }); }
        clean();
      }}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={(e) => { composing.current = false; if (open) type({ do: 'compose', text: e.currentTarget.value.replaceAll(BLANK, ''), done: true }); clean(); }}
      onCopy={(e) => { const t = useApp.getState().text; if (t?.picked) { e.clipboardData.setData('text/plain', t.picked); e.preventDefault(); } }}
      onCut={(e) => { const t = useApp.getState().text; if (t?.picked) { e.clipboardData.setData('text/plain', t.picked); e.preventDefault(); type({ do: 'delete', unit: 'back' }); } }}
      onPaste={(e) => {
        const t = e.clipboardData.getData('text/plain'), pic = [...e.clipboardData.files].find((f) => /^image\//.test(f.type));
        e.preventDefault();
        if (t) type({ do: 'insert', text: t }); else if (pic) void insertPicture(pic); else say('There is nothing to paste that fits here.');
      }}
      onKeyDown={(e) => {
        pressed.current = performance.now();
        if (!open || e.nativeEvent.isComposing) return;
        const cmd = e.ctrlKey || e.metaKey, mac = /Mac|iP(hone|ad)/.test(navigator.platform), word = mac ? e.altKey : e.ctrlKey, extend = e.shiftKey;
        const done = (): void => { e.preventDefault(); e.stopPropagation(); };
        switch (e.key) {
          case 'ArrowLeft': case 'ArrowRight': { const l = e.key === 'ArrowLeft'; type({ do: 'move', to: mac && e.metaKey ? (l ? 'home' : 'end') : word ? (l ? 'wordLeft' : 'wordRight') : l ? 'left' : 'right', extend }); done(); return; }
          case 'ArrowUp': case 'ArrowDown': { const u = e.key === 'ArrowUp'; type({ do: 'move', to: cmd ? (u ? 'top' : 'bottom') : u ? 'up' : 'down', extend }); done(); return; }
          case 'Home': case 'End': type({ do: 'move', to: e.key === 'Home' ? (cmd ? 'top' : 'home') : cmd ? 'bottom' : 'end', extend }); done(); return;
          case 'Backspace': type({ do: 'delete', unit: cmd && mac ? 'lineBack' : word ? 'wordBack' : 'back' }); done(); return;
          case 'Delete': type({ do: 'delete', unit: word ? 'wordForward' : 'forward' }); done(); return;
          case 'Enter': if (cmd) void endText(); else type({ do: 'insert', text: '\n' }); done(); return;
          case 'Tab': type({ do: 'insert', text: '    ' }); done(); return;
          case 'Escape': void endText(true, true); done(); return;
        }
        if (!cmd || e.altKey) return;
        const look = text?.look;
        switch (e.key.toLowerCase()) {
          case 'a': type({ do: 'all' }); done(); return;
          case 'b': styleText({ bold: !look?.bold }); done(); return;
          case 'i': styleText({ italic: !look?.italic }); done(); return;
          case 'u': styleText({ under: !look?.under }); done(); return;
        }
      }}
    />
  );
}
