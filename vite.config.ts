import { cp, mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const FONTS = 'assets/fonts', WASM = 'node_modules/@embedpdf/pdfium/dist/pdfium.wasm', NOTICES = 'THIRD-PARTY-NOTICES.txt';

/** The drawing engine and the fonts are loaded by name from the "files" folder, only when they are needed. */
function programFiles(): Plugin {
  const find = (name: string): string | null => (name === 'pdfium.wasm' ? WASM : name === 'notices.txt' ? NOTICES : /^[\w-]+\.ttf$/.test(name) ? join(FONTS, name) : null);
  return {
    name: 'program-files',
    configureServer(server) {
      server.middlewares.use('/files/', (req, res, next) => {
        const path = find(decodeURIComponent((req.url ?? '').split('?')[0].slice(1)));
        if (!path) { next(); return; }
        readFile(path).then((b) => { res.setHeader('Content-Type', path.endsWith('.wasm') ? 'application/wasm' : path.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'font/ttf'); res.end(b); }, () => { res.statusCode = 404; res.end(); });
      });
    },
    // The drawing engine is already in "files"; a second copy would only make the folder bigger.
    generateBundle(_, bundle) { for (const name of Object.keys(bundle)) if (name.endsWith('.wasm')) delete bundle[name]; },
    async writeBundle(o) {
      const out = join(o.dir!, 'files');
      await mkdir(out, { recursive: true });
      await cp(WASM, join(out, 'pdfium.wasm'));
      await cp(NOTICES, join(out, 'notices.txt'));
      for (const f of await readdir(FONTS)) if (f.endsWith('.ttf')) await cp(join(FONTS, f), join(out, f));
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), programFiles()],
  worker: { format: 'iife' },
  build: { target: 'es2022', assetsInlineLimit: 100_000, chunkSizeWarningLimit: 3000, modulePreload: false },
});
