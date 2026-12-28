// How notification channels and browser subscriptions come back from a backup of the panel's records.
import { without } from '#lib/without.js';
import type { PanelPartOf } from '#lib/server/backup/panel-part.js';
import { notificationChannel, pushSubscription } from '#lib/server/db/schema.js';
import { getSetting, setSetting } from '#lib/server/settings.js';

export const notificationsPart: PanelPartOf = {
	tables: [
		{ table: notificationChannel, key: notificationChannel.id },
		{ table: pushSubscription, key: pushSubscription.id }
	],
	settings: ['vapid_keys_enc', 'heartbeat_url_enc'],
	copy: (archive, t) => {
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
			for (const row of archive.db.select().from(pushSubscription).all())
				t.insert(pushSubscription).values(row).onConflictDoNothing().run();
		}
	}
};
