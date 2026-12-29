// Files going in and out: what the program itself needs, and the person's own PDFs and pictures.
import { inflateSync } from 'fflate';

/** The one-file version carries everything inside the page; otherwise the files lie next to it. */
export async function programFile(name: string): Promise<ArrayBuffer> {
  const own = document.querySelector<HTMLScriptElement>(`script[data-file="${name}"]`);
  if (own) {
    const text = own.textContent!.trim(), raw = atob(text), b = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) b[i] = raw.charCodeAt(i);
    return inflateSync(b).slice().buffer as ArrayBuffer;
  }
  const r = await fetch(new URL(`files/${name}`, document.baseURI));
  if (!r.ok) throw new Error(`Could not load ${name} (${r.status}).`);
  return r.arrayBuffer();
}

export const fileSize = (n: number): string => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Lets the person pick files. Resolves with nothing when they change their mind. */
export function pickFiles(accept: string, several = false): Promise<File[]> {
  return new Promise((done) => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = accept; i.multiple = several; i.style.display = 'none';
    document.body.append(i);
    const end = (f: File[]): void => { i.remove(); done(f); };
    i.onchange = () => end([...(i.files ?? [])]);
    i.oncancel = () => end([]);
    i.click();
  });
}

interface Downloads { save(o: { filename: string; data: Blob }): Promise<unknown> }
interface Host { use(name: string): Promise<unknown> }

const host = (): Host | null => { const h = (window as unknown as { claude?: Host }).claude; return typeof h?.use === 'function' ? h : null; };
let downloads: Promise<Downloads | null> | null = null;
/** On claude.ai the page has to ask for a way to hand over files. Asking early keeps the save button quick. */
export function prepareSaving(): Promise<Downloads | null> | null {
  const h = host();
  return h ? (downloads ??= h.use('downloads').then((d) => d as Downloads | null, () => null)) : null;
}

export type Saved = 'saved' | 'cancelled' | { problem: string };

/** Hands the finished file to the person. */
export async function saveFile(name: string, bytes: Uint8Array): Promise<Saved> {
  const data = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }), asked = prepareSaving();
  if (asked) {
    const d = await asked;
    if (d) {
      try { await d.save({ filename: name, data }); return 'saved'; } catch (e) {
        const code = (e as { code?: string }).code ?? '';
        if (code === 'declined') return 'cancelled';
        return { problem: code === 'rate_limited' ? 'Too many downloads in a short time. Wait a minute and save again.' : `The file could not be saved (${code || (e as Error).message}).` };
      }
    }
    if (window.top !== window) return { problem: 'This page is not allowed to save files here. Open it in its own tab, or use the offline version.' };
  }
  const url = URL.createObjectURL(data), a = document.createElement('a');
  a.href = url; a.download = name; a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return 'saved';
}

/** Reads a picture file into something the editor can store. Photos keep their original quality. */
export async function readPicture(f: Blob): Promise<{ data: { kind: 'jpeg'; bytes: Uint8Array } | { kind: 'rgba'; width: number; height: number; data: Uint8ClampedArray }; width: number; height: number } | null> {
  const bytes = new Uint8Array(await f.arrayBuffer()), jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  let img: ImageBitmap | HTMLImageElement;
  try { img = await createImageBitmap(f); } catch {
    const url = URL.createObjectURL(f);
    try { img = await new Promise<HTMLImageElement>((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = url; }); } catch { return null; } finally { setTimeout(() => URL.revokeObjectURL(url), 5000); }
  }
  let width = img.width || 300, height = img.height || 300;
  if (jpeg && upright(bytes)) return { data: { kind: 'jpeg', bytes }, width, height };
  const most = 4000, k = Math.min(1, most / Math.max(width, height));
  if (f.type === 'image/svg+xml') { const up = Math.max(1, 1600 / Math.max(width, height)); width = Math.round(width * up); height = Math.round(height * up); } else { width = Math.max(1, Math.round(width * k)); height = Math.max(1, Math.round(height * k)); }
  const c = document.createElement('canvas');
  c.width = width; c.height = height;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0, width, height);
  return { data: { kind: 'rgba', width, height, data: g.getImageData(0, 0, width, height).data }, width, height };
}

/** Phone photos can be stored lying on their side with a note to turn them. PDF does not know that note. */
function upright(b: Uint8Array): boolean {
  for (let p = 2; p + 10 < b.length && b[p] === 0xff;) {
    const m = b[p + 1], len = (b[p + 2] << 8) | b[p + 3];
    if (m === 0xda) break;
    if (m === 0xe1 && b[p + 4] === 0x45 && b[p + 5] === 0x78) {
      const t = p + 10, little = b[t] === 0x49, n16 = (o: number): number => (little ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]), n32 = (o: number): number => (little ? n16(o) | (n16(o + 2) << 16) : (n16(o) << 16) | n16(o + 2));
      const dir = t + n32(t + 4), n = n16(dir);
      for (let i = 0; i < n && i < 100; i++) if (n16(dir + 2 + i * 12) === 0x112) return n16(dir + 2 + i * 12 + 8) <= 1;
      return true;
    }
    p += 2 + len;
  }
  return true;
}
