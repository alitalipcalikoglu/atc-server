// Whether the panel takes new work. An update waits until nothing runs, and what began between that
// look and the restart was cut all the same: from the look on nothing new is taken, until the panel
// has started again or the update has ended without it.
import { json, type RequestEvent } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from '#lib/server/config.js';
import { BUSY_RETRY_SECONDS, BusyError } from '#lib/server/platform/busy.js';
import * as m from '#lib/paraglide/messages.js';

let closed = false;
export const closedToNewWork = (): boolean => closed;
export const closeToNewWork = (): void => void (closed = true);
export const openToNewWork = (): void => void (closed = false);

/** Before anything a restart would cut: a job, an upload, a change through a form. */
export function needOpen(): void {
	if (closed) throw new BusyError(m.selfupdate_no_new_work());
}

/** Written by install.sh and install/update.sh: the process that may still put the database back. */
export const updateMark = (): string => `${dirname(config.AGENT_SOCKET)}/changing.pid`;
/** Longer than any update; a mark that old was left behind, and its number may be another's by now. */
const MARK_OLD_MS = 6 * 3600_000;
function installerAtWork(file: string): boolean {
	try {
		const pid = Number(readFileSync(file, 'utf8'));
		const age = Date.now() - statSync(file).mtimeMs;
		if (!Number.isInteger(pid) || pid < 1 || age > MARK_OLD_MS) return false;
		process.kill(pid, 0);
		return true;
	} catch (e) {
		// root's process: it is there, and not ours to signal
		return (e as NodeJS.ErrnoException).code === 'EPERM';
	}
}
/**
 * Whether a change made now could be lost. Not only from the moment this panel starts an update: one
 * begun on the command line never told it, and the new panel answers while its installer still looks
 * whether it is healthy. Found not to be, the database of before comes back, and a password changed
 * in between with it.
 */
export const closedToChanges = (file = updateMark()): boolean => closed || installerAtWork(file);
export function needNoUpdate(): void {
	if (closedToChanges()) throw new BusyError(m.selfupdate_no_new_work());
}

/** Changes under way that are no job: a form, a call of the API, an upload that comes in. */
let changes = 0;
/** `own`: how many of them are the request that asks, which is under way itself. */
export const changesUnderWay = (own = 0): boolean => changes > own;

/**
 * What starts an update and shows how it goes. Its request is not waited for, as it would never end,
 * and is taken while the update runs. The other settings of the page, the source of the updates
 * among them, are changes like any: all of them passed here before, and the restart cut them.
 */
const ofUpdate = ({ route, url }: Pick<RequestEvent, 'route' | 'url'>): boolean =>
	route.id === '/(app)/settings' &&
	/^\?(?:.*&)?\/update(?:Start|Switch|Check|Clear)(?:&|=|$)/.test(url.search);
/** Requests that write nothing an update would cut, and one place that refuses by itself. */
const HARMLESS = new Set([
	'/api/jobs/[id]/cancel',
	'/api/refresh',
	'/api/terminal/opened',
	'/api/terminal/resumed',
	'/(auth)/logout',
	'/theme',
	'/api/v1/[...path]'
]);

/** A form reads the reason only from an answer of its own kind; anything else gets the usual 503. */
function refuse(request: Request): Response {
	if (!request.headers.has('x-sveltekit-action')) needNoUpdate();
	const error = { message: m.selfupdate_no_new_work() };
	return json(
		{ type: 'error', status: 503, error },
		{ status: 503, headers: { 'Retry-After': String(BUSY_RETRY_SECONDS) } }
	);
}

export const handleChanges: Handle = async ({ event, resolve }) => {
	const { method } = event.request;
	if (['GET', 'HEAD', 'OPTIONS'].includes(method) || ofUpdate(event)) return resolve(event);
	// (an invitation makes an account, and signs its owner in)
	const invited = event.route.id === '/(auth)/invite';
	// a request nobody signed in for (a key of the API signs in too) holds up no update: anybody
	// could send slow ones without end
	if (!event.locals.user && !(invited && closedToChanges())) return resolve(event);
	// refused before anything is written, and before an upload is sent
	const harmless = HARMLESS.has(event.route.id ?? '');
	if (!harmless && closedToChanges()) return refuse(event.request);
	// (what a key of the API asks for does write: it is refused in its own place)
	if (harmless && event.route.id !== '/api/v1/[...path]') return resolve(event);
	changes++;
	try {
		return await resolve(event);
	} finally {
		changes--;
	}
};
