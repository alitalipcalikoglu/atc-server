// The WordPress installations under way. One the panel ended in left an app whose installer nobody
// had run: bound to an address, it made the first visitor its administrator. The next start takes
// it away again and says so.
import { installEnded, installs } from '#lib/server/apps/wordpress-note.js';
import { destroyApp } from '#lib/server/apps/app-account.js';
import { getApp, type AppRow } from '#lib/server/apps/apps.js';
import { destroyDatabase } from '#lib/server/databases/containers.js';
import { getDatabase } from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { errText } from '#lib/server/platform/error-text.js';
import { follow, startJob } from '#lib/server/platform/jobs.js';

/**
 * Removes what was made; what stays is said, and false means that something did. Tried once: whoever
 * was told that it stayed may have finished it by hand since, and a later start of the panel would
 * take a blog in use away with its database.
 */
export async function undoInstall(
	app: AppRow,
	made: DatabaseRow | null,
	emit: (line: string) => void,
	remove = { app: destroyApp, database: destroyDatabase }
): Promise<boolean> {
	let whole = true;
	const left = (what: string) => (e: unknown) => {
		whole = false;
		emit(`!! ${what} stayed: ${errText(e)}`);
	};
	if (made) await remove.database(made, { removeVolume: true }).catch(left(`database ${made.id}`));
	await remove.app(app).catch(left(`app ${app.id}`));
	if (whole) emit('-- what was made is removed again');
	installEnded(app.id);
	return whole;
}

function tellCut(app: { id: string; name: string }, whole: boolean): void {
	notify('deploy.recovery', {
		key: app.id,
		severity: whole ? 'warning' : 'critical',
		title: say('wordpress_cut', { name: app.name }),
		body: say(whole ? 'wordpress_cut_gone' : 'wordpress_cut_left')
	});
}

/** After an installation that failed: what could not be taken away is the administrator's to delete. */
export async function undoFailed(...of: Parameters<typeof undoInstall>): Promise<void> {
	if (!(await undoInstall(...of))) tellCut(of[0], false);
}

/** The start of the panel: takes away the installations it ended in. Returns their names. */
export async function endCutInstalls(
	remove?: Parameters<typeof undoInstall>[3]
): Promise<string[]> {
	const names: string[] = [];
	for (const [id, database] of Object.entries(installs())) {
		const app = getApp(id);
		if (!app) {
			installEnded(id);
			continue;
		}
		names.push(app.name);
		const named = database && getDatabase(database.id);
		// another one of that name by now is not the one that was made for it
		const made = named && named.createdAt === database.createdAt ? named : null;
		const job = startJob(`app.wordpress:${id}`, async (emit) => {
			emit('-- the panel stopped during this installation: it is taken back');
			if (!(await undoInstall(app, made, emit, remove)))
				throw new Error('not all of it is removed');
		});
		const whole = await follow(job, () => undefined).then(
			() => true,
			() => false
		);
		tellCut(app, whole);
	}
	return names;
}
