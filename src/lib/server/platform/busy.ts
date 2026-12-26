// One answer for "too much is under way right now": a full cache (too many loads at once), a full
// heavy-job line, the agent's full heavy-op line. The user gets the error's own translated "try
// again" text; a page or API request that fails with one answers 503 with Retry-After (hooks), never
// a 500, and a page that can go on without the data shows the text in place.
import type { Handle } from '@sveltejs/kit/hooks';
import type { RequestEvent } from '@sveltejs/kit';
import { AgentError } from '#lib/shared/agent/protocol.js';

/** Seconds a refused request is asked to wait before trying again. */
export const BUSY_RETRY_SECONDS = 5;

/** Base of the panel's own "busy, try again" errors; the message is already translated. */
export class BusyError extends Error {}

export const isBusy = (err: unknown): err is Error =>
	err instanceof BusyError || (err instanceof AgentError && err.code === 'busy');

/** The same answer for a request that failed busy: 503, Retry-After, the body kept. */
export function asBusyResponse(response: Response): Response {
	const headers = new Headers(response.headers);
	headers.set('Retry-After', String(BUSY_RETRY_SECONDS));
	headers.set('Cache-Control', 'no-store');
	return new Response(response.body, { status: 503, statusText: 'Service Unavailable', headers });
}

/**
 * handleError's part: a busy error is no crash. The page, data or API answer becomes a 503 with
 * the translated text, and the request is marked for `handleBusy` (Retry-After); null for any
 * other error.
 */
export function busyError(error: unknown, event: Pick<RequestEvent, 'locals'>): App.Error | null {
	if (!isBusy(error)) return null;
	event.locals.busy = true;
	return { status: 503, message: error.message };
}

/** A request that failed busy answers 503 with Retry-After. */
export const handleBusy: Handle = async ({ event, resolve }) => {
	const response = await resolve(event);
	return event.locals.busy && response.status >= 500 ? asBusyResponse(response) : response;
};
