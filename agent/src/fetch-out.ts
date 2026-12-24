// Every request the agent makes to the outside (Node, restic, rclone, the registries) goes through
// here. A server without a way out, a name that does not resolve, a reset connection: `fetch` throws
// a bare "fetch failed" for all of them, which reached the panel as "internal error"
// (audit 2026-12-23). The error says which server and why.
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';

/** The reason under a failed fetch: the code of the system (ENOTFOUND, ECONNREFUSED…) if it has one. */
export function fetchReason(err: unknown): string {
	const cause = (err as { cause?: unknown } | null)?.cause;
	const of = (e: unknown): string | null => {
		if (!(e instanceof Error)) return null;
		const code = (e as NodeJS.ErrnoException).code;
		// several addresses tried: the reason of the first says enough
		if (e instanceof AggregateError && e.errors.length > 0) return of(e.errors[0]) ?? code ?? null;
		return code ?? (e.message || null);
	};
	return of(cause) ?? of(err) ?? 'no answer';
}

/** `fetch`, with failures the panel can show: `<host>: <reason>`, cancelled and timed out apart. */
export async function fetchOut(
	url: string,
	init: RequestInit = {},
	doFetch: typeof fetch = fetch
): Promise<Response> {
	const host = new URL(url).host;
	try {
		return await doFetch(url, init);
	} catch (err) {
		const name = err instanceof Error ? err.name : '';
		if (name === 'TimeoutError')
			throw new AgentError('timeout', `${host} did not answer in time`, { host });
		if (name === 'AbortError' || init.signal?.aborted)
			throw new AgentError('cancelled', `the request to ${host} was cancelled`, { host });
		throw new AgentError('exec_failed', `${host} could not be reached: ${fetchReason(err)}`, {
			host,
			reason: fetchReason(err)
		});
	}
}
