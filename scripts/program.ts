// Puts together the folder "program": everything the installers copy to a laptop. Run it with: npm run program
import { build } from 'vite';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const OUT = 'program', FRAMES = ['win32-x64', 'win32-arm64', 'darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64'];
const { version } = JSON.parse(await readFile('package.json', 'utf8')) as { version: string };
const frame = (JSON.parse(await readFile('node_modules/electron/package.json', 'utf8')) as { version: string }).version;
const sums = JSON.parse(await readFile('node_modules/electron/checksums.json', 'utf8')) as Record<string, string>;

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
await build({
  configFile: false, logLevel: 'warn', publicDir: false,
  build: { ssr: true, outDir: OUT, emptyOutDir: false, target: 'node24', minify: false, rollupOptions: { input: { main: 'desktop/main.ts', preload: 'desktop/preload.ts' }, external: ['electron'], output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
});
for (const part of ['index.html', 'assets', 'files']) await cp(join('dist', part), join(OUT, 'page', part), { recursive: true });
for (const icon of ['icon.png', 'icon.ico', 'icon.icns']) await cp(join('desktop/icon', icon), join(OUT, icon));
await cp('desktop/remove.ps1', join(OUT, 'remove.ps1'));
await writeFile(join(OUT, 'package.json'), `${JSON.stringify({ name: 'pdf-editor', productName: 'PDF editor', version, main: 'main.cjs', desktopName: 'pdf-editor.desktop' }, null, 2)}\n`);
await writeFile(join(OUT, 'Info.plist'), (await readFile('desktop/Info.plist', 'utf8')).replaceAll('{version}', version));

// The window itself (Electron) is not kept here. The installers get it from its makers and check that every byte is right.
const lines = FRAMES.map((f) => { const name = `electron-v${frame}-${f}.zip`; if (!sums[name]) throw new Error(`No checksum for ${name}.`); return `${f} https://github.com/electron/electron/releases/download/v${frame}/${name} ${sums[name]}`; });
await writeFile(join(OUT, 'frames.txt'), `${lines.join('\n')}\n`);
console.log(`${OUT}  version ${version}, in Electron ${frame}`);
