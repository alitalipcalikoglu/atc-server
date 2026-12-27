// What an answer to a delivery over HTTP means, for every channel that posts to an address.
import { errMessage } from '#lib/shared/error-message.js';
import { UnsafeTargetError } from '#lib/server/platform/safe-fetch.js';
import type { SendResult } from './types.js';

/** Refused for good, or worth another try: a 4xx stays what it is, but for "later" (408, 429). */
export function httpOutcome(res: { status: number; text: string }): SendResult {
	const { status, text } = res;
	if (status >= 200 && status < 300) return { ok: true };
	return {
		ok: false,
		error: `HTTP ${status} ${text.slice(0, 200)}`.trim(),
		permanent: status >= 400 && status < 500 && status !== 408 && status !== 429
	};
}

/** No answer at all; an address the panel does not send to stays refused. */
export const sendFailure = (err: unknown): SendResult => ({
	ok: false,
	error: errMessage(err),
	permanent: err instanceof UnsafeTargetError
});
