// What the hosted apps may reach: what the panel keeps, gives the agent and shows.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { testDb } from '#lib/server/db/db-testing.js';
import type { Db } from '#lib/server/db/index.js';
import { app, database, stack } from '#lib/server/db/schema.js';
import type { OpParams, OpResult } from '#lib/shared/agent/ops.js';
import { applyWalls, keepLimits, noteReach, saveLimit, wallsFirst } from './limits.js';
import { appWalls, egressView, reachView, stackWalls, wallsStatus } from './view.js';

type Given = OpParams<'walls.apply'>['targets'];
type Status = OpResult<'walls.status'>;
let db: Db;
let given: Given[];
let fails: boolean;
let status: Status;
const agent: AgentLike = {
	call: (op, params) => {
		if (op === 'walls.status') return Promise.resolve(status as never);
		const { targets } = params as { targets: Given };
		given.push(targets);
		if (fails) return Promise.reject(new Error('nft said no'));
		status.state = targets.length ? 'on' : 'off';
		status.held = targets;
		return Promise.resolve({ ok: true } as never);
	}
};
const at = { createdAt: 'x', updatedAt: 'x' };
const stackOf = (name: string) => db.select().from(stack).where(eq(stack.name, name)).get()!;
const appOf = (id: string) => db.select().from(app).where(eq(app.id, id)).get()!;
const addApp = (id: string, port: number, env: Record<string, string> = {}) =>
	void db
		.insert(app)
		.values({
			...{ id, name: id.toUpperCase(), user: `app-${id}`, dir: `/srv/apps/${id}`, port },
			...{ source: '{"kind":"upload"}', envEnc: encryptSecret(JSON.stringify(env)) },
			...{ recipe: '[]', sharedPaths: '[]', script: 'start' },
			...at
		})
		.run();
const addDatabase = (id: string, port: number) =>
	void db
		.insert(database)
		.values({
			...{ id, name: id, engine: 'postgres', image: 'postgres:18', port },
			...{ containerName: `atc-db-${id}`, volume: `atc-db-${id}-data`, passwordEnc: 'x' },
			...at
		})
		.run();

beforeEach(() => {
	db = testDb();
	given = [];
	fails = false;
	status = { state: 'off', error: null, held: [], unknown: [], problems: [], refused: [] };
	for (const name of ['blog', 'shop'])
		db.insert(stack)
			.values({ name, dir: `/srv/stacks/${name}`, ...at })
			.run();
});

describe('where an app may connect to', () => {
	it('is kept with the app and given to the agent with the others', async () => {
		await saveLimit('stack', 'blog', 'egress', ['api.example.test:443'], db, agent);
		await saveLimit('stack', 'shop', 'egress', [], db, agent);
		expect(given.at(-1)).toEqual([
			{
				kind: 'stack',
				target: 'blog',
				allow: [{ host: 'api.example.test', port: 443 }],
				near: null
			},
			{ kind: 'stack', target: 'shop', allow: [], near: null }
		]);
		await saveLimit('stack', 'shop', 'egress', null, db, agent);
		expect(given.at(-1)).toHaveLength(1);
		expect(stackOf('shop').egress).toBeNull();
	});

	it('stays as it was when the server does not take the rules', async () => {
		await saveLimit('stack', 'blog', 'egress', ['10.0.0.0/8'], db, agent);
		const before = stackOf('blog').egress;
		fails = true;
		await expect(saveLimit('stack', 'blog', 'egress', null, db, agent)).rejects.toThrow(
			'nft said no'
		);
		expect(stackOf('blog').egress).toBe(before);
		// and the rules of before were asked for again
		expect(given).toHaveLength(3);
		expect(given[2]).toEqual(given[0]);
	});

	it('asks the agent for nothing on a server without a limit', async () => {
		await applyWalls(db, agent);
		expect(given).toEqual([]);
		// the last app under rules was removed: the rules go too
		status.state = 'on';
		await applyWalls(db, agent);
		expect(given).toEqual([[]]);
	});

	it('is set before an app starts, which says when it was not', async () => {
		const lines: string[] = [];
		await wallsFirst(stackOf('blog'), (l) => lines.push(l), db, agent);
		expect(given).toEqual([]);
		db.update(stack).set({ egress: '[]' }).where(eq(stack.name, 'blog')).run();
		fails = true;
		await wallsFirst({ egress: '[]' }, (l) => lines.push(l), db, agent);
		await wallsFirst({ reach: '[]' }, (l) => lines.push(l), db, agent);
		expect(lines[0]).toBe('!! what the app may reach is not limited yet: nft said no');
		expect(lines).toHaveLength(2);
	});

	// regression: a backup from before the limit took it off without a word
	it('outlives the restore of a copy that had none', () => {
		const saved = { id: 'blog', egress: null, reach: null };
		expect(keepLimits(saved, { egress: '[]', reach: '["db:a"]' })).toEqual({
			id: 'blog',
			egress: '[]',
			reach: '["db:a"]'
		});
		expect(keepLimits({ ...saved, egress: '["a.test"]' }, { egress: '[]' }).egress).toBe(
			'["a.test"]'
		);
		expect(keepLimits(saved, undefined)).toEqual(saved);
	});

	it('shows each app its own names, containers and refusals', () => {
		const other = { kind: 'stack' as const, target: 'shop' };
		const own = { kind: 'stack' as const, target: 'blog' };
		const seen = { proto: 'tcp' as const, near: false, container: null };
		const row = {
			id: 'blog',
			target: 'blog',
			egress: '["api.example.test:443","2001:db8::/32"]',
			reach: null
		};
		const now: Status = {
			state: 'on',
			error: null,
			held: [own, other],
			unknown: ['api.example.test', 'else.example.test'],
			problems: [
				{ ...own, container: 'blog-web-1', reason: 'host' },
				{ ...other, container: 'shop-web-1', reason: 'host' }
			],
			refused: [
				{ ...own, ...seen, address: '2001:db8:1::5', port: 443 },
				// regression: over UDP as well it stood there twice, which the page cannot draw
				{ ...own, ...seen, address: '2001:db8:1::5', port: 443, proto: 'udp' },
				{ ...own, ...seen, address: '127.0.0.1', port: 5432, near: true },
				{ ...other, ...seen, address: '203.0.113.9', port: 25 }
			]
		};
		expect(egressView('stack', row, now)).toEqual({
			id: 'blog',
			limited: true,
			allow: 'api.example.test:443\n2001:db8::/32',
			error: null,
			unknown: ['api.example.test'],
			open: [{ container: 'blog-web-1', reason: 'host' }],
			refused: ['[2001:db8:1::5]:443']
		});
		// regression: an app the agent knew nothing of was shown as held
		expect(egressView('stack', row, { ...now, held: [other] }).error).not.toBeNull();
	});

	it('says that a limit is not in force when the agent does not answer', async () => {
		const silent: AgentLike = { call: () => Promise.reject(new Error('no answer')) };
		expect((await stackWalls(db, silent)).blog?.egress.error).toBeNull();
		db.update(stack).set({ egress: '[]' }).where(eq(stack.name, 'blog')).run();
		const views = await stackWalls(db, silent);
		expect(views.blog?.egress.error).toBe('no answer');
		expect(views.shop?.egress).toMatchObject({ limited: false, error: null });
		expect((await wallsStatus(silent)).state).toBe('failed');
	});
});

describe('which services of the server an app may use', () => {
	beforeEach(() => {
		addDatabase('main', 5433);
		addDatabase('other', 5434);
		addApp('api', 4001, {
			DATABASE_URL: 'postgres://u:p@127.0.0.1:5433/main',
			CACHE: 'redis://localhost:6390/0',
			FAR: 'redis://cache.example.test:6391, mylocalhost:6392, 127.0.0.1:99999'
		});
		addApp('web', 4002);
	});

	it('are those picked, and the databases its variables name', async () => {
		await saveLimit(
			'app',
			'api',
			'reach',
			['app:web', 'stack:shop', 'port:6379', 'db:gone'],
			db,
			agent
		);
		expect(given.at(-1)).toEqual([
			{
				kind: 'app',
				target: 'app-api',
				allow: null,
				near: {
					ports: [4002, 6379, 5433, 6390],
					containers: ['atc-db-gone', 'atc-db-main'],
					stacks: ['shop']
				}
			}
		]);
	});

	it('are for a stack those its files name when they are saved', () => {
		const yaml = 'services: { web: { environment: { DB: "atc-db-other:5432" } } }';
		noteReach('blog', [yaml], db);
		// not limited: nothing to note
		expect(stackOf('blog').reach).toBeNull();
		db.update(stack).set({ reach: '["db:main"]' }).where(eq(stack.name, 'blog')).run();
		noteReach('blog', [yaml, ''], db);
		noteReach('blog', [yaml], db);
		expect(stackOf('blog').reach).toBe('["db:main","db:other"]');
	});

	// regression: a database that was deleted and brought back stayed closed to who had picked it
	it('keeps a picked database by its name while it is gone, and takes a container as it is', async () => {
		await saveLimit('stack', 'blog', 'reach', ['db:gone', 'container:alone'], db, agent);
		expect(given.at(-1)?.[0]?.near?.containers).toEqual(['atc-db-gone', 'alone']);
	});

	it('are shown with what it knocked at in vain, by name', async () => {
		await saveLimit('app', 'api', 'reach', ['port:6379'], db, agent);
		const seen = { kind: 'app' as const, target: 'app-api', proto: 'tcp' as const, near: true };
		status.refused = [
			{ ...seen, address: '127.0.0.1', port: 5434, container: null },
			{ ...seen, address: '172.18.0.4', port: 5432, container: 'atc-db-other' },
			{ ...seen, address: '127.0.0.1', port: 4002, container: null },
			{ ...seen, address: '172.20.0.2', port: 80, container: 'shop-web-1' },
			{ ...seen, address: '127.0.0.1', port: 11211, container: null },
			{ ...seen, address: '127.0.0.1', port: 6379, container: null }
		];
		const { reach, egress } = await appWalls(appOf('api'), db, agent);
		expect(reach.refused.map((r) => r.value)).toEqual([
			'db:other',
			'app:web',
			'stack:shop',
			'port:11211'
		]);
		expect(reach).toMatchObject({
			limited: true,
			error: null,
			named: ['main', 'Port 6390'],
			ports: '6379'
		});
		// what is open anyway is not offered, nor is the app itself
		expect(reach.options.map((o) => o.value)).toEqual([
			'db:other',
			'app:web',
			'stack:blog',
			'stack:shop'
		]);
		expect(egress.refused).toEqual([]);
	});

	it('offers a stack no ports of the server, which it does not reach', () => {
		const row = { id: 'blog', target: 'blog', egress: null, reach: '[]' };
		const services = {
			databases: [],
			apps: [{ id: 'web', name: 'Web', port: 4002 }],
			stacks: ['blog', 'shop']
		};
		const own = { kind: 'stack' as const, target: 'blog', proto: 'tcp' as const, near: true };
		status.refused = [
			{ ...own, address: '172.18.0.9', port: 6400, container: 'alone' },
			{ ...own, address: '172.18.0.7', port: 6400, container: null },
			{ ...own, address: '172.18.0.8', port: 80, container: 'shop-web-1' }
		];
		const view = reachView('stack', row, status, services, []);
		// regression: a container of no stack was refused without a word, and could not be picked
		expect(view.refused.map((r) => r.value)).toEqual(['container:alone', 'stack:shop']);
		expect(view.options.map((o) => o.value)).toEqual(['stack:shop', 'container:alone']);
		const picked = { ...row, reach: '["container:alone"]' };
		const after = reachView('stack', picked, { ...status, refused: [] }, services, []);
		expect(after.given).toEqual(['container:alone']);
	});
});
