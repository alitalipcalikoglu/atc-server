// How the watched addresses come back from a backup of the panel's records.
import { without } from '#lib/without.js';
import type { PanelPartOf } from '#lib/server/backup/panel-part.js';
import { syncChecks } from '#lib/server/uptime/checks.js';
import { uptimeCheck } from '#lib/server/db/schema.js';

export const uptimePart: PanelPartOf = {
	tables: [{ table: uptimeCheck, key: uptimeCheck.id }],
	settings: [],
	copy: (archive, t) => {
		for (const row of archive.db.select().from(uptimeCheck).all()) {
			// a check this server has keeps its state and history; a new one starts over: what the
			// old server saw says nothing about this one
			t.insert(uptimeCheck)
				.values({
					...row,
					state: 'unknown',
					failures: 0,
					since: null,
					measuredAt: null,
					delayMs: null
				})
				.onConflictDoUpdate({
					target: uptimeCheck.id,
					// what the check found here stays: the time of the last measurement from the backup
					// made everything measured since then a stretch without data
					set: without(
						row,
						'state',
						'failures',
						'since',
						'lastAt',
						'lastStatus',
						'lastMs',
						'lastError',
						'measuredAt',
						'delayMs'
					)
				})
				.run();
		}
	},
	follow: (db) => syncChecks(db)
};
