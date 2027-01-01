// A store app out of a backup: the link between its stack and the template it came from.
import { eq } from 'drizzle-orm';
import type { RestoreContext } from '#lib/server/backup/restore-context.js';
import { site, storeInstall, storeTemplate } from '#lib/server/db/schema.js';

/**
 * A stack installed from the store comes back as a store app: its record (answers re-encrypted for
 * this server) and, for an own template this server lacks, the template, so it stays updatable. A
 * record already here is kept; the site made at install is linked only while it exists. The steps
 * that take them back are written in the same transaction; the caller awaits `undo.saved()`.
 */
export function putStoreLink(
	ctx: Pick<RestoreContext, 'archive' | 'db' | 'undo'>,
	name: string
): void {
	const { archive, db, undo } = ctx;
	const saved = archive.db.select().from(storeInstall).where(eq(storeInstall.stack, name)).get();
	if (!saved || db.select().from(storeInstall).where(eq(storeInstall.stack, name)).get()) return;
	const own =
		saved.source === 'custom'
			? archive.db.select().from(storeTemplate).where(eq(storeTemplate.id, saved.templateId)).get()
			: undefined;
	db.transaction((tx) => {
		if (own) {
			const added = tx.insert(storeTemplate).values(own).onConflictDoNothing().run().changes;
			if (added) undo.write('record', { op: 'delete', table: 'storeTemplate', key: own.id });
		}
		const siteId =
			saved.siteId && tx.select().from(site).where(eq(site.id, saved.siteId)).get()
				? saved.siteId
				: null;
		tx.insert(storeInstall)
			.values({
				...saved,
				siteId,
				valuesEnc: archive.secret(saved.valuesEnc),
				// an update that was under way there is over
				pendingUpdate: null
			})
			.run();
		undo.write('record', { op: 'delete', table: 'storeInstall', key: name });
	});
}
