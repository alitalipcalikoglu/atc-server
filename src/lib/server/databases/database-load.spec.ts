import { settledNow } from '#lib/server/platform/turns-testing.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type OpName, ops } from '#lib/shared/agent/ops.js';
import { ENGINE_IDS } from '#lib/databases.js';
import { createDatabase } from '#lib/server/databases/rows.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { rdbRestoreScript } from './engines/key-value.js';
import { uploadExtension } from '#lib/server/databases/dumps.js';
import { restoreToNewDatabase } from '#lib/server/databases/load.js';
import { claimDatabase, DatabaseBusyError, shareDatabase } from '#lib/server/databases/holds.js';
import { getJob, resetJobs } from '#lib/server/platform/jobs.js';
import { testDb } from '#lib/server/db/db-testing.js';

// regression: the script that dumps MySQL grew past what the agent takes as one argument of a
// backup's command, so no backup of 1.95.0 and 1.95.1 held a MySQL database of the panel
it('has a dump of every engine that the agent takes, by hand and in a backup', () => {
	for (const engine of ENGINE_IDS) {
		const { cmd, env } = engineOf({ engine }).dump(
			{ dbName: 'app', dbUser: 'app' },
			{ password: 'pw', rootPassword: 'pw' }
		);
		const repo = { kind: 'local', path: '/var/backups/x', password: '' };
		const taken = [
			ops['docker.exec'].params.safeParse({ id: 'atc-db-app', cmd, env }),
			ops['restic.backup'].params.safeParse({ repo, stdinCommand: ['docker', 'exec', ...cmd] })
		];
		expect(taken.map((r) => r.error?.issues ?? [])).toEqual([[], []]);
	}
});

describe('uploaded dumps', () => {
	it('accepts only the engine extensions and names the file under the dumps dir', () => {
		expect(uploadExtension('postgres', 'Backup.SQL.GZ')).toBe('sql.gz');
		expect(uploadExtension('postgres', 'x.dump')).toBe('dump');
		expect(uploadExtension('mariadb', 'x.dump')).toBeNull();
		expect(uploadExtension('redis', 'dump.rdb')).toBe('rdb');
	});

	it('regression: redis and valkey dumps come from SAVE + the data file, never the --rdb stream', () => {
		// `--rdb -` ends in a 40-byte EOF marker the server rejects with a CRC error on restore
		for (const engine of ['redis', 'valkey'] as const) {
			const d = engineOf({ engine }).dump(
				{ dbName: null, dbUser: null },
				{ password: 'pw', rootPassword: null }
			);
			expect(d.cmd.slice(0, 2)).toEqual(['sh', '-c']);
			expect(d.cmd[2]).toContain('SAVE');
			expect(d.cmd[2]).toContain('cat /data/dump.rdb');
			expect(d.cmd[2]).not.toContain('--rdb');
			expect(d.env).toEqual(['REDISCLI_AUTH=pw']);
		}
	});
	it('restores an RDB by cutting an old EOF marker, dropping the AOF and starting without it', () => {
		const script = rdbRestoreScript('/data');
		expect(script).toContain("grep -qxE '[0-9a-f]{40}'");
		expect(script).toContain('- 40))');
		// regression: the Alpine images know neither, so a restore ended there
		expect(script).not.toMatch(/--reference|head -c -/);
		expect(script).toContain('rm -rf /data/appendonlydir /data/appendonly.aof*');
		expect(script).toContain('mv /data/dump.rdb.restore /data/dump.rdb');
		const row = { engine: 'redis', dbName: null, dbUser: null } as const;
		const secrets = { password: 'pw', rootPassword: null };
		expect(engineOf(row).container(row, secrets, { appendonly: false }).cmd?.[2]).toContain(
			'--appendonly no'
		);
		expect(engineOf(row).load(row, secrets)).toBeNull();
	});
});

// regression: a backup copied a database in the middle of a load
describe('a backup of a database that is being changed', () => {
	const never = new AbortController().signal;
	it('waits, runs beside a dump, and gives up in the end', async () => {
		const release = claimDatabase('shop', 'alone');
		const copy = vi.fn(() => Promise.resolve('copied'));
		const waits = shareDatabase('shop', never, copy, { stepMs: 1 });
		await settledNow();
		expect(copy).not.toHaveBeenCalled();
		await expect(shareDatabase('shop', never, copy, { waitMs: 0 })).rejects.toThrow(
			DatabaseBusyError
		);
		release();
		expect(await waits).toBe('copied');
		const dump = claimDatabase('shop', 'shared');
		await shareDatabase('shop', never, () => {
			expect(() => claimDatabase('shop', 'alone')).toThrow(DatabaseBusyError);
			return Promise.resolve();
		});
		dump();
		claimDatabase('shop', 'alone')();
	});
});

// regression: a dump could only overwrite the database it came from
describe('restoring into a new database', () => {
	afterEach(resetJobs);

	it('builds one like the source, loads the dump there and leaves the source alone', async () => {
		const db = testDb();
		const source = createDatabase(
			{ name: 'Shop', engine: 'mariadb', dbName: 'shop', dbUser: 'shop_user', expose: true },
			db
		);
		const touched: { op: string; target: string }[] = [];
		const agent = {
			call: vi.fn((op: OpName, params: { id?: string; name?: string; cmd?: string[] }) => {
				touched.push({ op, target: params.id ?? params.name ?? '' });
				if (op === 'docker.exec') return Promise.resolve({ ok: true, exitCode: 0, bytes: 1 });
				if (op === 'docker.volumes') return Promise.resolve({ volumes: [] });
				if (op === 'docker.container.inspect') return Promise.resolve({ health: 'healthy' });
				return Promise.resolve({ ok: true, id: 'c1' });
			})
		} as never;
		const dump = {
			id: 1,
			databaseId: source.id,
			path: '/var/lib/x/dumps/shop/1.sql',
			size: 5,
			status: 'ok' as const,
			error: null,
			createdAt: '',
			finishedAt: null
		};
		const { row, job } = restoreToNewDatabase(source, dump, 'Shop kopya', { agent, db, waitMs: 0 });
		for (let i = 0; i < 50 && getJob(job.id)?.status === 'running'; i++)
			await new Promise((r) => setTimeout(r, 10));
		expect(getJob(job.id)?.status).toBe('ok');
		expect(row.id).not.toBe(source.id);
		// the dump names its inner database, so the copy keeps it; everything outside is its own
		expect(row).toMatchObject({ dbName: 'shop', dbUser: 'shop_user', image: source.image });
		expect(row.port).not.toBe(source.port);
		expect(row.volume).not.toBe(source.volume);
		expect(row.passwordEnc).not.toBe(source.passwordEnc);
		// the sign-in of the new one, then the dump
		expect(touched.filter((t) => t.op === 'docker.exec')).toEqual([
			{ op: 'docker.exec', target: row.containerName },
			{ op: 'docker.exec', target: row.containerName }
		]);
		expect(touched.some((t) => t.target === source.containerName)).toBe(false);
	});
});
