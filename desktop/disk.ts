// Writing files to the disk without ever losing the old one.
import { constants } from 'node:fs';
import { access, lstat, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException)?.code ?? '';
/** Reasons why a second file next to it, or swapping the two, is not possible although writing the file itself may be. */
const TRY_DIRECTLY = new Set(['EPERM', 'EACCES', 'EBUSY', 'EXDEV', 'ENOTSUP', 'EINVAL', 'ENAMETOOLONG']);

/**
 * Writes the whole file next to the old one first and swaps them then, so a crash or a full disk never leaves half a file.
 * A Mac asks for permission for every extra file, so there the file itself is written and the old one is put back if that fails.
 */
export async function writeSafely(path: string, bytes: Uint8Array, aside = process.platform !== 'darwin'): Promise<void> {
  const link = await lstat(path).then((s) => s.isSymbolicLink(), () => false), target = link ? await realpath(path).catch(() => path) : path, old = await stat(target).catch(() => null);
  if (old) await access(target, constants.W_OK);
  if (aside) {
    const temp = join(dirname(target), `~${process.pid}-${Date.now().toString(36)}.tmp`);
    try {
      await writeFile(temp, bytes, { flag: 'wx', flush: true, ...(old ? { mode: old.mode & 0o777 } : {}) });
      await rename(temp, target);
      return;
    } catch (e) {
      await rm(temp, { force: true }).catch(() => undefined);
      if (!TRY_DIRECTLY.has(codeOf(e))) throw e;
    }
  }
  const before = old ? await readFile(target) : null;
  try { await writeFile(target, bytes, { flush: true }); } catch (e) {
    if (!before) await rm(target, { force: true }).catch(() => undefined);
    else if ((await stat(target).catch(() => null))?.size !== before.length) await writeFile(target, before).catch(() => undefined);
    throw e;
  }
}

/** Why a file could not be saved, and what to do about it. */
export function whyNotSaved(e: unknown, path: string, there: boolean, windows = process.platform === 'win32'): string {
  const name = basename(path), code = codeOf(e);
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'The disk is full. Make some room, or save the file somewhere else.';
  if (code === 'EBUSY' || (windows && there && (code === 'EPERM' || code === 'EACCES'))) return `“${name}” is open in another program, or it is protected. Close it there and save again, or save under another name.`;
  if (code === 'EROFS') return 'That place can only be read. Save the file somewhere else.';
  if (code === 'EPERM' || code === 'EACCES') return there ? `“${name}” is protected against changes. Save under another name.` : 'You are not allowed to save in that folder. Choose another one.';
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'That folder is no longer there. Save the file somewhere else.';
  if (code === 'EISDIR') return `“${name}” is a folder. Save under another name.`;
  if (code === 'ENAMETOOLONG') return 'That name is too long. Save under a shorter one.';
  return `The file could not be saved (${code || (e as Error)?.message || 'unknown reason'}).`;
}

/** The files named on the command line, for example by a double click. */
export function filesIn(args: string[], from: string): string[] {
  const out: string[] = [];
  for (const a of args) {
    if (!a || a.startsWith('-')) continue;
    if (/^file:\/\//i.test(a)) { try { out.push(decodeURIComponent(new URL(a).pathname).replace(/^\/([a-z]:)/i, '$1')); } catch { /* not an address */ } continue; }
    if (/^[a-z][\w+.-]+:\/\//i.test(a)) continue;
    out.push(/^([a-z]:)?[\\/]/i.test(a) ? a : join(from, a));
  }
  return out.filter((p) => /\.pdf$/i.test(p));
}
