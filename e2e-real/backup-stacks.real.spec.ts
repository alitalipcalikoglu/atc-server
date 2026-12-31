// Databases of Docker stacks as they are found in the wild, saved and put back by the real engine and
// the real restic: several copies of one service that each have data of their own, a server that asks
// for a password on its own socket too, volumes without a name and a volume made elsewhere. The
// agent runs from this checkout in this process. Root, Docker and restic; everything it makes is
// removed at the end.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { Db } from '#lib/server/db/index.js';
import { checkoutAgent, docker, keyHere, needs, quietly, type State } from './lib.js';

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
const here = vi.hoisted(() => ({ agent: null as AgentLike | null }));
vi.mock('#lib/server/agent/client.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/agent/client.js')>()),
	agent: {
		call: ((op, params, opts) => here.agent!.call(op, params, opts)) as AgentLike['call']
	}
}));

import * as m from '#lib/paraglide/messages.js';
import { readGaps } from '#lib/server/backup/backup-gaps.js';
import { connectRepo } from '#lib/server/backup/backup-connect.js';
import type { BackupRepo } from '#lib/server/backup/backup-repos.js';
import { sourceTag } from '#lib/server/backup/backup-docker.js';
import { lastRun, listRestores } from '#lib/server/backup/backup-runs.js';
import { getPlan, setPlan } from '#lib/server/backup/backup-plan.js';
import { listDockerSources } from '#lib/server/backup/docker-sources.js';
import { runBackup } from '#lib/server/backup/backups.js';
import { restoreFiles } from '#lib/server/backup/restore-folders.js';
import { restoreItem } from '#lib/server/backup/restore-item.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { createStack, getStack, stackJob } from '#lib/server/docker/stacks.js';
import { follow, type Job } from '#lib/server/platform/jobs.js';

const ready =
	process.getuid?.() === 0 &&
	existsSync('/var/run/docker.sock') &&
	existsSync('/opt/atc-server/bin/restic');
needs(ready, 'backup-stacks.real: skipped, it needs root, Docker and restic');

const NAME = `atc-real-stk-${randomBytes(3).toString('hex')}`;
const ELSEWHERE = `${NAME}-elsewhere`;
const PW = randomBytes(12).toString('hex');
const lines: string[] = [];
const run = (job: Job) => follow(job, (l) => lines.push(l));

/** `asks`: the server wants the password on its own socket as well. */
const COMPOSE = `services:
  many:
    image: postgres:17-alpine
    deploy: { replicas: 2 }
    environment: { POSTGRES_PASSWORD: "${PW}" }
  asks:
    image: postgres:17-alpine
    environment:
      POSTGRES_PASSWORD: "${PW}"
      POSTGRES_INITDB_ARGS: --auth-local=scram-sha-256 --auth-host=scram-sha-256
    volumes: ["asks:/var/lib/postgresql/data"]
  outer:
    image: postgres:17-alpine
    environment: { POSTGRES_PASSWORD: "${PW}" }
    volumes: ["elsewhere:/var/lib/postgresql/data"]
  notes:
    image: busybox:1.37.0
    command: sh -c 'echo note > /notes/a; sleep 100000'
    volumes: ["/notes"]
volumes:
  asks:
  elsewhere:
    external: true
    name: ${ELSEWHERE}
`;
const DATABASES = ['many-1', 'many-2', 'asks-1', 'outer-1'].map((n) => `${NAME}-${n}`);
const psql = (container: string, sql: string) =>
	docker('exec', '-e', `PGPASSWORD=${PW}`, container, 'psql', '-U', 'postgres', '-qAtc', sql);
const what = (container: string) => psql(container, "select string_agg(v, ',' order by v) from t");

let base = '';
let db: Db;
let repo: BackupRepo;

describe.skipIf(!ready)('the databases of a stack, saved and put back', () => {
	beforeAll(async () => {
		here.agent = await checkoutAgent();
		base = mkdtempSync(join(tmpdir(), `${NAME}-`));
		Object.assign(state, { dataDir: `${base}/a`, appKey: keyHere() });
		db = createDb(`${base}/a/panel.db`);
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
				...{ enabled: false, includeData: true, includeDocker: true },
				...{ includeApps: false, includeSites: false, includeDatabases: false }
			},
			db
		);
		docker('volume', 'create', ELSEWHERE);
		await createStack(NAME, COMPOSE);
		await run(stackJob(getStack(NAME), 'up'));
		for (const c of DATABASES)
			await vi.waitFor(() => psql(c, `create table if not exists t (v text)`), {
				...{ timeout: 90_000, interval: 1000 }
			});
		for (const c of DATABASES) psql(c, `insert into t values ('${c}')`);
	}, 400_000);
	afterEach((t) => {
		if (t.task.result?.state === 'fail') console.error(lines.join('\n'));
		lines.length = 0;
	});
	afterAll(() => {
		const list = (...a: string[]) =>
			docker(...a)
				.split('\n')
				.filter((x) => x.includes(NAME));
		quietly(() => {
			for (const c of list('ps', '-a', '--format', '{{.Names}}')) docker('rm', '-fv', c);
		});
		quietly(() => {
			for (const v of list('volume', 'ls', '-q')) docker('volume', 'rm', '-f', v);
		});
		quietly(() => docker('network', 'rm', `${NAME}_default`));
		if (base) rmSync(base, { recursive: true, force: true });
		quietly(() => db?.$client.close());
	});
	const own = async (d: Db) => (await listDockerSources(d)).filter((s) => s.name === NAME);

	it('names what is in a volume without a name and in no dump', async () => {
		const gaps = await readGaps(db, await listDockerSources(db));
		const mine = gaps.filter((g) => g.kind === 'nameless' && g.id.includes(NAME));
		expect(mine.map((g) => g.id)).toEqual([`nameless:${NAME}-notes-1:/notes`]);
	}, 120_000);

	it('saves the data of each and puts each back where it came from', async () => {
		await run(runBackup('manual', { db, repoIds: [repo.id], docker: own }));
		expect(lines.join('\n')).not.toContain('failed');
		const files = lastRun('files', db, repo.id)!;
		await run(restoreFiles(repo, files.snapshotId!, [], { db }));
		for (const c of DATABASES) psql(c, `update t set v = 'spoiled'`);
		const [restore] = listRestores(db);
		const id = sourceTag({ kind: 'stack', name: NAME });
		await run(restoreItem(restore, { kind: 'docker', id }, 'test', { db }));
		expect(DATABASES.map(what)).toEqual(DATABASES);
	}, 600_000);

	// an update of a store app is refused without a whole backup of it: this one has to be whole
	it('is whole enough to come back to before an update', async () => {
		await run(
			runBackup('manual', { db, repoIds: [repo.id], docker: own, for: 'update', stack: NAME })
		);
		expect(lines.join('\n')).toContain(`not in this backup, or not surely whole: ${NAME}-notes-1`);
	}, 600_000);

	// regression: seen only when the present stack was down and its volumes set aside
	it('refuses a copy too many, made by hand, before it touches the stack', async () => {
		const dir = getStack(NAME).dir;
		docker(
			...['compose', '-p', NAME, '-f', `${dir}/compose.yaml`, 'up', '-d', '--no-recreate'],
			...['--scale', 'many=3']
		);
		const third = `${NAME}-many-3`;
		await vi.waitFor(() => psql(third, `create table if not exists t (v text)`), {
			...{ timeout: 90_000, interval: 1000 }
		});
		await run(runBackup('manual', { db, repoIds: [repo.id], docker: own }));
		await run(restoreFiles(repo, lastRun('files', db, repo.id)!.snapshotId!, [], { db }));
		const ids = () =>
			docker('ps', '--no-trunc', '-q', '--filter', `name=${NAME}`).split('\n').sort();
		const before = ids();
		const [restore] = listRestores(db);
		const id = sourceTag({ kind: 'stack', name: NAME });
		await expect(run(restoreItem(restore, { kind: 'docker', id }, 'test', { db }))).rejects.toThrow(
			m.restore_error_copies({ service: 'many' })
		);
		expect(ids()).toEqual(before);
		expect(DATABASES.map(what)).toEqual(DATABASES);
	}, 600_000);

	// a dump that has begun and hangs then: a lock somebody holds, a disk that stands still
	it('ends a dump that brings nothing any more, in the container too', async () => {
		const c = DATABASES[0];
		const other = { kind: 'local' as const, path: `${base}/other`, password: 'not-a-real-one' };
		await here.agent!.call('restic.init', { repo: other });
		await expect(
			here.agent!.call('restic.backup', {
				repo: other,
				...{
					paths: [],
					exclude: [],
					tags: ['test'],
					host: NAME,
					stdinFilename: 'x.sql',
					stallMs: 3000
				},
				stdinCommand: ['docker', 'exec', c, 'sh', '-c', 'echo begun; sleep 7777']
			})
		).rejects.toMatchObject({ code: 'timeout' });
		expect(docker('exec', c, 'ps', '-o', 'args')).not.toContain('sleep 7777');
	}, 120_000);
});
