// How the owner's own store templates come back from a backup of the panel's records.
import type { PanelPartOf } from '#lib/server/backup/panel-part.js';
import { storeTemplate } from '#lib/server/db/schema.js';

export const templatesPart: PanelPartOf = {
	tables: [{ table: storeTemplate, key: storeTemplate.id }],
	settings: [],
	copy: (archive, t) => {
		for (const row of archive.db.select().from(storeTemplate).all())
			t.insert(storeTemplate)
				.values(row)
				.onConflictDoUpdate({ target: storeTemplate.id, set: row })
				.run();
	}
};
