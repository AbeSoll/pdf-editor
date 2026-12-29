"use strict";
const electron = require("electron");
const node_crypto = require("node:crypto");
const node_fs = require("node:fs");
const promises = require("node:fs/promises");
const node_path = require("node:path");
const codeOf = (e) => e?.code ?? "";
const TRY_DIRECTLY = /* @__PURE__ */ new Set(["EPERM", "EACCES", "EBUSY", "EXDEV", "ENOTSUP", "EINVAL", "ENAMETOOLONG"]);
async function writeSafely(path, bytes, aside = process.platform !== "darwin") {
  const link = await promises.lstat(path).then((s) => s.isSymbolicLink(), () => false), target = link ? await promises.realpath(path).catch(() => path) : path, old = await promises.stat(target).catch(() => null);
  if (old) await promises.access(target, node_fs.constants.W_OK);
  if (aside) {
    const temp = node_path.join(node_path.dirname(target), `~${process.pid}-${Date.now().toString(36)}.tmp`);
    try {
      await promises.writeFile(temp, bytes, { flag: "wx", flush: true, ...old ? { mode: old.mode & 511 } : {} });
      await promises.rename(temp, target);
      return;
    } catch (e) {
      await promises.rm(temp, { force: true }).catch(() => void 0);
      if (!TRY_DIRECTLY.has(codeOf(e))) throw e;
    }
  }
  const before = old ? await promises.readFile(target) : null;
  try {
    await promises.writeFile(target, bytes, { flush: true });
  } catch (e) {
    if (!before) await promises.rm(target, { force: true }).catch(() => void 0);
    else if ((await promises.stat(target).catch(() => null))?.size !== before.length) await promises.writeFile(target, before).catch(() => void 0);
    throw e;
  }
}
function whyNotSaved(e, path, there, windows2 = process.platform === "win32") {
  const name = node_path.basename(path), code = codeOf(e);
  if (code === "ENOSPC" || code === "EDQUOT") return "The disk is full. Make some room, or save the file somewhere else.";
  if (code === "EBUSY" || windows2 && there && (code === "EPERM" || code === "EACCES")) return `“${name}” is open in another program, or it is protected. Close it there and save again, or save under another name.`;
  if (code === "EROFS") return "That place can only be read. Save the file somewhere else.";
  if (code === "EPERM" || code === "EACCES") return there ? `“${name}” is protected against changes. Save under another name.` : "You are not allowed to save in that folder. Choose another one.";
  if (code === "ENOENT" || code === "ENOTDIR") return "That folder is no longer there. Save the file somewhere else.";
  if (code === "EISDIR") return `“${name}” is a folder. Save under another name.`;
  if (code === "ENAMETOOLONG") return "That name is too long. Save under a shorter one.";
  return `The file could not be saved (${code || e?.message || "unknown reason"}).`;
}
function filesIn(args, from) {
  const out = [];
  for (const a of args) {
    if (!a || a.startsWith("-")) continue;
    if (/^file:\/\//i.test(a)) {
      try {
        out.push(decodeURIComponent(new URL(a).pathname).replace(/^\/([a-z]:)/i, "$1"));
      } catch {
      }
      continue;
    }
    if (/^[a-z][\w+.-]+:\/\//i.test(a)) continue;
    out.push(/^([a-z]:)?[\\/]/i.test(a) ? a : node_path.join(from, a));
  }
  return out.filter((p) => /\.pdf$/i.test(p));
}
const PAGE = node_path.join(__dirname, "page"), mac = process.platform === "darwin", windows = process.platform === "win32", APP_ID = "PDFeditor.Program";
const ICON = node_path.join(__dirname, windows ? "icon.ico" : "icon.png"), LINKS = [node_path.join(electron.app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs"), electron.app.getPath("desktop")];
const places = /* @__PURE__ */ new Map();
const real = (path) => promises.realpath(path).catch(() => node_path.resolve(path));
function place(path) {
  let id = [...places].find(([, p]) => p === path)?.[0];
  if (!id) places.set(id = node_crypto.randomUUID(), path);
  return { id, name: node_path.basename(path), folder: node_path.basename(node_path.dirname(path)) || node_path.dirname(path) };
}
async function read(path) {
  try {
    const bytes = await promises.readFile(path);
    electron.app.addRecentDocument(path);
    return { ...place(path), bytes };
  } catch (e) {
    const code = e.code;
    electron.dialog.showErrorBox(`“${node_path.basename(path)}” could not be opened`, code === "ENOENT" ? "The file is no longer there. It may have been moved or deleted." : code === "EBUSY" ? "Another program is using it. Close it there and try again." : code === "EACCES" || code === "EPERM" ? "You are not allowed to read this file." : `The file could not be read (${code ?? e.message}).`);
    return null;
  }
}
const seats = /* @__PURE__ */ new Map();
const order = (s, o) => {
  if (!s.win.isDestroyed()) s.win.webContents.send("order", o);
};
const seatOf = (w) => w ? seats.get(w.webContents.id) : void 0;
let quitting = false, quietUntil = 0;
const SIZE = node_path.join(electron.app.getPath("userData"), "window.json");
function lastSize() {
  const room = electron.screen.getDisplayNearestPoint(electron.screen.getCursorScreenPoint()).workAreaSize;
  let w = 1320, h = 900, full = false;
  try {
    const s = JSON.parse(node_fs.readFileSync(SIZE, "utf8"));
    if (Number(s.width) > 300 && Number(s.height) > 300) {
      w = Number(s.width);
      h = Number(s.height);
    }
    full = s.full === true;
  } catch {
  }
  return { width: Math.min(w, room.width), height: Math.min(h, room.height), full };
}
function openWindow(file) {
  const size = lastSize(), near = electron.BrowserWindow.getFocusedWindow(), [x, y] = near && !near.isMaximized() && !near.isFullScreen() ? near.getPosition() : [];
  const win = new electron.BrowserWindow({
    width: size.width,
    height: size.height,
    minWidth: 420,
    minHeight: 380,
    show: false,
    title: "PDF editor",
    icon: mac ? void 0 : ICON,
    backgroundColor: electron.nativeTheme.shouldUseDarkColors ? "#10262f" : "#b7deea",
    ...x !== void 0 && y !== void 0 ? { x: x + 28, y: y + 28 } : {},
    webPreferences: { preload: node_path.join(__dirname, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false }
  });
  const seat = { win, file, now: null }, id = win.webContents.id;
  seats.set(id, seat);
  if (windows) win.setAppDetails({ appId: APP_ID, appIconPath: ICON, appIconIndex: 0, relaunchCommand: `"${process.execPath}"`, relaunchDisplayName: "PDF editor" });
  if (size.full) win.maximize();
  win.once("ready-to-show", () => win.show());
  win.on("close", () => {
    if (!win.isMinimized()) {
      const b = win.getNormalBounds();
      try {
        node_fs.writeFileSync(SIZE, JSON.stringify({ width: b.width, height: b.height, full: win.isMaximized() }));
      } catch {
      }
    }
  });
  win.on("closed", () => {
    seats.delete(id);
    if (quitting && seats.size) electron.app.quit();
  });
  win.webContents.on("will-prevent-unload", (e) => {
    if (Date.now() < quietUntil) return;
    const pick = electron.dialog.showMessageBoxSync(win, {
      type: "warning",
      title: "PDF editor",
      message: `Save your changes in “${seat.now?.name ?? "this file"}”?`,
      detail: "If you do not save them, they are lost.",
      buttons: ["Save", "Do not save", "Cancel"],
      defaultId: 0,
      cancelId: 2,
      noLink: true
    });
    if (pick === 1) e.preventDefault();
    else if (pick === 0) order(seat, { do: "save-and-close" });
    else {
      if (quitting) quietUntil = Date.now() + 500;
      quitting = false;
    }
  });
  win.webContents.on("render-process-gone", (_, d) => {
    if (d.reason === "clean-exit" || win.isDestroyed()) return;
    electron.dialog.showMessageBoxSync(win, { type: "error", title: "PDF editor", message: "This window stopped working and has to start again.", detail: "Changes since the last time you saved are lost. The file itself is not damaged.", buttons: ["Start again"] });
    const path = seat.now?.id ? places.get(seat.now.id) : void 0;
    void (path ? read(path) : Promise.resolve(null)).then((f) => {
      seat.file = f;
      seat.now = null;
      if (!win.isDestroyed()) win.webContents.reload();
    });
  });
  win.webContents.on("context-menu", (_, p) => {
    if (p.isEditable || p.selectionText) clipMenu(win, p.editFlags.canCut, p.editFlags.canCopy, p.editFlags.canPaste);
  });
  if (!mac) win.webContents.on("before-input-event", (e, k) => {
    if (k.type !== "keyDown" || k.alt || k.shift) return;
    if (k.control && k.key.toLowerCase() === "w") {
      e.preventDefault();
      win.close();
    } else if (k.key === "F11") {
      e.preventDefault();
      win.setFullScreen(!win.isFullScreen());
    }
  });
  void win.loadURL("app://editor/index.html");
}
function clipMenu(win, cut, copy, paste) {
  electron.Menu.buildFromTemplate([{ role: "cut", label: "Cut", enabled: cut }, { role: "copy", label: "Copy", enabled: copy }, { role: "paste", label: "Paste", enabled: paste }]).popup({ window: win });
}
function front(win) {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
async function openPath(path) {
  const full = await real(path);
  for (const s of seats.values()) {
    const p = s.now?.id && places.get(s.now.id);
    if (p && await real(p) === full) {
      front(s.win);
      return;
    }
  }
  const file = await read(path);
  if (!file) {
    if (!seats.size) openWindow(null);
    return;
  }
  const free = [...seats.values()].find((s) => s.now?.practice && !s.now.changed);
  if (free) {
    free.now = null;
    order(free, { do: "open", file });
    front(free.win);
  } else openWindow(file);
}
async function askForFiles() {
  const o = { filters: [{ name: "PDF", extensions: ["pdf"] }], properties: ["openFile", "multiSelections"] }, over = electron.BrowserWindow.getFocusedWindow();
  const r = await (over ? electron.dialog.showOpenDialog(over, o) : electron.dialog.showOpenDialog(o));
  for (const p of r.filePaths) await openPath(p);
}
function handle(what, f) {
  electron.ipcMain.handle(what, (e, ...a) => {
    const s = seats.get(e.sender.id);
    if (!s || !e.senderFrame?.url.startsWith("app://editor/")) throw new Error("Not allowed.");
    return f(s, ...a);
  });
}
function hear(what, f) {
  electron.ipcMain.on(what, (e, ...a) => {
    const s = seats.get(e.sender.id);
    if (s) f(s, ...a);
  });
}
handle("start", (s) => {
  const file = s.file;
  s.file = null;
  return { version: electron.app.getVersion(), file };
});
handle("place", (_, path) => place(path).id);
handle("save", async (s, o) => {
  let path = o.to ? places.get(o.to) : void 0;
  if (!path) {
    const near = o.near ? places.get(o.near) : void 0, folder = near ? node_path.dirname(near) : electron.app.getPath("documents");
    const r = await electron.dialog.showSaveDialog(s.win, { title: "Save PDF", defaultPath: node_path.join(folder, node_path.basename(o.name)), filters: [{ name: "PDF", extensions: ["pdf"] }], properties: ["createDirectory", "showOverwriteConfirmation"] });
    if (r.canceled || !r.filePath) return "cancelled";
    path = r.filePath;
    if (!/\.pdf$/i.test(path)) {
      path += ".pdf";
      if (node_fs.existsSync(path) && electron.dialog.showMessageBoxSync(s.win, { type: "warning", title: "PDF editor", message: `“${node_path.basename(path)}” is already there. Replace it?`, buttons: ["Replace", "Cancel"], defaultId: 1, cancelId: 1, noLink: true }) !== 0) return "cancelled";
    }
  }
  const there = !!await promises.stat(path).catch(() => null);
  try {
    await writeSafely(path, o.bytes);
  } catch (e) {
    console.error(e);
    return { problem: whyNotSaved(e, path, there) };
  }
  electron.app.addRecentDocument(path);
  return place(path);
});
hear("show", (_, id) => {
  const p = places.get(id);
  if (p) electron.shell.showItemInFolder(p);
});
hear("now", (s, n) => {
  s.now = n;
  if (mac && !s.win.isDestroyed()) {
    s.win.setRepresentedFilename(n.id && places.get(n.id) || "");
    s.win.setDocumentEdited(n.changed && !n.practice);
  }
});
hear("menu", (s, can) => clipMenu(s.win, can.copy, can.copy, can.paste));
hear("close", (s, saved) => {
  if (saved) s.win.close();
  else quitting = false;
});
function menu() {
  if (!mac) return null;
  const go = (what) => () => {
    const s = seatOf(electron.BrowserWindow.getFocusedWindow());
    if (s) order(s, { do: what });
  };
  const items = [
    { role: "appMenu" },
    { label: "File", submenu: [{ label: "New window", accelerator: "Cmd+N", click: () => openWindow(null) }, { label: "Open…", accelerator: "Cmd+O", click: () => void askForFiles() }, { role: "recentDocuments", submenu: [{ role: "clearRecentDocuments" }] }, { type: "separator" }, { role: "close" }, { label: "Save", accelerator: "Cmd+S", click: go("save") }, { label: "Save as…", accelerator: "Cmd+Shift+S", click: go("save-as") }] },
    { label: "Edit", submenu: [{ label: "Undo", accelerator: "Cmd+Z", click: go("undo") }, { label: "Redo", accelerator: "Cmd+Shift+Z", click: go("redo") }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }, { type: "separator" }, { label: "Find", accelerator: "Cmd+F", click: go("find") }] },
    { role: "windowMenu" },
    { role: "help", submenu: [{ label: "How it works", click: go("help") }] }
  ];
  return electron.Menu.buildFromTemplate(items);
}
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".wasm": "application/wasm", ".ttf": "font/ttf", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8" };
const RULES = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob: data:; connect-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self' data: blob:; img-src 'self' data: blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";
async function programFile(url) {
  const path = node_path.normalize(node_path.join(PAGE, decodeURIComponent(new URL(url).pathname)));
  if (!path.startsWith(PAGE + node_path.sep)) return new Response(null, { status: 404 });
  try {
    return new Response(new Uint8Array(await promises.readFile(path)), { headers: { "Content-Type": TYPES[node_path.extname(path)] ?? "application/octet-stream", "Content-Security-Policy": RULES, "X-Content-Type-Options": "nosniff" } });
  } catch {
    return new Response(null, { status: 404 });
  }
}
function makeLinks() {
  for (const folder of LINKS) {
    const o = { target: process.execPath, icon: ICON, iconIndex: 0, description: "Change the words, pictures and pages of any PDF", cwd: node_path.dirname(process.execPath) }, file = node_path.join(folder, "PDF editor.lnk");
    if (!electron.shell.writeShortcutLink(file, "create", { ...o, appUserModelId: APP_ID }) && !electron.shell.writeShortcutLink(file, "create", o)) console.error("No icon in", folder);
  }
}
function start() {
  const early = [];
  let ready = false;
  electron.app.on("open-file", (e, path) => {
    e.preventDefault();
    if (ready) void openPath(path);
    else early.push(path);
  });
  electron.app.on("second-instance", (_, args, folder) => {
    const f = filesIn(args.slice(1), folder), last = [...seats.values()].at(-1);
    if (!f.length) {
      if (last) front(last.win);
      else openWindow(null);
    }
    void (async () => {
      for (const p of f) await openPath(p);
    })();
  });
  electron.app.on("window-all-closed", () => {
    if (!mac || quitting) electron.app.quit();
  });
  electron.app.on("activate", () => {
    if (ready && !seats.size) openWindow(null);
  });
  electron.app.on("before-quit", () => {
    quitting = true;
  });
  electron.app.on("web-contents-created", (_, c) => {
    c.setWindowOpenHandler(() => ({ action: "deny" }));
    c.on("will-navigate", (e) => e.preventDefault());
    c.on("will-attach-webview", (e) => e.preventDefault());
  });
  void electron.app.whenReady().then(async () => {
    electron.protocol.handle("app", (r) => programFile(r.url));
    electron.session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(app|blob|data|devtools):/.test(d.url) }));
    electron.session.defaultSession.setSpellCheckerEnabled(false);
    electron.session.defaultSession.setSpellCheckerLanguages([]);
    electron.session.defaultSession.setPermissionRequestHandler((_, __, done) => done(false));
    electron.session.defaultSession.setPermissionCheckHandler(() => false);
    electron.Menu.setApplicationMenu(menu());
    ready = true;
    const files = [...early, ...filesIn(process.argv.slice(electron.app.isPackaged ? 1 : 2), process.cwd())];
    for (const p of files) await openPath(p);
    if (!seats.size) openWindow(null);
    if (windows && process.argv.includes("--make-links")) makeLinks();
  });
}
if (windows) electron.app.setAppUserModelId(APP_ID);
electron.protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } }]);
if (electron.app.requestSingleInstanceLock()) start();
else electron.app.quit();
