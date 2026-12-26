// A stored log that is fetched when its window opens. One that could not be fetched is not an
// empty one: the window says why and offers to ask again, instead of "this run left no log".
import type { Replies } from '#lib/api-replies.js';
import { getJson, ReplyError } from '#lib/get-json.js';
import { errMessage } from '#lib/shared/error-message.js';
import * as m from '#lib/paraglide/messages.js';

export type FetchedLog = { text: string; error: string | null };

/** `{ log }` from `url`; `error` says why it did not come. */
export async function fetchLog(url: string, get: typeof fetch = fetch): Promise<FetchedLog> {
	const failed = (reason: string): FetchedLog => ({
		text: '',
		error: m.log_fetch_failed({ reason })
	});
	try {
		const body = await getJson<Partial<Replies['log']>>(url, { get });
		return typeof body.log === 'string'
			? { text: body.log, error: null }
			: failed(m.log_fetch_no_log());
	} catch (err) {
		return failed(err instanceof ReplyError ? `HTTP ${err.status}` : errMessage(err));
	}
}

/** The log of a deploy (GET /api/deploys/:id/log), or why it did not come. */
export const fetchDeployLog = (id: number): Promise<FetchedLog> =>
	fetchLog(`/api/deploys/${id}/log`);

/** The log of a run (GET /api/backups/runs/:id/log), or why it did not come. */
export const fetchRunLog = (runId: number): Promise<FetchedLog> =>
	fetchLog(`/api/backups/runs/${runId}/log`);
