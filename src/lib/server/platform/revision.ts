// Two people with the same form open: the one who saves later wrote over what the other had saved,
// and nobody was told. A form carries the revision of what it was opened with (`seen`, sent by
// FormSubmit); a save that no longer finds that revision writes nothing.
import { createHmac } from 'node:crypto';
import { config } from '#lib/server/config.js';

/** Changes when `value` does. Keyed: it can stand for values the page itself does not show. */
export const revisionOf = (value: unknown): string =>
	createHmac('sha256', Buffer.from(config.APP_KEY, 'base64'))
		.update(`revision.${JSON.stringify(value)}`)
		.digest('base64url')
		.slice(0, 22);

/** The form field; a request without it (a script) is not checked. */
export const SEEN_MAX = 40;
export const changedSince = (seen: string | undefined, revision: string): boolean =>
	Boolean(seen) && seen !== revision;
