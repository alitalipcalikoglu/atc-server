import { hostname } from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/config.js', async () => {
	const actual =
		await vi.importActual<typeof import('#lib/server/config.js')>('#lib/server/config.js');
	return {
		config: {
			...actual.config,
			APP_KEY: Buffer.alloc(32, 7).toString('base64'),
			DATA_DIR: `${process.env.TMPDIR ?? '/tmp'}/atc-rehearsal-test`
		}
	};
});

import type { AgentLike } from '#lib/server/agent/client.js';
import { addRepo, type BackupRepo } from './backup-repos.js';
import { rehearse } from './backup-rehearsal.js';
import { ownerTag } from './backup-owner.js';
import { recordSet } from './backup-sets.js';
import { type Db } from '#lib/server/db/index.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';
import { addDatabase } from './backups-testing.js';
import { database } from '#lib/server/db/schema.js';
import { TrialNotPossible, type tryLoad } from '#lib/server/databases/trial-load.js';
import { testDb } from '#lib/server/db/db-testing.js';

let db: Db;
let repo: BackupRepo;
let calls: [string, Record<string, unknown>][];
let lines: string[];
beforeEach(() => {
	db = testDb();
	repo = addRepo(
		{ kind: 'local', path: '/srv/backups/restic', password: 'secret-password' },
		'',
		db
	);
	calls = [];
	lines = [];
});

const snap = (
	id: string,
	hour: number,
	tags: string[],
	patch: Partial<ResticSnapshot> = {}
): ResticSnapshot => ({
	id: id.padEnd(64, '0'),
	shortId: id.slice(0, 8),
	time: new Date(Date.UTC(2026, 11, 20, hour)).toISOString(),
	hostname: hostname(),
	paths: ['/srv'],
	// another server's are without its identity
	tags: patch.hostname ? tags : [...tags, ownerTag(db)],
	summary: { totalBytesProcessed: 4096, totalFilesProcessed: 1, dataAdded: 4096 },
	...patch
});
const id = (s: string) => s.padEnd(64, '0');
const agent = (fail: Record<string, Error> = {}): AgentLike =>
	({
		call: (op: string, params: Record<string, unknown>) => {
			calls.push([op, params]);
			return fail[op] ? Promise.reject(fail[op]) : Promise.resolve({ ok: true, bytes: 4096 });
		}
	}) as unknown as AgentLike;
const run = (list: ResticSnapshot[], a = agent(), check = () => Promise.resolve(['ok'])) =>
	rehearse(repo, list, {
		db,
		a,
		signal: new AbortController().signal,
		emit: (l) => lines.push(l),
		check
	});

// regression: the weekly check read packs; that the newest backup could be put back was
// tried for the first time on the day it was needed
describe('the rehearsal of a restore', () => {
	let newest: ResticSnapshot[];
	beforeEach(() => {
		newest = [
			snap('ffff', 12, ['files']),
			snap('dddd', 12, ['db', 'db:1'], { paths: ['/shop.sql'] }),
			snap('eeee', 12, ['docker', 'stack:x']),
			snap('aaaa', 2, ['files'])
		];
	});
	const record = () =>
		recordSet(repo.id, id('ffff'), [id('ffff'), id('dddd'), id('eeee')], 'ok', db);

	it('takes the newest backup of this server and reads the panel database out of it', async () => {
		record();
		const r = await run(newest);
		expect(r).toMatchObject({ filesId: id('ffff'), problems: [] });
		expect(calls[0]?.[0]).toBe('restic.dump');
		expect(calls[0]?.[1].snapshot).toBe(id('ffff'));
		expect(String(calls[0]?.[1].path)).toMatch(/backup\/panel\.db$/);
		// what was read out is not left behind
		expect(calls.at(-1)?.[0]).toBe('fs.delete');
		expect(lines.at(-1)).toMatch(/2 parts, panel database can be put back/);
	});

	it('finds a part that is on record and no longer in the repository', async () => {
		record();
		const r = await run(newest.filter((s) => s.id !== id('eeee')));
		expect(r.problems).toEqual(['part eeee0000 of the newest backup is not in the repository']);
	});

	it('finds an empty database dump', async () => {
		record();
		const empty = { totalBytesProcessed: 0, totalFilesProcessed: 1, dataAdded: 0 };
		const r = await run(newest.map((s) => (s.id === id('dddd') ? { ...s, summary: empty } : s)));
		expect(r.problems).toEqual(['the database dump dddd0000 (/shop.sql) is empty']);
	});

	it('finds a copy of the panel database that does not open, or is not in the backup', async () => {
		record();
		const damaged = await run(newest, agent(), () => Promise.resolve(['row 3 missing from index']));
		expect(damaged.problems).toEqual([
			'the copy of the panel database does not open whole: row 3 missing from index'
		]);
		const missing = await run(newest, agent({ 'restic.dump': new Error('path not found') }));
		expect(missing.problems).toEqual([
			'the copy of the panel database cannot be read out of the backup: path not found'
		]);
	});

	it('leaves the backups of other servers and of single stacks aside, and an empty repository', async () => {
		const other = [
			snap('9999', 20, ['files'], { hostname: 'someone-else' }),
			snap('8888', 19, ['files', 'only:shop']),
			snap('7777', 18, ['files', 'warm'])
		];
		expect(await run(other)).toEqual({
			filesId: null,
			problems: [],
			untried: [],
			left: [],
			checked: []
		});
		expect(calls).toEqual([]);
		expect((await run([...other, ...newest])).filesId).toBe(id('ffff'));
	});

	// regression: a repaired dump has a hole and may still load without an error
	// regression: a dump that does not load was found by the first restore that needed it
	it('loads one dump, another each week, and tells one that does not load', async () => {
		addDatabase(db);
		db.insert(database)
			.values({
				...db.select().from(database).get()!,
				id: 'db2',
				name: 'blog',
				port: null,
				containerName: 'c2'
			})
			.run();
		const list = [
			snap('b1', 3, ['db', 'db:db1'], { paths: ['/db/db1.dump'] }),
			snap('b2', 3, ['db', 'db:db2'], { paths: ['/db/db2.dump'] }),
			snap('aa', 2, ['files'])
		];
		recordSet(repo.id, id('aa'), [id('b1'), id('b2')], 'ok', db);
		const week = (n: number) => new Date(n * 7 * 86_400_000);
		const go = (load: typeof tryLoad, now: Date) =>
			rehearse(repo, list, {
				db,
				a: agent(),
				signal: new AbortController().signal,
				emit: (l) => void lines.push(l),
				check: () => Promise.resolve(['ok']),
				load,
				now
			});
		const tried: string[] = [];
		const good: typeof tryLoad = (row) => Promise.resolve(void tried.push(row.name));
		expect((await go(good, week(10))).checked).toContain('database shop loaded');
		await go(good, week(11));
		expect(tried).toEqual(['shop', 'blog']);
		const bad = await go(() => Promise.reject(new Error('syntax error')), week(10));
		expect(bad.problems).toEqual(['the dump of shop does not load: syntax error']);
		// no server to try it on: nothing is said against the backup
		const none = await go(() => Promise.reject(new TrialNotPossible('no memory')), week(10));
		expect(none.problems).toEqual([]);
		expect(none.untried).toEqual(['the dump of shop was not loaded: no memory']);
	});

	// regression: dumps no trial can load were left out without a word, all of them included
	it('names every dump it cannot load, and why', async () => {
		addDatabase(db);
		db.update(database).set({ engine: 'redis' }).run();
		const list = [
			snap('b1', 3, ['db', 'db:db1'], { paths: ['/db/db1.rdb'] }),
			snap('b2', 3, ['db', 'db:gone'], { paths: ['/db/gone.dump'] }),
			snap('b3', 3, ['docker', 'stack:x', 'service:db'], { paths: ['/x.sql'] }),
			snap('b4', 3, ['docker', 'stack:x'], { paths: ['/srv/x'] }),
			snap('aa', 2, ['files'])
		];
		recordSet(repo.id, id('aa'), [id('b1'), id('b2'), id('b3'), id('b4')], 'ok', db);
		const r = await run(list);
		expect(r).toMatchObject({ problems: [], untried: [] });
		expect(r.left).toEqual([
			expect.stringMatching(/shop \(b1.*redis/),
			expect.stringMatching(/gone\.dump \(b2.*no record/),
			expect.stringMatching(/x\/db \(b3.*service of a stack/)
		]);
		expect(lines.join('\n')).toContain(r.left[0]);
	});

	// regression: the saved image of an app was in no rehearsal, and no record said so
	it('reads the saved image of an app, without loading it', async () => {
		const list = [
			snap('b1', 3, ['docker', 'stack:x', 'service::image'], { paths: ['/docker/image.tar'] }),
			snap('aa', 2, ['files'])
		];
		recordSet(repo.id, id('aa'), [id('b1')], 'ok', db);
		const holding = (tag: string | null): AgentLike => {
			const inner = agent();
			return {
				call: (op: string, ...rest: [never]) =>
					op === 'docker.image.saved'
						? Promise.resolve({ tag })
						: (inner.call as (...a: unknown[]) => unknown)(op, ...rest)
			} as unknown as AgentLike;
		};
		const good = await run(list, holding('localhost/atc-build/x:20261228-030000'));
		expect(good).toMatchObject({ problems: [], untried: [], left: [] });
		expect(good.checked).toContain('image of x read');
		expect(calls.map(([op]) => op)).not.toContain('docker.image.load');
		expect(calls.at(-1)?.[0]).toBe('fs.delete');
		for (const [tag, why] of [
			[null, 'not a whole image'],
			['postgres:17', 'postgres:17']
		] as const)
			expect((await run(list, holding(tag))).problems).toEqual([
				`the saved image of x would not be loaded: ${why}`
			]);
		const large = { totalBytesProcessed: 3 * 1024 ** 3, totalFilesProcessed: 1, dataAdded: 0 };
		const big = await run([{ ...list[0], summary: large }, list[1]], holding(null));
		expect(big.untried).toEqual([expect.stringMatching(/image of x was not read: 3\.0 GB/)]);
	});

	it('finds a database dump that lost data in a repair', async () => {
		record();
		const r = await run(
			newest.map((s) => (s.id === id('dddd') ? { ...s, original: id('d0') } : s))
		);
		expect(r.problems).toEqual([
			'the database dump dddd0000 (/shop.sql) lost data in a repair: it is not restored'
		]);
	});
});
