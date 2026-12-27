import { expect, it, vi } from 'vitest';
import type { Db } from '#lib/server/db/index.js';
import { testDb } from '#lib/server/db/db-testing.js';

const state = vi.hoisted((): { db: Db | null; reads: number } => ({ db: null, reads: 0 }));
vi.mock('#lib/server/db/index.js', async (orig) => ({
	...(await orig<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/backup/backup-connect.js', async (orig) => ({
	...(await orig<typeof import('#lib/server/backup/backup-connect.js')>()),
	resticStatus: () => Promise.resolve({ installed: true, version: '0.18' })
}));
vi.mock('#lib/server/backup/backup-snapshots.js', async (orig) => ({
	...(await orig<typeof import('#lib/server/backup/backup-snapshots.js')>()),
	listForPage: () =>
		new Promise((_, fail) => {
			state.reads++;
			setTimeout(() => fail(new Error('the disk is not connected')), 1700);
		})
}));
const { addRepo } = await import('#lib/server/backup/backup-repos.js');
const { loadBackups } = await import('#lib/server/backup/backup-view.js');
const { bustScope } = await import('./cache.js');

// the page waits a moment and asks again while a list is on its way: one that failed after that
// moment began anew each time, and the reason was never shown
it('shows why a slow repository could not be read, and reads it once', async () => {
	state.db = testDb();
	addRepo({ kind: 'local', path: '/srv/b', password: 'long enough' }, 'b', state.db);
	expect(await loadBackups('snapshots')).toMatchObject({ pending: true, snapshotsError: null });
	await new Promise((r) => setTimeout(r, 400));
	for (let i = 0; i < 2; i++)
		expect(await loadBackups('snapshots')).toMatchObject({
			pending: false,
			snapshots: null,
			snapshotsError: 'the disk is not connected'
		});
	expect(state.reads).toBe(1);
	// the button of the card asks the repository again
	bustScope('backups');
	expect((await loadBackups('snapshots')).pending).toBe(true);
	expect(state.reads).toBe(2);
});
