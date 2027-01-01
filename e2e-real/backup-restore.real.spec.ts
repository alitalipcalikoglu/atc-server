// A real backup and restore: the panel's own code (runBackup, restoreFiles, restoreItem) against the
// installed agent, restic, Docker and a managed PostgreSQL. A static site, a single container with a
// named volume and a managed database get data, are backed up into a throw-away local repository,
// changed afterwards and restored item by item; what comes back is compared with what was saved.
// Everything it makes carries the `atc-real-test-` prefix and is removed at the end, also on failure.
// It only reads what else is on the server: the backup is limited to its own site and container.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from '#lib/server/db/index.js';
import { docker, quietly, SOCKET, tree, type State, needs, keyHere } from './lib.js';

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
import { closeGap, readGaps } from '#lib/server/backup/backup-gaps.js';
import { listSnapshots } from '#lib/server/backup/backup-snapshots.js';
import { connectRepo } from '#lib/server/backup/backup-connect.js';
import { getPlan, setPlan } from '#lib/server/backup/backup-plan.js';
import { listDockerSources } from '#lib/server/backup/docker-sources.js';
import { lastRun, listRestores, listRuns } from '#lib/server/backup/backup-runs.js';
import { scopeOf } from '#lib/server/backup/restore-scope.js';
import { scopeTag } from '#lib/backups.js';
import { restoreFiles } from '#lib/server/backup/restore-folders.js';
import { runBackup } from '#lib/server/backup/backups.js';
import type { BackupRepo } from '#lib/server/backup/backup-repos.js';
import { sourceTag } from '#lib/server/backup/backup-docker.js';
import { createDatabase, getDatabase } from '#lib/server/databases/rows.js';
import { provisionDatabase } from '#lib/server/databases/containers.js';
import { createContainer } from '#lib/server/docker/docker.js';
import { follow, type Job } from '#lib/server/platform/jobs.js';
import { restoreItem } from '#lib/server/backup/restore-item.js';
import { provisionSite, runSiteDeploy, siteDir } from '#lib/server/sites/site-deploy.js';
import { createSite, getSite } from '#lib/server/sites/sites.js';

const ready = existsSync(SOCKET) && process.getuid?.() === 0;
needs(
	ready,
	`backup-restore.real: skipped, it needs root and the agent socket ${SOCKET} (an installed ATC Server)`
);

const NAME = `atc-real-test-${randomBytes(3).toString('hex')}`;
const BOX = `${NAME}-box`;
const VOLUME = `${NAME}-vol`;
const lines: string[] = [];
const run = (job: Job) => follow(job, (l) => lines.push(l));

const volumePath = () => docker('volume', 'inspect', '-f', '{{.Mountpoint}}', VOLUME);

let base = '';
const LINK = () => `${base}/added`;
let db: Db;
let repo: BackupRepo;
let siteId = '';
let dbId = '';
const saved: { site: Record<string, string>; volume: Record<string, string>; rows: string } = {
	site: {},
	volume: {},
	rows: ''
};
const psql = (sql: string) => {
	const row = getDatabase(dbId, db)!;
	return docker(
		'exec',
		row.containerName,
		'psql',
		'-qAt',
		'-v',
		'ON_ERROR_STOP=1',
		'-U',
		row.dbUser!,
		'-d',
		row.dbName!,
		'-c',
		sql
	);
};

describe.skipIf(!ready)('a real backup, restored item by item', () => {
	beforeAll(async () => {
		base = mkdtempSync(join(tmpdir(), `${NAME}-`));
		state.dataDir = `${base}/data`;
		state.appKey = keyHere();
		db = createDb(`${state.dataDir}/panel.db`);
		runMigrations(db);
		state.db = db;

		// the installer fetches restic; a server where that failed gets it the way the Backups page does
		if (!(await agent.call('restic.status', {})).installed)
			await agent.call('restic.install', {}, { timeoutMs: 600_000 });
		// a repository of its own and a plan that keeps to what this test made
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
				includeSites: true,
				includeDatabases: true,
				includeDocker: true,
				// the server's other sites are none of this test's business
				exclude: ['/srv/sites/*', `!/srv/sites/${NAME}`],
				extraPaths: [LINK()]
			},
			db
		);

		// 1. a static site with an uploaded release
		const site = createSite(
			{
				name: NAME,
				domains: [`${NAME}.test`],
				kind: 'static',
				tls: 'none',
				spa: false
			},
			db
		);
		siteId = site.id;
		expect(siteId).toBe(NAME);
		await provisionSite(site);
		const src = `${base}/upload/www`;
		mkdirSync(`${src}/assets`, { recursive: true });
		writeFileSync(`${src}/index.html`, '<h1>saved</h1>\n');
		writeFileSync(`${src}/about.html`, '<p>about</p>\n');
		writeFileSync(`${src}/assets/blob.bin`, randomBytes(64 * 1024));
		// regression: a folder of this name was left out everywhere, also in the files of a site
		mkdirSync(`${src}/assets/node_modules/lib`, { recursive: true });
		writeFileSync(`${src}/assets/node_modules/lib/index.js`, 'export default 1;\n');
		// a folder the admin added that leads to another place
		mkdirSync(`${base}/elsewhere/deep`, { recursive: true });
		writeFileSync(`${base}/elsewhere/deep/photo.txt`, 'saved photo\n');
		symlinkSync(`${base}/elsewhere`, LINK());
		execFileSync('tar', ['-czf', `${base}/upload/site.tar.gz`, '-C', `${base}/upload`, 'www']);
		const deployed = await runSiteDeploy(
			site,
			{ kind: 'archive', actor: 'test', archivePath: `${base}/upload/site.tar.gz` },
			{ db }
		);
		expect(deployed).toMatchObject({ status: 'ok' });
		saved.site = tree(siteDir(siteId));

		// 2. a container made in the panel with a named volume
		await run(
			createContainer({
				name: BOX,
				image: 'alpine:latest',
				// as PID 1 a bare sleep ignores SIGTERM and every stop would wait out its timeout
				cmd: ['sh', '-c', 'trap "exit 0" TERM; sleep infinity & wait'],
				env: {},
				ports: [],
				volumes: [{ name: VOLUME, path: '/data' }],
				restartPolicy: 'no',
				networks: ['atc'],
				memoryBytes: 0,
				nanoCpus: 0
			})
		);
		mkdirSync(`${volumePath()}/nested`, { recursive: true });
		writeFileSync(`${volumePath()}/state.txt`, 'saved state\n');
		writeFileSync(`${volumePath()}/nested/blob.bin`, randomBytes(32 * 1024));
		saved.volume = tree(volumePath());

		// 3. a managed PostgreSQL with rows
		const row = createDatabase({ name: NAME, engine: 'postgres', expose: false }, db);
		dbId = row.id;
		await run(provisionDatabase(row));
		psql(
			"create table item (id int primary key, label text not null); insert into item values (1, 'one'), (2, 'two'), (3, 'three')"
		);
		saved.rows = psql('select id, label from item order by id');

		// the backup, then the files snapshot opened the way the Backups page does it
		await run(
			runBackup('manual', {
				db,
				repoIds: [repo.id],
				docker: async (d) => (await listDockerSources(d)).filter((s) => s.name === BOX)
			})
		);
		const files = lastRun('files', db, repo.id);
		expect(files).toMatchObject({ status: 'ok' });
		// the backup as a whole: every part saved
		expect(lastRun('backup', db, repo.id)).toMatchObject({ status: 'ok', error: null });
		expect(listRuns(50, db).filter((r) => r.status === 'failed')).toEqual([]);
		await run(restoreFiles(repo, files!.snapshotId!, [], { db }));
	});

	afterAll(() => {
		quietly(() => execFileSync('umount', [diskAt()], { stdio: 'ignore' }));
		quietly(() => docker('rm', '-f', BOX));
		if (dbId) quietly(() => docker('rm', '-f', `atc-db-${dbId}`));
		for (const v of docker('volume', 'ls', '-q', '--filter', `name=${NAME}`).split('\n'))
			if (v.includes(NAME)) quietly(() => docker('volume', 'rm', '-f', v));
		// the site and what a restore in place sets aside next to it
		if (siteId && existsSync('/srv/sites'))
			for (const f of readdirSync('/srv/sites'))
				if (f === siteId || f.startsWith(`${siteId}.`))
					rmSync(`/srv/sites/${f}`, { recursive: true, force: true });
		if (base) rmSync(base, { recursive: true, force: true });
		state.db?.$client.close();
	});

	const diskAt = () => `${siteDir(siteId)}/disk`;
	const opened = () => {
		const [restore] = listRestores(db);
		expect(restore).toBeDefined();
		return restore;
	};

	/** A file as the backup before the restore of `item` holds it. */
	const replaced = async (item: string, path: string): Promise<string> => {
		const list = await listSnapshots(repo, [], { db }, new AbortController().signal);
		const files = list.filter((s) => s.tags.includes(scopeTag(item)));
		expect(files).toHaveLength(1);
		const outFile = `${state.dataDir}/restores/replaced-${randomBytes(4).toString('hex')}`;
		await agent.call('restic.dump', {
			repo: repo.spec,
			snapshot: files[0].id,
			path: realpathSync(dirname(path)) + `/${basename(path)}`,
			outFile
		});
		return readFileSync(outFile, 'utf8');
	};

	it('brings back the files of a site, changed and deleted ones', async () => {
		const live = `${siteDir(siteId)}/current`;
		writeFileSync(`${live}/index.html`, '<h1>changed</h1>\n');
		unlinkSync(`${live}/about.html`);
		writeFileSync(`${live}/new.html`, 'not in the backup\n');
		expect(tree(siteDir(siteId))).not.toEqual(saved.site);

		// regression: with sites left out of the plan the backup before the restore had no site in it
		const plan = getPlan(db);
		setPlan({ ...plan, includeSites: false, includeDatabases: false, includeDocker: false }, db);
		await run(restoreItem(opened(), { kind: 'site', id: siteId }, 'test', { db, saveFirst: true }));
		setPlan(plan, db);
		expect(tree(siteDir(siteId))).toEqual(saved.site);
		expect(await replaced(`site:${siteId}`, `${live}/index.html`)).toBe('<h1>changed</h1>\n');
		expect(readFileSync(`${live}/index.html`, 'utf8')).toBe('<h1>saved</h1>\n');
		expect(getSite(siteId, db)).toMatchObject({ domains: JSON.stringify([`${NAME}.test`]) });
		// the web server got a config with the site in it
		const loads = caddyCalls.filter((c) => c.op === 'caddy.config.load');
		expect(JSON.stringify(loads.at(-1)?.params)).toContain(`${NAME}.test`);
		expect(readdirSync('/srv/sites').filter((f) => f.startsWith(`${siteId}.`))).toEqual([]);
	});

	// regression: restic saved the link alone, and nothing in the panel brought an added folder back
	it('brings back an added folder that is a link to another place', async () => {
		writeFileSync(`${base}/elsewhere/deep/photo.txt`, 'changed\n');
		writeFileSync(`${base}/elsewhere/new.txt`, 'not in the backup\n');
		await run(restoreItem(opened(), { kind: 'folder', id: LINK() }, 'test', { db }));
		expect(readFileSync(`${LINK()}/deep/photo.txt`, 'utf8')).toBe('saved photo\n');
		expect(existsSync(`${base}/elsewhere/new.txt`)).toBe(false);
		expect(realpathSync(LINK())).toBe(realpathSync(`${base}/elsewhere`));
		expect(listRuns(1, db)[0]).toMatchObject({ status: 'ok', error: null });
	});

	it('brings back the volume of a container', async () => {
		writeFileSync(`${volumePath()}/state.txt`, 'changed after the backup\n');
		writeFileSync(`${volumePath()}/extra.txt`, 'not in the backup\n');
		expect(tree(volumePath())).not.toEqual(saved.volume);

		await run(
			restoreItem(
				opened(),
				{ kind: 'docker', id: sourceTag({ kind: 'container', name: BOX }) },
				'test',
				{
					db
				}
			)
		);
		expect(tree(volumePath())).toEqual(saved.volume);
		expect(
			docker('inspect', '-f', '{{.State.Running}} {{index .Config.Labels "atc.kind"}}', BOX)
		).toBe('true container');
		expect(docker('exec', BOX, 'cat', '/data/state.txt')).toBe('saved state');
	});

	it('brings back the rows of a managed database', async () => {
		psql("update item set label = 'changed' where id = 1; delete from item where id = 2");
		psql("insert into item values (4, 'four')");
		expect(psql('select id, label from item order by id')).not.toBe(saved.rows);

		await run(restoreItem(opened(), { kind: 'database', id: dbId }, 'test', { db }));
		expect(psql('select id, label from item order by id')).toBe(saved.rows);
		expect(saved.rows).toBe('1|one\n2|two\n3|three');
		// one volume left: the one in use before the restore is deleted once the new one answers
		const volumes = docker('volume', 'ls', '-q', '--filter', `name=atc-db-${dbId}-data`).split(
			'\n'
		);
		expect(volumes).toEqual([getDatabase(dbId, db)!.volume]);
	});

	const backUp = (own: Db, repoId: string) =>
		run(runBackup('manual', { db: own, repoIds: [repoId], docker: () => Promise.resolve([]) }));

	// regression: restic does not enter a disk mounted inside a saved folder, and the backup was
	// called a whole one
	it('says that a disk mounted inside a site is not in the backup, until it is added', async () => {
		const at = diskAt();
		mkdirSync(at, { recursive: true });
		execFileSync('truncate', ['-s', '16M', `${base}/disk.img`]);
		execFileSync('mkfs.ext4', ['-q', `${base}/disk.img`]);
		execFileSync('mount', ['-o', 'loop', `${base}/disk.img`, at]);
		writeFileSync(`${at}/upload.txt`, 'on the other disk\n');
		const gap = (await readGaps(db, [])).find((g) => g.kind === 'disk' && g.name === at);
		expect(gap).toBeDefined();
		await backUp(db, repo.id);
		expect(lastRun('backup', db, repo.id)).toMatchObject({ status: 'warning' });
		expect(lastRun('backup', db, repo.id)!.log).toContain(`not in the backup: ${at}`);

		// the backup before a restore takes the disk with the site, asked or not
		const scope = await scopeOf([{ kind: 'site', id: siteId }], { db, a: agent });
		await run(runBackup('manual', { db, repoIds: [repo.id], for: 'restore', scope }));
		const list = await listSnapshots(repo, [], { db }, new AbortController().signal);
		expect(list.some((s) => s.tags.includes(scopeTag(scope.name)) && s.paths.includes(at))).toBe(
			true
		);

		closeGap(gap!, db);
		expect((await readGaps(db, [])).some((g) => g.name === at)).toBe(false);
		await backUp(db, repo.id);
		expect(lastRun('backup', db, repo.id)).toMatchObject({ status: 'ok' });
	});

	// regression: two servers of one name (made from one image) thinned each other's backups
	it('lets go of nothing of another server that has the same name', async () => {
		const other = createDb(`${base}/other/panel.db`);
		runMigrations(other);
		const second = (await connectRepo(repo.spec, NAME, { db: other })).repo;
		const list = async () =>
			(await listSnapshots(repo, [], { db }, new AbortController().signal)).map((s) => s.id);
		const before = await list();
		const policy = { ...getPlan(db).policy, keepLast: 1, keepHourly: 0, keepDaily: 0 };
		const one = { ...policy, keepWeekly: 0, keepMonthly: 0, keepYearly: 0 };
		setPlan(
			{
				...getPlan(other),
				includeData: false,
				includeSites: false,
				includeApps: false,
				policy: one
			},
			other
		);
		await backUp(other, second.id);
		await backUp(other, second.id);
		const after = await list();
		expect(before.filter((id) => !after.includes(id))).toEqual([]);
		// its own: one backup left of two, with its file snapshot and its list
		expect(after.length - before.length).toBe(2);
		other.$client.close();
	});
});
