// The page data a browser asks for while it moves between pages (`__data.json`) is read under
// that request's signal: when the browser gives up on it (it went on to another page), agent work
// still running for it is cancelled instead of finishing for nobody. Only work in flight at that
// moment: a call started after the browser left (a loop or a timer the request set off) runs as
// usual, and shared work (caches, jobs) is never tied to one request (`detached`).
import { AsyncLocalStorage } from 'node:async_hooks';

const scope = new AsyncLocalStorage<AbortSignal>();

/** Runs a page-data read under its request's signal. */
export const asPageRead = <T>(signal: AbortSignal, read: () => T): T => scope.run(signal, read);

/** The signal of the page read under way, while it can still be cancelled. */
export function pageReadSignal(): AbortSignal | undefined {
	const signal = scope.getStore();
	return signal && !signal.aborted ? signal : undefined;
}

/**
 * The session a request came with, for what it changes: a page tells its own changes, which it has
 * just reloaded, from those of other sessions (`publishScopes`).
 */
const origin = new AsyncLocalStorage<string>();
export const asOrigin = <T>(session: string, work: () => T): T => origin.run(session, work);
export const requestOrigin = (): string | undefined => origin.getStore();

/**
 * Work shared by several requests or outliving one: never cancelled with the request, and what it
 * changes later is nobody's own change.
 */
export const detached = <T>(work: () => T): T => scope.exit(() => origin.exit(work));
