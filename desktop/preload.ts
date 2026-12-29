// The only door between the page and the main program.
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Desktop, Order } from './bridge.ts';

const desktop: Desktop = {
  start: () => ipcRenderer.invoke('start'),
  // Only a file the person really picked or dropped has a path. A page cannot make one up.
  place: (f) => { const path = webUtils.getPathForFile(f); return path ? ipcRenderer.invoke('place', path) : Promise.resolve(null); },
  save: (o) => ipcRenderer.invoke('save', o),
  show: (id) => ipcRenderer.send('show', id),
  now: (n) => ipcRenderer.send('now', n),
  close: (saved) => ipcRenderer.send('close', saved),
  menu: (can) => ipcRenderer.send('menu', can),
  listen: (f) => { ipcRenderer.on('order', (_, o: Order) => f(o)); },
};
contextBridge.exposeInMainWorld('pdfEditor', desktop);
