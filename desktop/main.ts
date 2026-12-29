// The installed program: the editor in a window of its own, with a way to the person's files.
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, protocol, screen, session, shell, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, normalize, resolve, sep } from 'node:path';
import type { Kept, Now, OnDisk, Opened, Order } from './bridge.ts';
import { filesIn, whyNotSaved, writeSafely } from './disk.ts';

const PAGE = join(__dirname, 'page'), mac = process.platform === 'darwin', windows = process.platform === 'win32', APP_ID = 'PDFeditor.Program';
const ICON = join(__dirname, windows ? 'icon.ico' : 'icon.png'), LINKS = [join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'), app.getPath('desktop')];

// ---- The person's files --------------------------------------------------------------------

/** Every file the page may write to or show again. It only gets the ids. */
const places = new Map<string, string>();
const real = (path: string): Promise<string> => realpath(path).catch(() => resolve(path));
function place(path: string): OnDisk {
  let id = [...places].find(([, p]) => p === path)?.[0];
  if (!id) places.set(id = randomUUID(), path);
  return { id, name: basename(path), folder: basename(dirname(path)) || dirname(path) };
}
async function read(path: string): Promise<Opened | null> {
  try {
    const bytes = await readFile(path);
    app.addRecentDocument(path);
    return { ...place(path), bytes };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    dialog.showErrorBox(`“${basename(path)}” could not be opened`, code === 'ENOENT' ? 'The file is no longer there. It may have been moved or deleted.' : code === 'EBUSY' ? 'Another program is using it. Close it there and try again.' : code === 'EACCES' || code === 'EPERM' ? 'You are not allowed to read this file.' : `The file could not be read (${code ?? (e as Error).message}).`);
    return null;
  }
}

// ---- Windows ---------------------------------------------------------------------------------

interface Seat { win: BrowserWindow; file: Opened | null; now: Now | null }
const seats = new Map<number, Seat>();
const order = (s: Seat, o: Order): void => { if (!s.win.isDestroyed()) s.win.webContents.send('order', o); };
const seatOf = (w: BrowserWindow | null | undefined): Seat | undefined => (w ? seats.get(w.webContents.id) : undefined);
let quitting = false, quietUntil = 0;

const SIZE = join(app.getPath('userData'), 'window.json');
function lastSize(): { width: number; height: number; full: boolean } {
  const room = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workAreaSize;
  let w = 1320, h = 900, full = false;
  try { const s = JSON.parse(readFileSync(SIZE, 'utf8')) as { width: unknown; height: unknown; full: unknown }; if (Number(s.width) > 300 && Number(s.height) > 300) { w = Number(s.width); h = Number(s.height); } full = s.full === true; } catch { /* the first time */ }
  return { width: Math.min(w, room.width), height: Math.min(h, room.height), full };
}

function openWindow(file: Opened | null): void {
  const size = lastSize(), near = BrowserWindow.getFocusedWindow(), [x, y] = near && !near.isMaximized() && !near.isFullScreen() ? near.getPosition() : [];
  const win = new BrowserWindow({
    width: size.width, height: size.height, minWidth: 420, minHeight: 380, show: false, title: 'PDF editor', icon: mac ? undefined : ICON, backgroundColor: nativeTheme.shouldUseDarkColors ? '#10262f' : '#b7deea',
    ...(x !== undefined && y !== undefined ? { x: x + 28, y: y + 28 } : {}),
    webPreferences: { preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  const seat: Seat = { win, file, now: null }, id = win.webContents.id;
  seats.set(id, seat);
  if (windows) win.setAppDetails({ appId: APP_ID, appIconPath: ICON, appIconIndex: 0, relaunchCommand: `"${process.execPath}"`, relaunchDisplayName: 'PDF editor' });
  if (size.full) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.on('close', () => { if (!win.isMinimized()) { const b = win.getNormalBounds(); try { writeFileSync(SIZE, JSON.stringify({ width: b.width, height: b.height, full: win.isMaximized() })); } catch { /* the size is only a comfort */ } } });
  win.on('closed', () => { seats.delete(id); if (quitting && seats.size) app.quit(); });
  // The page only says that something is not saved. Asking what to do with it is done here.
  win.webContents.on('will-prevent-unload', (e) => {
    // Someone who leaves with several windows and presses Cancel once means all of them.
    if (Date.now() < quietUntil) return;
    const pick = dialog.showMessageBoxSync(win, {
      type: 'warning', title: 'PDF editor', message: `Save your changes in “${seat.now?.name ?? 'this file'}”?`, detail: 'If you do not save them, they are lost.',
      buttons: ['Save', 'Do not save', 'Cancel'], defaultId: 0, cancelId: 2, noLink: true,
    });
    if (pick === 1) e.preventDefault(); else if (pick === 0) order(seat, { do: 'save-and-close' }); else { if (quitting) quietUntil = Date.now() + 500; quitting = false; }
  });
  win.webContents.on('render-process-gone', (_, d) => {
    if (d.reason === 'clean-exit' || win.isDestroyed()) return;
    dialog.showMessageBoxSync(win, { type: 'error', title: 'PDF editor', message: 'This window stopped working and has to start again.', detail: 'Changes since the last time you saved are lost. The file itself is not damaged.', buttons: ['Start again'] });
    const path = seat.now?.id ? places.get(seat.now.id) : undefined;
    void (path ? read(path) : Promise.resolve(null)).then((f) => { seat.file = f; seat.now = null; if (!win.isDestroyed()) win.webContents.reload(); });
  });
  win.webContents.on('context-menu', (_, p) => { if (p.isEditable || p.selectionText) clipMenu(win, p.editFlags.canCut, p.editFlags.canCopy, p.editFlags.canPaste); });
  // Without a menu, Windows and Linux do not know these two keys.
  if (!mac) win.webContents.on('before-input-event', (e, k) => {
    if (k.type !== 'keyDown' || k.alt || k.shift) return;
    if (k.control && k.key.toLowerCase() === 'w') { e.preventDefault(); win.close(); } else if (k.key === 'F11') { e.preventDefault(); win.setFullScreen(!win.isFullScreen()); }
  });
  void win.loadURL('app://editor/index.html');
}
function clipMenu(win: BrowserWindow, cut: boolean, copy: boolean, paste: boolean): void {
  Menu.buildFromTemplate([{ role: 'cut', label: 'Cut', enabled: cut }, { role: 'copy', label: 'Copy', enabled: copy }, { role: 'paste', label: 'Paste', enabled: paste }]).popup({ window: win });
}
function front(win: BrowserWindow): void { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }

/** Opens a file from the disk: in the window that already shows it, in an unused window, or in a new one. */
async function openPath(path: string): Promise<void> {
  const full = await real(path);
  for (const s of seats.values()) { const p = s.now?.id && places.get(s.now.id); if (p && (await real(p)) === full) { front(s.win); return; } }
  const file = await read(path);
  if (!file) { if (!seats.size) openWindow(null); return; }
  const free = [...seats.values()].find((s) => s.now?.practice && !s.now.changed);
  if (free) { free.now = null; order(free, { do: 'open', file }); front(free.win); } else openWindow(file);
}
async function askForFiles(): Promise<void> {
  const o = { filters: [{ name: 'PDF', extensions: ['pdf'] }], properties: ['openFile' as const, 'multiSelections' as const] }, over = BrowserWindow.getFocusedWindow();
  const r = await (over ? dialog.showOpenDialog(over, o) : dialog.showOpenDialog(o));
  for (const p of r.filePaths) await openPath(p);
}

// ---- What the page may ask for -----------------------------------------------------------------

function handle<A extends unknown[], R>(what: string, f: (s: Seat, ...a: A) => R): void {
  ipcMain.handle(what, (e: IpcMainInvokeEvent, ...a) => { const s = seats.get(e.sender.id); if (!s || !e.senderFrame?.url.startsWith('app://editor/')) throw new Error('Not allowed.'); return f(s, ...(a as A)); });
}
function hear<A extends unknown[]>(what: string, f: (s: Seat, ...a: A) => void): void { ipcMain.on(what, (e, ...a) => { const s = seats.get(e.sender.id); if (s) f(s, ...(a as A)); }); }

handle('start', (s) => { const file = s.file; s.file = null; return { version: app.getVersion(), file }; });
handle('place', (_, path: string) => place(path).id);
handle('save', async (s, o: { bytes: Uint8Array; name: string; near: string | null; to: string | null }): Promise<Kept> => {
  let path = o.to ? places.get(o.to) : undefined;
  if (!path) {
    const near = o.near ? places.get(o.near) : undefined, folder = near ? dirname(near) : app.getPath('documents');
    const r = await dialog.showSaveDialog(s.win, { title: 'Save PDF', defaultPath: join(folder, basename(o.name)), filters: [{ name: 'PDF', extensions: ['pdf'] }], properties: ['createDirectory', 'showOverwriteConfirmation'] });
    if (r.canceled || !r.filePath) return 'cancelled';
    path = r.filePath;
    if (!/\.pdf$/i.test(path)) {
      path += '.pdf';
      if (existsSync(path) && dialog.showMessageBoxSync(s.win, { type: 'warning', title: 'PDF editor', message: `“${basename(path)}” is already there. Replace it?`, buttons: ['Replace', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true }) !== 0) return 'cancelled';
    }
  }
  const there = !!(await stat(path).catch(() => null));
  try { await writeSafely(path, o.bytes); } catch (e) { console.error(e); return { problem: whyNotSaved(e, path, there) }; }
  app.addRecentDocument(path);
  return place(path);
});
hear('show', (_, id: string) => { const p = places.get(id); if (p) shell.showItemInFolder(p); });
hear('now', (s, n: Now) => {
  s.now = n;
  if (mac && !s.win.isDestroyed()) { s.win.setRepresentedFilename((n.id && places.get(n.id)) || ''); s.win.setDocumentEdited(n.changed && !n.practice); }
});
hear('menu', (s, can: { copy: boolean; paste: boolean }) => clipMenu(s.win, can.copy, can.copy, can.paste));
hear('close', (s, saved: boolean) => { if (saved) s.win.close(); else quitting = false; });

// ---- The menu ------------------------------------------------------------------------------------

/** Only a Mac has a menu, because it needs one for copy and paste. Everywhere else everything is in the window itself. */
function menu(): Menu | null {
  if (!mac) return null;
  const go = (what: Exclude<Order['do'], 'open'>) => () => { const s = seatOf(BrowserWindow.getFocusedWindow()); if (s) order(s, { do: what }); };
  const items: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    { label: 'File', submenu: [{ label: 'New window', accelerator: 'Cmd+N', click: () => openWindow(null) }, { label: 'Open…', accelerator: 'Cmd+O', click: () => void askForFiles() }, { role: 'recentDocuments', submenu: [{ role: 'clearRecentDocuments' }] }, { type: 'separator' }, { role: 'close' }, { label: 'Save', accelerator: 'Cmd+S', click: go('save') }, { label: 'Save as…', accelerator: 'Cmd+Shift+S', click: go('save-as') }] },
    { label: 'Edit', submenu: [{ label: 'Undo', accelerator: 'Cmd+Z', click: go('undo') }, { label: 'Redo', accelerator: 'Cmd+Shift+Z', click: go('redo') }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' }, { label: 'Find', accelerator: 'Cmd+F', click: go('find') }] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'How it works', click: go('help') }] },
  ];
  return Menu.buildFromTemplate(items);
}

// ---- Start -----------------------------------------------------------------------------------------

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
/** The page may only use what came with the program. */
const RULES = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob: data:; connect-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self' data: blob:; img-src 'self' data: blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

async function programFile(url: string): Promise<Response> {
  const path = normalize(join(PAGE, decodeURIComponent(new URL(url).pathname)));
  if (!path.startsWith(PAGE + sep)) return new Response(null, { status: 404 });
  try { return new Response(new Uint8Array(await readFile(path)), { headers: { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream', 'Content-Security-Policy': RULES, 'X-Content-Type-Options': 'nosniff' } }); } catch { return new Response(null, { status: 404 }); }
}

/** Windows only, once after installing: the start menu and the desktop. The id makes the taskbar show the right name and picture. */
function makeLinks(): void {
  for (const folder of LINKS) {
    const o = { target: process.execPath, icon: ICON, iconIndex: 0, description: 'Change the words, pictures and pages of any PDF', cwd: dirname(process.execPath) }, file = join(folder, 'PDF editor.lnk');
    if (!shell.writeShortcutLink(file, 'create', { ...o, appUserModelId: APP_ID }) && !shell.writeShortcutLink(file, 'create', o)) console.error('No icon in', folder);
  }
}

function start(): void {
  const early: string[] = [];
  let ready = false;
  app.on('open-file', (e, path) => { e.preventDefault(); if (ready) void openPath(path); else early.push(path); });
  app.on('second-instance', (_, args, folder) => { const f = filesIn(args.slice(1), folder), last = [...seats.values()].at(-1); if (!f.length) { if (last) front(last.win); else openWindow(null); } void (async () => { for (const p of f) await openPath(p); })(); });
  app.on('window-all-closed', () => { if (!mac || quitting) app.quit(); });
  app.on('activate', () => { if (ready && !seats.size) openWindow(null); });
  app.on('before-quit', () => { quitting = true; });
  app.on('web-contents-created', (_, c) => { c.setWindowOpenHandler(() => ({ action: 'deny' })); c.on('will-navigate', (e) => e.preventDefault()); c.on('will-attach-webview', (e) => e.preventDefault()); });
  void app.whenReady().then(async () => {
    protocol.handle('app', (r) => programFile(r.url));
    // Nothing leaves this computer, and nothing is loaded from outside.
    session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(app|blob|data|devtools):/.test(d.url) }));
    // Otherwise a word list for the spell checker is fetched at the first start.
    session.defaultSession.setSpellCheckerEnabled(false);
    session.defaultSession.setSpellCheckerLanguages([]);
    session.defaultSession.setPermissionRequestHandler((_, __, done) => done(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    Menu.setApplicationMenu(menu());
    ready = true;
    const files = [...early, ...filesIn(process.argv.slice(app.isPackaged ? 1 : 2), process.cwd())];
    for (const p of files) await openPath(p);
    if (!seats.size) openWindow(null);
    if (windows && process.argv.includes('--make-links')) makeLinks();
  });
}

if (windows) app.setAppUserModelId(APP_ID);
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } }]);
if (app.requestSingleInstanceLock()) start();
else app.quit();
