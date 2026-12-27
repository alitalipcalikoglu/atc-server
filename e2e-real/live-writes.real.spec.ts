// Backups of applications that go on writing: WordPress on MariaDB, Nextcloud on a PostgreSQL that
// keeps its data in a folder, and an app with a SQLite file. Writers add a record and the file it
// names without a pause while the backup runs. Everything is then deleted and restored: every
// record saved before the backup is there, no record names a file that is missing, the databases
// pass their own checks and the applications answer.
// Everything it makes carries the `atc-real-test-` prefix and is removed at the end.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from '#lib/server/db/index.js';
import type { AgentLike } from '#lib/server/agent/client.js';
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
vi.mock('#lib/server/agent/client.js', async (importActual) => {
	const actual = await importActual<typeof import('#lib/server/agent/client.js')>();
	const { checkoutAgent, withoutCaddy } = await import('./lib.js');
	const installed = withoutCaddy(actual.agent, []);
	const here = await checkoutAgent();
	// Docker, files and SQLite as they are in this checkout; restic through the installed agent
	const call = ((op: string, ...rest: unknown[]) =>
		(/^(docker|fs|sqlite)\./.test(op) ? here : installed).call(
			...([op, ...rest] as unknown as Parameters<AgentLike['call']>)
		)) as AgentLike['call'];
	return { ...actual, agent: { call } };
});

import { createDb, runMigrations } from '#lib/server/db/index.js';
import { connectRepo } from '#lib/server/backup/backup-connect.js';
import { getPlan, listDockerSources, setPlan } from '#lib/server/backup/backup-selection.js';
import { lastRun, listRestores } from '#lib/server/backup/backup-runs.js';
import { restoreFiles } from '#lib/server/backup/restore-folders.js';
import { runBackup } from '#lib/server/backup/backups.js';
import type { BackupRepo } from '#lib/server/backup/backup-repos.js';
import { sourceTag } from '#lib/server/backup/backup-docker.js';
import { createStack, deleteStack, getStack, stackJob } from '#lib/server/docker/stacks.js';
import { follow, type Job } from '#lib/server/platform/jobs.js';
import { restoreItem } from '#lib/server/backup/restore-item.js';

const ready = existsSync(SOCKET) && process.getuid?.() === 0;
needs(ready, `live-writes.real: skipped, it needs root and the agent socket ${SOCKET}`);

const NAME = `atc-real-test-${randomBytes(3).toString('hex')}`;
const PW = randomBytes(12).toString('hex');
const lines: string[] = [];
// a failed job prints what it wrote, so CI shows why
const run = (job: Job) =>
	follow(job, (l) => lines.push(l)).catch((e: unknown) => {
		console.error(lines.slice(-120).join('\n'));
		throw e;
	});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, check: () => boolean, seconds = 180): Promise<void> {
	let last = '';
	for (let i = 0; i < seconds / 2; i++) {
		try {
			if (check()) return;
		} catch (e) {
			// not answering yet; the last reason goes into the failure
			last = e instanceof Error ? e.message.slice(0, 2000) : String(e);
		}
		await wait(2000);
	}
	throw new Error(`${what} did not happen in ${seconds} seconds: ${last}`);
}

// The writers pause 20 ms per record: steady writes for the backup to meet, without filling the
// disk of a small machine while the test runs (one unthrottled writer filled 40 GB).

/** One application under test. `records`/`files` come from the live app, whatever its state. */
type Subject = {
	stack: string;
	compose: string;
	prepare: () => Promise<void>;
	/** Starts the endless writer in the container. */
	write: () => void;
	/** Names of the records in the database. */
	records: () => string[];
	/** Names of the files the records point at, as they are on the disk. */
	files: () => string[];
	/** The application itself answers and its database passes its own check. */
	healthy: () => void;
};

let base = '';
let db: Db;
let repo: BackupRepo;
const list = (text: string) => text.split('\n').filter(Boolean).sort();

function wordpress(): Subject {
	const stack = `${NAME}-wp`;
	const [web, sql] = [`${stack}-web-1`, `${stack}-db-1`];
	const maria = (q: string) =>
		docker(
			'exec',
			sql,
			'sh',
			'-c',
			'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" -N -B wp -e "$0"',
			q
		);
	// a post and its attachment, the way a plugin or the editor makes them
	const writer = `<?php
define('WP_USE_THEMES', false); require '/var/www/html/wp-load.php';
for ($i = (int) $argv[1]; $i < (int) $argv[2]; $i++) {
  $up = wp_upload_bits("live-$i.txt", null, str_repeat("file $i ", 2000));
  wp_insert_post(['post_title' => "live-$i.txt", 'post_status' => 'publish', 'post_content' => $up['url']]);
  usleep(20000);
}`;
	const start = (from: number, to: number, detach: boolean) =>
		docker(
			'exec',
			...(detach ? ['-d'] : []),
			'-u',
			'www-data',
			web,
			'php',
			'/tmp/w.php',
			`${from}`,
			`${to}`
		);
	return {
		stack,
		compose: `services:
  db:
    image: mariadb:lts
    environment:
      MARIADB_ROOT_PASSWORD: ${PW}
      MARIADB_DATABASE: wp
    volumes:
      - sql:/var/lib/mysql
  web:
    image: wordpress:latest
    environment:
      WORDPRESS_DB_HOST: db
      WORDPRESS_DB_USER: root
      WORDPRESS_DB_PASSWORD: ${PW}
      WORDPRESS_DB_NAME: wp
    volumes:
      - html:/var/www/html
volumes:
  sql:
  html:
`,
		prepare: async () => {
			await until('WordPress with its database', () => {
				maria('select 1');
				docker('exec', web, 'test', '-f', '/var/www/html/wp-config.php');
				return true;
			});
			docker(
				'exec',
				'-u',
				'www-data',
				web,
				'php',
				'-r',
				`define('WP_INSTALLING', true); $_SERVER['HTTP_HOST']='localhost'; require '/var/www/html/wp-load.php'; require ABSPATH.'wp-admin/includes/upgrade.php'; wp_install('t','admin','a@example.test',true,'','${PW}');`
			);
			docker('exec', web, 'sh', '-c', 'printf %s "$0" > /tmp/w.php', writer);
			start(0, 40, false);
		},
		write: () => void start(1000, 1_000_000, true),
		records: () => list(maria("select post_title from wp_posts where post_title like 'live-%'")),
		files: () =>
			list(
				docker(
					'exec',
					web,
					'sh',
					'-c',
					"find /var/www/html/wp-content/uploads -name 'live-*' -printf '%f\\n'"
				)
			),
		healthy: () => {
			expect(maria('check table wp_posts')).toContain('OK');
			expect(
				docker(
					'exec',
					web,
					'curl',
					'-s',
					'-o',
					'/dev/null',
					'-w',
					'%{http_code}',
					'http://localhost/wp-login.php'
				)
			).toBe('200');
		}
	};
}

function nextcloud(): Subject {
	const stack = `${NAME}-nc`;
	const [web, sql] = [`${stack}-web-1`, `${stack}-db-1`];
	const psql = (q: string) =>
		docker('exec', sql, 'psql', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'nc', '-d', 'nc', '-c', q);
	const upload = (from: number, to: number, detach: boolean) =>
		docker(
			'exec',
			...(detach ? ['-d'] : []),
			web,
			'sh',
			'-c',
			`i=${from}; while [ $i -lt ${to} ]; do echo "file $i" | curl -s -u "admin:${PW}" -T - "http://localhost/remote.php/dav/files/admin/live-$i.txt"; i=$((i+1)); done`
		);
	return {
		stack,
		compose: `services:
  db:
    image: postgres:17-alpine
    environment:
      POSTGRES_USER: nc
      POSTGRES_PASSWORD: ${PW}
      POSTGRES_DB: nc
    volumes:
      - ./nc-sql:/var/lib/postgresql/data
  web:
    image: nextcloud:latest
    depends_on: [db]
    environment:
      POSTGRES_HOST: db
      POSTGRES_USER: nc
      POSTGRES_PASSWORD: ${PW}
      POSTGRES_DB: nc
      NEXTCLOUD_ADMIN_USER: admin
      NEXTCLOUD_ADMIN_PASSWORD: ${PW}
    volumes:
      - html:/var/www/html
volumes:
  html:
`,
		prepare: async () => {
			await until(
				'the Nextcloud setup',
				() =>
					docker('exec', web, 'curl', '-s', 'http://localhost/status.php').includes(
						'"installed":true'
					),
				420
			);
			upload(0, 20, false);
		},
		write: () => void upload(1000, 1_000_000, true),
		records: () => list(psql("select name from oc_filecache where path like 'files/live-%'")),
		files: () =>
			list(
				docker(
					'exec',
					web,
					'sh',
					'-c',
					"find /var/www/html/data/admin/files -name 'live-*.txt' -printf '%f\\n'"
				)
			),
		healthy: () => {
			docker('exec', sql, 'pg_dumpall', '-U', 'nc', '--no-sync', '-f', '/dev/null');
			expect(docker('exec', web, 'curl', '-s', 'http://localhost/status.php')).toContain(
				'"installed":true'
			);
		}
	};
}

function sqliteApp(): Subject {
	const stack = `${NAME}-lite`;
	const web = `${stack}-web-1`;
	const php = (code: string) => docker('exec', web, 'php', '-r', code);
	const open = `$d=new PDO('sqlite:/data/app.db');$d->setAttribute(3,2);$d->exec('pragma busy_timeout=5000');`;
	const add = (from: number, to: number) =>
		`${open}$d->exec('pragma journal_mode=wal');$d->exec('create table if not exists item(name text, body text)');for($i=${from};$i<${to};$i++){file_put_contents("/data/files/live-$i.txt","file $i");$d->beginTransaction();$d->exec("insert into item values('live-$i.txt', hex(randomblob(2000)))");$d->commit();usleep(20000);}`;
	return {
		stack,
		compose: `services:
  web:
    image: php:latest
    command: ["php", "-S", "0.0.0.0:80", "-t", "/data"]
    volumes:
      - ./lite:/data
`,
		prepare: async () => {
			await until('the SQLite app', () => {
				docker('exec', web, 'mkdir', '-p', '/data/files');
				return true;
			});
			php(add(0, 500));
		},
		write: () => void docker('exec', '-d', web, 'php', '-r', add(1000, 100_000_000)),
		records: () =>
			list(php(`${open}foreach($d->query('select name from item') as $r)echo $r[0],"\\n";`)),
		files: () => list(docker('exec', web, 'ls', '/data/files')),
		healthy: () =>
			expect(php(`${open}echo $d->query('pragma integrity_check')->fetchColumn();`)).toBe('ok')
	};
}

describe.skipIf(!ready)('backups of applications that go on writing', () => {
	const subjects: Subject[] = [];
	const before = new Map<string, string[]>();

	beforeAll(async () => {
		base = mkdtempSync(join(tmpdir(), `${NAME}-`));
		state.dataDir = `${base}/data`;
		const env = existsSync(PANEL_ENV) ? readFileSync(PANEL_ENV, 'utf8') : '';
		state.appKey = /^APP_KEY=["']?([^"'\s]+)/m.exec(env)?.[1] ?? randomBytes(32).toString('base64');
		db = createDb(`${state.dataDir}/panel.db`);
		runMigrations(db);
		state.db = db;
		({ repo } = await connectRepo(
			{ kind: 'local', path: `${base}/repo`, password: randomBytes(12).toString('hex') },
			NAME,
			{ db }
		));
		setPlan(
			{
				...getPlan(db),
				enabled: false,
				includeData: true,
				includeApps: false,
				includeSites: false,
				includeDatabases: false,
				includeDocker: true
			},
			db
		);
		subjects.push(wordpress(), nextcloud(), sqliteApp());
		for (const s of subjects) {
			await createStack(s.stack, s.compose, '');
			await run(stackJob(getStack(s.stack), 'up'));
			await s.prepare();
			before.set(s.stack, s.records());
			expect(before.get(s.stack)!.length).toBeGreaterThan(0);
			s.write();
		}
		// the writers are at work before, during and after the backup
		await wait(3000);
		const started = new Map(subjects.map((s) => [s.stack, s.records().length]));
		await run(
			runBackup('manual', {
				db,
				repoIds: [repo.id],
				docker: async (d) =>
					(await listDockerSources(d)).filter((x) => subjects.some((s) => s.stack === x.name))
			})
		);
		for (const s of subjects)
			expect(s.records().length, `${s.stack} wrote meanwhile`).toBeGreaterThan(
				started.get(s.stack)!
			);
		expect(lastRun('backup', db, repo.id)).toMatchObject({ status: 'ok', error: null });
		await run(restoreFiles(repo, lastRun('files', db, repo.id)!.snapshotId!, [], { db }));
	}, 1_800_000);

	afterAll(async () => {
		for (const s of subjects)
			try {
				await run(deleteStack(getStack(s.stack), true));
			} catch {
				// it was never made
			}
		for (const v of docker('volume', 'ls', '-q', '--filter', `name=${NAME}`).split('\n'))
			if (v.includes(NAME)) quietly(() => docker('volume', 'rm', '-f', v));
		if (base) rmSync(base, { recursive: true, force: true });
		state.db?.$client.close();
	}, 300_000);

	it.each([0, 1, 2])(
		'brings application %i back whole',
		async (n) => {
			const s = subjects[n];
			const late = s.records();
			await run(
				restoreItem(
					listRestores(db)[0],
					{ kind: 'docker', id: sourceTag({ kind: 'stack', name: s.stack }) },
					'test',
					{ db }
				)
			);
			await until(`${s.stack} answering again`, () => (s.healthy(), true)).catch((e: unknown) => {
				// what the containers say, so CI shows why
				console.error(lines.slice(-60).join('\n'));
				for (const c of docker(
					'ps',
					'-a',
					'--format',
					'{{.Names}} {{.Status}}',
					'--filter',
					`name=${s.stack}`
				).split('\n')) {
					console.error(c);
					quietly(() => console.error(docker('logs', '--tail', '40', c.split(' ')[0])));
				}
				throw e;
			});
			const [records, files] = [s.records(), new Set(s.files())];
			// the state of the backup: nothing older lost, and not simply the live one left alone
			expect(before.get(s.stack)!.filter((r) => !records.includes(r))).toEqual([]);
			expect(records.length).toBeLessThan(late.length);
			expect(records.filter((r) => !files.has(r))).toEqual([]);
			console.log(`${s.stack}: ${records.length} records, ${files.size} files`);
		},
		900_000
	);
});
