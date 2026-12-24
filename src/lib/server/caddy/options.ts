// What the owner sets for Caddy as a whole: the address certificate authorities write to, and the
// request headers with `_` or `.` in their names that the sites expect.
import { getDb, type Db } from '#lib/server/db/index.js';
import { getSetting, setSetting } from '#lib/server/settings.js';

export type CaddyOptions = {
	/** Given to the certificate authorities; with it a second authority stands in for the first. */
	email?: string;
	/** Request header names with `_` or `.`: Caddy drops every other such header (since 2.11.4). */
	headers: string[];
};
export const MAX_HEADER_NAMES = 50;

export const caddyOptions = (db: Db = getDb()): CaddyOptions => {
	const s = getSetting('caddy_options', db);
	return { ...(s?.email ? { email: s.email } : {}), headers: s?.headers ?? [] };
};
export const saveCaddyOptions = (o: CaddyOptions, db: Db = getDb()): void =>
	setSetting('caddy_options', o, db);

export type HeaderNamesProblem = 'name' | 'plain' | 'too_many';
/**
 * Header names from a text block, one per line or separated by commas, lower-case and once each.
 * A name without `_` and `.` needs no listing: saying so beats keeping a line that does nothing.
 */
export function parseHeaderNames(
	text: string
): { ok: true; value: string[] } | { ok: false; name: string; problem: HeaderNamesProblem } {
	const out: string[] = [];
	for (const raw of text.split(/[\s,]+/)) {
		const name = raw.trim().toLowerCase();
		if (!name) continue;
		if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)) return { ok: false, name, problem: 'name' };
		if (!/[._]/.test(name)) return { ok: false, name, problem: 'plain' };
		if (!out.includes(name)) out.push(name);
		if (out.length > MAX_HEADER_NAMES) return { ok: false, name, problem: 'too_many' };
	}
	return { ok: true, value: out };
}
