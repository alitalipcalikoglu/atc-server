// The names the backups of this server carry. restic writes the name of the server into every
// snapshot, and the retention thins only this server's own: a server that was given a new name
// would leave all it had backed up before to stay for ever (audit 2026-12-23).
import { hostname } from 'node:os';
import { getDb, type Db } from '#lib/server/db/index.js';
import { getSetting, setSetting } from '#lib/server/settings.js';

/** The names the backups of this server carry: today's and the ones it had before. */
export const ownHostnames = (db: Db = getDb()): Set<string> =>
	new Set([hostname(), ...(getSetting('former_hostnames', db) ?? [])]);

/** Counts a name as one this server had before; nothing for today's name or one already known. */
export function rememberHostname(name: string, db: Db = getDb()): void {
	const known = getSetting('former_hostnames', db) ?? [];
	if (!name || name === hostname() || known.includes(name)) return;
	setSetting('former_hostnames', [...known, name].slice(-50), db);
}
