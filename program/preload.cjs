"use strict";
const electron = require("electron");
const desktop = {
  start: () => electron.ipcRenderer.invoke("start"),
  // Only a file the person really picked or dropped has a path. A page cannot make one up.
  place: (f) => {
    const path = electron.webUtils.getPathForFile(f);
    return path ? electron.ipcRenderer.invoke("place", path) : Promise.resolve(null);
  },
  save: (o) => electron.ipcRenderer.invoke("save", o),
  show: (id) => electron.ipcRenderer.send("show", id),
  now: (n) => electron.ipcRenderer.send("now", n),
  close: (saved) => electron.ipcRenderer.send("close", saved),
  menu: (can) => electron.ipcRenderer.send("menu", can),
  listen: (f) => {
    electron.ipcRenderer.on("order", (_, o) => f(o));
  }
};
electron.contextBridge.exposeInMainWorld("pdfEditor", desktop);
