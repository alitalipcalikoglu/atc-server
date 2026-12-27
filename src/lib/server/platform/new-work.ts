// Whether the panel takes new work. An update waits until nothing runs, and what began between that
// look and the restart was cut all the same: from the look on nothing new is taken, until the panel
// has started again or the update has ended without it.
import type { Handle } from '@sveltejs/kit/hooks';
import { BusyError } from '#lib/server/platform/busy.js';
import * as m from '#lib/paraglide/messages.js';

let closed = false;
export const closedToNewWork = (): boolean => closed;
export const closeToNewWork = (): void => void (closed = true);
export const openToNewWork = (): void => void (closed = false);

/** Before anything a restart would cut: a job, an upload, a change through a form. */
export function needOpen(): void {
	if (closed) throw new BusyError(m.selfupdate_no_new_work());
}

/** Changes under way that are no job: a form, a call of the API, an upload that comes in. */
let changes = 0;
export const changesUnderWay = (): boolean => changes > 0;

/** The page that starts the update is not waited for: its own request would never end. */
const OWN_ROUTE = '/(app)/settings';

export const handleChanges: Handle = async ({ event, resolve }) => {
	const { method } = event.request;
	if (['GET', 'HEAD', 'OPTIONS'].includes(method) || event.route.id === OWN_ROUTE)
		return resolve(event);
	// a request nobody signed in for (a key of the API signs in too) holds up no update: anybody
	// could send slow ones without end
	if (!event.locals.user) return resolve(event);
	// only uploads come this way: refused before the file is sent, not after it
	if (method === 'PUT') needOpen();
	changes++;
	try {
		return await resolve(event);
	} finally {
		changes--;
	}
};
