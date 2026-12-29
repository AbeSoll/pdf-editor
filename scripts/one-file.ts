// Packs the finished program into one HTML file that works without internet: PDF-editor.html.
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateSync } from 'fflate';

const DIST = 'dist', OUT = 'PDF-editor.html';
const page = await readFile(join(DIST, 'index.html'), 'utf8');
const src = /<script type="module"[^>]*src="\.\/([^"]+)"><\/script>/.exec(page), css = /<link rel="stylesheet"[^>]*href="\.\/([^"]+)">/.exec(page);
if (!src || !css) throw new Error('dist/index.html does not look as expected. Run "npm run build".');
// The text of a program inside a page may not hold anything that ends or opens a script.
const code = (await readFile(join(DIST, src[1]), 'utf8')).replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
const look = (await readFile(join(DIST, css[1]), 'utf8')).replace(/<\/(style)/gi, '<\\/$1');

const parts: string[] = [];
for (const name of (await readdir(join(DIST, 'files'))).sort()) {
  const packed = Buffer.from(deflateSync(await readFile(join(DIST, 'files', name)), { level: 9 })).toString('base64');
  parts.push(`<script type="text/plain" data-file="${name}">${packed}</script>`);
}
const head = page.replace(src[0], '').replace(css[0], () => `<style>${look}</style>`);
const end = `${parts.join('\n')}\n<script type="module">${code}</script>\n</body>`;
await writeFile(join(DIST, OUT), head.replace('</body>', () => end));
console.log(`${join(DIST, OUT)}  ${((await stat(join(DIST, OUT))).size / 1024 / 1024).toFixed(1)} MB`);
