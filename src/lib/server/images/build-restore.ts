// An app built from a repository, out of a backup: where its image comes from.
import { eq } from 'drizzle-orm';
import type { RestoreContext } from '#lib/server/backup/restore-context.js';
import { imageApp } from '#lib/server/db/schema.js';

/** An app built from a repository, as the backup has it, its variables under this server's key. */
export function archivedBuild(ctx: Pick<RestoreContext, 'archive'>, name: string) {
	const { archive } = ctx;
	const saved = archive.db.select().from(imageApp).where(eq(imageApp.stack, name)).get();
	return saved ? { ...saved, envEnc: archive.secret(saved.envEnc) } : null;
}
/** Where its image comes from; a record already here is kept, as that of a store app. */
export function putBuild(ctx: Pick<RestoreContext, 'archive' | 'db' | 'undo'>, name: string): void {
	const saved = archivedBuild(ctx, name);
	if (!saved) return;
	ctx.db.transaction((tx) => {
		if (tx.insert(imageApp).values(saved).onConflictDoNothing().run().changes)
			ctx.undo.write('record', { op: 'delete', table: 'imageApp', key: name });
	});
}
