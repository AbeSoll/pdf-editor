// Talks to the editor, which runs in the background.
import type { Editor } from '../engine/editor.ts';
import EditorWorker from '../worker/worker.ts?worker&inline';
import { programFile } from './files.ts';

type Method = { [K in keyof Editor]: Editor[K] extends (...a: never[]) => unknown ? K : never }[keyof Editor];
type Args<K extends Method> = Editor[K] extends (...a: infer A) => unknown ? A : never;
type Answer<K extends Method> = Editor[K] extends (...a: never[]) => infer R ? Awaited<R> : never;

interface Job { id: number; do: string; args: unknown[]; urgent: number; ok: (v: never) => void; no: (e: Error) => void; stale?: () => boolean }

export class Skipped extends Error {}

const jobs: Job[] = [];
let running: Job | null = null, next = 1, worker: Worker | null = null;

function start(): Worker {
  const w = new EditorWorker();
  w.onmessage = async (e: MessageEvent<{ need: string } | { id: number; result?: unknown; error?: string; stack?: string }>) => {
    const m = e.data;
    if ('need' in m) {
      try { const b = await programFile(m.need); w.postMessage({ file: m.need, bytes: b }, [b]); } catch (err) { console.error(err); w.postMessage({ file: m.need, bytes: null }); }
      return;
    }
    const j = running;
    running = null;
    if (j) { if (m.error !== undefined) { if (m.stack) console.warn(m.stack); j.no(new Error(m.error)); } else j.ok(m.result as never); }
    pump();
  };
  w.onerror = (e) => { console.error(e.message); const j = running; running = null; j?.no(new Error(e.message || 'The editor stopped working.')); pump(); };
  return w;
}

function pump(): void {
  while (!running && jobs.length) {
    let best = 0;
    for (let i = 1; i < jobs.length; i++) if (jobs[i].urgent > jobs[best].urgent) best = i;
    const [j] = jobs.splice(best, 1);
    if (j.stale?.()) { j.no(new Skipped('No longer needed.')); continue; }
    running = j;
    (worker ??= start()).postMessage({ id: j.id, do: j.do, args: j.args });
  }
}

/** Asks the editor to do something. Changes always run in order; drawing waits for them. */
export function ask<K extends Method>(what: K, ...args: Args<K>): Promise<Answer<K>> { return later(10, undefined, what, ...args); }
export function later<K extends Method>(urgent: number, stale: (() => boolean) | undefined, what: K, ...args: Args<K>): Promise<Answer<K>> {
  return new Promise((ok, no) => { jobs.push({ id: next++, do: what as string, args: args as unknown[], urgent, ok: ok as (v: never) => void, no, stale }); pump(); });
}
/** Starts loading the drawing engine before it is needed. */
export function warmUp(): void { worker ??= start(); }
