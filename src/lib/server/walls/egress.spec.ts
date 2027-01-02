// Where the hosted apps may connect to: what the panel keeps and what it gives the agent.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { testDb } from '#lib/server/db/db-testing.js';
import type { Db } from '#lib/server/db/index.js';
import { stack } from '#lib/server/db/schema.js';
import { parseDestination } from '#lib/shared/walls.js';
import {
	applyWalls,
	egressView,
	saveEgress,
	stackEgress,
	wallsFirst,
	wallsStatus
} from './egress.js';

const NONE = { error: null, unknown: [], problems: [], refused: [] };
let db: Db;
let given: unknown[];
let fails: boolean;
let state: 'on' | 'off';
const agent: AgentLike = {
	call: (op, params) => {
		if (op === 'walls.status') return Promise.resolve({ state, ...NONE } as never);
		given.push((params as { targets: unknown }).targets);
		if (fails) return Promise.reject(new Error('nft said no'));
		state = (params as { targets: unknown[] }).targets.length ? 'on' : 'off';
		return Promise.resolve({ ok: true } as never);
	}
};
const egressOf = (name: string) =>
	db.select().from(stack).where(eq(stack.name, name)).get()?.egress;
const only = (...lines: string[]) => lines.map((l) => parseDestination(l)!);

beforeEach(() => {
	db = testDb();
	given = [];
	fails = false;
	state = 'off';
	for (const name of ['blog', 'shop'])
		db.insert(stack)
			.values({ name, dir: `/srv/stacks/${name}`, createdAt: 'x', updatedAt: 'x' })
			.run();
});

describe('where an app may connect to', () => {
	it('is kept with the app and given to the agent with the others', async () => {
		await saveEgress('stack', 'blog', only('api.example.test:443'), db, agent);
		await saveEgress('stack', 'shop', [], db, agent);
		expect(given.at(-1)).toEqual([
			{ kind: 'stack', target: 'blog', allow: [{ host: 'api.example.test', port: 443 }] },
			{ kind: 'stack', target: 'shop', allow: [] }
		]);
		await saveEgress('stack', 'shop', null, db, agent);
		expect(given.at(-1)).toHaveLength(1);
		expect(egressOf('shop')).toBeNull();
	});

	it('stays as it was when the server does not take the rules', async () => {
		await saveEgress('stack', 'blog', only('10.0.0.0/8'), db, agent);
		const before = egressOf('blog');
		fails = true;
		await expect(saveEgress('stack', 'blog', null, db, agent)).rejects.toThrow('nft said no');
		expect(egressOf('blog')).toBe(before);
		// and the rules of before were asked for again
		expect(given).toHaveLength(3);
		expect(given[2]).toEqual(given[0]);
	});

	it('asks the agent for nothing on a server without a limit', async () => {
		await applyWalls(db, agent);
		expect(given).toEqual([]);
		// the last app under rules was removed: the rules go too
		state = 'on';
		await applyWalls(db, agent);
		expect(given).toEqual([[]]);
	});

	it('comes back with a restored app, and a restore says when it did not', async () => {
		const lines: string[] = [];
		await wallsFirst(null, (l) => lines.push(l), db, agent);
		expect(given).toEqual([]);
		db.update(stack).set({ egress: '["203.0.113.7"]' }).where(eq(stack.name, 'blog')).run();
		fails = true;
		await wallsFirst('["203.0.113.7"]', (l) => lines.push(l), db, agent);
		expect(given).toHaveLength(1);
		expect(lines).toEqual(['!! outgoing traffic is not limited yet: nft said no']);
	});

	it('shows each app its own names, containers and refusals', () => {
		const other = { kind: 'stack' as const, target: 'shop' };
		const own = { kind: 'stack' as const, target: 'blog' };
		const view = egressView(
			'stack',
			{ id: 'blog', target: 'blog', egress: '["api.example.test:443","2001:db8::/32"]' },
			{
				state: 'on',
				error: null,
				unknown: ['api.example.test', 'else.example.test'],
				problems: [
					{ ...own, container: 'blog-web-1', reason: 'host' },
					{ ...other, container: 'shop-web-1', reason: 'host' }
				],
				refused: [
					{ ...own, address: '2001:db8:1::5', port: 443, proto: 'tcp' },
					{ ...other, address: '203.0.113.9', port: 25, proto: 'tcp' }
				]
			}
		);
		expect(view).toEqual({
			id: 'blog',
			limited: true,
			allow: 'api.example.test:443\n2001:db8::/32',
			failed: null,
			unknown: ['api.example.test'],
			open: [{ container: 'blog-web-1', reason: 'host' }],
			refused: ['[2001:db8:1::5]:443']
		});
	});

	it('says that a limit is not in force when the agent does not answer', async () => {
		const silent: AgentLike = { call: () => Promise.reject(new Error('no answer')) };
		expect((await stackEgress(db, silent)).blog.failed).toBeNull();
		db.update(stack).set({ egress: '[]' }).where(eq(stack.name, 'blog')).run();
		const views = await stackEgress(db, silent);
		expect(views.blog.failed).toBe('no answer');
		expect(views.shop).toMatchObject({ limited: false, failed: null });
		expect((await wallsStatus(silent)).state).toBe('failed');
	});
});
