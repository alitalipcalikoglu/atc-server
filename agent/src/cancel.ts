// The cancel signal of the op being served, without passing it through every call: the server runs
// each op inside `withSignal`, and the primitives that do the waiting (exec, Docker requests, file
// walks) stop when it aborts. A panel that gave up (timeout or cancel) stops the work as well.
import { AsyncLocalStorage } from 'node:async_hooks';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';

const current = new AsyncLocalStorage<AbortSignal>();

export const withSignal = <T>(signal: AbortSignal, fn: () => T): T => current.run(signal, fn);

/** The signal of the op this code runs for, if any. */
export const currentSignal = (): AbortSignal | undefined => current.getStore();

/** How long the steps that put things back may take together. */
export const CLEANUP_MS = 120_000;

/**
 * Runs the steps that put things back after a failure. They are needed most when the op was
 * cancelled (the panel was restarted, its patience ended), and that is when they did not run: under
 * the cancelled signal every command is refused before it starts. A new swap file stayed on the
 * disk and in use with no line in fstab, the resolver went on with servers that had just been
 * found not to answer (audit 2026-12-23). Here they run under a signal of their own, which only
 * `ms` ends.
 */
export async function cleanup<T>(fn: () => Promise<T>, ms = CLEANUP_MS): Promise<T> {
	const own = new AbortController();
	const timer = setTimeout(() => own.abort(), ms);
	timer.unref();
	try {
		return await current.run(own.signal, fn);
	} finally {
		clearTimeout(timer);
	}
}

/** For loops over many items: stops between two of them once the op is cancelled. */
export function throwIfCancelled(): void {
	if (current.getStore()?.aborted) throw new AgentError('cancelled', 'cancelled');
}
