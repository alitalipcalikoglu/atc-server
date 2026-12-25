// A stored log that is fetched when its window opens. One that could not be fetched is not an
// empty one: the window says why and offers to ask again, instead of "this run left no log".
import { errMessage } from '#lib/shared/error-message.js';
import { track } from '#lib/loading.svelte.js';
import * as m from '#lib/paraglide/messages.js';

export type FetchedLog = { text: string; error: string | null };

/** `{ log }` from `url`; `error` says why it did not come. */
export async function fetchLog(url: string, get: typeof fetch = fetch): Promise<FetchedLog> {
	const failed = (reason: string): FetchedLog => ({
		text: '',
		error: m.log_fetch_failed({ reason })
	});
	try {
		const res = await track(get(url));
		if (!res.ok) return failed(`HTTP ${res.status}`);
		const body = (await res.json()) as { log?: unknown };
		return typeof body.log === 'string'
			? { text: body.log, error: null }
			: failed(m.log_fetch_no_log());
	} catch (err) {
		return failed(errMessage(err));
	}
}
