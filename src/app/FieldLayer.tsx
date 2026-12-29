// The boxes of a form, ready to be filled in right on the page.
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { PenLine } from 'lucide-react';
import type { FieldValue, FieldView, ThingView } from '../engine/editor.ts';
import type { Spot } from './Desk.tsx';
import { boxOfCorners } from './hit.ts';
import { closing, endText, fillIn, get, set, useApp } from './store.ts';
import { css } from './ui.tsx';

export function FieldLayer({ spot, zoom, drawn }: { spot: Spot; zoom: number; drawn: number }) {
  const { page } = spot, now = useApp((s) => s.fields[page.rev]), things = useApp((s) => s.things[page.rev]), last = useRef<{ rev: number; list: FieldView[] }>({ rev: 0, list: [] });
  // While somebody types, boxes below go down to make room. They stay there until the changed page has been read.
  const lower = useApp((s) => (s.text?.page === page.id ? s.text.below.fields : null)), down = useRef<Record<number, number | null>>({});
  if (lower) down.current = lower; else if (now && (last.current.rev !== page.rev || !closing())) down.current = {};
  // While a changed page is read again the boxes stay, so the cursor does too.
  if (now) last.current = { rev: page.rev, list: now };
  if (!last.current.list.length) return null;
  return <div className="fields">{last.current.list.map((f) => down.current[f.id] !== null && <Field key={f.id} f={f} down={down.current[f.id] ?? 0} page={page.id} zoom={zoom} fresh={drawn === page.rev && !!now} things={things} />)}</div>;
}

const start = (): void => { if (get().text) void endText(); if (get().picked || get().pagesPicked.length) set({ picked: null, pagesPicked: [] }); };

function Field({ f, down, page, zoom, fresh, things }: { f: FieldView; down: number; page: number; zoom: number; fresh: boolean; things?: ThingView[] }) {
  const c = down ? f.corners.map((v, i) => (i % 2 ? v + down : v)) : f.corners, w = Math.hypot(c[2] - c[0], c[3] - c[1]) * zoom, h = Math.hypot(c[6] - c[0], c[7] - c[1]) * zoom, angle = Math.atan2(c[3] - c[1], c[2] - c[0]);
  const place: CSSProperties = { left: c[0] * zoom, top: c[1] * zoom, width: w, height: h, rotate: Math.abs(angle) > 1e-3 ? `${angle}rad` : undefined }, label = f.label || 'Box to fill in';
  const send = (v: FieldValue): Promise<boolean> => fillIn(page, f.id, v), finger = useRef(false);
  if (f.kind === 'tick' || f.kind === 'radio') return <button type="button" role={f.kind === 'tick' ? 'checkbox' : 'radio'} aria-checked={f.on} aria-label={label} title={f.label} className="fill" style={place} onFocus={start} onClick={() => void send(!f.on)} />;
  if (f.kind === 'sign') {
    // Once there is something in it, the box is out of the way.
    const b = boxOfCorners(c), used = f.value || things?.some((t) => { const a = boxOfCorners(t.corners), x = (a[0] + a[2]) / 2, y = (a[1] + a[3]) / 2; return !t.back && x > b[0] && x < b[2] && y > b[1] && y < b[3] && a[3] - a[1] > 0.3 * (b[3] - b[1]); });
    return used ? null : <button type="button" className="fill signhere" aria-label={`Sign here: ${label}`} title="Sign here" style={place} onClick={() => { start(); set({ dialog: 'sign', signAt: { page, corners: c } }); }}><PenLine size={Math.max(10, Math.min(22, h * 0.6))} /></button>;
  }
  if (f.kind === 'list' || (f.kind === 'choice' && !f.free)) {
    const many = f.kind === 'list' && f.many;
    return (
      <select className={`fill${f.kind === 'list' ? ' list' : ''}`} aria-label={label} title={f.label} style={{ ...place, fontSize: Math.max(12, f.size * zoom) }} multiple={many} size={f.kind === 'list' ? Math.max(2, f.options.length) : undefined} value={many ? f.chosen : f.value} onFocus={start}
        // The first click only opens a list: its lines stand a little different from the ones on the page.
        onPointerDown={(e) => { finger.current = e.pointerType === 'touch'; }} onMouseDown={(e) => { if (f.kind === 'list' && !finger.current && document.activeElement !== e.currentTarget) { e.preventDefault(); e.currentTarget.focus(); } }}
        onChange={(e) => void send(many ? [...e.target.selectedOptions].map((o) => o.value) : e.target.value)}>
        {!many && (f.kind === 'choice' || !f.value) && !f.options.some((o) => o.value === '') && <option value="">{f.kind === 'choice' ? '(nothing)' : ''}</option>}
        {!many && f.value !== '' && !f.options.some((o) => o.value === f.value) && <option value={f.value}>{f.value}</option>}
        {f.options.map((o, i) => <option key={i} value={o.value}>{o.label}</option>)}
      </select>
    );
  }
  return <Words f={f} label={label} place={place} zoom={zoom} fresh={fresh} send={send} />;
}

/** A box for words. The page shows the answer in the font of the form; while typing, the box shows it itself. */
function Words({ f, label, place, zoom, fresh, send }: { f: FieldView; label: string; place: CSSProperties; zoom: number; fresh: boolean; send: (v: FieldValue) => Promise<boolean> }) {
  const labels = f.kind === 'choice' ? f.options : [], shown = labels.find((o) => o.value === f.value)?.label ?? f.value;
  const [text, setText] = useState(shown), [state, setState] = useState<'rest' | 'typing' | 'sent'>('rest'), leave = useRef(false);
  useEffect(() => { if (state === 'rest') setText(shown); }, [shown, state]);
  useEffect(() => { if (fresh) setState((s) => (s === 'sent' ? 'rest' : s)); }, [fresh, f]);
  const done = (): void => {
    if (leave.current || text === shown) { leave.current = false; setText(shown); setState('rest'); return; }
    setState('sent');
    void send(labels.find((o) => o.label === text)?.value ?? text).then((ok) => { if (!ok) setState('rest'); });
  };
  const finger = matchMedia('(pointer: coarse)').matches, box = {
    className: `fill entry${state === 'rest' ? '' : ' open'}`, 'aria-label': label, title: f.label, value: text, maxLength: f.max || undefined, autoComplete: 'off', spellCheck: false,
    style: { ...place, fontSize: Math.max(finger && state === 'typing' ? 16 : 4, f.size * zoom), textAlign: f.align, color: state === 'rest' ? 'transparent' : css(f.color) } as CSSProperties,
    onFocus: () => { start(); setState('typing'); }, onBlur: done,
    onChange: (e: { target: { value: string } }) => setText(e.target.value),
  };
  const esc = (e: React.KeyboardEvent<HTMLElement>): void => { e.stopPropagation(); if (e.key === 'Escape') { leave.current = true; e.currentTarget.blur(); } };
  if (f.many && f.kind === 'text') return <textarea {...box} onKeyDown={esc} />;
  return (
    <>
      <input {...box} type={f.secret ? 'password' : 'text'} list={labels.length ? `options-${f.id}` : undefined} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } esc(e); }} />
      {labels.length > 0 && <datalist id={`options-${f.id}`}>{labels.map((o, i) => <option key={i} value={o.label} />)}</datalist>}
    </>
  );
}
