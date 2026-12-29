import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dataKind, KIND_DEPTH, kindOfEntries, staysBehind, volumeHolds } from './data-kinds.ts';

let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'kinds-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));
const touch = async (...files: string[]) => {
	for (const f of files) {
		await mkdir(join(dir, f, '..'), { recursive: true });
		if (f.endsWith('/')) await mkdir(join(dir, f), { recursive: true });
		else await writeFile(join(dir, f), '');
	}
};

// regression: a database was known by the name of its image and the path of its data only
describe('the kind of database in a folder', () => {
	it('is told by the files, wherever the image keeps them', async () => {
		// the official image, bitnami (/bitnami/postgresql/data), one with PGDATA of its own
		await touch('a/PG_VERSION', 'a/base/', 'b/data/PG_VERSION', 'b/data/global/');
		expect(await dataKind(join(dir, 'a'))).toBe('postgres');
		expect(await dataKind(join(dir, 'b'))).toBe('postgres');
		// linuxserver/mariadb keeps it in /config/databases
		await touch('c/databases/ibdata1', 'c/databases/mysql/', 'c/log/x');
		expect(await dataKind(join(dir, 'c'))).toBe('mysql');
		await touch('d/mysql.ibd', 'd/performance_schema/');
		expect(await dataKind(join(dir, 'd'))).toBe('mysql');
		// PostgreSQL 18 and later: one level down, by the major version
		await touch('e/18/docker/PG_VERSION', 'e/18/docker/base/');
		expect(await dataKind(join(dir, 'e'))).toBe('postgres');
	});

	it('names stores without a dump of their own as such', async () => {
		await touch('mongo/WiredTiger', 'level/db/CURRENT', 'level/db/MANIFEST-000004');
		await touch('lmdb/data.mdb', 'lmdb/lock.mdb');
		expect(await dataKind(join(dir, 'mongo'))).toBe('other');
		expect(await dataKind(join(dir, 'level'))).toBe('other');
		expect(await dataKind(join(dir, 'lmdb'))).toBe('other');
	});

	it('takes files of an application for what they are', async () => {
		await touch('site/index.html', 'site/uploads/a.jpg', 'site/CURRENT', 'site/mysql/x');
		expect(await dataKind(join(dir, 'site'))).toBeNull();
		expect(await dataKind(join(dir, 'nothing-here'))).toBeNull();
		expect(kindOfEntries(new Set(['PG_VERSION']))).toBeNull();
	});

	it('does not look deeper than data ever lies', async () => {
		const deep = Array.from({ length: KIND_DEPTH + 1 }, (_, i) => `l${i}`).join('/');
		await touch(`far/${deep}/PG_VERSION`, `far/${deep}/base/`);
		expect(await dataKind(join(dir, 'far'))).toBeNull();
		expect(await dataKind(join(dir, 'far', 'l0'))).toBe('postgres');
	});
});

describe('what deleting a volume would take', () => {
	it('knows a store that no backup asks for', async () => {
		await touch(
			'lite/app/data.sqlite3',
			'kv/dump.rdb',
			'aof/appendonlydir/',
			'es/nodes/0/segments_4'
		);
		await touch('pg/18/docker/PG_VERSION', 'pg/18/docker/base/');
		for (const v of ['lite', 'kv', 'aof', 'es', 'pg'])
			expect(await volumeHolds(join(dir, v)), v).toBe('database');
		await touch('plain/index.html', 'plain/uploads/a.jpg', 'plain/database/readme.txt');
		expect(await volumeHolds(join(dir, 'plain'))).toBeNull();
	});

	// regression: "could not be looked into" counted as "holds nothing", and the volume was deleted
	it('does not take what it did not see for nothing', async () => {
		expect(await volumeHolds(join(dir, 'nothing-here'))).toBe('unknown');
		expect(await volumeHolds('')).toBe('unknown');
		await touch('wide/a/', 'wide/b/', 'wide/c/', 'tall/a/b/c/');
		expect(await volumeHolds(join(dir, 'wide'), { folders: 3 })).toBe('unknown');
		expect(await volumeHolds(join(dir, 'tall'), { depth: 2 })).toBe('unknown');
		expect(await volumeHolds(join(dir, 'tall'))).toBeNull();
	});

	it('stays when nobody can tell what it is', () => {
		const unnamed = 'a'.repeat(64);
		expect(staysBehind(unnamed, 'database')).toBe(true);
		expect(staysBehind('shop_data', 'database')).toBe(false);
		expect(staysBehind('shop_data', 'unknown')).toBe(true);
		expect(staysBehind(unnamed, null)).toBe(false);
	});
});
