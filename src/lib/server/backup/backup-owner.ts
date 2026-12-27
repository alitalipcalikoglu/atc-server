// Whose backups are in a repository. Two servers can carry one name (made from the same image, or
// an old and a new one side by side), and the retention of each took the other's backups for its
// own. So each server has an identity that goes along with every snapshot as a tag; what carries
// none (from before 1.69.0) is known by the name of the server, as long as nothing speaks against it.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { SERVER_TAG_PREFIX, serverOf } from '#lib/backups.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { ownHostnames, rememberHostname } from '#lib/server/host/own-hostnames.js';
import { getSetting, setSetting, type SettingValue } from '#lib/server/settings.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';

type Marks = Pick<ResticSnapshot, 'hostname' | 'tags' | 'time'>;
export type OtherServer = {
	host: string;
	/** Its identity; null for backups that carry none. */
	server: string | null;
	count: number;
};

/** What tells one machine from a copy of it, without saying which machine it is. */
function machine(): string {
	let id: string;
	try {
		id = readFileSync('/etc/machine-id', 'utf8').trim();
	} catch {
		// a system without one: a copy of it is not told apart
		id = '';
	}
	return createHash('sha256').update(`atc-server:${id}`).digest('hex').slice(0, 16);
}

/**
 * The identity of this server, made when it is first asked for. It belongs to the machine: a copy
 * of the panel's records on another one (a cloned disk, a restored panel) gets a new one there, and
 * the backups made before are another server's until the administrator says they are its own.
 */
export function ownIdentity(
	db: Db = getDb(),
	now = new Date(),
	here = machine()
): SettingValue<'server_identity'> {
	const known = getSetting('server_identity', db);
	if (known?.machine === here) return known;
	const made = {
		id: randomBytes(8).toString('hex'),
		machine: here,
		since: now.toISOString(),
		former: [],
		claimed: []
	};
	setSetting('server_identity', made, db);
	return made;
}

/** The tag every snapshot of this server carries. */
export const ownerTag = (db: Db = getDb()): string => SERVER_TAG_PREFIX + ownIdentity(db).id;

/**
 * Which snapshots of the list are this server's. One without an identity is, when it has a name of
 * this server, is older than its identity and no other server of that name writes here.
 */
export function ownedBy(
	snapshots: readonly Marks[],
	db: Db = getDb()
): (snapshot: Marks) => boolean {
	const me = ownIdentity(db);
	const ids = new Set([me.id, ...me.former]);
	const names = ownHostnames(db);
	const claimed = new Set(me.claimed);
	const shared = new Set<string>();
	for (const s of snapshots) {
		const server = serverOf(s.tags);
		if (server !== null && !ids.has(server)) shared.add(s.hostname);
	}
	const since = Date.parse(me.since);
	return (s) => {
		const server = serverOf(s.tags);
		if (server !== null) return ids.has(server);
		if (!names.has(s.hostname)) return false;
		return claimed.has(s.hostname) || (!shared.has(s.hostname) && Date.parse(s.time) <= since);
	};
}

/** The other servers in a list of snapshots, with how many each has; the most first. */
export function otherServers(snapshots: readonly Marks[], db: Db = getDb()): OtherServer[] {
	const own = ownedBy(snapshots, db);
	const found = new Map<string, OtherServer>();
	for (const s of snapshots) {
		if (own(s)) continue;
		const server = serverOf(s.tags);
		const key = `${server ?? ''}\0${s.hostname}`;
		const entry = found.get(key) ?? { host: s.hostname, server, count: 0 };
		entry.count++;
		found.set(key, entry);
	}
	return [...found.values()].sort(
		(a, b) =>
			b.count - a.count ||
			a.host.localeCompare(b.host) ||
			(a.server ?? '').localeCompare(b.server ?? '')
	);
}

/** Counts the backups of another server, or those without an identity, as this server's own. */
export function adoptServer(host: string, server: string | null, db: Db = getDb()): void {
	const me = ownIdentity(db);
	if (server !== null) {
		if (server !== me.id && !me.former.includes(server))
			setSetting('server_identity', { ...me, former: [...me.former, server].slice(-50) }, db);
		return;
	}
	rememberHostname(host, db);
	if (!me.claimed.includes(host))
		setSetting('server_identity', { ...me, claimed: [...me.claimed, host].slice(-50) }, db);
}
