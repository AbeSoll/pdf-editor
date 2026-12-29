// What the screens show, and everything a person can do.
import { create } from 'zustand';
import type { DocInfo, FieldValue, FieldView, FoundView, LookView, NewLook, OpenAnswer, PageInfo, TextCommand, TextUi, ThingView, Warning } from '../engine/editor.ts';
import type { Ink, PictureData, ShapeKind } from '../engine/content/add.ts';
import type { ShapeLook } from '../engine/content/moves.ts';
import type { StyleChange } from '../engine/text/typing.ts';
import type { FamilyId } from '../engine/fonts/library.ts';
import { countIn } from '../engine/text/find.ts';
import type { Mat } from '../engine/core/matrix.ts';
import { stamp } from './canvas.ts';
import { desktop } from './desktop.ts';
import { ask, later, Skipped } from './engine.ts';
import { pickFiles, readPicture, saveFile } from './files.ts';

export type Tool = 'edit' | 'text' | 'draw' | 'highlight' | 'shape' | 'erase';
export type Dialog = null | 'sign' | 'password' | 'password-add' | 'unlock' | 'help' | 'legal' | 'replace-file';
export interface Toast { id: number; text: string; bad?: boolean; action?: { label: string; run: () => void } }
export interface Picked { page: number; ids: string[] }
interface State {
  doc: DocInfo | null;
  name: string;
  /** The name of the file as it was opened. */
  original: string;
  practice: boolean;
  /** Only in the installed program: where the open file lies, and where it was saved last. */
  from: string | null;
  kept: { id: string; name: string } | null;
  readOnly: boolean;
  warnings: Warning[];
  /** What is being waited for, in words. */
  busy: string | null;
  dialog: Dialog;
  toasts: Toast[];
  tool: Tool;
  /** Screen pixels per point. */
  zoom: number;
  fit: 'width' | 'page' | null;
  /** The page in the middle of the screen, counted from 0. */
  current: number;
  panel: boolean;
  finding: boolean;
  /** Found words by page version; `at` is the one being shown: page and place in its list. */
  find: { query: string; exact: boolean; hits: Record<number, FoundView[]>; at: [number, number] | null; busy: boolean };
  things: Record<number, ThingView[]>;
  /** Boxes to fill in, by page version. */
  fields: Record<number, FieldView[]>;
  /** The signature box that was clicked. */
  signAt: { page: number; corners: number[] } | null;
  picked: Picked | null;
  /** Pages picked in the list of pages. */
  pagesPicked: number[];
  text: TextUi | null;
  /** Things below move down by themselves when text gets longer. */
  push: boolean;
  fonts: string[];
  /** Look of new text, and of pens and shapes. */
  look: NewLook;
  pen: Ink;
  marker: number;
  shape: { kind: ShapeKind; color: number; width: number; fill: number | null };
  /** The last drawn signature, kept until the window is closed. */
  signature: number[][] | null;
}

export const useApp = create<State>(() => ({
  doc: null, name: '', original: '', practice: false, from: null, kept: null, readOnly: false, warnings: [], busy: null, dialog: null, toasts: [], tool: 'edit', zoom: 1.3, fit: 'width', current: 0, panel: false, finding: false,
  find: { query: '', exact: false, hits: {}, at: null, busy: false }, things: {}, fields: {}, signAt: null, picked: null, pagesPicked: [], text: null, push: true, fonts: [],
  look: { family: 'sans', size: 14, color: 0 }, pen: { color: 0x1746a2, width: 2 }, marker: 0xffe45c, shape: { kind: 'rect', color: 0xc8322b, width: 2, fill: null }, signature: null,
}));
export const get = useApp.getState, set = useApp.setState;

// ---- Messages ------------------------------------------------------------------------

let toastId = 1;
export function say(text: string, o: { bad?: boolean; action?: Toast['action']; stay?: number } = {}): void {
  const t: Toast = { id: toastId++, text, bad: o.bad, action: o.action };
  set((s) => ({ toasts: [...s.toasts.filter((x) => x.text !== text).slice(-2), t] }));
  setTimeout(() => dismiss(t.id), o.stay ?? (o.bad ? 9000 : 4500));
}
export const dismiss = (id: number): void => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
const problem = (e: unknown, what: string): void => {
  if (e instanceof Skipped) return;
  console.error(e);
  const m = e instanceof Error ? e.message : '';
  say(/^[A-Z][^{}<>]*\.$/.test(m) && m.length < 160 ? m : `${what} did not work. Nothing was changed.`, { bad: true });
};

/** Runs a change, one after the other, and shows a note while it takes long. */
let chain: Promise<unknown> = Promise.resolve();
export function run<T>(what: string, work: () => Promise<T>): Promise<T | null> {
  const p = chain.then(async () => {
    const slow = setTimeout(() => set({ busy: what }), 350);
    try { return await work(); } catch (e) { problem(e, what); return null; } finally { clearTimeout(slow); set({ busy: null }); }
  });
  chain = p;
  return p;
}

// ---- Opening and saving ------------------------------------------------------------------

let waitingFile: { name: string; bytes: Uint8Array; from: string | null } | null = null, nextFile: { file: File; from: string | null } | null = null;
export const fileWaiting = (): string => waitingFile?.name ?? '';

export async function chooseFile(): Promise<void> { const [f] = await pickFiles('application/pdf,.pdf'); if (f) await openFile(f); }
/** Opens a file. `from` is its place on the disk, if the installed program knows it already. */
export async function openFile(f: File, from: string | null = null): Promise<boolean> {
  if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') {
    if (/^image\//.test(f.type)) { await insertPicture(f); return false; }
    say(`“${f.name}” is not a PDF. Pick a file that ends in .pdf.`, { bad: true });
    return false;
  }
  from ??= (await desktop?.place(f)) ?? null;
  if (!get().practice && (get().doc?.changed || get().text?.changed)) { nextFile = { file: f, from }; set({ dialog: 'replace-file' }); return false; }
  return openBytes(f.name, new Uint8Array(await f.arrayBuffer()), { from });
}
/** Opens the file that was picked while there were unsaved changes. */
export async function openAnyway(): Promise<void> {
  const f = nextFile;
  nextFile = null;
  set({ dialog: null });
  if (f) await openBytes(f.file.name, new Uint8Array(await f.file.arrayBuffer()), { from: f.from });
}

export async function openBytes(name: string, bytes: Uint8Array, { password = '', practice = false, from = null }: { password?: string; practice?: boolean; from?: string | null } = {}): Promise<boolean> {
  await endText(false);
  const answer = await run<OpenAnswer>('Opening', async () => { const a = await ask('open', bytes, password); return a.ok ? { ...a, info: await ask('showAnswers') } : a; });
  if (!answer) return false;
  if (!answer.ok) {
    if (answer.reason === 'password') { waitingFile = { name, bytes, from }; set({ dialog: 'password' }); return false; }
    say(answer.reason === 'unsupported' ? 'This PDF is locked in a way this program cannot open.' : 'This file is damaged, or it is not really a PDF. It could not be opened.', { bad: true });
    return false;
  }
  waitingFile = null;
  set({
    doc: answer.info, name, original: name, practice, from, kept: null, readOnly: answer.readOnly, warnings: answer.warnings, dialog: null, tool: 'edit', things: {}, fields: {}, find: { ...get().find, hits: {}, at: null }, signAt: null, picked: null, pagesPicked: [], text: null, current: 0, fit: 'width', finding: false, fonts: [],
    panel: answer.info.pages.length > 1 && window.innerWidth >= 1000,
  });
  if (answer.warnings.includes('repaired')) say('This file had some damage. It was repaired while opening.');
  void later(2, undefined, 'fonts').then((fonts) => set({ fonts }), () => undefined);
  return true;
}
export async function tryPassword(password: string): Promise<boolean> { return waitingFile ? openBytes(waitingFile.name, waitingFile.bytes, { password, from: waitingFile.from }) : false; }
export async function unlock(password: string): Promise<boolean> {
  const ok = await run('Unlocking', () => ask('unlock', password));
  if (ok) set((s) => ({ readOnly: false, dialog: null, warnings: [...s.warnings.filter((w) => w !== 'locked' && w !== 'password'), 'password'] }));
  return !!ok;
}

/** The name for the saved copy. It never looks like the original, so nothing gets mixed up. */
export const saveName = (s: State = get()): string => { const n = s.name.replace(/\.pdf$/i, '') || 'document'; return `${n}${s.name === s.original ? ' (edited)' : ''}.pdf`; };
/** Saves the file. The installed program asks for a place the first time, and then writes to the same place again unless it should be a new file. */
export async function save(asNew = false): Promise<void> {
  if (!get().doc) return;
  await endText();
  const bytes = await run('Saving', () => ask('save')), s = get(), again = !asNew && s.kept?.name === s.name ? s.kept : null;
  if (!bytes) return;
  const kept = await handOver(again?.name ?? saveName(), bytes, again?.id);
  if (!kept) return;
  const doc = await ask('markSaved');
  set({ doc, dialog: null, ...(kept.id ? { name: kept.name, kept: { id: kept.id, name: kept.name } } : {}) });
}
/** Gives a finished file to the person and says where it is. */
async function handOver(name: string, bytes: Uint8Array, to: string | null = null): Promise<{ id?: string; name: string } | null> {
  if (!desktop) {
    const r = await saveFile(name, bytes);
    if (r === 'saved') { say(`Saved as “${name}”. Look in your downloads folder.`); return { name }; }
    if (r !== 'cancelled') say(r.problem, { bad: true });
    return null;
  }
  const r = await desktop.save({ bytes, name, near: get().from, to });
  if (r === 'cancelled') return null;
  if ('problem' in r) { say(r.problem, { bad: true, action: to ? { label: 'Save as a new file', run: () => void save(true) } : undefined }); return null; }
  say(`Saved as “${r.name}” in the folder “${r.folder}”.`, { action: { label: 'Show in folder', run: () => desktop!.show(r.id) } });
  return r;
}

// ---- What is on the pages --------------------------------------------------------------------

export const pageOf = (id: number): PageInfo | undefined => get().doc?.pages.find((p) => p.id === id);
const asked = new Map<number, Promise<void>>();
/** Finds out what is on a page, once for every version of it. */
export function loadThings(id: number, rev: number): Promise<void> {
  if (get().things[rev]) return Promise.resolve();
  let work = asked.get(rev);
  if (!work) asked.set(rev, work = readThings(id, rev).finally(() => asked.delete(rev)));
  return work;
}
async function readThings(id: number, rev: number): Promise<void> {
  try {
    const gone = (): boolean => pageOf(id)?.rev !== rev, list = await later(5, gone, 'things', id), boxes = await later(5, gone, 'fields', id);
    if (!gone()) set((s) => {
      const live = new Set(s.doc?.pages.map((p) => p.rev)), keep = <T,>(old: Record<number, T>, fresh: T): Record<number, T> => ({ ...Object.fromEntries(Object.entries(old).filter(([k]) => live.has(Number(k)))), [rev]: fresh });
      return { things: keep(s.things, list), fields: keep(s.fields, boxes) };
    });
  } catch (e) { if (!(e instanceof Skipped)) console.error(e); }
}
export const pickedThings = (s: State = get()): ThingView[] => {
  const rev = s.picked && s.doc?.pages.find((p) => p.id === s.picked!.page)?.rev, list = rev ? s.things[rev] : undefined;
  return list && s.picked ? list.filter((t) => s.picked!.ids.includes(t.id)) : [];
};

/** Takes over the answer to a change: the new page list, and what should be selected now. */
async function took(r: DocInfo | { info: DocInfo; picked: string[] }, page: number | null): Promise<void> {
  const info = 'info' in r ? r.info : r, ids = 'info' in r ? r.picked : [];
  set({ doc: info, picked: null });
  if (page !== null && ids.length) {
    const p = info.pages.find((x) => x.id === page);
    if (p) { await loadThings(page, p.rev); if (pageOf(page)?.rev === p.rev) set({ picked: { page, ids } }); }
  }
}

export async function setTool(tool: Tool): Promise<void> { await endText(); set({ tool, picked: null, pagesPicked: [] }); }

export async function undo(): Promise<void> {
  const t = get().text;
  if (t && (t.canUndo || t.changed)) { type({ do: 'undo' }); return; }
  await endText();
  if (get().doc?.undo) await run('Undo', async () => { await took(await ask('undo'), null); goToChange(); });
}
export async function redo(): Promise<void> {
  const t = get().text;
  if (t) { if (t.canRedo) type({ do: 'redo' }); return; }
  if (get().doc?.redo) await run('Redo', async () => { await took(await ask('redo'), null); goToChange(); });
}
/** After undo and redo: shows the page where something happened, unless it is on the screen already. */
function goToChange(): void {
  const { doc, pagesPicked } = get(), at = doc?.at;
  if (doc && pagesPicked.length) set({ pagesPicked: pagesPicked.filter((id) => doc.pages.some((p) => p.id === id)) });
  if (at != null && doc?.pages.some((p) => p.id === at) && !view.visible?.(at)) view.show?.(at);
}

const change = (what: string, page: number, work: () => Promise<DocInfo | { info: DocInfo; picked: string[] }>): Promise<unknown> => run(what, async () => took(await work(), page));

export async function pick(page: number, ids: string[]): Promise<void> { await endText(); set({ picked: ids.length ? { page, ids } : null, pagesPicked: [] }); }
export async function removePicked(): Promise<void> { const p = get().picked; if (p) await change('Deleting', p.page, () => ask('deleteThings', p.page, p.ids)); }
export async function movePicked(t: Mat): Promise<void> { const p = get().picked; if (p) await change('Moving', p.page, () => ask('moveThings', p.page, p.ids, t)); }
export async function arrangePicked(to: 'front' | 'back'): Promise<void> { const p = get().picked; if (p) await change('Arranging', p.page, () => ask('arrange', p.page, p.ids, to)); }
export async function recolorPicked(look: ShapeLook): Promise<void> { const p = get().picked; if (p) await change('Changing', p.page, () => ask('recolor', p.page, p.ids, look)); }
export async function restylePicked(c: StyleChange): Promise<void> { const p = get().picked; if (p) await change('Changing', p.page, () => ask('restyle', p.page, p.ids, c)); }

let clip = false;
export const canPaste = (): boolean => clip;
export async function copyPicked(): Promise<void> { const p = get().picked; if (p) { await ask('copyThings', p.page, p.ids); clip = true; } }
export async function pasteThings(): Promise<void> {
  const page = get().doc?.pages[get().current];
  if (clip && page) { set({ tool: 'edit' }); await change('Pasting', page.id, () => ask('pasteThings', page.id)); }
}
export async function duplicatePicked(): Promise<void> { await copyPicked(); await pasteThings(); }

// ---- Whole pages ------------------------------------------------------------------------------------

export function pickPages(ids: number[]): void { void endText(); set({ pagesPicked: ids, picked: null }); }
const many = (n: number, what = 'page'): string => (n === 1 ? `1 ${what}` : `${n} ${what}s`);
async function pageStep(what: string, work: () => Promise<DocInfo | { info: DocInfo; pages: number[] }>): Promise<number[] | null> {
  await endText();
  return run(what, async () => {
    const r = await work(), info = 'info' in r ? r.info : r, fresh = 'info' in r ? r.pages : [];
    set((s) => ({ doc: info, picked: null, pagesPicked: fresh.length ? fresh : s.pagesPicked.filter((id) => info.pages.some((p) => p.id === id)) }));
    if (fresh.length) setTimeout(() => view.show?.(fresh[0]), 0);
    return fresh;
  });
}
export async function movePagesTo(ids: number[], before: number | null): Promise<void> { await pageStep('Moving', () => ask('movePages', ids, before)); }
/** One place up or down. */
export async function shiftPages(ids: number[], by: -1 | 1): Promise<void> {
  const all = get().doc!.pages, at = all.map((p, i) => (ids.includes(p.id) ? i : -1)).filter((i) => i >= 0), before = by < 0 ? all[at[0] - 1] : all[at[at.length - 1] + 2];
  if ((by < 0 && at[0] === 0) || (by > 0 && at[at.length - 1] === all.length - 1)) return;
  await movePagesTo(ids, before?.id ?? null);
  if (ids[0] !== undefined) view.show?.(ids[0]);
}
export async function turnPages(ids: number[], by: 90 | -90): Promise<void> { await pageStep('Turning', () => ask('turnPages', ids, by)); }
export async function copyPages(ids: number[]): Promise<void> { await pageStep('Copying', () => ask('copyPages', ids)); }
export async function deletePages(ids: number[]): Promise<void> {
  if (ids.length >= get().doc!.pages.length) { say('A PDF needs at least one page.'); return; }
  if (await pageStep('Deleting', () => ask('deletePages', ids))) say(`${many(ids.length)} deleted.`, { action: { label: 'Undo', run: () => void undo() } });
}
export async function addBlankPage(): Promise<void> { await pageStep('Adding', () => ask('addBlank', newPlace())); }
/** New pages go behind the picked ones, or behind the page on the screen. */
const newPlace = (): number | null => { const s = get(), all = s.doc!.pages; return all.filter((p) => s.pagesPicked.includes(p.id)).at(-1)?.id ?? all[s.current]?.id ?? null; };

let toAdd: { files: File[]; after: number | null } | null = null;
/** Adds PDFs and pictures as pages, in the order they were picked. */
export async function addPages(files: File[], after: number | null = newPlace(), password = ''): Promise<boolean> {
  const all: number[] = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    if (/^image\//.test(f.type)) {
      const p = await readPicture(f), r = p && (await pageStep('Adding', () => ask('addPicturePage', p.data, after)));
      if (!p) say(`“${f.name}” could not be read. Try a JPG or PNG file.`, { bad: true });
      if (r?.length) { all.push(...r); after = r[0]; }
      continue;
    }
    if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') { say(`“${f.name}” is not a PDF or a picture.`, { bad: true }); continue; }
    const bytes = new Uint8Array(await f.arrayBuffer());
    let reason = '';
    const r = await pageStep('Adding pages', async () => { const a = await ask('addPdf', bytes, password, after); if (!a.ok) { reason = a.reason; return get().doc!; } return a; });
    if (reason === 'password') { toAdd = { files: files.slice(i), after }; waitingFile = { name: f.name, bytes, from: null }; set({ dialog: 'password-add' }); return false; }
    if (reason) say(reason === 'locked' ? `The maker of “${f.name}” does not allow taking pages out of it.` : `“${f.name}” could not be read.`, { bad: true });
    if (r?.length) { all.push(...r); after = r[r.length - 1]; }
    password = '';
  }
  if (all.length) { set({ pagesPicked: all }); say(`${many(all.length)} added.`, { action: { label: 'Undo', run: () => void undo() } }); void later(2, undefined, 'fonts').then((fonts) => set({ fonts }), () => undefined); }
  return true;
}
export async function addPassword(password: string): Promise<boolean> {
  const t = toAdd;
  if (!t) return false;
  const ok = await addPages(t.files, t.after, password);
  if (ok) set({ dialog: null });
  return ok;
}
/** Some pages as a file of their own. The open file stays as it is. */
export async function savePages(ids: number[]): Promise<void> {
  await endText();
  const bytes = await run('Saving', () => ask('extract', ids)), s = get(), all = s.doc!.pages, base = s.name.replace(/\.pdf$/i, '') || 'document';
  if (!bytes) return;
  const nums = all.map((p, i) => (ids.includes(p.id) ? i + 1 : 0)).filter(Boolean), name = `${base} (${nums.length === 1 ? `page ${nums[0]}` : `pages ${nums.length <= 4 ? nums.join(', ') : `${nums[0]} to ${nums[nums.length - 1]}`}`}).pdf`;
  await handOver(name, bytes);
}

// ---- Forms ------------------------------------------------------------------------------------------

export async function fillIn(page: number, field: number, value: FieldValue): Promise<boolean> {
  await endText();
  return !!(await run('Filling in', async () => { set({ doc: await ask('fill', page, field, value) }); return true; }));
}

// ---- Find and replace ---------------------------------------------------------------------------------

let round = 0;
/** Looks for words on all pages, starting with the one on the screen. Pages that were searched already are left out. */
export async function search(query = get().find.query, exact = get().find.exact): Promise<void> {
  const mine = ++round, old = get().find, fresh = query !== old.query || exact !== old.exact, all = get().doc?.pages ?? [], from = get().current;
  set({ find: { query, exact, hits: fresh ? {} : old.hits, at: fresh ? null : old.at, busy: !!query.trim() } });
  if (query.trim()) for (const p of [...all.slice(from), ...all.slice(0, from)]) {
    if (get().find.hits[p.rev]) continue;
    let list: FoundView[];
    try { list = await later(4, () => mine !== round, 'findOn', p.id, query, exact); } catch (e) { if (mine !== round) return; console.error(e); list = []; }
    if (mine !== round) return;
    set((s) => ({ find: { ...s.find, hits: { ...s.find.hits, [p.rev]: list } } }));
    if (!get().find.at && list.length) showFound(p.id, 0);
  }
  if (mine === round) set((s) => ({ find: { ...s.find, busy: false } }));
}
/** All found words in the order of the pages. */
export const foundList = (pages: readonly PageInfo[], hits: State['find']['hits']): [number, number][] => pages.flatMap((p) => (hits[p.rev] ?? []).map((_, n): [number, number] => [p.id, n]));
function showFound(page: number, n: number): void {
  set((s) => ({ find: { ...s.find, at: [page, n] } }));
  const a = get().find.hits[pageOf(page)?.rev ?? 0]?.[n]?.areas[0];
  if (a) view.show?.(page, Math.min(a[1], a[3], a[5], a[7]));
}
export function stepFound(by: 1 | -1): void {
  const { doc, find } = get(), list = foundList(doc?.pages ?? [], find.hits), { at } = find;
  if (!list.length) return;
  let i = at ? list.findIndex(([p, n]) => p === at[0] && n === at[1]) : -1;
  if (i < 0) i = by > 0 ? -1 : list.length; 
  showFound(...list[(i + by + list.length) % list.length]);
}
const FIXED = 'These words are part of a scanned picture or run from top to bottom, so they cannot be replaced here.';
export async function replaceFound(words: string): Promise<void> {
  const { find: { at, query, exact, hits } } = get(), here = at && hits[pageOf(at[0])?.rev ?? 0]?.[at[1]];
  if (!at || !here) { stepFound(1); return; }
  if (here.fixed) { say(FIXED, { bad: true }); return; }
  await endText();
  await run('Replacing', async () => {
    const r = await ask('replaceFound', [at[0]], query, words, exact, at[1]), list = await ask('findOn', at[0], query, exact), rev = r.info.pages.find((p) => p.id === at[0])!.rev;
    set((s) => ({ doc: r.info, picked: null, find: { ...s.find, hits: { ...s.find.hits, [rev]: list } } }));
    if (r.missing.length) say(notAvailable(r.missing), { bad: true });
    // On to the next one. The new words may hold the old ones: those are left behind.
    const next = at[1] + countIn(words, query, exact), all = foundList(r.info.pages, get().find.hits), order = r.info.pages.findIndex((p) => p.id === at[0]);
    const to = all.find(([p, n]) => { const o = r.info.pages.findIndex((x) => x.id === p); return o > order || (o === order && n >= next); }) ?? all[0];
    if (to) showFound(...to); else { set((s) => ({ find: { ...s.find, at: null } })); say('That was the last one.'); }
  });
}
export async function replaceEverywhere(words: string): Promise<void> {
  const { doc, find: { query, exact, hits } } = get(), ids = (doc?.pages ?? []).filter((p) => hits[p.rev]?.some((h) => !h.fixed)).map((p) => p.id);
  if (!ids.length) { if (foundList(doc?.pages ?? [], hits).length) say(FIXED, { bad: true }); return; }
  await endText();
  const r = await run('Replacing', () => ask('replaceFound', ids, query, words, exact, null));
  if (!r) return;
  set((s) => ({ doc: r.info, picked: null, find: { ...s.find, at: null } }));
  if (r.missing.length) say(notAvailable(r.missing), { bad: true });
  say(`${many(r.done, 'place')} changed.${r.left ? ` ${r.left === 1 ? '1 is' : `${r.left} are`} part of a scanned picture and stayed as it was.` : ''}`, { action: { label: 'Undo', run: () => void undo() }, stay: 8000 });
}

// ---- New things ---------------------------------------------------------------------------------

export async function addStrokes(page: number, lines: number[][], ink: Ink): Promise<void> { await run('Drawing', async () => { const r = await ask('strokes', page, lines, ink); set({ doc: r.info }); }); }
export async function addHighlight(page: number, quads: number[][], color: number): Promise<void> { await run('Highlighting', async () => { const r = await ask('highlight', page, quads, color); set({ doc: r.info }); }); }
export async function addShape(page: number, p: [number, number, number, number]): Promise<void> {
  const s = get().shape;
  set({ tool: 'edit' });
  await change('Drawing', page, () => ask('addShape', page, s.kind, p, { color: s.color, width: s.width, fill: s.fill ?? undefined }));
}
/** Puts a picture in the middle of the page that is on the screen. */
export async function insertPicture(f: Blob): Promise<void> {
  if (!get().doc) return;
  const p = await readPicture(f);
  if (!p) { say('This picture could not be read. Try a JPG or PNG file.', { bad: true }); return; }
  await placePicture(p.data, p.width, p.height, 'Add picture');
}
export async function placePicture(data: PictureData, width: number, height: number, label: string, most = 0.5): Promise<void> {
  await endText();
  const spot = signSpot(most);
  if (!spot) return;
  const { page } = spot, k = Math.min(spot.w / width, spot.h / height, 0.75), w = width * k, h = height * k;
  const x = Math.max(0, Math.min(page.width - w, spot.x - w / 2)), y = Math.max(0, Math.min(page.height - h, spot.y - h / 2));
  set({ tool: 'edit' });
  await change('Adding', page.id, () => ask('addImage', page.id, data, [x, y, w, h], 0, label));
}
export async function replacePicture(f: Blob): Promise<void> {
  const p = get().picked, pic = p && (await readPicture(f));
  if (!p || !pic) { if (p) say('This picture could not be read. Try a JPG or PNG file.', { bad: true }); return; }
  await change('Replacing', p.page, () => ask('replaceImage', p.page, p.ids[0], pic.data));
}
/** Middle of the visible part of a page, in points. Set by the desk. */
export const view: { middle: ((p: PageInfo) => [number, number]) | null; show: ((page: number, y?: number) => void) | null; visible: ((page: number) => boolean) | null } = { middle: null, show: null, visible: null };
const middle = (p: PageInfo): [number, number] => view.middle?.(p) ?? [p.width / 2, p.height / 2];
/** Where something new goes, and how big it may be: into the signature box that was clicked, or the middle of the screen. */
function signSpot(most: number): { page: PageInfo; x: number; y: number; w: number; h: number; boxed: boolean } | null {
  const s = get(), t = s.signAt, page = t ? pageOf(t.page) : s.doc?.pages[s.current];
  set({ signAt: null });
  if (!page) return null;
  if (t) { const c = t.corners, xs = [c[0], c[2], c[4], c[6]], ys = [c[1], c[3], c[5], c[7]], x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys); return { page, x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: 0.94 * (x1 - x0), h: 0.94 * (y1 - y0), boxed: true }; }
  const [x, y] = middle(page);
  return { page, x, y, w: page.width * most, h: page.height * most, boxed: false };
}

// ---- Typing ----------------------------------------------------------------------------------------

/** Pixels per point for pictures of text: sharp on every screen. */
export const sharp = (): number => get().zoom * Math.min(3, window.devicePixelRatio || 1);
let commands: TextCommand[] = [], typing: Promise<void> | null = null;

export function type(...c: TextCommand[]): void {
  if (!get().text) return;
  // Only the last of several mouse positions matters.
  for (const one of c) {
    const last = commands.at(-1);
    if (one.do === 'point' && one.extend && last?.do === 'point' && last.extend && last.unit === one.unit) commands.pop();
    if (one.do === 'edge' && last?.do === 'edge' && last.side === one.side) commands.pop();
    if (one.do === 'shift' && last?.do === 'shift') { commands.pop(); commands.push({ do: 'shift', dx: one.dx + last.dx, dy: one.dy + last.dy }); } else commands.push(one);
  }
  typing ??= (async () => {
    while (commands.length && get().text) {
      const batch = commands;
      commands = [];
      try {
        const ui = await later(30, undefined, 'textRun', batch, sharp()), before = get().text;
        if (before) set({ text: ui });
        if (before && ui.below.full && !before.below.full) say(FULL);
        if (ui.missing.length) say(notAvailable(ui.missing));
      } catch (e) { problem(e, 'Typing'); }
    }
    typing = null;
  })();
}
const FULL = 'This page is full. When you are done, the last part goes onto a new page.';
const notAvailable = (m: string[]): string => {
  const list = [...new Set(m)].slice(0, 6).join(' ');
  return /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(list) ? 'Arabic and Hebrew letters cannot be typed yet.' : `No font has ${m.length > 1 ? 'these signs' : 'this sign'}: ${list}`;
};
export async function startText(page: number, thing: string, x: number, y: number, unit: 'letter' | 'word' | 'paragraph' = 'letter'): Promise<void> {
  await endText();
  const ui = await run('Opening the text', () => ask('textOpen', page, thing, x, y, unit, get().push));
  if (ui) set({ text: ui, picked: null, pagesPicked: [] }); else if (get().doc) set({ picked: { page, ids: [thing] } });
}
export async function startNewText(page: number, x: number, y: number): Promise<void> {
  await endText();
  const ui = await run('New text', () => ask('textNew', page, x, y, get().look));
  if (ui) set({ text: ui, picked: null, pagesPicked: [], tool: 'edit' });
}
/** Text from the clipboard becomes new text in the middle of the page. */
export async function pasteText(text: string): Promise<void> {
  const s = get(), page = s.doc?.pages[s.current];
  if (!page) return;
  const [x, y] = middle(page), wide = Math.min(page.width * 0.6, Math.max(...text.split('\n').map((l) => l.length)) * s.look.size * 0.5);
  await startNewText(page.id, Math.max(20, x - wide / 2), y);
  type({ do: 'insert', text: text.replace(/\r\n?/g, '\n').replace(/\n+$/, '') });
}
/** Puts a signature on the page, ready to be moved to the right spot. */
export async function placeSignature(what: number[][] | { text: string; family: FamilyId }, color: number): Promise<void> {
  await endText();
  const spot = signSpot(0.4);
  if (!spot) return;
  const { page, x, y } = spot;
  set({ tool: 'edit' });
  if (!Array.isArray(what)) {
    const size = spot.boxed ? Math.max(8, Math.min(28, 0.8 * spot.h)) : 28, ui = await run('Signing', () => ask('textNew', page.id, x, y, { family: what.family, size, color }));
    if (!ui) return;
    set({ text: ui, picked: null });
    type({ do: 'insert', text: what.text });
    while (typing) await typing;
    const wide = get().text?.box, over = wide ? (wide[4] - wide[0]) / spot.w : 0;
    if (over > 1) { type({ do: 'all' }, { do: 'style', change: { size: Math.max(6, size / over) } }); while (typing) await typing; }
    const b = get().text?.box;
    if (b) type({ do: 'shift', dx: x - (b[0] + b[4]) / 2, dy: y - (b[1] + b[5]) / 2 });
    await endText(true, true);
    return;
  }
  const xs = what.flatMap((l) => l.filter((_, i) => !(i % 2))), ys = what.flatMap((l) => l.filter((_, i) => i % 2)), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const k = Math.min(0.34, spot.w / Math.max(1, x1 - x0), spot.h / Math.max(1, y1 - y0)), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  await change('Signing', page.id, () => ask('strokes', page.id, what.map((l) => l.map((v, i) => (i % 2 ? y + (v - cy) * k : x + (v - cx) * k))), { color, width: Math.max(0.8, 3.4 * k) }, 'Sign'));
}
/** Finishes typing. The text becomes part of the page. */
export function endText(keep = true, select = false): Promise<void> {
  return ending = ending.catch(() => undefined).then(() => closeText(keep, select));
}
let ending: Promise<void> = Promise.resolve(), busyClosing = false;
/** True while typed text is being made part of the page. */
export const closing = (): boolean => busyClosing;
async function closeText(keep: boolean, select: boolean): Promise<void> {
  if (!get().text) return;
  busyClosing = true;
  try { await finishText(keep, select); } finally { busyClosing = false; }
}
async function finishText(keep: boolean, select: boolean): Promise<void> {
  while (typing) await typing;
  const t = get().text;
  if (!t) return;
  if (keep && t.changed) stamp(t);
  // The words are not in the file yet, but nobody may think that everything is saved.
  set((s) => ({ text: null, doc: s.doc && keep && t.changed ? { ...s.doc, changed: true } : s.doc }));
  await run('Finishing the text', async () => {
    const r = await ask('textClose', keep);
    if (select) await took(r, t.page); else set({ doc: r.info });
    set((s) => ({ toasts: s.toasts.filter((x) => x.text !== FULL) }));
    if (r.more) say(`This page was full. Its last part is on ${r.more === 1 ? 'a new page' : `${r.more} new pages`} now.`, { action: { label: 'Undo', run: () => void undo() }, stay: 9000 });
  });
}
/** Turns moving down by itself on or off. */
export function setPush(push: boolean): void { set({ push }); type({ do: 'push', on: push }); }
export function styleText(c: StyleChange): void {
  const { text, look } = get();
  if (typeof c.family === 'string' || c.size || c.color !== undefined) set({ look: { ...look, ...(typeof c.family === 'string' ? { family: c.family as FamilyId } : {}), ...(c.size ? { size: c.size } : {}), ...(c.color !== undefined ? { color: c.color } : {}) } });
  if (text) type({ do: 'style', change: c }); else if (get().picked) void restylePicked(c);
}
export type { LookView };

/** Really takes away what is inside a box. */
export async function eraseBox(page: number, box: [number, number, number, number]): Promise<void> { await run('Erasing', async () => { const r = await ask('erase', page, box); set({ doc: r.info }); }); }
