// What becomes of a request that failed in a way nobody foresaw. The reader was told "an
// unexpected error, see the panel's log", and the log had many such lines: nothing tied the page
// somebody saw to the line that explains it (audit 2026-12-23). Each failure gets a short id that
// is written with the line and shown on the page.
import { randomBytes } from 'node:crypto';
import type { RequestEvent } from '@sveltejs/kit';

type Logger = { error: (fields: Record<string, unknown>, message: string) => void };

/** Short enough to read out on the phone, long enough to be alone in a day's log. */
export const newErrorId = (): string => randomBytes(4).toString('hex');

/** Writes the failure with its id and answers what the page shows of it. */
export function reportFailure(
	error: unknown,
	event: Pick<RequestEvent, 'url' | 'request'>,
	logger: Logger,
	answer: { status: number; message: string } = { status: 500, message: 'Internal Error' },
	id = newErrorId()
): App.Error {
	logger.error(
		{ err: error, errorId: id, method: event.request.method, path: event.url.pathname },
		'request failed'
	);
	return { ...answer, id };
}
