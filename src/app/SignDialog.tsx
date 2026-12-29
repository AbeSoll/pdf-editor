// Making a signature: drawn by hand, typed, or taken from a photo.
import { useEffect, useRef, useState, type PointerEvent as Press } from 'react';
import { ImagePlus, Undo2 } from 'lucide-react';
import type { FamilyId } from '../engine/fonts/library.ts';
import { pickFiles, programFile } from './files.ts';
import { get, placePicture, placeSignature, say, set, useApp } from './store.ts';
import { css, Modal } from './ui.tsx';

type Way = 'draw' | 'type' | 'photo';
const INKS: [number, string][] = [[0x12222b, 'Black'], [0x1746a2, 'Blue']];
const HANDS: [FamilyId, string, string][] = [['script', 'GreatVibes-Regular.ttf', 'Elegant'], ['pen', 'HomemadeApple-Regular.ttf', 'Pen'], ['hand', 'Caveat-Regular.ttf', 'Simple']];
const close = (): void => set({ dialog: null, signAt: null });

export function SignDialog() {
  const [way, setWay] = useState<Way>('draw'), [color, setColor] = useState(INKS[1][0]);
  return (
    <Modal title="Your signature" onClose={close} className="sign">
      <div className="tabs" role="tablist">
        {([['draw', 'Draw it'], ['type', 'Type it'], ['photo', 'Use a photo']] as const).map(([w, name]) => <button key={w} type="button" role="tab" aria-selected={way === w} className="btn wide" onClick={() => setWay(w)}>{name}</button>)}
        {way !== 'photo' && <span className="inks">{INKS.map(([c, name]) => <button key={c} type="button" className="swatch" aria-label={`${name} ink`} aria-pressed={c === color} title={`${name} ink`} style={{ background: css(c) }} onClick={() => setColor(c)} />)}</span>}
      </div>
      {way === 'draw' ? <Pad color={color} /> : way === 'type' ? <Typed color={color} /> : <Photo />}
    </Modal>
  );
}

const trace = (p: number[]): string => {
  if (p.length < 4) return `M${p[0]} ${p[1]}l0.01 0`;
  let s = `M${p[0]} ${p[1]}`;
  for (let i = 2; i + 3 < p.length; i += 2) s += `Q${p[i]} ${p[i + 1]} ${(p[i] + p[i + 2]) / 2} ${(p[i + 1] + p[i + 3]) / 2}`;
  return `${s}L${p[p.length - 2]} ${p[p.length - 1]}`;
};

function Pad({ color }: { color: number }) {
  const last = useApp((s) => s.signature), [strokes, setStrokes] = useState<number[][]>(last ?? []), svg = useRef<SVGSVGElement>(null), live = useRef<number[] | null>(null);
  const place = (e: { clientX: number; clientY: number }): [number, number] => { const r = svg.current!.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * 560, ((e.clientY - r.top) / r.height) * 200]; };
  const down = (e: Press): void => { if (e.button) return; e.preventDefault(); svg.current!.setPointerCapture(e.pointerId); live.current = place(e); setStrokes((s) => [...s, live.current!]); };
  const move = (e: Press): void => {
    const p = live.current;
    if (!p) return;
    const more = e.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const [x, y] of (more.length ? more : [e]).map(place)) if (Math.hypot(x - p[p.length - 2], y - p[p.length - 1]) > 1.5) p.push(x, y);
    setStrokes((s) => [...s.slice(0, -1), [...p]]);
  };
  const up = (): void => { if (live.current) { const p = live.current; setStrokes((s) => [...s.slice(0, -1), p]); } live.current = null; };
  return (
    <>
      <div className="pad">
        <svg ref={svg} viewBox="0 0 560 200" preserveAspectRatio="none" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} aria-label="Draw your signature here">
          <line x1={40} y1={152} x2={520} y2={152} className="line" />
          {strokes.map((p, i) => <path key={i} d={trace(p)} fill="none" stroke={css(color)} strokeWidth={3.4} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />)}
        </svg>
        {!strokes.length && <p className="ghosted">Draw with your mouse or finger</p>}
      </div>
      <footer>
        <button type="button" className="btn wide" disabled={!strokes.length} onClick={() => setStrokes((s) => s.slice(0, -1))}><Undo2 size={18} /><span>Undo line</span></button>
        <button type="button" className="btn wide" disabled={!strokes.length} onClick={() => setStrokes([])}>Start again</button>
        <button type="button" className="btn wide strong" disabled={!strokes.length} onClick={() => { set({ signature: strokes, dialog: null }); void placeSignature(strokes, color); }}>Put it on the page</button>
      </footer>
    </>
  );
}

const loaded = new Map<string, Promise<unknown>>();
function Typed({ color }: { color: number }) {
  const [name, setName] = useState(''), [hand, setHand] = useState<FamilyId>('script'), [, ready] = useState(0);
  useEffect(() => {
    for (const [id, file] of HANDS) if (!loaded.has(id)) loaded.set(id, programFile(file).then((b) => new FontFace(`sign-${id}`, b).load()).then((f) => { document.fonts.add(f); ready((n) => n + 1); }).catch(console.error));
  }, []);
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (!name.trim()) return; set({ dialog: null }); void placeSignature({ text: name.trim(), family: hand }, color); }}>
      <label className="field"><span>Your name</span><input id="sign-name" value={name} autoFocus autoComplete="name" maxLength={60} onChange={(e) => setName(e.target.value)} /></label>
      <div className="hands" role="radiogroup" aria-label="Handwriting">
        {HANDS.map(([id, , label]) => <button key={id} type="button" role="radio" aria-checked={hand === id} aria-label={label} className="hand" style={{ fontFamily: `sign-${id}`, color: css(color) }} onClick={() => setHand(id)}>{name.trim() || 'Your name'}</button>)}
      </div>
      <footer><button type="submit" className="btn wide strong" disabled={!name.trim()}>Put it on the page</button></footer>
    </form>
  );
}

/** Takes the paper away from a photo of a signature, so only the ink is left. */
function inkOnly(img: ImageBitmap): { width: number; height: number; data: Uint8ClampedArray } | null {
  const k = Math.min(1, 1400 / Math.max(img.width, img.height)), w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k)), c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h), p = d.data, light = new Float32Array(w * h);
  for (let i = 0; i < light.length; i++) light[i] = (p[i * 4] * 0.3 + p[i * 4 + 1] * 0.59 + p[i * 4 + 2] * 0.11) * (p[i * 4 + 3] / 255) + 255 - p[i * 4 + 3];
  // How bright the paper is around each spot: shadows on the photo do not matter then.
  const cell = Math.max(8, Math.round(Math.max(w, h) / 24)), cw = Math.ceil(w / cell), ch = Math.ceil(h / cell), paper = new Float32Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const v: number[] = [];
    for (let j = y * cell; j < Math.min(h, (y + 1) * cell); j += 2) for (let i = x * cell; i < Math.min(w, (x + 1) * cell); i += 2) v.push(light[j * w + i]);
    v.sort((a, b) => a - b); paper[y * cw + x] = v[Math.floor(v.length * 0.85)] ?? 255;
  }
  const at = (x: number, y: number): number => {
    const fx = Math.max(0, Math.min(cw - 1, x / cell - 0.5)), fy = Math.max(0, Math.min(ch - 1, y / cell - 0.5)), x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(cw - 1, x0 + 1), y1 = Math.min(ch - 1, y0 + 1), u = fx - x0, v = fy - y0;
    return (paper[y0 * cw + x0] * (1 - u) + paper[y0 * cw + x1] * u) * (1 - v) + (paper[y1 * cw + x0] * (1 - u) + paper[y1 * cw + x1] * u) * v;
  };
  let bx0 = w, by0 = h, bx1 = 0, by1 = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, dark = 1 - light[i] / Math.max(40, at(x, y)), a = Math.max(0, Math.min(1, (dark - 0.16) / 0.3));
    p[i * 4 + 3] = Math.round(a * 255);
    if (a > 0.35) { bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); by0 = Math.min(by0, y); by1 = Math.max(by1, y); }
  }
  if (bx1 <= bx0 || by1 <= by0) return null;
  g.putImageData(d, 0, 0);
  const m = 4, x = Math.max(0, bx0 - m), y = Math.max(0, by0 - m), cut = g.getImageData(x, y, Math.min(w, bx1 + m) - x, Math.min(h, by1 + m) - y);
  return { width: cut.width, height: cut.height, data: cut.data };
}

function Photo() {
  const [wait, setWait] = useState(false);
  const go = async (): Promise<void> => {
    const [f] = await pickFiles('image/*');
    if (!f) return;
    setWait(true);
    try {
      const ink = inkOnly(await createImageBitmap(f));
      if (!ink) { say('No signature was found in this picture. Use dark ink on white paper.', { bad: true }); return; }
      set({ dialog: null });
      if (get().doc) await placePicture({ kind: 'rgba', ...ink }, ink.width, ink.height, 'Sign', 0.32);
    } catch { say('This picture could not be read. Try a JPG or PNG file.', { bad: true }); } finally { setWait(false); }
  };
  return (
    <div className="photo">
      <p>Sign on white paper with a dark pen and take a photo of it. The paper is taken away, so only the ink is left.</p>
      <footer><button type="button" className="btn wide strong" disabled={wait} onClick={() => void go()}><ImagePlus size={18} /><span>{wait ? 'One moment…' : 'Choose the photo'}</span></button></footer>
    </div>
  );
}
