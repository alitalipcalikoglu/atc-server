// regression: a WordPress the panel ended in the middle of stayed, with its installer open to whoever
// came first, and nobody was told
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '#lib/server/db/index.js';

const state = vi.hoisted((): { db: Db | null; told: string[] } => ({ db: null, told: [] }));
vi.mock('#lib/server/db/index.js', async (actual) => ({
	...(await actual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/notify/events.js', () => ({
	notify: (_kind: string, e: { key: string; severity: string }) =>
		state.told.push(`${e.key} ${e.severity}`)
}));

import { createApp, deleteAppRow, getApp, type AppRow } from '#lib/server/apps/apps.js';
import { appInput } from '#lib/server/apps/app-input.js';
import { createDatabase } from '#lib/server/databases/rows.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { installUnderWay, noteInstall } from './wordpress-note.js';
import { endCutInstalls, undoFailed } from './wordpress-unfinished.js';

const blog = () => createApp(appInput.parse({ name: 'Blog', source: { kind: 'archive' } }));
let removed: string[] = [];
const remove = {
	app: (row: AppRow) => {
		removed.push(`app ${row.id}`);
		deleteAppRow(row.id);
		return Promise.resolve();
	},
	database: (row: { id: string }) => Promise.resolve(void removed.push(`database ${row.id}`))
};
beforeEach(() => {
	state.db = testDb();
	state.told = [];
	removed = [];
});

describe('an installation the panel ended in', () => {
	it('is taken away with the database made for it, and told', async () => {
		const row = blog();
		const db = createDatabase({ name: 'Blog', engine: 'mariadb', expose: true }, undefined, []);
		noteInstall(row.id, db);
		expect(await endCutInstalls(remove)).toEqual(['Blog']);
		expect(removed).toEqual([`database ${db.id}`, `app ${row.id}`]);
		expect(state.told).toEqual([`${row.id} warning`]);
		expect(installUnderWay(row.id)).toBe(false);
	});

	// regression: the next start tried again, and took a blog away that was finished by hand since
	it('is the administrator’s to delete when it could not be removed', async () => {
		const row = blog();
		noteInstall(row.id, null);
		const app = () => Promise.reject(new Error('no agent'));
		await endCutInstalls({ ...remove, app });
		expect(state.told).toEqual([`${row.id} critical`]);
		expect(await endCutInstalls(remove)).toEqual([]);
		expect(removed).toEqual([]);
		expect(getApp(row.id)).toBeDefined();
	});

	it('is told the same way after an installation that failed', async () => {
		const row = blog();
		noteInstall(row.id, null);
		const app = () => Promise.reject(new Error('no agent'));
		await undoFailed(row, null, () => undefined, { ...remove, app });
		expect(state.told).toEqual([`${row.id} critical`]);
		expect(installUnderWay(row.id)).toBe(false);
		await undoFailed(row, null, () => undefined, remove);
		expect(state.told).toHaveLength(1);
	});

	it('is left alone once its app was deleted by hand', async () => {
		const row = blog();
		noteInstall(row.id, { id: 'shop-db', createdAt: 'x' });
		deleteAppRow(row.id);
		// an app of the same name made since is not that one
		expect(installUnderWay(blog().id)).toBe(false);
		expect(await endCutInstalls(remove)).toEqual([]);
		expect(removed).toEqual([]);
		expect(installUnderWay(row.id)).toBe(false);
	});

	// regression: found by its name alone, a database somebody made since would have been removed
	it('leaves a database that only has the same name', async () => {
		const row = blog();
		const db = createDatabase({ name: 'Blog', engine: 'mariadb', expose: true }, undefined, []);
		noteInstall(row.id, { id: db.id, createdAt: '2026-01-01T00:00:00.000Z' });
		await endCutInstalls(remove);
		expect(removed).toEqual([`app ${row.id}`]);
	});
});
