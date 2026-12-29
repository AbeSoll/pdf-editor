// What the page and the installed program say to each other.

/** A file on the disk, as the page knows it. Its full path stays in the main program, so the page can never write anywhere by itself. */
export interface OnDisk { id: string; name: string; folder: string }
export interface Opened extends OnDisk { bytes: Uint8Array }
export type Kept = OnDisk | 'cancelled' | { problem: string };

/** What a window shows right now. */
export interface Now { id: string | null; name: string; changed: boolean; practice: boolean }

export type Order = { do: 'open'; file: Opened } | { do: 'save' | 'save-as' | 'save-and-close' | 'undo' | 'redo' | 'find' | 'help' };

export interface Desktop {
  /** The version of the program, and the file this window was opened for. */
  start(): Promise<{ version: string; file: Opened | null }>;
  /** Where a picked or dropped file lies, so the changed one can go next to it. */
  place(f: File): Promise<string | null>;
  /** Writes to the place `to`, or asks where to when there is none. */
  save(o: { bytes: Uint8Array; name: string; near: string | null; to: string | null }): Promise<Kept>;
  /** Opens the folder with this file picked. */
  show(id: string): void;
  now(n: Now): void;
  /** Closes the window after its changes were saved. When that did not work out, everything stays open. */
  close(saved: boolean): void;
  /** Cut, copy and paste, for a right click on the page. */
  menu(can: { copy: boolean; paste: boolean }): void;
  listen(f: (o: Order) => void): void;
}
