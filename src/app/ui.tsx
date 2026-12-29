// Small building blocks: buttons, colour choice, menus, dialogs.
import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode, type RefObject } from 'react';
import { Check, ChevronDown, X } from 'lucide-react';

export const css = (c: number): string => `#${c.toString(16).padStart(6, '0')}`;
export const COLORS: [number, string][] = [
  [0x000000, 'Black'], [0x4a5560, 'Dark grey'], [0x98a2ab, 'Grey'], [0xffffff, 'White'], [0xc8322b, 'Red'], [0xe67817, 'Orange'], [0xf2c81e, 'Yellow'],
  [0x2f8f46, 'Green'], [0x10808a, 'Teal'], [0x1746a2, 'Blue'], [0x5b3aa6, 'Violet'], [0xc43c86, 'Pink'],
];
export const MARKERS: [number, string][] = [[0xffe45c, 'Yellow'], [0xa8ecA0, 'Green'], [0x9fe1f7, 'Blue'], [0xffb8d2, 'Pink'], [0xffcb8a, 'Orange']];

/** For handles on the page: a finger that goes down on one of them moves the thing, and the page stays where it is. */
export function useSteady(): RefObject<SVGGElement | null> {
  const ref = useRef<SVGGElement>(null);
  useEffect(() => {
    const g = ref.current!, stay = (e: TouchEvent): void => { if (e.cancelable) e.preventDefault(); };
    g.addEventListener('touchstart', stay, { passive: false });
    return () => g.removeEventListener('touchstart', stay);
  }, []);
  return ref;
}

interface IconProps extends ButtonHTMLAttributes<HTMLButtonElement> { icon: ReactNode; label: string; on?: boolean; text?: boolean }
export function Tool({ icon, label, on, text, className = '', ...rest }: IconProps) {
  return <button type="button" className={`btn${on ? ' on' : ''}${text ? ' wide' : ''} ${className}`} aria-pressed={on} aria-label={text ? undefined : label} title={text ? undefined : label} {...rest}>{icon}{text && <span>{label}</span>}</button>;
}

/** A small window that opens at a button and closes by itself. */
export function Pop({ button, label, children, className = '' }: { button: ReactNode; label: string; children: (close: () => void) => ReactNode; className?: string }) {
  const id = useId(), pop = useRef<HTMLDivElement>(null), btn = useRef<HTMLButtonElement>(null);
  const place = (): void => {
    const b = btn.current!.getBoundingClientRect(), p = pop.current!, w = p.offsetWidth, h = p.offsetHeight;
    p.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, b.left))}px`;
    p.style.top = `${b.bottom + h + 12 < window.innerHeight ? b.bottom + 6 : Math.max(8, b.top - h - 6)}px`;
  };
  return (
    <>
      <button ref={btn} type="button" className={`btn drop ${className}`} aria-label={label} title={label} popoverTarget={id} onMouseDown={(e) => e.preventDefault()}>{button}</button>
      <div ref={pop} id={id} popover="auto" className="pop" onToggle={(e) => { if ((e.nativeEvent as ToggleEvent).newState === 'open') place(); }} onMouseDown={(e) => { if (!(e.target as HTMLElement).closest('input,select')) e.preventDefault(); }}>
        {children(() => pop.current?.hidePopover())}
      </div>
    </>
  );
}

export function ColorPick({ value, onPick, label, none, list = COLORS }: { value: number | null; onPick: (c: number | null) => void; label: string; none?: string; list?: [number, string][] }) {
  return (
    <Pop label={label} className="colour" button={<><span className={`dot${value !== null ? '' : none ? ' none' : ' mixed'}`} style={value === null ? undefined : { background: css(value) }} /><span className="cap">{label}</span><ChevronDown size={14} /></>}>
      {(close) => (
        <div className="colours">
          <div className="dots">
            {list.map(([c, name]) => <button key={c} type="button" className="swatch" aria-label={name} title={name} style={{ background: css(c) }} onClick={() => { onPick(c); close(); }}>{value === c && <Check size={16} color={c === 0xffffff || c > 0xe0e000 ? '#000' : '#fff'} />}</button>)}
          </div>
          <div className="row">
            {none && <button type="button" className="btn wide" onClick={() => { onPick(null); close(); }}><X size={16} /><span>{none}</span></button>}
            <label className="btn wide other"><span>Another colour</span><input type="color" value={css(value ?? 0)} onChange={(e) => onPick(parseInt(e.target.value.slice(1), 16))} /></label>
          </div>
        </div>
      )}
    </Pop>
  );
}

export function Pick<T extends string | number>({ value, list, onPick, label, className = '', other = String }: { value: T | null; list: [T, string][]; onPick: (v: T) => void; label: string; className?: string; other?: (v: T) => string }) {
  const id = useId();
  return (
    <span className={`pick ${className}`}>
      <select id={id} aria-label={label} title={label} value={value === null ? '' : String(value)} onChange={(e) => { const hit = list.find(([v]) => String(v) === e.target.value); if (hit) onPick(hit[0]); }}>
        {(value === null || !list.some(([v]) => v === value)) && <option value={value === null ? '' : String(value)}>{value === null ? 'Mixed' : other(value)}</option>}
        {list.map(([v, name]) => <option key={String(v)} value={String(v)}>{name}</option>)}
      </select>
      <ChevronDown size={14} />
    </span>
  );
}

/** A number with minus and plus. */
export function Stepper({ value, onSet, label, least = 1, most = 999, step = 1 }: { value: number | null; onSet: (n: number) => void; label: string; least?: number; most?: number; step?: number }) {
  const field = useRef<HTMLInputElement>(null), shown = value === null ? '' : String(Math.round(value * 10) / 10);
  useEffect(() => { if (field.current && document.activeElement !== field.current) field.current.value = shown; }, [shown]);
  const send = (n: number): void => { if (Number.isFinite(n)) onSet(Math.max(least, Math.min(most, Math.round(n * 100) / 100))); };
  return (
    <span className="stepper" role="group" aria-label={label} title={label}>
      <button type="button" className="btn" aria-label={`${label}: smaller`} onMouseDown={(e) => e.preventDefault()} onClick={() => send((value ?? 12) - step)}>−</button>
      <input ref={field} id={`step-${label.replace(/\W/g, '')}`} inputMode="decimal" aria-label={label} defaultValue={shown} onFocus={(e) => e.target.select()}
        onKeyDown={(e) => { if (e.key === 'Enter') { send(Number(e.currentTarget.value.replace(',', '.'))); e.currentTarget.blur(); } }}
        onBlur={(e) => { const n = Number(e.target.value.replace(',', '.')); if (e.target.value && n !== value) send(n); else e.target.value = shown; }} />
      <button type="button" className="btn" aria-label={`${label}: bigger`} onMouseDown={(e) => e.preventDefault()} onClick={() => send((value ?? 12) + step)}>+</button>
    </span>
  );
}

export function Modal({ title, children, onClose, className = '' }: { title: string; children: ReactNode; onClose: () => void; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); d.querySelector<HTMLElement>('[data-first]')?.focus(); return () => d.close(); }, []);
  return (
    <dialog ref={ref} className={`modal ${className}`} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="inner">
        <header><h2 id={id}>{title}</h2><Tool icon={<X size={20} />} label="Close" onClick={onClose} /></header>
        {children}
      </div>
    </dialog>
  );
}
