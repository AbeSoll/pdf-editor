// Looking for words the way a reader sees them: across line ends, and with straight or curly quotes.
import { fromU, fromV, isBlank, looks, type TextBlock } from './model.ts';

export interface Hit {
  /** Range of letters in the block. */
  from: number;
  to: number;
  /** The rest of a joined sign (like "fi") when only a part of it was asked for. */
  pre: string;
  post: string;
}

const SAME: Record<string, string> = { '‘': "'", '’': "'", '‚': "'", '‛': "'", '´': "'", '“': '"', '”': '"', '„': '"', '‟': '"', '‐': '-', '‑': '-', '‒': '-', '–': '-', '—': '-', '−': '-' };
const plain = (t: string): string => { let s = ''; for (const c of t.normalize('NFKC')) s += SAME[c] ?? c; return s; };
const fold = (t: string, exact: boolean): string => (exact ? plain(t) : plain(t).toLowerCase());
const wanted = (query: string, exact: boolean): string => { const q = fold(query, exact).replace(/\s+/g, ' '); return q.trim() ? q : ''; };

export function findIn(b: TextBlock, query: string, exact: boolean): Hit[] {
  const q = wanted(query, exact), at: number[] = [], sub: number[] = [], out: Hit[] = [];
  if (!q) return out;
  let s = '';
  b.cells.forEach((c, i) => {
    if (c.split || c.t === '\u00ad') return;
    if (c.t === '\n' || isBlank(c)) { if (s && !s.endsWith(' ')) { s += ' '; at.push(i); sub.push(0); } return; }
    const t = fold(c.t, exact);
    for (let k = 0; k < t.length; k++) { at.push(i); sub.push(k); }
    s += t;
  });
  for (let i = s.indexOf(q); i >= 0; i = s.indexOf(q, i + q.length)) {
    const z = i + q.length - 1, from = at[i], last = at[z], a = plain(b.cells[from].t), e = plain(b.cells[last].t);
    out.push({ from, to: last + 1, pre: a.slice(0, sub[i]), post: isBlank(b.cells[last]) || b.cells[last].t === '\n' ? '' : e.slice(sub[z] + 1) });
  }
  return out;
}
/** How often words are found in a plain text. */
export function countIn(text: string, query: string, exact: boolean): number {
  const q = wanted(query, exact), s = fold(text, exact).replace(/\s+/g, ' ');
  let n = 0;
  if (q) for (let i = s.indexOf(q); i >= 0; i = s.indexOf(q, i + q.length)) n++;
  return n;
}

/** The areas a range of letters covers, one for every line: four corners each. */
export function areasOf(b: TextBlock, from: number, to: number): number[][] {
  const f = b.frame, out: number[][] = [];
  for (const l of b.lines) {
    const a = Math.max(from, l.from), z = Math.min(to, l.to);
    if (a >= z) continue;
    let up = 0, down = 0;
    for (let i = a; i < z; i++) { const s = b.cells[i].style, h = looks(s); up = Math.max(up, h * s.font.ascent + s.rise); down = Math.min(down, h * s.font.descent + s.rise); }
    const u0 = l.at[a - l.from], u1 = z < l.to ? l.at[z - l.from] : l.u1, q: number[] = [];
    for (const [u, v] of [[u0, up], [u1, up], [u1, down], [u0, down]]) q.push(fromU(f, u, l.v + v), fromV(f, u, l.v + v));
    out.push(q);
  }
  return out;
}
