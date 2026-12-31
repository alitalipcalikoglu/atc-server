// The databases a backup started for their dump and that their owner keeps stopped: written down until
// they are stopped again (backup-pause.ts does that after a run that ended half way).
import { onDisk } from '#lib/server/db/durable.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';

/** Before a backup starts the container of a database that is kept stopped: on disk first. */
export async function noteStarted(name: string, db: Db = getDb()): Promise<void> {
	const now = getSetting('backup_started', db) ?? [];
	if (!now.includes(name)) setSetting('backup_started', [...now, name], db);
	await onDisk(db);
}
/** It is stopped again, or its owner has started it since: then it is theirs. */
export function forgetStarted(name: string, db: Db = getDb()): void {
	const left = (getSetting('backup_started', db) ?? []).filter((n) => n !== name);
	if (left.length > 0) setSetting('backup_started', left, db);
	else deleteSetting('backup_started', db);
}
