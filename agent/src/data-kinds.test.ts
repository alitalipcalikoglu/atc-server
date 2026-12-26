import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dataKind, KIND_DEPTH, kindOfEntries } from './data-kinds.ts';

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

// audit 2026-12-23: a database was known by the name of its image and the path of its data only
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
