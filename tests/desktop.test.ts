// The installed program: writing files, and that the folder the installers copy fits the rest.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { filesIn, whyNotSaved, writeSafely } from '../desktop/disk.ts';

const folder = mkdtempSync(join(tmpdir(), 'pdf-editor-test-'));
after(() => rmSync(folder, { recursive: true, force: true }));
const bytes = (s: string): Uint8Array => new TextEncoder().encode(s), read = (f: string): string => readFileSync(f, 'utf8');
const problem = (code: string): Error => Object.assign(new Error(code), { code });

for (const aside of [true, false]) test(`a file is written completely, ${aside ? 'next to the old one first' : 'straight into its place'}`, async () => {
  const f = join(folder, `one-${aside}.pdf`);
  await writeSafely(f, bytes('first'), aside);
  assert.equal(read(f), 'first');
  writeFileSync(f, 'a much longer second version', { mode: 0o640 });
  const mode = statSync(f).mode;
  await writeSafely(f, bytes('third'), aside);
  assert.equal(read(f), 'third');
  assert.equal(statSync(f).mode, mode, 'who may read it stays the same');
  assert.deepEqual(readdirSync(folder).filter((n) => n.endsWith('.tmp')), [], 'nothing is left over');
});

test('a link to a file stays a link', { skip: process.platform === 'win32' }, async () => {
  const f = join(folder, 'real.pdf'), link = join(folder, 'link.pdf');
  writeFileSync(f, 'old'); symlinkSync(f, link);
  await writeSafely(link, bytes('new'), true);
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.equal(read(f), 'new');
});

test('a folder that is gone says so', async () => {
  const f = join(folder, 'gone', 'x.pdf');
  await assert.rejects(writeSafely(f, bytes('x'), true), (e) => /no longer there/.test(whyNotSaved(e, f, false)));
  assert.match(whyNotSaved(problem('EBUSY'), 'a/Bill.pdf', true, true), /“Bill\.pdf” is open in another program/);
  assert.match(whyNotSaved(problem('EPERM'), 'a/Bill.pdf', true, true), /open in another program, or it is protected/);
  assert.match(whyNotSaved(problem('EACCES'), 'a/Bill.pdf', false, true), /not allowed to save in that folder/);
  assert.match(whyNotSaved(problem('ENOSPC'), 'a/Bill.pdf', true), /disk is full/);
});

test('files that come with a double click', () => {
  assert.deepEqual(filesIn(['--some-switch', 'https://example.com/a.pdf', 'notes.txt', '/home/me/A b.PDF'], '/home/me'), ['/home/me/A b.PDF']);
  assert.deepEqual(filesIn(['C:\\Users\\me\\Bill 50%.pdf', '\\\\server\\share\\x.pdf'], '/x'), ['C:\\Users\\me\\Bill 50%.pdf', '\\\\server\\share\\x.pdf']);
  assert.deepEqual(filesIn(['file:///home/me/%C3%84pfel.pdf', 'file:///C:/a%20b.pdf'], '/x'), ['/home/me/Äpfel.pdf', 'C:/a b.pdf']);
  assert.deepEqual(filesIn(['b.pdf'], join('/a')), [join('/a', 'b.pdf')]);
});

test('the folder that gets installed is up to date', () => {
  const own = JSON.parse(read('package.json')) as { version: string; devDependencies: { electron: string } }, there = JSON.parse(read('program/package.json')) as { version: string; main: string };
  assert.equal(there.version, own.version, 'run "npm run program" after changing the version');
  assert.ok(read('program/Info.plist').includes(`<string>${own.version}</string>`));
  for (const f of [there.main, 'preload.cjs', 'icon.png', 'icon.ico', 'icon.icns', 'remove.ps1', 'page/index.html']) assert.ok(existsSync(join('program', f)), f);
  assert.equal(read('program/remove.ps1'), read('desktop/remove.ps1'));
  for (const [, f] of read('program/page/index.html').matchAll(/(?:src|href)="\.?\/?(assets\/[^"]+)"/g)) assert.ok(existsSync(join('program/page', f)), f);
  const frames = read('program/frames.txt').trim().split('\n').map((l) => l.split(' ')), sums = JSON.parse(read('node_modules/electron/checksums.json')) as Record<string, string>;
  assert.deepEqual(frames.map((f) => f[0]).sort(), ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']);
  for (const [name, address, sum] of frames) { const file = `electron-v${own.devDependencies.electron}-${name}.zip`; assert.equal(address, `https://github.com/electron/electron/releases/download/v${own.devDependencies.electron}/${file}`); assert.equal(sum, sums[file], file); }
});

test('the lines in the guide are the lines of the installers', () => {
  const guide = read('README.md');
  for (const f of ['install.sh', 'install.ps1']) {
    const script = read(f);
    // Windows reads a script it gets this way as plain letters only.
    assert.ok(/^[\x00-\x7f]*$/.test(script), `${f} has only plain letters`);
    const lines = [...script.matchAll(/^# +((?:curl|irm) .+)$/gm)].map((m) => m[1]);
    assert.ok(lines.length > 0);
    for (const l of lines) assert.ok(guide.split('\n').some((g) => g.trim() === l), `the guide has: ${l}`);
  }
});
