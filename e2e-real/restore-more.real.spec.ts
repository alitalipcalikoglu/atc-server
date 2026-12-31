// More real backups and restores (phase 49aa): MariaDB as a managed database with a large table
// and as a Docker stack, a backup whose database dump fails (incomplete, marked copy, retention left
// alone), and a restore onto another server: a fresh panel database with its own key, where neither
// the database nor its container exist. Everything it makes carries the `atc-real-test-` prefix and
// is removed at the end, also on failure; other containers on the server are only read.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from '#lib/server/db/index.js';
import { docker, PANEL_ENV, quietly, SOCKET, type State, needs } from './lib.js';

const state = vi.hoisted((): State => ({ dataDir: '', appKey: '', db: null }));
vi.mock('#lib/server/config.js', async (importActual) => {
	const { configOf } = await import('./lib.js');
	return {
		config: configOf((await importActual<typeof import('#lib/server/config.js')>()).config, state)
	};
});
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
const caddyCalls = vi.hoisted((): { op: string; params: unknown }[] => []);
vi.mock('#lib/server/agent/client.js', async (importActual) => {
	const actual = await importActual<typeof import('#lib/server/agent/client.js')>();
	const { withoutCaddy } = await import('./lib.js');
	return { ...actual, agent: withoutCaddy(actual.agent, caddyCalls) };
});

import { createDb, runMigrations } from '#lib/server/db/index.js';
import { agent } from '#lib/server/agent/client.js';
import { connectRepo } from '#lib/server/backup/backup-connect.js';
import { getPlan, setPlan } from '#lib/server/backup/backup-plan.js';
import { listDockerSources } from '#lib/server/backup/docker-sources.js';
import { lastRun, listRestores } from '#lib/server/backup/backup-runs.js';
import { listSnapshots } from '#lib/server/backup/backup-snapshots.js';
import { restoreFiles } from '#lib/server/backup/restore-folders.js';
import { runBackup } from '#lib/server/backup/backups.js';
import type { BackupRepo } from '#lib/server/backup/backup-repos.js';
import { sourceTag } from '#lib/server/backup/backup-docker.js';
import { createDatabase, getDatabase } from '#lib/server/databases/rows.js';
import { provisionDatabase } from '#lib/server/databases/containers.js';
import { createStack, getStack, stackJob } from '#lib/server/docker/stacks.js';
import { decryptSecret } from '#lib/server/crypto.js';
import { follow, type Job } from '#lib/server/platform/jobs.js';
import { restoreItem } from '#lib/server/backup/restore-item.js';

const ready = existsSync(SOCKET) && process.getuid?.() === 0;
needs(ready, `restore-more.real: skipped, it needs root and the agent socket ${SOCKET}`);

const NAME = `atc-real-test-${randomBytes(3).toString('hex')}`;
const STACK = `${NAME}-maria`;
/** Rows of the large table, about 512 bytes each: some 100 MB of data to dump and load. */
const ROWS = 200_000;
const ROOT_PW = randomBytes(12).toString('hex');
const lines: string[] = [];
const run = (job: Job) => follow(job, (l) => lines.push(l));

/** SQL in a MariaDB container as root, with the password read inside it. */
const maria = (container: string, sql: string, database = '') =>
	docker(
		'exec',
		container,
		'sh',
		'-c',
		`mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" -N -B ${database} -e "$0"`,
		sql
	);
/** Count and a checksum over every row: equal only when every row came back as it was. */
const digest = (container: string, table: string, database: string) =>
	maria(container, `select count(*), sum(crc32(concat(id, ':', payload))) from ${table}`, database);
const stackDb = () => `${STACK}-db-1`;

let base = '';
let keyOfA = '';
let repo: BackupRepo;
let dbId = '';
let serverA: Db;
const saved = { big: '', stack: '' };

const useServer = (dataDir: string, appKey: string, db: Db) => {
	Object.assign(state, { dataDir, appKey, db });
};

describe.skipIf(!ready)('more real backups and restores', () => {
	beforeAll(async () => {
		base = mkdtempSync(join(tmpdir(), `${NAME}-`));
		const env = existsSync(PANEL_ENV) ? readFileSync(PANEL_ENV, 'utf8') : '';
		// the backup carries the server's panel.env: secrets of server A are written with its key
		const keyA = /^APP_KEY=["']?([^"'\s]+)/m.exec(env)?.[1] ?? randomBytes(32).toString('base64');
		keyOfA = keyA;
		serverA = createDb(`${base}/a/panel.db`);
		runMigrations(serverA);
		useServer(`${base}/a`, keyA, serverA);
		if (!(await agent.call('restic.status', {})).installed)
			await agent.call('restic.install', {}, { timeoutMs: 600_000 });
		({ repo } = await connectRepo(
			{ kind: 'local', path: `${base}/repo`, password: randomBytes(12).toString('hex') },
			NAME,
			{ db: serverA }
		));
		setPlan(
			{
				...getPlan(serverA),
				enabled: false,
				includeData: true,
				includeApps: false,
				includeSites: false,
				includeDatabases: true,
				includeDocker: true
			},
			serverA
		);

		// 1. a managed MariaDB with a large table
		const row = createDatabase({ name: NAME, engine: 'mariadb', expose: false }, serverA);
		dbId = row.id;
		await run(provisionDatabase(row));
		maria(
			row.containerName,
			`create table big (id int primary key, payload text not null);
			 insert into big select seq, repeat(sha2(seq, 256), 8) from seq_1_to_${ROWS}`,
			row.dbName!
		);
		saved.big = digest(row.containerName, 'big', row.dbName!);
		expect(saved.big.split('\t')[0]).toBe(String(ROWS));

		// 2. a Docker stack with MariaDB, dumped through its own container
		const compose = `services:
  db:
    image: mariadb:lts
    environment:
      MARIADB_ROOT_PASSWORD: \${ROOT_PW}
      MARIADB_DATABASE: shop
    volumes:
      - data:/var/lib/mysql
volumes:
  data:
`;
		await createStack(STACK, compose, `ROOT_PW='${ROOT_PW}'\n`);
		await run(stackJob(getStack(STACK), 'up'));
		for (let i = 0; i < 60; i++) {
			try {
				maria(stackDb(), 'select 1');
				break;
			} catch {
				await new Promise((r) => setTimeout(r, 2000));
			}
		}
		maria(
			stackDb(),
			`create table item (id int primary key, payload text not null);
			 insert into item select seq, concat('row ', seq) from seq_1_to_5000`,
			'shop'
		);
		saved.stack = digest(stackDb(), 'item', 'shop');

		await run(
			runBackup('manual', {
				db: serverA,
				repoIds: [repo.id],
				docker: async (d) => (await listDockerSources(d)).filter((s) => s.name === STACK)
			})
		);
		expect(lastRun('backup', serverA, repo.id)).toMatchObject({ status: 'ok', error: null });
		const files = lastRun('files', serverA, repo.id)!;
		await run(restoreFiles(repo, files.snapshotId!, [], { db: serverA }));
	});

	afterAll(() => {
		quietly(() => docker('rm', '-f', stackDb()));
		if (dbId) quietly(() => docker('rm', '-f', `atc-db-${dbId}`));
		for (const v of docker('volume', 'ls', '-q').split('\n'))
			if (v.includes(NAME) || (dbId && v.startsWith(`atc-db-${dbId}-`)))
				quietly(() => docker('volume', 'rm', '-f', v));
		quietly(() => docker('network', 'rm', `${STACK}_default`));
		if (base) rmSync(base, { recursive: true, force: true });
		quietly(() => serverA?.$client.close());
	});

	const opened = (db: Db) => {
		const [restore] = listRestores(db);
		expect(restore).toBeDefined();
		return restore;
	};

	it('brings back a large MariaDB table row for row', async () => {
		const row = getDatabase(dbId, serverA)!;
		maria(
			row.containerName,
			'delete from big where id % 3 = 0; update big set payload = "x" where id = 1',
			row.dbName!
		);
		expect(digest(row.containerName, 'big', row.dbName!)).not.toBe(saved.big);
		await run(
			restoreItem(opened(serverA), { kind: 'database', id: dbId }, 'test', { db: serverA })
		);
		const now = getDatabase(dbId, serverA)!;
		expect(digest(now.containerName, 'big', now.dbName!)).toBe(saved.big);
	});

	it('brings back the MariaDB of a Docker stack from its dump', async () => {
		maria(stackDb(), 'delete from item where id > 10', 'shop');
		expect(digest(stackDb(), 'item', 'shop')).not.toBe(saved.stack);
		await run(
			restoreItem(
				opened(serverA),
				{ kind: 'docker', id: sourceTag({ kind: 'stack', name: STACK }) },
				'test',
				{ db: serverA }
			)
		);
		expect(lines.some((l) => l.startsWith('-- load db'))).toBe(true);
		expect(digest(stackDb(), 'item', 'shop')).toBe(saved.stack);
	});

	it('ends incomplete when a dump fails, keeps the live copy marked and older snapshots', async () => {
		// the root password the dump reads inside the container no longer works
		maria(
			stackDb(),
			`alter user 'root'@'%' identified by 'changed'; alter user 'root'@'localhost' identified by 'changed'`
		);
		const before = await listSnapshots(repo, [], { db: serverA });
		const job = runBackup('manual', {
			db: serverA,
			repoIds: [repo.id],
			docker: async (d) => (await listDockerSources(d)).filter((s) => s.name === STACK)
		});
		await expect(run(job)).rejects.toThrow(`docker ${STACK}/db`);
		expect(lastRun('backup', serverA, repo.id)).toMatchObject({
			status: 'partial',
			error: `docker ${STACK}/db`
		});
		const after = await listSnapshots(repo, [], { db: serverA });
		// nothing older was forgotten, and the copy of the live files says what it is
		expect(after.filter((s) => before.some((b) => b.id === s.id))).toHaveLength(before.length);
		const copy = after.find(
			(s) =>
				!before.some((b) => b.id === s.id) &&
				s.tags.includes(sourceTag({ kind: 'stack', name: STACK }))
		);
		expect(copy?.tags).toContain('inconsistent');
	});

	it('restores onto another server: a fresh panel with its own key, without the database', async () => {
		// server B: installed the standard way (same paths), nothing of A's panel, another APP_KEY;
		// the database and its container are not there
		const row = getDatabase(dbId, serverA)!;
		quietly(() => docker('rm', '-f', row.containerName));
		quietly(() => docker('volume', 'rm', '-f', row.volume));
		serverA.$client.close();
		renameSync(`${base}/a`, `${base}/a-gone`);
		const serverB = createDb(`${base}/a/panel.db`);
		runMigrations(serverB);
		useServer(`${base}/a`, randomBytes(32).toString('base64'), serverB);
		try {
			const { repo: there } = await connectRepo(repo.spec, NAME, { db: serverB });
			const snapshots = await listSnapshots(there, ['files'], { db: serverB });
			const first = snapshots.sort((x, y) => x.time.localeCompare(y.time))[0];
			await run(restoreFiles(there, first.id, [], { db: serverB }));
			await run(
				restoreItem(opened(serverB), { kind: 'database', id: dbId }, 'test', { db: serverB })
			);
			const restored = getDatabase(dbId, serverB)!;
			// its secrets are written with B's key, and every row is back
			expect(decryptSecret(restored.passwordEnc)).toBe(decryptSecret(row.passwordEnc, keyOfA));
			expect(digest(restored.containerName, 'big', restored.dbName!)).toBe(saved.big);
		} finally {
			serverB.$client.close();
		}
	});
});
