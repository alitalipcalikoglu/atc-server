// Which WordPress installations are under way (wordpress-unfinished.ts ends the ones the panel
// stopped in). Apart from it, so that the record of an app can take its note along when it goes.
import type { Db } from '#lib/server/db/index.js';
import { getDb } from '#lib/server/db/index.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { without } from '#lib/without.js';

/** `createdAt` says which one it was: a database made later may have the same id. */
type Made = { id: string; createdAt: string };
export const installs = (db: Db = getDb()): Record<string, Made | null> =>
	getSetting('wordpress_installs', db) ?? {};

/** From its first record until its administrator exists; `database`: the one made for it. */
export const noteInstall = (appId: string, database: Made | null, db: Db = getDb()): void =>
	setSetting(
		'wordpress_installs',
		{
			...installs(db),
			[appId]: database && { id: database.id, createdAt: database.createdAt }
		},
		db
	);
export function installEnded(appId: string, db: Db = getDb()): void {
	if (installUnderWay(appId, db))
		setSetting('wordpress_installs', without(installs(db), appId), db);
}
/** Whether the app is one whose installation has not ended: nothing else puts it right meanwhile. */
export const installUnderWay = (appId: string, db: Db = getDb()): boolean => appId in installs(db);
