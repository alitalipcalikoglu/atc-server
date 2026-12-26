import { hostname } from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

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
import { recordSet } from './backup-sets.js';
import { createDb, MIGRATIONS_FOLDER, type Db } from '#lib/server/db/index.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';

let db: Db;
let repo: BackupRepo;
let calls: [string, Record<string, unknown>][];
let lines: string[];
beforeEach(() => {
	db = createDb(':memory:');
	migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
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
	tags,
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

// audit 2026-12-23: the weekly check read packs; that the newest backup could be put back was
// tried for the first time on the day it was needed
describe('the rehearsal of a restore', () => {
	const newest = [
		snap('ffff', 12, ['files']),
		snap('dddd', 12, ['db', 'db:1'], { paths: ['/shop.sql'] }),
		snap('eeee', 12, ['docker', 'stack:x']),
		snap('aaaa', 2, ['files'])
	];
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
		expect(await run(other)).toEqual({ filesId: null, problems: [], checked: [] });
		expect(calls).toEqual([]);
		expect((await run([...other, ...newest])).filesId).toBe(id('ffff'));
	});

	// audit 2026-12-26: a repaired dump has a hole and may still load without an error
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
