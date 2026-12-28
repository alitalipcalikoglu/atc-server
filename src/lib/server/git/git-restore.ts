// How the connected Git accounts come back from a backup of the panel's records.
import type { PanelPartOf } from '#lib/server/backup/panel-part.js';
import { gitAccount } from '#lib/server/db/schema.js';

export const gitPart: PanelPartOf = {
	tables: [{ table: gitAccount, key: gitAccount.id }],
	settings: [],
	copy: (archive, t) => {
		for (const row of archive.db.select().from(gitAccount).all()) {
			const value = { ...row, tokenEnc: archive.secret(row.tokenEnc) };
			t.insert(gitAccount)
				.values(value)
				.onConflictDoUpdate({ target: gitAccount.id, set: value })
				.run();
		}
	}
};
