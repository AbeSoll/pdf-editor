// Runs the editor away from the screen, so the page never freezes while a file is worked on.
import { Editor } from '../engine/editor.ts';
import { Library } from '../engine/fonts/library.ts';
import { Pdfium } from '../engine/render/pdfium.ts';

type Ask = { id: number; do: string; args: unknown[] } | { file: string; bytes: ArrayBuffer | null };
const waiting = new Map<string, { ok: (b: Uint8Array) => void; no: (e: Error) => void }[]>();
const post = (m: unknown, move: Transferable[] = []): void => (self as unknown as Worker).postMessage(m, move);

/** Asks the page for a file that belongs to the program: the drawing engine or a font. */
const load = (file: string): Promise<Uint8Array> => new Promise((ok, no) => {
  const list = waiting.get(file);
  if (list) { list.push({ ok, no }); return; }
  waiting.set(file, [{ ok, no }]);
  post({ need: file });
});

const editor = load('pdfium.wasm').then(async (b) => new Editor(await Pdfium.start(b.buffer as ArrayBuffer), new Library(load)));

/** Big blocks of bytes are handed over instead of being copied. */
function buffers(v: unknown, out: Transferable[] = [], depth = 0): Transferable[] {
  if (!v || typeof v !== 'object' || depth > 3) return out;
  if (ArrayBuffer.isView(v)) { if (v.byteLength > 4096 && v.buffer instanceof ArrayBuffer && v.byteLength === v.buffer.byteLength && !out.includes(v.buffer)) out.push(v.buffer); return out; }
  if (!Array.isArray(v)) for (const x of Object.values(v)) buffers(x, out, depth + 1);
  return out;
}

let last: Promise<unknown> = Promise.resolve();
self.onmessage = (e: MessageEvent<Ask>) => {
  const m = e.data;
  if ('file' in m) {
    const list = waiting.get(m.file) ?? [];
    waiting.delete(m.file);
    for (const w of list) if (m.bytes) w.ok(new Uint8Array(m.bytes)); else w.no(new Error(`Could not load ${m.file}.`));
    return;
  }
  // One thing after the other, in the order they were asked for.
  last = last.then(async () => {
    try {
      const ed = (await editor) as unknown as Record<string, (...a: unknown[]) => unknown>;
      const result = await ed[m.do](...m.args);
      post({ id: m.id, result }, buffers(result));
    } catch (err) { post({ id: m.id, error: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined }); }
  });
};
