// The door to the installed program. In a browser there is none.
import type { Desktop } from '../../desktop/bridge.ts';

export const desktop: Desktop | null = (window as unknown as { pdfEditor?: Desktop }).pdfEditor ?? null;
/** The version of the installed program, known after it has started. */
export const version = { now: '' };
