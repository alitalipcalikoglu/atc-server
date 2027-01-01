// What the backup before a restore holds, and what counts as a change made while it was taken.
import { AsyncResource } from 'node:async_hooks';
import { beforeEach, expect, it, vi } from 'vitest';
import { AgentError } from '#lib/shared/agent/protocol.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { gitAccount, site, uptimeCheck } from '#lib/server/db/schema.js';
import { testDb } from '#lib/server/db/db-testing.js';
import type { Db } from '#lib/server/db/index.js';
import { eq } from 'drizzle-orm';
import { addDatabase } from './backups-testing.js';
import { siteRow } from './restore-item-testing.js';
import { listDatabases } from '#lib/server/databases/rows.js';
import { setSetting } from '#lib/server/settings.js';
import { holding } from './restore-holding.js';
import { DatabaseBusyError, withDatabase } from '#lib/server/databases/holds.js';
import { concernedDatabases, scopeOf, stateOf } from './restore-scope.js';

const fakes = vi.hoisted(() => ({ containers: [] as unknown[], apps: [] as unknown[] }));
vi.mock('#lib/server/docker/docker.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	listContainers: () => Promise.resolve(fakes.containers)
}));
vi.mock('#lib/server/apps/apps.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	listApps: () => fakes.apps
}));
vi.mock('#lib/server/apps/deploy-db.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	appDatabases: (_row: unknown, from: Db) => listDatabases(from)
}));

/** Runs `work` as if nothing around it had been started: what is held is not its own. */
const elsewhere = new AsyncResource('elsewhere');
const outside = <T>(work: () => T): T => elsewhere.runInAsyncScope(work);

let db: Db;
const gone = new Set<string>();
const a = {
	call: (op: string, { path, paths }: { path: string; paths?: string[] }) =>
		op === 'fs.realpath'
			? Promise.resolve({ paths })
			: gone.has(path)
				? Promise.reject(new AgentError('not_found', 'no such file'))
				: Promise.resolve({ ok: true })
} as unknown as AgentLike;
beforeEach(() => {
	db = testDb();
	gone.clear();
	fakes.containers = [];
	fakes.apps = [];
	addDatabase(db);
});

it('holds an app with the database it uses', async () => {
	fakes.apps = [{ id: 'shop' }, { id: 'blog' }];
	const scope = await scopeOf([{ kind: 'app', id: 'shop' }], { db, a });
	expect(scope).toMatchObject({ name: 'app:shop', folders: ['/srv/apps/shop'], settings: false });
	expect(scope.databases.map((d) => d.id)).toEqual(listDatabases(db).map((d) => d.id));
});

it('holds everything a restore of several things replaces, and leaves out what is not here', async () => {
	const items = [
		{ kind: 'site', id: 'home' },
		{ kind: 'site', id: 'new' },
		{ kind: 'docker', id: 'stack:wiki' },
		{ kind: 'docker', id: 'container:cache' },
		{ kind: 'database', id: listDatabases(db)[0].id },
		{ kind: 'database', id: 'nowhere' },
		{ kind: 'server', id: 'ssh' }
	] as const;
	gone.add('/srv/sites/new');
	const scope = await scopeOf(items, { db, a });
	expect(scope.name).toBe('restore:all');
	expect(scope.folders).toEqual(['/srv/sites/home', expect.stringMatching(/\/stacks\/wiki$/)]);
	expect([...scope.docker]).toEqual(['stack:wiki', 'container:cache']);
	expect(scope.databases).toHaveLength(1);
	expect(scope.settings).toBe('needed');
	expect(concernedDatabases(items, db)).toHaveLength(1);
});

it('sees a saved setting and a container made anew, and nothing of the others', async () => {
	db.insert(site).values(siteRow()).run();
	const items = [
		{ kind: 'site', id: 'home' },
		{ kind: 'docker', id: 'stack:wiki' }
	] as const;
	const container = (id: string, composeProject: string) => ({ id, name: id, composeProject });
	fakes.containers = [container('1', 'wiki'), container('2', 'blog')];
	const first = await stateOf(items, { db, a });
	fakes.containers = [container('3', 'blog'), container('1', 'wiki')];
	expect(await stateOf(items, { db, a })).toBe(first);
	fakes.containers = [container('4', 'wiki')];
	expect(await stateOf(items, { db, a })).not.toBe(first);
	fakes.containers = [container('1', 'wiki')];
	db.update(site).set({ updatedAt: '2027-01-01T00:00:00.000Z' }).where(eq(site.id, 'home')).run();
	expect(await stateOf(items, { db, a })).not.toBe(first);
});

// regression: only sites, apps and containers were compared; a record of the panel or a setting of
// the server that was changed meanwhile was written over
it('sees a change of any record of the panel it replaces, and not what the panel measures', async () => {
	const items = [
		{ kind: 'panel', id: 'git' },
		{ kind: 'panel', id: 'uptime' },
		{ kind: 'panel', id: 'settings' }
	] as const;
	const state = () => stateOf(items, { db, a });
	const at = '2027-01-01T00:00:00.000Z';
	db.insert(uptimeCheck)
		.values({ id: 'c', targetKind: 'url', targetId: '', url: 'https://a.test', createdAt: at })
		.run();
	const first = await state();
	db.update(uptimeCheck).set({ state: 'down', lastAt: at, failures: 3 }).run();
	expect(await state()).toBe(first);
	db.update(uptimeCheck).set({ url: 'https://b.test' }).run();
	const second = await state();
	expect(second).not.toBe(first);
	setSetting('app_name', 'Other', db);
	const third = await state();
	expect(third).not.toBe(second);
	db.insert(gitAccount)
		.values({
			id: 'g',
			login: 'acme',
			tokenEnc: 'enc',
			tokenKind: 'pat',
			createdAt: at,
			updatedAt: at
		})
		.run();
	expect(await state()).not.toBe(third);
	// none of it is of a restore of something else
	const other = await stateOf([{ kind: 'panel', id: 'tasks' }], { db, a });
	setSetting('app_name', 'Third', db);
	expect(await stateOf([{ kind: 'panel', id: 'tasks' }], { db, a })).toBe(other);
});

it('sees a change of the server settings it replaces, and goes on with none it cannot read', async () => {
	let port = 22;
	const server = {
		call: (op: string) =>
			op === 'ssh.config'
				? Promise.resolve({ port, permitRootLogin: 'no', passwordAuthentication: false })
				: Promise.reject(new Error('agent away'))
	} as unknown as AgentLike;
	const state = (id: string) => stateOf([{ kind: 'server', id }], { db, a: server });
	const first = await state('ssh');
	expect(await state('ssh')).toBe(first);
	port = 2222;
	expect(await state('ssh')).not.toBe(first);
	await expect(state('users')).rejects.toThrow('agent away');
});

// regression: the backup before a restore of an app held its databases, but nobody kept them still:
// one could be replaced or removed between that backup and the end of the restore
it('keeps the databases of an app from everybody else, as it does the chosen ones', async () => {
	fakes.apps = [{ id: 'shop' }];
	const [{ id }] = listDatabases(db);
	const real = {
		call: (_op: string, { paths }: { paths: string[] }) => Promise.resolve({ paths })
	} as unknown as AgentLike;
	const other = () => withDatabase(id, () => Promise.resolve('changed'));
	await holding([{ kind: 'app', id: 'shop' }], { db, a: real }, async () => {
		// asked from outside, as a click on another page is
		await expect(outside(other)).rejects.toThrow(DatabaseBusyError);
	});
	expect(await other()).toBe('changed');
});
