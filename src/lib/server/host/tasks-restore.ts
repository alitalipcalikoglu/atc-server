// How scheduled tasks come back from a backup of the panel's records.
import { without } from '#lib/without.js';
import type { PanelPartOf } from '#lib/server/backup/panel-part.js';
import { syncTasks } from '#lib/server/host/tasks.js';
import * as m from '#lib/paraglide/messages.js';
import { task, app } from '#lib/server/db/schema.js';

export const tasksPart: PanelPartOf = {
	tables: [{ table: task, key: task.id }],
	settings: [],
	copy: (archive, t) => {
		// a task of an app this server does not have would run in a folder that is not there
		const apps = new Set(
			t
				.select({ id: app.id })
				.from(app)
				.all()
				.map((a) => a.id)
		);
		const left: string[] = [];
		for (const row of archive.db.select().from(task).all()) {
			if (row.appId && !apps.has(row.appId)) {
				left.push(row.name);
				continue;
			}
			// the runs collected here stay, and so does how far they were collected
			t.insert(task)
				.values({ ...row, collectedUntil: null })
				.onConflictDoUpdate({ target: task.id, set: without(row, 'collectedUntil') })
				.run();
		}
		return left.length > 0 ? [m.restore_missing_tasks({ names: left.join(', ') })] : [];
	},
	follow: (db) => syncTasks(db)
};
