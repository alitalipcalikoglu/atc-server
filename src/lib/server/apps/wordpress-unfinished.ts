// The WordPress installations under way. One the panel ended in left an app whose installer nobody
// had run: bound to an address, it made the first visitor its administrator. The next start takes
// it away again and says so.
import { destroyApp } from '#lib/server/apps/app-account.js';
import { getApp, type AppRow } from '#lib/server/apps/apps.js';
import { destroyDatabase } from '#lib/server/databases/containers.js';
import { getDatabase } from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { errText } from '#lib/server/platform/error-text.js';
import { follow, startJob } from '#lib/server/platform/jobs.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { without } from '#lib/without.js';

const all = (db: Db): Record<string, string> => getSetting('wordpress_installs', db) ?? {};

/** From its first record until its administrator exists; `database`: the one made for it. */
export const noteInstall = (appId: string, database: string | null, db: Db = getDb()): void =>
	setSetting('wordpress_installs', { ...all(db), [appId]: database ?? '' }, db);
export const installEnded = (appId: string, db: Db = getDb()): void =>
	setSetting('wordpress_installs', without(all(db), appId), db);
/** Whether the app is one whose installation has not ended: nothing else puts it right meanwhile. */
export const installUnderWay = (appId: string, db: Db = getDb()): boolean => appId in all(db);

/** Removes what was made; what stays is said, and true means that the app is gone. */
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
	// the app last: as long as it is there, the next start of the panel knows what to take away
	if (made) await remove.database(made, { removeVolume: true }).catch(left(`database ${made.id}`));
	await remove.app(app).catch(left(`app ${app.id}`));
	if (whole) emit('-- what was made is removed again');
	if (!getApp(app.id)) installEnded(app.id);
	return whole;
}

/** The start of the panel: takes away the installations it ended in. Returns their names. */
export async function endCutInstalls(
	remove?: Parameters<typeof undoInstall>[3]
): Promise<string[]> {
	const names: string[] = [];
	for (const [id, database] of Object.entries(all(getDb()))) {
		const app = getApp(id);
		// deleted by hand since: its database may have another use by now
		if (!app) {
			installEnded(id);
			continue;
		}
		names.push(app.name);
		const made = database ? (getDatabase(database) ?? null) : null;
		const job = startJob(`app.wordpress:${id}`, async (emit) => {
			emit('-- the panel stopped during this installation: it is taken back');
			if (!(await undoInstall(app, made, emit, remove)))
				throw new Error('not all of it is removed');
		});
		const whole = await follow(job, () => undefined).then(
			() => true,
			() => false
		);
		notify('deploy.recovery', {
			key: id,
			severity: whole ? 'warning' : 'critical',
			title: say('wordpress_cut', { name: app.name }),
			body: say(whole ? 'wordpress_cut_gone' : 'wordpress_cut_left')
		});
	}
	return names;
}
