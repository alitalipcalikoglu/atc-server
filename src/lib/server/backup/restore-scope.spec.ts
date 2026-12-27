// What the backup before a restore holds, and what counts as a change made while it was taken.
import { beforeEach, expect, it, vi } from 'vitest';
import { AgentError } from '#lib/shared/agent/protocol.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { site } from '#lib/server/db/schema.js';
import { testDb } from '#lib/server/db/db-testing.js';
import type { Db } from '#lib/server/db/index.js';
import { eq } from 'drizzle-orm';
import { addDatabase } from './backups-testing.js';
import { siteRow } from './restore-item-testing.js';
import { listDatabases } from '#lib/server/databases/rows.js';
import { replacedDatabases, scopeOf, stateOf } from './restore-scope.js';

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

let db: Db;
const gone = new Set<string>();
const a = {
	call: (_op: string, { path }: { path: string }) =>
		gone.has(path)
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
	expect(replacedDatabases(items, db)).toHaveLength(1);
});

it('sees a saved setting and a container made anew, and nothing of the others', async () => {
	db.insert(site).values(siteRow()).run();
	const items = [
		{ kind: 'site', id: 'home' },
		{ kind: 'docker', id: 'stack:wiki' }
	] as const;
	const container = (id: string, composeProject: string) => ({ id, name: id, composeProject });
	fakes.containers = [container('1', 'wiki'), container('2', 'blog')];
	const first = await stateOf(items, db);
	fakes.containers = [container('3', 'blog'), container('1', 'wiki')];
	expect(await stateOf(items, db)).toBe(first);
	fakes.containers = [container('4', 'wiki')];
	expect(await stateOf(items, db)).not.toBe(first);
	fakes.containers = [container('1', 'wiki')];
	db.update(site).set({ updatedAt: '2027-01-01T00:00:00.000Z' }).where(eq(site.id, 'home')).run();
	expect(await stateOf(items, db)).not.toBe(first);
});
