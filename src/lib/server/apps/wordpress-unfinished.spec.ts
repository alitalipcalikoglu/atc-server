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
import { endCutInstalls, installUnderWay, noteInstall } from './wordpress-unfinished.js';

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
		noteInstall(row.id, db.id);
		expect(await endCutInstalls(remove)).toEqual(['Blog']);
		expect(removed).toEqual([`database ${db.id}`, `app ${row.id}`]);
		expect(state.told).toEqual([`${row.id} warning`]);
		expect(installUnderWay(row.id)).toBe(false);
	});

	it('waits for the next start when it could not be removed', async () => {
		const row = blog();
		noteInstall(row.id, null);
		const app = () => Promise.reject(new Error('no agent'));
		await endCutInstalls({ ...remove, app });
		expect(state.told).toEqual([`${row.id} critical`]);
		expect(getApp(row.id)).toBeDefined();
		expect(installUnderWay(row.id)).toBe(true);
	});

	it('is left alone once its app was deleted by hand', async () => {
		const row = blog();
		noteInstall(row.id, 'shop-db');
		deleteAppRow(row.id);
		expect(await endCutInstalls(remove)).toEqual([]);
		expect(removed).toEqual([]);
		expect(installUnderWay(row.id)).toBe(false);
	});
});
