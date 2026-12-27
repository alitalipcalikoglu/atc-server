// The outside look at this server: every minute the panel calls an address of a watching service
// (healthchecks.io, Better Stack, Uptime Kuma…). When the server or the panel stops, the calls stop
// and that service says so, which nothing on this server could. The address carries the secret of
// the check, so it is kept encrypted and never shown again.
import { errMessage } from '#lib/shared/error-message.js';
import { fake } from '#lib/server/fake.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { log } from '#lib/server/log.js';
import { safeFetch } from '#lib/server/platform/safe-fetch.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';

export type HeartbeatState = {
	set: boolean;
	lastOkAt: string | null;
	lastError: string | null;
};
let last: { okAt: string | null; error: string | null } = { okAt: null, error: null };

export const heartbeatState = (db: Db = getDb()): HeartbeatState => ({
	set: Boolean(getSetting('heartbeat_url_enc', db)),
	lastOkAt: last.okAt,
	lastError: last.error
});

/** Calls the address; null, or why it did not work. */
async function call(url: string): Promise<string | null> {
	if (fake()) return url.includes('fail') ? 'HTTP 404' : null;
	try {
		const res = await safeFetch(url, { method: 'GET', timeoutMs: 10_000 });
		return res.status >= 200 && res.status < 300 ? null : `HTTP ${res.status}`;
	} catch (e) {
		return errMessage(e);
	}
}

/** Saves the address if a first call to it works; otherwise returns why it did not. */
export async function saveHeartbeat(url: string, db: Db = getDb()): Promise<string | null> {
	const error = await call(url);
	if (error) return error;
	setSetting('heartbeat_url_enc', encryptSecret(url), db);
	last = { okAt: new Date().toISOString(), error: null };
	return null;
}
export function removeHeartbeat(db: Db = getDb()): void {
	deleteSetting('heartbeat_url_enc', db);
	last = { okAt: null, error: null };
}

/** The minute task. A call that fails is not repeated: the next minute is the retry. */
export async function beat(db: Db = getDb()): Promise<void> {
	const enc = getSetting('heartbeat_url_enc', db);
	if (!enc) return;
	const error = await call(decryptSecret(enc));
	if (error && !last.error) log.warn({ err: error }, 'heartbeat call failed');
	last = error ? { ...last, error } : { okAt: new Date().toISOString(), error: null };
}
