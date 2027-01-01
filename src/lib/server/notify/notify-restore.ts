// How notification channels and browser subscriptions come back from a backup of the panel's records.
import { eq } from 'drizzle-orm';
import { without } from '#lib/without.js';
import type { PanelPartOf } from '#lib/server/backup/panel-part.js';
import { decryptSecret } from '#lib/server/crypto.js';
import { notificationChannel, pushSubscription, user } from '#lib/server/db/schema.js';
import * as m from '#lib/paraglide/messages.js';
import { getSetting, setSetting } from '#lib/server/settings.js';

/** Whether this server signs with the pair the browsers of the backup know. */
function samePair(saved: string, here: string | undefined): boolean {
	try {
		return here !== undefined && decryptSecret(here) === saved;
	} catch {
		return false;
	}
}

export const notificationsPart: PanelPartOf = {
	tables: [
		{ table: notificationChannel, key: notificationChannel.id },
		{ table: pushSubscription, key: pushSubscription.id }
	],
	settings: ['vapid_keys_enc', 'heartbeat_url_enc'],
	copy: (archive, t) => {
		const left: string[] = [];
		for (const row of archive.db.select().from(notificationChannel).all()) {
			// how the channel did here (last delivery, last error) is this server's
			const value = {
				...without(row, 'lastOkAt', 'lastError'),
				configEnc: archive.secret(row.configEnc)
			};
			t.insert(notificationChannel)
				.values({ ...value, lastOkAt: null, lastError: null })
				.onConflictDoUpdate({ target: notificationChannel.id, set: value })
				.run();
		}
		// the outside watcher's address: this server's own stays
		const beat = getSetting('heartbeat_url_enc', archive.db);
		if (beat && !getSetting('heartbeat_url_enc', t))
			setSetting('heartbeat_url_enc', archive.secret(beat), t);
		// browsers are subscribed to one key pair: both come along or neither does
		const keys = getSetting('vapid_keys_enc', archive.db);
		if (keys && !getSetting('vapid_keys_enc', t)) {
			setSetting('vapid_keys_enc', archive.secret(keys), t);
			// a browser belongs to an account, which has another number here
			const names = new Map(
				archive.db
					.select({ id: user.id, username: user.username })
					.from(user)
					.all()
					.map((u) => [u.id, u.username])
			);
			const here = new Map(
				t
					.select({ id: user.id, username: user.username })
					.from(user)
					.where(eq(user.role, 'admin'))
					.all()
					.map((u) => [u.username, u.id])
			);
			for (const row of archive.db.select().from(pushSubscription).all()) {
				const userId = row.userId === null ? null : here.get(names.get(row.userId) ?? '');
				if (userId !== undefined)
					t.insert(pushSubscription)
						.values({ ...row, userId })
						.onConflictDoNothing()
						.run();
				else left.push(row.id);
			}
		} else if (keys && !samePair(archive.reveal(keys), getSetting('vapid_keys_enc', t)))
			for (const row of archive.db.select().from(pushSubscription).all()) left.push(row.id);
		return left.length > 0 ? [m.restore_missing_push({ count: left.length })] : [];
	}
};
