// The cancel signal of the op being served, without passing it through every call: the server runs
// each op inside `withSignal`, and the primitives that do the waiting (exec, Docker requests, file
// walks) stop when it aborts. A panel that gave up (timeout or cancel) stops the work as well.
import { AsyncLocalStorage } from 'node:async_hooks';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';

const current = new AsyncLocalStorage<AbortSignal>();

export const withSignal = <T>(signal: AbortSignal, fn: () => T): T => current.run(signal, fn);

/** The signal of the op this code runs for, if any. */
export const currentSignal = (): AbortSignal | undefined => current.getStore();

/** For loops over many items: stops between two of them once the op is cancelled. */
export function throwIfCancelled(): void {
	if (current.getStore()?.aborted) throw new AgentError('cancelled', 'cancelled');
}
