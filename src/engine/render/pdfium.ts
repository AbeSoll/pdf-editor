// Draws pages with PDFium, the engine Chrome uses. Also opens locked and damaged files.
import { init, type WrappedPdfiumModule } from '@embedpdf/pdfium';

const ANNOTATIONS = 0x01, RGBA_ORDER = 0x10;

export interface Picture { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> }

export interface DrawOptions {
  /** Pixels per point. */
  scale: number;
  /** Part of the page to draw, in pixels at that scale. The whole page when left out. */
  region?: { x: number; y: number; width: number; height: number };
  /** Leave the paper see-through. */
  clear?: boolean;
  annotations?: boolean;
}

export type OpenResult = { ok: true; doc: PdfiumDoc } | { ok: false; reason: 'password' | 'unsupported' | 'damaged' };

export class Pdfium {
  readonly fn: WrappedPdfiumModule;
  private constructor(fn: WrappedPdfiumModule) { this.fn = fn; }

  static async start(wasm: ArrayBuffer): Promise<Pdfium> {
    // The bytes are here already, so the name is never looked up. Saying so keeps it from building a web address, which fails inside a page of one piece.
    const fn = await init({ wasmBinary: wasm, locateFile: (name: string) => name } as Parameters<typeof init>[0]);
    fn.PDFiumExt_Init();
    return new Pdfium(fn);
  }

  get heap(): Uint8Array { return (this.fn.pdfium as unknown as { HEAPU8: Uint8Array }).HEAPU8; }
  alloc(n: number): number { return this.fn.pdfium.wasmExports.malloc(n); }
  free(p: number): void { this.fn.pdfium.wasmExports.free(p); }

  open(bytes: Uint8Array, password = ''): OpenResult {
    const ptr = this.alloc(bytes.length || 1);
    if (!ptr) return { ok: false, reason: 'damaged' };
    this.heap.set(bytes, ptr);
    const handle = this.fn.FPDF_LoadMemDocument(ptr, bytes.length, password);
    if (!handle) {
      const code = this.fn.FPDF_GetLastError();
      this.free(ptr);
      return { ok: false, reason: code === 4 ? 'password' : code === 5 ? 'unsupported' : 'damaged' };
    }
    return { ok: true, doc: new PdfiumDoc(this, handle, ptr) };
  }
}

export class PdfiumDoc {
  readonly lib: Pdfium;
  private handle: number;
  private readonly ptr: number;
  private pages = new Map<number, number>();

  constructor(lib: Pdfium, handle: number, ptr: number) { this.lib = lib; this.handle = handle; this.ptr = ptr; }

  get pageCount(): number { return this.lib.fn.FPDF_GetPageCount(this.handle); }
  get encrypted(): boolean { return this.lib.fn.EPDF_IsEncrypted(this.handle); }
  /** False when the owner forbids changes and only the reading password was given. */
  get mayChange(): boolean { return !this.encrypted || this.lib.fn.EPDF_IsOwnerUnlocked(this.handle) || (this.lib.fn.FPDF_GetDocPermissions(this.handle) & 8) !== 0; }
  unlockOwner(password: string): boolean { return this.lib.fn.EPDF_UnlockOwnerPermissions(this.handle, password); }

  close(): void {
    if (!this.handle) return;
    for (const p of this.pages.values()) this.lib.fn.FPDF_ClosePage(p);
    this.pages.clear();
    this.lib.fn.FPDF_CloseDocument(this.handle);
    this.lib.free(this.ptr);
    this.handle = 0;
  }

  /** A loaded page. The last few stay loaded so drawing them again is quick. */
  page(index: number): number {
    let p = this.pages.get(index);
    if (p) { this.pages.delete(index); this.pages.set(index, p); return p; }
    p = this.lib.fn.FPDF_LoadPage(this.handle, index);
    if (!p) return 0;
    this.pages.set(index, p);
    if (this.pages.size > 4) {
      const [old, h] = this.pages.entries().next().value!;
      this.lib.fn.FPDF_ClosePage(h);
      this.pages.delete(old);
    }
    return p;
  }

  size(index: number): { width: number; height: number } {
    const p = this.page(index), { fn } = this.lib;
    return p ? { width: fn.FPDF_GetPageWidthF(p), height: fn.FPDF_GetPageHeightF(p) } : { width: 612, height: 792 };
  }

  draw(index: number, o: DrawOptions): Picture {
    const { fn } = this.lib, page = this.page(index);
    const size = this.size(index);
    const fullW = Math.max(1, Math.round(size.width * o.scale)), fullH = Math.max(1, Math.round(size.height * o.scale));
    const r = o.region ?? { x: 0, y: 0, width: fullW, height: fullH };
    const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height)), stride = w * 4;
    const buf = this.lib.alloc(stride * h);
    if (!buf) throw new Error('Not enough memory to draw this page.');
    const bmp = fn.FPDFBitmap_CreateEx(w, h, 4, buf, stride);
    fn.FPDFBitmap_FillRect(bmp, 0, 0, w, h, o.clear ? 0 : 0xffffffff);
    if (page) fn.FPDF_RenderPageBitmap(bmp, page, -Math.round(r.x), -Math.round(r.y), fullW, fullH, 0, RGBA_ORDER | (o.annotations === false ? 0 : ANNOTATIONS));
    const data = new Uint8ClampedArray(stride * h);
    data.set(this.lib.heap.subarray(buf, buf + stride * h));
    fn.FPDFBitmap_Destroy(bmp);
    this.lib.free(buf);
    return { width: w, height: h, data };
  }

  /** A clean copy of the file without any password. */
  copy(): Uint8Array {
    const { fn } = this.lib;
    if (this.encrypted) fn.EPDF_RemoveEncryption(this.handle);
    const writer = fn.PDFiumExt_OpenFileWriter();
    fn.PDFiumExt_SaveAsCopy(this.handle, writer);
    const n = fn.PDFiumExt_GetFileWriterSize(writer), p = this.lib.alloc(n || 1);
    fn.PDFiumExt_GetFileWriterData(writer, p, n);
    const out = this.lib.heap.slice(p, p + n);
    this.lib.free(p);
    fn.PDFiumExt_CloseFileWriter(writer);
    return out;
  }
}
