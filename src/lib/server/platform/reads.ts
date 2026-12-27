// The questions a page asks the server before it is drawn. One that stays without an answer (the
// agent restarting, Docker slow, a tool that hangs) is not "nothing there": the page gets what
// could be read, with the reason beside it, and says so instead of drawing an empty list, a
// missing container or "not installed". The reason is logged where it happened.
import { errText } from '#lib/server/platform/error-text.js';
import { errMessage } from '#lib/shared/error-message.js';
import { log } from '#lib/server/log.js';

export type Reads = {
	/** The answer; `fallback` when there was none, with the reason kept for the page. */
	or<T>(work: Promise<T>, fallback: T, what?: string): Promise<T>;
	/** Why the first question stayed without an answer, worded for the page; null when all were. */
	readonly error: string | null;
};

export function pageReads(page: string): Reads {
	let error: string | null = null;
	return {
		async or<T>(work: Promise<T>, fallback: T, what?: string): Promise<T> {
			try {
				return await work;
			} catch (err) {
				error ??= errText(err);
				log.warn({ page, what, err: errMessage(err) }, 'a page could not read what it shows');
				return fallback;
			}
		},
		get error() {
			return error;
		}
	};
}
