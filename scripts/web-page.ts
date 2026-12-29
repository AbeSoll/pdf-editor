// Puts the web page into the folder "docs", where GitHub Pages takes it from. It runs as part of: npm run program
// When GitHub Pages is set to show the whole project instead, the index.html up there leads to this folder ("onerror").
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const OUT = 'docs', ADDRESS = 'https://abesoll.github.io/pdf-editor/', ABOUT = 'Click on the words of any PDF and type, move pictures, fill in forms, sign, and save. Free, and your file stays on your device.';
// The browser itself makes sure that a file cannot be sent to another place. The installed program has the same rules.
const RULES = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob: data:; connect-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self' data: blob:; img-src 'self' data: blob:; form-action 'none'; base-uri 'none'";

let page = await readFile('dist/index.html', 'utf8');
const put = (old: string | RegExp, now: string[]): void => {
  const next = page.replace(old, () => now.join('\n    '));
  if (next === page) throw new Error(`dist/index.html does not look as expected: ${old}`);
  page = next;
};
put('<meta charset="utf-8" />', ['<meta charset="utf-8" />', `<meta http-equiv="Content-Security-Policy" content="${RULES}" />`]);
put(/<meta name="claude:search"[^>]*>/, [
  '<link rel="icon" type="image/svg+xml" href="./icon.svg" />', '<link rel="apple-touch-icon" href="./icon.png" />', `<link rel="canonical" href="${ADDRESS}" />`,
  // What a chat program shows when somebody shares the address.
  '<meta property="og:type" content="website" />', '<meta property="og:title" content="PDF editor" />', `<meta property="og:description" content="${ABOUT}" />`,
  `<meta property="og:url" content="${ADDRESS}" />`, `<meta property="og:image" content="${ADDRESS}editor.png" />`, '<meta name="twitter:card" content="summary_large_image" />',
]);
put('<div id="root"></div>', ['<div id="root"><p style="margin: 40vh 24px 0; text-align: center">Opening the editor…</p></div>']);

for (const part of ['assets', 'files']) { await rm(join(OUT, part), { recursive: true, force: true }); await cp(join('dist', part), join(OUT, part), { recursive: true }); }
for (const icon of ['icon.svg', 'icon.png']) await cp(join('desktop/icon', icon), join(OUT, icon));
await writeFile(join(OUT, 'index.html'), page);
await writeFile(join(OUT, '.nojekyll'), ''); // GitHub shows the files as they are
console.log(`${OUT}  ${ADDRESS}`);
