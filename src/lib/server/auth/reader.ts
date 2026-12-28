// What a page tells an account that may only look about something that failed. The words of a program
// that failed may hold a password, a path or an address with a key in it: such an account learns that
// it failed, and the administrators why. The arguments of a process are left out as well: programs
// take passwords there.
import type { RequestEvent } from '@sveltejs/kit';
import { mayChange } from '#lib/server/auth/access.js';
import * as m from '#lib/paraglide/messages.js';

/** The fields of the page data that hold such words, by name (reader.spec.ts asks every open page). */
const RAW = /^(?:args|error|problem|unread)$|Error$/;

function without(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(without);
	if (value instanceof Promise) return value.then(without);
	if (value === null || typeof value !== 'object') return value;
	if (Object.getPrototypeOf(value) !== Object.prototype) return value;
	return Object.fromEntries(
		Object.entries(value).map(([key, v]) => [
			key,
			typeof v === 'string' && v !== '' && RAW.test(key) ? m.reader_hidden() : without(v)
		])
	);
}

/** The data of a page for who asks; every page open to a read-only account returns it through this. */
export const forReader = <T extends object>(event: Pick<RequestEvent, 'locals'>, data: T): T =>
	mayChange(event) ? data : (without(data) as T);
