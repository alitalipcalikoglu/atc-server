import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { beforeEach, expect, it, vi } from 'vitest';

const held = vi.hoisted((): { db: unknown; lost: boolean } => ({ db: null, lost: true }));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<object>()),
	getDb: () => held.db
}));
vi.mock('#lib/server/backup/archive.js', () => ({
	archiveRoot: () => '/restores/1',
	withArchive: (run: unknown, work: (archive: unknown) => unknown) =>
		work({ run, root: '/restores/1', db: held.db, reveal: String, secret: String })
}));
vi.mock('#lib/server/docker/docker.js', async (importActual) => ({
	...(await importActual<object>()),
	listContainers: () => Promise.resolve([])
}));
vi.mock('#lib/server/backup/backup-parts.js', async (importActual) => {
	const actual = await importActual<typeof import('./backup-parts.js')>();
	return {
		...actual,
		partsOfBackup: () =>
			held.lost ? Promise.reject(new actual.PartsLost()) : Promise.resolve(new Set(['dump']))
	};
});

import { addRepo } from './backup-repos.js';
import { snapshotsCache } from './backup-view.js';
import type { BackupRunRow } from './backups.js';
import { createDb, MIGRATIONS_FOLDER, type Db } from '#lib/server/db/index.js';
import { database } from '#lib/server/db/schema.js';
import { loadArchive } from './restore-view.js';
import { setSetting } from '#lib/server/settings.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';

const time = '2026-12-26T03:00:00.000Z';
const snap = (id: string, tags: string[], original?: string): ResticSnapshot => ({
	id,
	shortId: id,
	time,
	hostname: 'h',
	paths: [],
	tags,
	summary: null,
	...(original ? { original } : {})
});
let run: BackupRunRow;
let list: ResticSnapshot[];
beforeEach(() => {
	const db: Db = createDb(':memory:');
	migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
	held.db = db;
	held.lost = true;
	const repo = addRepo({ kind: 'local', path: '/r', password: 'secret-password' }, '', db);
	run = { id: 1, repoId: repo.id, snapshotId: 'files', startedAt: time } as BackupRunRow;
	list = [snap('files', ['files']), snap('dump', ['db', 'db:shop'])];
	vi.spyOn(snapshotsCache, 'get').mockImplementation(() => Promise.resolve(list));
	setSetting('app_name', 'Panelim', db);
	db.insert(database)
		.values({
			id: 'shop',
			name: 'shop',
			engine: 'postgres',
			version: '18',
			image: 'postgres:18',
			containerName: 'atc-db-shop',
			volume: 'atc-db-shop',
			port: 5001,
			dbName: 'shop',
			dbUser: 'shop',
			passwordEnc: 'x',
			status: 'running',
			createdAt: time,
			updatedAt: time
		} as never)
		.run();
});
const blocked = async () => {
	const view = await loadArchive(run);
	return { view, of: (kind: string) => view.items.find((i) => i.kind === kind)?.blocked };
};

// audit 2026-12-26: the page showed nothing at all, though sites, apps and the panel's records lie
// in the file snapshot and need no list of parts
it('holds back only databases and Docker when the parts of a backup are not known', async () => {
	const { view, of } = await blocked();
	expect(view.unread?.what).toBe('repo');
	expect(view.takenAt).toBe(time);
	expect(of('panel')).toBeNull();
	expect(of('database')).toContain(view.unread?.reason);
});

it('refuses a dump that lost data in a repair', async () => {
	held.lost = false;
	expect((await blocked()).of('database')).toBeNull();
	list = [snap('files', ['files'], 'before'), snap('dump', ['db', 'db:shop'], 'whole')];
	expect((await blocked()).of('database')).toEqual(expect.any(String));
	expect((await blocked()).of('panel')).toBeNull();
});
