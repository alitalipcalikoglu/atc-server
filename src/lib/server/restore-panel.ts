// The panel's own records out of an opened backup: settings, GitHub accounts, notification channels.
// Users, passwords and sessions are never touched, so nobody can lock themselves out.
import { eq } from 'drizzle-orm';
import type { PanelPart } from '#lib/restore.js';
import type { Archive } from '#lib/server/archive.js';
import { registerSchedules } from '#lib/server/backups.js';
import { applyDateTimePrefs } from '#lib/server/datetime-prefs.js';
import type { Db } from '#lib/server/db/index.js';
import { gitAccount, notificationChannel, pushSubscription } from '#lib/server/db/schema.js';
import type { RestoreContext } from '#lib/server/restore-context.js';
import { getSetting, setSetting, type SettingKey } from '#lib/server/settings.js';

/** What the owner chose; what the panel found out by itself belongs to this server. */
const OWN_SETTINGS = [
	'app_name',
	'datetime_display',
	'server_note',
	'backup_plan',
	'maintenance',
	'notify_rules',
	'update_source'
] as const satisfies readonly SettingKey[];

export function panelPartSize(part: PanelPart, db: Db): number {
	if (part === 'settings')
		return OWN_SETTINGS.filter((k) => getSetting(k, db) !== undefined).length;
	return db
		.select()
		.from(part === 'git' ? gitAccount : notificationChannel)
		.all().length;
}

function copySettings(archive: Archive, db: Db): void {
	const copy = <K extends SettingKey>(key: K) => {
		const value = getSetting(key, archive.db);
		if (value !== undefined) setSetting(key, value, db);
	};
	for (const key of OWN_SETTINGS) copy(key);
	const source = getSetting('update_source', archive.db);
	if (source?.tokenEnc)
		setSetting('update_source', { ...source, tokenEnc: archive.secret(source.tokenEnc) }, db);
}

/** Records of the same id are replaced, the others stay. All or nothing. */
export function restorePanelPart(ctx: RestoreContext, part: PanelPart): Promise<void> {
	const { archive, db } = ctx;
	db.transaction((tx) => {
		const t = tx as unknown as Db;
		if (part === 'settings') copySettings(archive, t);
		else if (part === 'git')
			for (const row of archive.db.select().from(gitAccount).all()) {
				t.delete(gitAccount).where(eq(gitAccount.id, row.id)).run();
				t.insert(gitAccount)
					.values({ ...row, tokenEnc: archive.secret(row.tokenEnc) })
					.run();
			}
		else {
			for (const row of archive.db.select().from(notificationChannel).all()) {
				t.delete(notificationChannel).where(eq(notificationChannel.id, row.id)).run();
				t.insert(notificationChannel)
					.values({ ...row, configEnc: archive.secret(row.configEnc) })
					.run();
			}
			// browsers are subscribed to one key pair: both come along or neither does
			const keys = getSetting('vapid_keys_enc', archive.db);
			if (keys && !getSetting('vapid_keys_enc', t)) {
				setSetting('vapid_keys_enc', archive.secret(keys), t);
				for (const row of archive.db.select().from(pushSubscription).all())
					t.insert(pushSubscription).values(row).onConflictDoNothing().run();
			}
		}
	});
	if (part === 'settings') {
		registerSchedules(db);
		applyDateTimePrefs();
	}
	return Promise.resolve();
}
