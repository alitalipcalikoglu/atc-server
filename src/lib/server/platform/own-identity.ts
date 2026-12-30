// Which server this is, for whoever gets things from several: its backups (backup/backup-owner.ts),
// another panel that watches it, the log server its audit lines go to.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { getDb, type Db } from '#lib/server/db/index.js';
import { getSetting, setSetting, type SettingValue } from '#lib/server/settings.js';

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
