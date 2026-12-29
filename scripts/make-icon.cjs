// Draws desktop/icon/*.svg in every size the systems want: icon.png, icon.ico (Windows) and icon.icns (Mac).
// Run it after changing a picture: npx electron scripts/make-icon.cjs
const { app, BrowserWindow } = require('electron');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const DIR = join(__dirname, '..', 'desktop', 'icon'), BIG = readFileSync(join(DIR, 'icon.svg'), 'utf8'), SMALL = readFileSync(join(DIR, 'small.svg'), 'utf8');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('data:text/html,<canvas>');
  /** `edge` is the empty room around the picture. A Mac wants it, the others do not. */
  const draw = async (size, edge = 0) => {
    const svg = `data:image/svg+xml;base64,${Buffer.from(size <= 32 ? SMALL : BIG).toString('base64')}`;
    const url = await win.webContents.executeJavaScript(`new Promise((ok, no) => {
      const i = new Image(); i.onerror = no;
      i.onload = () => { const c = document.createElement('canvas'), e = Math.round(${size} * ${edge}); c.width = c.height = ${size}; const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(i, e, e, ${size} - 2 * e, ${size} - 2 * e); ok(c.toDataURL('image/png')); };
      i.src = ${JSON.stringify(svg)};
    })`);
    return Buffer.from(url.split(',')[1], 'base64');
  };
  writeFileSync(join(DIR, 'icon.png'), await draw(512));

  const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256], pics = [];
  for (const s of sizes) pics.push(await draw(s));
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let at = head.length;
  sizes.forEach((s, i) => { const o = 6 + 16 * i; head[o] = head[o + 1] = s % 256; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(pics[i].length, o + 8); head.writeUInt32LE(at, o + 12); at += pics[i].length; });
  writeFileSync(join(DIR, 'icon.ico'), Buffer.concat([head, ...pics]));

  const parts = [];
  for (const [name, s] of [['ic11', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024]]) {
    const png = await draw(s, 100 / 1024), h = Buffer.alloc(8);
    h.write(name, 0, 'latin1'); h.writeUInt32BE(png.length + 8, 4);
    parts.push(h, png);
  }
  const all = Buffer.concat(parts), h = Buffer.alloc(8);
  h.write('icns', 0, 'latin1'); h.writeUInt32BE(all.length + 8, 4);
  writeFileSync(join(DIR, 'icon.icns'), Buffer.concat([h, all]));
  app.quit();
});
