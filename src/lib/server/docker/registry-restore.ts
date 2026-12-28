// How the logins of image registries come back from a backup of the panel's records.
import type { PanelPartOf } from '#lib/server/backup/panel-part.js';
import { syncRegistries } from '#lib/server/docker/registry-accounts.js';
import { registryAccount } from '#lib/server/db/schema.js';

export const registriesPart: PanelPartOf = {
	tables: [{ table: registryAccount, key: registryAccount.host }],
	settings: [],
	copy: (archive, t) => {
		for (const row of archive.db.select().from(registryAccount).all()) {
			const value = { ...row, passwordEnc: archive.secret(row.passwordEnc) };
			t.insert(registryAccount)
				.values(value)
				.onConflictDoUpdate({ target: registryAccount.host, set: value })
				.run();
		}
	},
	follow: (db) => syncRegistries(db)
};
