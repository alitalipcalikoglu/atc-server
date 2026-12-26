import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { manifestFile, manifestText } from '#lib/backup-manifest.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpParams, ResticSnapshot } from '#lib/shared/agent/ops.js';
import * as m from '#lib/paraglide/messages.js';
import { createDb, runMigrations, type Db } from '#lib/server/db/index.js';

const KEY = Buffer.alloc(32, 7).toString('base64');
const OTHER_KEY = Buffer.alloc(32, 9).toString('base64');
type State = {
	root: string;
	db: Db | null;
	call: (op: string, params: unknown, opts?: unknown) => Promise<unknown>;
};
const state = vi.hoisted((): State => ({
	root: '',
	db: null,
	call: () => Promise.reject(new Error('not set'))
}));
vi.mock('#lib/server/config.js', async (importActual) => ({
	config: {
		...(await importActual<typeof import('#lib/server/config.js')>()).config,
		APP_KEY: Buffer.alloc(32, 7).toString('base64'),
		get DATA_DIR() {
			return `${state.root}/data`;
		}
	}
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
/** Makes `onDisk` refuse while it returns an error: a disk that fails at a chosen moment. */
const disk = vi.hoisted(() => ({ refuse: null as null | (() => Error | null) }));
vi.mock('#lib/server/db/durable.js', async (importActual) => {
	const real = await importActual<typeof import('#lib/server/db/durable.js')>();
	return {
		...real,
		onDisk: (...a: Parameters<typeof real.onDisk>) => {
			const e = disk.refuse?.();
			return e ? Promise.reject(e) : real.onDisk(...a);
		}
	};
});
vi.mock('#lib/server/agent/client.js', () => ({
	agent: {
		call: (op: string, params: unknown, opts?: unknown) => state.call(op, params, opts)
	}
}));

/** What the end of a restore asks of the mail server: switched on or off. */
const mail = vi.hoisted(() => ({
	switched: [] as boolean[],
	during: (): Promise<unknown> => Promise.resolve()
}));
vi.mock('#lib/server/mail/service.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/mail/service.js')>()),
	switchMail: (on: boolean) => {
		mail.switched.push(on);
		return startJob('mail.server', async () => {
			await mail.during();
			return { ok: true };
		});
	}
}));

import { createApp, getApp } from '#lib/server/apps/apps.js';
import { upgradeCopy } from './archive.js';
import { addRepo } from './backup-repos.js';
import { listRuns, type AgentLike, type BackupRunRow } from './backups.js';
import { getSetStatus, partsOfSet } from './backup-sets.js';
import { LISTED_TAG } from '#lib/backups.js';
import {
	dropPendingRestore,
	endInterruptedRestore,
	forgetRunningRestore,
	pendingRestore
} from './restore-journal.js';
import { resetTurns } from '#lib/server/platform/turns.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import {
	app,
	backupRun,
	notificationEvent,
	deploy,
	dnsCert,
	mailAccount,
	mailAlias,
	mailDomain,
	setting,
	site,
	stack,
	storeInstall,
	storeTemplate,
	task,
	taskRun,
	deployHook,
	uptimeCheck,
	uptimeSample,
	vpnDevice,
	vpnRule
} from '#lib/server/db/schema.js';
import type { DeployOutcome } from '#lib/server/apps/deploy-context.js';
import { follow, resetJobs, startJob } from '#lib/server/platform/jobs.js';
import {
	inOrder,
	restoreAll,
	restoreItem,
	snapshotsOnce,
	wholeBackupOf,
	filesCandidate
} from './restore-item.js';
import {
	forgetManifests,
	MANIFEST_READS_WAITING,
	PartsLost,
	partsOfBackup,
	sameBackup
} from './backup-parts.js';
import { freshFolder, journalDefinition, settledDown } from '#lib/server/backup/restore-docker.js';
import { localImage } from '#lib/server/backup/restore-images.js';
import { oldImagesFile } from '#lib/server/backup/restore-docker-steps.js';
import { scheduledTasks, unschedule } from '#lib/server/platform/scheduler.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { listAccounts, listAliases, listDomains } from '#lib/server/mail/store.js';
import { removeAccount } from '#lib/server/mail/edit.js';
import { holdMail } from '#lib/server/mail/turn.js';
import { AsyncResource } from 'node:async_hooks';
import { eq } from 'drizzle-orm';
import { getSite } from '#lib/server/sites/sites.js';
import { rowHashes } from '#lib/server/platform/undo-merge.js';

/**
 * What `docker compose config` makes of a file, for the files of these tests: the image of each
 * service, its own line or the one of the anchor it merges (`<<: *name`); quoted names too.
 */
function resolve(yaml: string): string {
	const anchors = new Map<string, string>();
	for (const m of yaml.matchAll(/^[\w-]+: &(\w+)\n((?: {2}.*\n?)*)/gm)) {
		const image = /^ {2}image: (\S+)/m.exec(m[2])?.[1];
		if (image) anchors.set(m[1], image);
	}
	const body = yaml.slice(yaml.indexOf('services:'));
	const services: Record<string, { image?: string }> = {};
	for (const m of body.matchAll(/^ {2}["']?([\w-]+)["']?:(.*)\n((?: {4}.*\n?)*)/gm)) {
		const own = /^ {4}image: (\S+)/m.exec(m[3])?.[1];
		const merged = /(?:<<: |^ )\*(\w+)/m.exec(`${m[2]}\n${m[3]}`)?.[1];
		services[m[1]] = { image: own ?? (merged ? anchors.get(merged) : undefined) };
	}
	return JSON.stringify({ services });
}

/** A server in a folder: the file operations are real, Docker is a list. */
const world = {
	containers: [] as string[],
	/** Containers that are stopped, and the service of each that is not `web`. */
	stopped: [] as string[],
	/** What the engine says of every container, when not that it is up. */
	says: null as null | { state: string; status: string },
	services: {} as Record<string, string>,
	volumes: [] as string[],
	failUp: 0,
	/** Volumes made by hand, as they were asked for. */
	made: [] as unknown[],
	/** The stack the containers belong to. */
	project: 'shop',
	calls: [] as string[],
	/** A call that never answers: the panel ended while it waited. */
	hang: null as null | ((op: string, params: unknown) => boolean),
	/** A call the agent does not answer: it is not up yet, or its connection broke. */
	fail: null as null | ((op: string, params: unknown) => boolean),
	/** What `restic.dump` gives out of a snapshot, by id. */
	dumps: {} as Record<string, string>,
	/** Volumes a container uses (made, maybe not started): the engine does not remove them. */
	inUse: [] as string[],
	/** The images here, as the agent lists them (ids of 12 hex). */
	images: [] as {
		id: string;
		tags: string[];
		digests: string[];
		size: number;
		created: string;
	}[],
	/** Looks at each call before it runs. */
	seen: null as null | ((op: string, params: unknown) => void)
};
const real = (p: string) => (p.startsWith(state.root) ? p : `${state.root}/disk${p}`);
const put = (path: string, text: string) => {
	mkdirSync(dirname(real(path)), { recursive: true });
	writeFileSync(real(path), text);
};
const read = (path: string) => (existsSync(real(path)) ? readFileSync(real(path), 'utf8') : null);
const volumeDir = (v: string) => `/var/lib/docker/volumes/${v}/_data`;

async function call(op: string, params: unknown, opts?: unknown): Promise<unknown> {
	await Promise.resolve();
	if (world.hang?.(op, params)) return new Promise(() => undefined);
	if (world.fail?.(op, params)) throw new AgentError('internal', 'agent socket unavailable');
	world.seen?.(op, params);
	world.calls.push(op);
	switch (op) {
		case 'fs.stat': {
			const path = real((params as { path: string }).path);
			if (!existsSync(path)) throw new AgentError('not_found', 'not found');
			const st = lstatSync(path, { bigint: true });
			return { id: `${st.dev}:${st.ino}` };
		}
		case 'fs.read':
			return { content: readFileSync(real((params as { path: string }).path), 'utf8') };
		case 'fs.write': {
			const p = params as OpParams<'fs.write'>;
			put(p.path, p.content);
			return {};
		}
		case 'fs.mkdir':
			mkdirSync(real((params as { path: string }).path), { recursive: true });
			return {};
		case 'fs.delete':
			for (const p of (params as OpParams<'fs.delete'>).paths) rmSync(real(p), { recursive: true });
			return {};
		case 'fs.rename': {
			const p = params as OpParams<'fs.rename'>;
			if (existsSync(real(p.to))) throw new Error('exists');
			renameSync(real(p.from), real(p.to));
			return {};
		}
		case 'fs.transfer': {
			const p = params as OpParams<'fs.transfer'>;
			if (existsSync(real(p.to))) throw new Error('exists');
			mkdirSync(dirname(real(p.to)), { recursive: true });
			if (p.move) renameSync(real(p.from), real(p.to));
			else cpSync(real(p.from), real(p.to), { recursive: true });
			return {};
		}
		case 'users.list':
			return { users: [] };
		case 'pm2.list':
			return { processes: [] };
		case 'caddy.config.load':
			return { warnings: [] };
		case 'docker.containers':
			return {
				containers: world.containers.map((name) => ({
					id: name,
					name,
					image: 'nginx',
					state: world.stopped.includes(name) ? 'exited' : 'running',
					status: 'Up',
					...world.says,
					labels: { 'com.docker.compose.service': world.services[name] ?? 'web' },
					composeProject: world.project,
					ports: [],
					addresses: []
				}))
			};
		case 'docker.images':
			return { images: world.images };
		case 'docker.container.inspect':
			return {
				name: (params as { id: string }).id,
				image: 'nginx:1',
				labels: { 'com.docker.compose.service': 'web' },
				mounts: [],
				imageId: 'sha256:web',
				imageDigests: [`nginx@sha256:${'e'.repeat(64)}`]
			};
		case 'docker.volumes':
			return {
				volumes: world.volumes.map((name) => ({
					name,
					mountpoint: volumeDir(name),
					labels: { 'com.docker.compose.project': 'shop' }
				}))
			};
		case 'docker.volume.remove': {
			const { name } = params as { name: string };
			// the engine refuses a volume a container uses, even a stopped one
			if (world.inUse.includes(name)) throw new AgentError('conflict', 'volume is in use');
			world.volumes = world.volumes.filter((v) => v !== name);
			rmSync(real(dirname(volumeDir(name))), { recursive: true, force: true });
			return {};
		}
		case 'docker.volume.create': {
			const { name } = params as { name: string };
			world.made.push(params);
			world.volumes.push(name);
			put(`${volumeDir(name)}/fresh`, '');
			return { ok: true, name };
		}
		case 'docker.compose': {
			const { verb, dir, file } = params as { verb: string; dir: string; file: string };
			if (verb === 'config') return { ok: true, output: resolve(read(`${dir}/${file}`) ?? '') };
			if (verb === 'down') world.containers = [];
			else {
				if (!world.volumes.includes('shop_data')) {
					world.volumes.push('shop_data');
					put(`${volumeDir('shop_data')}/fresh`, 'made by the image');
				}
				// `create` makes the missing containers without starting them, as the engine does
				if (!world.containers.includes('shop-web-1')) {
					world.containers = [...world.containers, 'shop-web-1'];
					world.stopped = [...world.stopped, 'shop-web-1'];
				}
				if (verb === 'up') {
					if (world.failUp-- > 0) throw new Error('port is already allocated');
					world.containers = ['shop-web-1'];
					world.stopped = [];
				}
			}
			return {};
		}
		case 'docker.container.action': {
			const { id, action } = params as { id: string; action: string };
			if (action === 'start') world.stopped = world.stopped.filter((c) => c !== id);
			return {};
		}
		case 'tasks.sync':
			return { problems: [] };
		case 'vpn.apply':
			return { active: true };
		case 'restic.snapshot-list':
			(opts as { onEvent?: (e: string, d: unknown) => void } | undefined)?.onEvent?.('progress', {
				snapshots
			});
			return { count: snapshots.length };
		case 'restic.dump': {
			const p = params as OpParams<'restic.dump'>;
			const text = world.dumps[p.snapshot];
			if (text === undefined) throw new AgentError('not_found', 'no such snapshot');
			put(p.outFile, text);
			return {};
		}
		case 'restic.restore': {
			const { target } = params as { target: string };
			for (const v of ['shop_data', 'shop_old'])
				put(`${target}${volumeDir(v)}/file`, 'volume of the backup');
			return {};
		}
		default:
			return {};
	}
}

const snap = (id: string, time: string, tags: string[], paths: string[] = [], hostname = 'me') =>
	({ id, shortId: id, time, tags, hostname, paths, summary: null }) as ResticSnapshot;
const snapshots = [
	snap('files1', '2026-12-01T03:00:00Z', ['files']),
	snap(
		'stack1',
		'2026-12-01T03:05:00Z',
		['docker', 'stack:shop'],
		[volumeDir('shop_data'), volumeDir('shop_old')]
	),
	snap('files2', '2026-12-02T03:00:00Z', ['files']),
	snap(
		'stack2',
		'2026-12-02T03:05:00Z',
		['docker', 'stack:shop'],
		[volumeDir('shop_data'), volumeDir('shop_old')]
	),
	snap('foreign', '2026-12-01T03:06:00Z', ['db', 'db:x'], [], 'another')
];

const ROOT = '/opened';
let db: Db;
let saved: Db;
let run: BackupRunRow;
const NOW = '2026-12-01T00:00:00.000Z';
const siteRow = (patch: Partial<typeof site.$inferInsert> = {}): typeof site.$inferInsert => ({
	id: 'home',
	name: 'Home',
	domains: '["home.test"]',
	kind: 'static',
	root: '/srv/sites/home/current',
	createdAt: NOW,
	updatedAt: NOW,
	...patch
});
const deployRow = (
	kind: 'site' | 'app',
	id: string,
	releaseDir: string,
	commit: string | null
) => ({
	targetKind: kind,
	targetId: id,
	kind: 'archive' as const,
	status: 'ok' as const,
	actor: 'admin',
	startedAt: NOW,
	releaseDir,
	commit
});
const outcome = (patch: Partial<DeployOutcome> = {}): DeployOutcome => ({
	id: 1,
	status: 'ok',
	releaseDir: null,
	commit: null,
	error: null,
	...patch
});

/** Whatever hung in the panel that ended runs no more. */
const panelStartsAgain = () => {
	forgetRunningRestore();
	resetTurns();
};

beforeEach(() => {
	state.root = mkdtempSync(join(tmpdir(), 'atc-place-'));
	state.call = call;
	db = createDb(':memory:');
	runMigrations(db);
	state.db = db;
	saved = createDb(real(`${ROOT}${state.root}/data/backup/panel.db`));
	runMigrations(saved);
	put(`${ROOT}/etc/atc-server/panel.env`, `PORT=3900\nAPP_KEY=${OTHER_KEY}\n`);
	const repo = addRepo({ kind: 'local', path: '/r', password: '' }, 'r', db);
	run = db
		.insert(backupRun)
		.values({
			kind: 'restore',
			repoId: repo.id,
			trigger: 'manual',
			status: 'ok',
			startedAt: NOW,
			snapshotId: 'files1',
			log: ROOT
		})
		.returning()
		.get();
	Object.assign(world, {
		containers: [],
		stopped: [],
		says: null,
		services: {},
		volumes: [],
		inUse: [],
		made: [],
		failUp: 0,
		project: 'shop',
		calls: []
	});
});
afterEach(() => {
	world.dumps = {};
	world.fail = null;
	world.seen = null;
	resetJobs();
	rmSync(state.root, { recursive: true, force: true });
});

const ok = { app: () => Promise.resolve(outcome()), site: () => Promise.resolve(outcome()) };
async function place(
	kind: Parameters<typeof restoreItem>[1]['kind'],
	id: string,
	runners: Parameters<typeof restoreItem>[3] = {}
): Promise<string[]> {
	saved.$client.close();
	const lines: string[] = [];
	await follow(restoreItem(run, { kind, id }, 'admin', { runners: ok, ...runners }), (l) =>
		lines.push(l)
	);
	return lines;
}
const leftovers = (dir: string) =>
	readdirSync(real(dirname(dir))).filter((f) => /\.(restoring|before)-/.test(f));

describe('what belongs to one backup', () => {
	it('is everything of this server up to the next file snapshot', () => {
		expect(sameBackup(snapshots, 'files1').map((s) => s.id)).toEqual(['stack1']);
		expect(sameBackup(snapshots, 'files2').map((s) => s.id)).toEqual(['stack2']);
		expect(sameBackup(snapshots, 'gone')).toEqual([]);
	});
	// regression: matching by time gave a dump that ended after the next backup began to the wrong
	// backup, and took another server's snapshot saved in between; the panel's record decides now
	it('is what the panel recorded for that backup when it has the record', () => {
		const late = [...snapshots, snap('late1', '2026-12-02T03:30:00Z', ['db', 'db:x'])];
		expect(sameBackup(late, 'files1', new Set(['stack1', 'late1'])).map((s) => s.id)).toEqual([
			'stack1',
			'late1'
		]);
		expect(sameBackup(late, 'files2', new Set(['stack2'])).map((s) => s.id)).toEqual(['stack2']);
		expect(
			wholeBackupOf(
				late,
				late.find((s) => s.id === 'late1')!,
				filesCandidate(
					late,
					late.find((s) => s.id === 'late1')!,
					'files1'
				),
				new Set(['stack1', 'late1'])
			)?.id
		).toBe('files1');
	});
	// regression (user report): a Docker volume backup had no way back from its own menu
	// regression: without the panel's records (another server, a lost panel) the parts were matched
	// by time again, and a dump saved late went to the next backup
	it('is what the backup wrote into the repository when the panel has no record', async () => {
		const files = 'aaaaaaaa00000001';
		const list = [
			snap(files, '2026-12-01T03:00:00Z', ['files']),
			snap('aaaaaaaa00000002', '2026-12-02T03:00:00Z', ['files']),
			snap('bbbbbbbb00000001', '2026-12-02T03:30:00Z', ['db', 'db:x']),
			// written before 1.45.0: one name for all, found by time
			{
				...snap('cccccccc00000001', '2026-12-02T03:31:00Z', ['manifest']),
				paths: ['/atc-backup-manifest.json']
			},
			{
				...snap('cccccccc00000002', '2026-12-02T04:00:00Z', ['manifest']),
				paths: ['/atc-backup-manifest.json']
			}
		];
		world.dumps = {
			// another backup's list comes first; the right one is found after it
			cccccccc00000001: manifestText('aaaaaaaa00000002', []),
			cccccccc00000002: manifestText(files, ['bbbbbbbb00000001'])
		};
		const deps = {
			db,
			restic: { call } as AgentLike,
			a: { call } as AgentLike,
			repo: { id: 'r1', spec: { kind: 'local' as const, path: '/r', password: '' } }
		};
		const parts = await partsOfBackup(list, files, deps);
		expect([...(parts ?? [])]).toEqual(['bbbbbbbb00000001']);
		expect(sameBackup(list, files, parts).map((s) => s.id)).toEqual(['bbbbbbbb00000001']);
		// review: read once and written down, apart from the run history retention could lose
		expect([...(partsOfSet('r1', files, db) ?? [])]).toEqual(['bbbbbbbb00000001']);
		// a backup that wrote no list falls back to the time
		world.dumps = {};
		expect(await partsOfBackup(list, 'aaaaaaaa00000002', deps)).toBeNull();
		// the lists read are not left behind
		expect(
			readdirSync(`${state.root}/data/restores`).filter((f) => f.startsWith('manifest-'))
		).toEqual([]);
	});

	// review: a list read for the first time wrote down only the parts still there, with the outcome
	// the list gave: a backup whose database part had gone counted as whole
	it('writes a backup whose list names a part that is gone as partial, and one past a cut list not yet', async () => {
		const files = 'aaaaaaaa00000003';
		const list = [
			snap(files, '2026-12-03T03:00:00Z', ['files', LISTED_TAG]),
			{
				...snap('cccccccc00000003', '2026-12-03T03:31:00Z', ['manifest']),
				paths: [`/${manifestFile(files)}`]
			}
		];
		world.dumps = { cccccccc00000003: manifestText(files, ['bbbbbbbb00000009'], 'ok') };
		const deps = {
			db,
			restic: { call } as AgentLike,
			a: { call } as AgentLike,
			repo: { id: 'r6', spec: { kind: 'local' as const, path: '/r', password: '' } }
		};
		// a list that may be cut: nothing written down, the outcome is not known
		forgetManifests();
		expect([...((await partsOfBackup(list, files, deps)) ?? [])]).toEqual([]);
		expect(partsOfSet('r6', files, db)).toBeNull();
		// the whole repository: the part is gone
		forgetManifests();
		await partsOfBackup(list, files, { ...deps, complete: true });
		expect(getSetStatus('r6', files, db)).toBe('partial');
	});

	// review: two reads of one list (the page and retention) dumped into one file: one removed
	// the other's before it was read
	it('reads one list twice at once, each from a file of its own', async () => {
		const files = 'aaaaaaaa00000004';
		const list = [
			snap(files, '2026-12-04T03:00:00Z', ['files', LISTED_TAG]),
			snap('bbbbbbbb00000004', '2026-12-04T03:10:00Z', ['db', 'db:x']),
			{
				...snap('cccccccc00000004', '2026-12-04T03:31:00Z', ['manifest']),
				paths: [`/${manifestFile(files)}`]
			}
		];
		world.dumps = { cccccccc00000004: manifestText(files, ['bbbbbbbb00000004'], 'ok') };
		const outs: string[] = [];
		let bothDumped: () => void = () => undefined;
		const dumped = new Promise<void>((go) => (bothDumped = go));
		const restic = {
			call: async (op: string, params: unknown, opts?: unknown) => {
				const r = await call(op, params, opts);
				if (op === 'restic.dump') {
					outs.push((params as { outFile: string }).outFile);
					if (outs.length === 2) bothDumped();
					// each waits for the other to be dumped before it is read
					await dumped;
				}
				return r;
			}
		} as AgentLike;
		forgetManifests();
		const deps = {
			db,
			restic,
			a: { call } as AgentLike,
			repo: { id: 'r7', spec: { kind: 'local' as const, path: '/r', password: '' } }
		};
		const [one, two] = await Promise.all([
			partsOfBackup(list, files, deps),
			partsOfBackup(list, files, { ...deps, complete: true })
		]);
		expect([...(one ?? [])]).toEqual(['bbbbbbbb00000004']);
		expect([...(two ?? [])]).toEqual(['bbbbbbbb00000004']);
		expect(new Set(outs).size).toBe(2);
	});

	// review: a backup of a server that names its lists, whose own list is gone, had its parts
	// guessed from the times: another backup's database could be restored with it
	it('guesses no parts for a backup whose named list is missing', async () => {
		forgetManifests();
		const files = 'abababab00000002';
		const list = [
			snap('abababab00000001', '2026-12-04T00:00:00Z', ['files']),
			{
				...snap('acacacac00000001', '2026-12-04T00:10:00Z', ['manifest']),
				paths: [`/${manifestFile('abababab00000001')}`]
			},
			snap(files, '2026-12-05T00:00:00Z', ['files']),
			snap('bbbbbbbb0000000a', '2026-12-05T00:30:00Z', ['db', 'db:y'])
		];
		const deps = {
			db,
			restic: { call } as AgentLike,
			a: { call } as AgentLike,
			repo: { id: 'r8', spec: { kind: 'local' as const, path: '/r', password: '' } }
		};
		await expect(partsOfBackup(list, files, deps)).rejects.toThrow(m.restore_error_parts_lost());
	});

	// review: once the lists before it were let go, a backup whose own list was lost had its parts
	// guessed from the times again; its file snapshot says it has a list
	it('guesses no parts for a backup marked as listed, whatever is left of older lists', async () => {
		forgetManifests();
		const files = 'adadadad00000001';
		const list = [
			snap(files, '2026-12-06T00:00:00Z', ['files', LISTED_TAG]),
			snap('bbbbbbbb0000000b', '2026-12-06T00:30:00Z', ['db', 'db:y'])
		];
		const deps = {
			db,
			restic: { call } as AgentLike,
			a: { call } as AgentLike,
			repo: { id: 'r7', spec: { kind: 'local' as const, path: '/r', password: '' } }
		};
		await expect(partsOfBackup(list, files, deps)).rejects.toBeInstanceOf(PartsLost);
	});

	// review: the snapshots page read the list of every backup at once
	it('reads at most two lists out of the repository at once', async () => {
		forgetManifests();
		const ids = Array.from({ length: 5 }, (_, i) => `a0a0a0a00000000${i}`);
		const list = ids.flatMap((files, i) => [
			snap(files, `2026-12-0${i + 1}T00:00:00Z`, ['files']),
			{
				...snap(`a1a1a1a10000000${i}`, `2026-12-0${i + 1}T00:10:00Z`, ['manifest']),
				paths: [`/${manifestFile(files)}`]
			}
		]);
		world.dumps = Object.fromEntries(
			ids.map((f, i) => [`a1a1a1a10000000${i}`, manifestText(f, [])])
		);
		let open = 0;
		let most = 0;
		let release: () => void = () => undefined;
		const gate = new Promise<void>((go) => (release = go));
		const restic = {
			call: async (op: string, params: unknown, opts?: unknown) => {
				if (op !== 'restic.dump') return call(op, params, opts);
				most = Math.max(most, ++open);
				await gate;
				open--;
				return call(op, params, opts);
			}
		} as AgentLike;
		const deps = {
			db,
			restic,
			a: { call } as AgentLike,
			repo: { id: 'r6', spec: { kind: 'local' as const, path: '/r', password: '' } }
		};
		const all = Promise.all(ids.map((f) => partsOfBackup(list, f, deps)));
		await vi.waitFor(() => expect(open).toBe(2));
		release();
		expect((await all).map((p) => p?.size)).toEqual([0, 0, 0, 0, 0]);
		expect(most).toBe(2);
	});

	// review: the reads waiting had no bound, and one nobody waited for any more stayed in line
	it('lets a few reads wait, refuses more, and drops one whose asker gave up', async () => {
		forgetManifests();
		const n = MANIFEST_READS_WAITING + 4;
		const ids = Array.from({ length: n }, (_, i) => `b0b0b0b0${String(i).padStart(8, '0')}`);
		const list = ids.flatMap((files, i) => [
			snap(files, `2026-11-01T00:${String(i).padStart(2, '0')}:00Z`, ['files']),
			{
				...snap(
					`b1b1b1b1${String(i).padStart(8, '0')}`,
					`2026-11-01T01:${String(i).padStart(2, '0')}:00Z`,
					['manifest']
				),
				paths: [`/${manifestFile(files)}`]
			}
		]);
		world.dumps = Object.fromEntries(
			ids.map((f, i) => [`b1b1b1b1${String(i).padStart(8, '0')}`, manifestText(f, [], 'warning')])
		);
		let release: () => void = () => undefined;
		const gate = new Promise<void>((go) => (release = go));
		const restic = {
			call: async (op: string, params: unknown, opts?: unknown) => {
				if (op === 'restic.dump') await gate;
				return call(op, params, opts);
			}
		} as AgentLike;
		const repo = { id: 'r5', spec: { kind: 'local' as const, path: '/r', password: '' } };
		const deps = { db, restic, a: { call } as AgentLike, repo };
		const gaveUp = new AbortController();
		const running = [0, 1].map((i) => partsOfBackup(list, ids[i], deps));
		const leaving = partsOfBackup(list, ids[2], { ...deps, signal: gaveUp.signal });
		const waiting = ids
			.slice(3, 3 + MANIFEST_READS_WAITING - 1)
			.map((f) => partsOfBackup(list, f, deps));
		gaveUp.abort();
		await expect(leaving).rejects.toThrow();
		const one = partsOfBackup(list, ids[3 + MANIFEST_READS_WAITING - 1], deps);
		await expect(partsOfBackup(list, ids[n - 1], deps)).rejects.toThrow('waiting');
		release();
		await Promise.all([...running, ...waiting, one]);
		// review: the outcome the list names is written down with its parts
		expect(getSetStatus('r5', ids[0], db)).toBe('warning');
	});

	// review: only the first three lists after the file snapshot were read, and a list that could
	// not be read was remembered as missing for as long as the panel ran
	it('finds the list named after the file snapshot among many, and asks again after a failure', async () => {
		forgetManifests();
		const files = 'dddddddd00000001';
		const lists = Array.from({ length: 6 }, (_, i) => ({
			...snap(`eeeeeeee0000000${i}`, `2026-12-03T0${i}:00:00Z`, ['manifest']),
			paths: [`/${manifestFile(i === 5 ? files : `ffffffff0000000${i}`)}`]
		}));
		const list = [
			snap(files, '2026-12-03T00:00:00Z', ['files']),
			snap('bbbbbbbb00000009', '2026-12-03T00:30:00Z', ['db', 'db:y']),
			...lists
		];
		const deps = {
			db,
			restic: { call } as AgentLike,
			a: { call } as AgentLike,
			repo: { id: 'r9', spec: { kind: 'local' as const, path: '/r', password: '' } }
		};
		const dumped: string[] = [];
		world.seen = (op, params) => {
			if (op === 'restic.dump') dumped.push((params as { snapshot: string }).snapshot);
		};
		world.dumps = {};
		// review: a named list that could not be read was replaced by a guess from the times
		await expect(partsOfBackup(list, files, deps)).rejects.toThrow(m.restore_error_parts_lost());
		world.dumps = { eeeeeeee00000005: manifestText(files, ['bbbbbbbb00000009']) };
		expect([...((await partsOfBackup(list, files, deps)) ?? [])]).toEqual(['bbbbbbbb00000009']);
		// straight to its own list, twice: the failed read was not remembered
		expect(dumped).toEqual(['eeeeeeee00000005', 'eeeeeeee00000005']);
		world.seen = null;
	});

	it('finds the file snapshot a Docker snapshot is put back through', () => {
		const whole = (all: ResticSnapshot[], s: ResticSnapshot) =>
			wholeBackupOf(all, s, filesCandidate(all, s, null), null);
		const of = (id: string) =>
			whole(
				snapshots,
				snapshots.find((s) => s.id === id)!
			)?.id ?? null;
		expect(of('stack1')).toBe('files1');
		expect(of('stack2')).toBe('files2');
		// a newer copy of the same data in the same backup is the one a restore would take
		const first = snapshots.find((s) => s.id === 'stack2')!;
		const later = {
			...first,
			id: 'again',
			time: new Date(Date.parse(first.time) + 1000).toISOString()
		};
		expect(whole([later, ...snapshots], first)).toBeNull();
		expect(whole([later, ...snapshots], later)?.id).toBe('files2');
		// without a file snapshot of this server there is nothing to open
		expect(whole([first], first)).toBeNull();
		// review: the list offered a copy through a backup whose own list does not hold it; the
		// restore would have put back another one
		expect(
			wholeBackupOf(snapshots, first, filesCandidate(snapshots, first, null), new Set(['x']))
		).toBeNull();
	});
	it('refuses a backup of a newer panel', () => {
		saved.$client
			.prepare('insert into __drizzle_migrations (hash, created_at) values (?, ?)')
			.run('future', 9_999_999_999_999);
		expect(() => upgradeCopy(saved)).toThrow();
	});
});

describe('a site', () => {
	const release = '/srv/sites/home/releases/1';
	beforeEach(() => {
		saved.insert(site).values(siteRow()).run();
		saved
			.insert(deploy)
			.values(deployRow('site', 'home', release, null))
			.run();
	});

	it('takes the place of the current one, files, record and release', async () => {
		put(`${ROOT}${release}/index.html`, 'from the backup');
		db.insert(site)
			.values(siteRow({ domains: '["new.test"]', spa: true }))
			.run();
		put('/srv/sites/home/releases/2/index.html', 'current');
		await place('site', 'home');
		expect(read(`${release}/index.html`)).toBe('from the backup');
		expect(existsSync(real('/srv/sites/home/releases/2'))).toBe(false);
		expect(getSite('home', db)).toMatchObject({ domains: '["home.test"]', spa: false });
		expect(db.select().from(deploy).all()).toMatchObject([{ releaseDir: release }]);
		// the opened backup itself stays as it was
		expect(read(`${ROOT}${release}/index.html`)).toBe('from the backup');
		expect(leftovers('/srv/sites/home')).toEqual([]);
		expect(listRuns(1, db)[0]).toMatchObject({ kind: 'place:site:home', status: 'ok' });
	});

	// regression: the steps that take a restore back were in memory only; a panel that ended in the
	// middle left the site's folder set aside under another name, and the site gone
	// review: a folder was removed by its path alone: what stood there by then (the old one, back in
	// its place) went with it; the work folder went while old data still waited in it
	it('removes only what the restore made, and nothing while old data waits', async () => {
		put('/srv/sites/home/releases/2/index.html', 'the old one, back in its place');
		put('/var/lib/docker/atc-restore-1/before/shop_data/file', 'old data');
		setSetting(
			'restore_journal',
			{
				item: 'site',
				startedAt: '2026-12-01T00:00:00.000Z',
				steps: [
					{
						label: 'temporary files',
						op: 'remove',
						path: '/var/lib/docker/atc-restore-1',
						keepWhile: ['/var/lib/docker/atc-restore-1/before/shop_data']
					},
					{ label: 'remove copy', op: 'remove', path: '/srv/sites/home/releases/2', id: '1:1' }
				]
			},
			db
		);
		const back = await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(back?.failed[0]).toContain('/srv/sites/home/releases/2');
		expect(read('/srv/sites/home/releases/2/index.html')).toBe('the old one, back in its place');
		expect(read('/var/lib/docker/atc-restore-1/before/shop_data/file')).toBe('old data');
		// the work folder waits while the old data is in it
		const steps = getSetting('restore_journal', db)!.steps;
		setSetting('restore_journal', { ...getSetting('restore_journal', db)!, steps: [steps[0]] }, db);
		expect(
			(await endInterruptedRestore({ db, agent: { call } as AgentLike }))?.failed[0]
		).toContain('atc-restore-1/before/shop_data');
		// once the old data is gone from there, it may go
		rmSync(real('/var/lib/docker/atc-restore-1/before'), { recursive: true });
		expect(await endInterruptedRestore({ db, agent: { call } as AgentLike })).toMatchObject({
			failed: []
		});
		expect(existsSync(real('/var/lib/docker/atc-restore-1'))).toBe(false);
	});

	// review: the release records came back, then the panel ended before the step was written down
	// as done; the next start took the ones that came back for the restore's and deleted them
	it('brings release records back once, even when the end of the step is not on the disk', async () => {
		db.insert(deploy)
			.values([
				deployRow('site', 'home.before-x', '/srv/sites/home/releases/1', 'old111'),
				deployRow('site', 'home', release, 'restored')
			])
			.run();
		setSetting(
			'restore_journal',
			{
				item: 'site',
				startedAt: '2026-12-01T00:00:00.000Z',
				steps: [
					{ label: 'releases', op: 'deploys', kind: 'site', id: 'home', aside: 'home.before-x' }
				]
			},
			db
		);
		const commits = () =>
			db
				.select({ commit: deploy.commit })
				.from(deploy)
				.where(eq(deploy.targetId, 'home'))
				.all()
				.map((r) => r.commit);
		disk.refuse = () => new Error('I/O error');
		try {
			await expect(endInterruptedRestore({ db, agent: { call } as AgentLike })).rejects.toThrow(
				'I/O error'
			);
		} finally {
			disk.refuse = null;
		}
		expect(commits()).toEqual(['old111']);
		// the next start finds the step done with the records it wrote
		expect(getSetting('restore_journal', db)?.steps[0].done).toBe(true);
		await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(commits()).toEqual(['old111']);
	});

	// review: taking a restore back wrote the old values over a record another admin changed since
	it('keeps what was changed in a record after the restore wrote it', async () => {
		db.insert(site)
			.values(siteRow({ name: 'Restored', domains: '["new.test"]' }))
			.run();
		const before = { ...getSite('home', db)!, name: 'Before', domains: '["old.test"]' };
		const wrote = getSite('home', db)!;
		// another admin gives it a new name meanwhile
		db.update(site).set({ name: 'Renamed' }).where(eq(site.id, 'home')).run();
		setSetting(
			'restore_journal',
			{
				item: 'site',
				startedAt: '2026-12-01T00:00:00.000Z',
				steps: [
					{
						label: 'record',
						op: 'row',
						table: 'site',
						id: 'home',
						before,
						wrote: rowHashes(wrote)
					}
				]
			},
			db
		);
		await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(getSite('home', db)).toMatchObject({ name: 'Renamed', domains: '["old.test"]' });
	});

	// review: a record the restore added was deleted when taken back, even after an admin edited it
	it('keeps a record the restore added when it was edited since, and lets go of one that was not', async () => {
		db.insert(site)
			.values(siteRow({ name: 'Restored', domains: '["new.test"]' }))
			.run();
		const wrote = rowHashes(getSite('home', db)!);
		const journal = () =>
			setSetting(
				'restore_journal',
				{
					item: 'site',
					startedAt: '2026-12-01T00:00:00.000Z',
					steps: [{ label: 'record', op: 'row', table: 'site', id: 'home', before: null, wrote }]
				},
				db
			);
		db.update(site).set({ name: 'Renamed' }).where(eq(site.id, 'home')).run();
		journal();
		await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(getSite('home', db)?.name).toBe('Renamed');
		db.update(site).set({ name: 'Restored' }).where(eq(site.id, 'home')).run();
		journal();
		await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(getSite('home', db)).toBeUndefined();
	});

	it('is taken back at the next start when the panel ended in the middle', async () => {
		put(`${ROOT}${release}/index.html`, 'from the backup');
		db.insert(site)
			.values(siteRow({ domains: '["new.test"]' }))
			.run();
		put('/srv/sites/home/releases/2/index.html', 'current');
		// the panel ends while the copy is moved in: the current folder is already set aside
		world.hang = (op, p) =>
			op === 'fs.rename' && (p as { from: string }).from.includes('.restoring-');
		void place('site', 'home').catch(() => undefined);
		await vi.waitFor(() => expect(read('/srv/sites/home/releases/2/index.html')).toBeNull());
		world.hang = null;
		panelStartsAgain();
		expect(getSetting('restore_journal', db)?.steps.map((s) => s.op)).toEqual([
			'caddy',
			'remove',
			'rename',
			'remove'
		]);
		const caddy = vi.fn(() => Promise.resolve());
		const back = await endInterruptedRestore({ db, agent: { call } as AgentLike, caddy });
		expect(back).toEqual({ failed: [], look: [] });
		expect(read('/srv/sites/home/releases/2/index.html')).toBe('current');
		expect(leftovers('/srv/sites/home')).toEqual([]);
		expect(getSite('home', db)).toMatchObject({ domains: '["new.test"]' });
		expect(caddy).toHaveBeenCalledOnce();
		expect(getSetting('restore_journal', db)).toBeUndefined();
		expect(
			db
				.select()
				.from(notificationEvent)
				.all()
				.map((e) => e.kind)
		).toEqual(['restore.interrupted']);
		// a second start has nothing left to do
		expect(await endInterruptedRestore({ db, agent: { call } as AgentLike, caddy })).toBeNull();
	});

	/** The panel ended while the copy was moved in: the current folder is set aside. */
	const cutShort = async () => {
		put(`${ROOT}${release}/index.html`, 'from the backup');
		db.insert(site)
			.values(siteRow({ domains: '["new.test"]' }))
			.run();
		put('/srv/sites/home/releases/2/index.html', 'current');
		world.hang = (op, p) =>
			op === 'fs.rename' && (p as { from: string }).from.includes('.restoring-');
		void place('site', 'home').catch(() => undefined);
		await vi.waitFor(() => expect(read('/srv/sites/home/releases/2/index.html')).toBeNull());
		world.hang = null;
		// the panel starts again: the restore that hung is no more
		panelStartsAgain();
		resetJobs();
	};
	const journalDone = () =>
		getSetting('restore_journal', db)?.steps.map((s) => `${s.op}${s.done ? ' done' : ''}`);

	// regression: the steps taken back were not written down one by one; a second start after a cut
	// first one removed the folder again that the first one had just put back, and the copy aside
	// was gone by then
	it('takes back no step twice when the first try stops in the middle', async () => {
		await cutShort();
		const caddy = vi.fn(() => Promise.resolve());
		// the first try stops after the restored folder went, before the old one is back
		world.fail = (op, p) => op === 'fs.rename' && (p as { from: string }).from.includes('.before-');
		const first = await endInterruptedRestore({ db, agent: { call } as AgentLike, caddy });
		expect(first?.failed).toHaveLength(1);
		expect(journalDone()).toEqual(['caddy', 'remove', 'rename', 'remove done']);
		expect(caddy).not.toHaveBeenCalled();
		world.fail = null;
		expect(await endInterruptedRestore({ db, agent: { call } as AgentLike, caddy })).toEqual({
			failed: [],
			look: []
		});
		expect(read('/srv/sites/home/releases/2/index.html')).toBe('current');
		expect(leftovers('/srv/sites/home')).toEqual([]);
		expect(getSetting('restore_journal', db)).toBeUndefined();
		expect(caddy).toHaveBeenCalledOnce();
	});

	// regression: an agent that did not answer at the start counted as "the folder is not there":
	// every step was skipped, the journal deleted and the restore reported as taken back
	it('keeps the journal while the agent does not answer, and a new restore tries it first', async () => {
		await cutShort();
		world.fail = () => true;
		const caddy = vi.fn(() => Promise.resolve());
		const quiet = await endInterruptedRestore({
			db,
			agent: { call } as AgentLike,
			caddy,
			tell: false
		});
		expect(quiet?.failed).toHaveLength(1);
		expect(journalDone()).toEqual(['caddy', 'remove', 'rename', 'remove']);
		expect(db.select().from(notificationEvent).all()).toEqual([]);
		// a new restore cannot start over a journal it cannot take back
		await expect(place('site', 'home')).rejects.toThrow();
		expect(getSetting('restore_journal', db)?.item).toBe('place:site:home');
		world.fail = null;
		// and takes it back first once the agent answers
		await place('site', 'home');
		expect(read(`${release}/index.html`)).toBe('from the backup');
		expect(leftovers('/srv/sites/home')).toEqual([]);
		expect(getSetting('restore_journal', db)).toBeUndefined();
	});

	// regression: the journal was dropped without waiting for the disk, and the folders set aside
	// were removed right after; a power cut brought the journal back, which took the finished
	// restore back with nothing left to put in its place
	it('removes what was set aside only once the end of the journal is written', async () => {
		put(`${ROOT}${release}/index.html`, 'from the backup');
		db.insert(site).values(siteRow()).run();
		put('/srv/sites/home/releases/2/index.html', 'current');
		const journals: unknown[] = [];
		world.seen = (op, p) => {
			if (
				op === 'fs.delete' &&
				(p as { paths: string[] }).paths.some((x) => x.includes('.before-'))
			)
				journals.push(getSetting('restore_journal', db));
		};
		await place('site', 'home');
		expect(journals).toEqual([undefined]);
	});

	// review: a restore whose end could not be written to the disk still ended as a plain success
	it('ends as not settled when the end of its journal cannot be written', async () => {
		put(`${ROOT}${release}/index.html`, 'from the backup');
		db.insert(site).values(siteRow()).run();
		put('/srv/sites/home/releases/2/index.html', 'current');
		disk.refuse = () =>
			getSetting('restore_journal', db) === undefined ? new Error('I/O error') : null;
		try {
			const lines = await place('site', 'home');
			expect(lines.join('\n')).toContain('I/O error');
		} finally {
			disk.refuse = null;
		}
		const [last] = listRuns(1, db);
		expect(last).toMatchObject({ kind: 'place:site:home', status: 'warning' });
		expect(last.error).toContain('I/O error');
		// what was set aside stays, since the end of the journal is not on the disk
		expect(leftovers('/srv/sites/home')).not.toEqual([]);
	});

	it('does nothing while its domain belongs to another site', async () => {
		put(`${ROOT}${release}/index.html`, 'x');
		db.insert(site)
			.values(siteRow({ id: 'other', name: 'Other' }))
			.run();
		await expect(place('site', 'home')).rejects.toThrow('home.test');
		expect(getSite('home', db)).toBeUndefined();
		expect(existsSync(real('/srv/sites/home'))).toBe(false);
	});

	it('cannot come from an old backup without its files', async () => {
		await expect(place('site', 'home')).rejects.toThrow('1.12.0');
	});

	it('is fetched from Git when the files are missing; a failed fetch changes nothing', async () => {
		const source = JSON.stringify({
			kind: 'git',
			url: 'https://example.com/a.git',
			branch: 'main'
		});
		saved.update(site).set({ source }).run();
		db.insert(site)
			.values(siteRow({ name: 'Current' }))
			.run();
		put('/srv/sites/home/releases/2/index.html', 'current');
		const site_ = vi.fn(() => Promise.resolve(outcome({ status: 'failed', error: 'no route' })));
		await expect(place('site', 'home', { runners: { ...ok, site: site_ } })).rejects.toThrow(
			'no route'
		);
		expect(site_).toHaveBeenCalledOnce();
		expect(read('/srv/sites/home/releases/2/index.html')).toBe('current');
		expect(getSite('home', db)?.name).toBe('Current');
		expect(listRuns(1, db)[0]).toMatchObject({ status: 'failed', error: 'no route' });
	});
});

describe('an app', () => {
	const input = (name: string) => ({
		name,
		nodeVersion: null,
		nodeEnv: 'production',
		source: { kind: 'archive' as const },
		rootDir: '',
		startCommand: '',
		staticDir: '',
		script: 'server.js',
		args: [],
		execMode: 'fork' as const,
		instances: 1,
		env: { TOKEN: name },
		recipe: [],
		sharedPaths: [],
		healthPath: null,
		healthTimeoutMs: 1000,
		healthStatuses: '200-399',
		maxMemory: null,
		diskLimitMb: null
	});
	const release = '/srv/apps/shop/releases/1';
	beforeEach(() => {
		createApp(input('shop'), saved);
		saved
			.update(app)
			.set({ currentRelease: release, envEnc: encryptSecret('{"TOKEN":"saved"}', OTHER_KEY) })
			.run();
		saved
			.insert(deploy)
			.values(deployRow('app', 'shop', release, 'abc123'))
			.run();
		saved
			.insert(site)
			.values(siteRow({ kind: 'app', appId: 'shop', root: null }))
			.run();
		put(`${ROOT}${release}/server.js`, 'saved');
	});

	it('comes back on a free port with its variables, commit and sites', async () => {
		createApp(input('another'), db);
		const start = vi.fn<(typeof ok)['app']>(() => Promise.resolve(outcome()));
		await place('app', 'shop', { runners: { ...ok, app: start } });
		const row = getApp('shop', db)!;
		expect(row.port).toBe(4001);
		expect(decryptSecret(row.envEnc, KEY)).toBe('{"TOKEN":"saved"}');
		expect(start.mock.calls[0].slice(0, 2)).toMatchObject([
			{ id: 'shop' },
			{ kind: 'restore', releaseDir: release }
		]);
		expect(getSite('home', db)?.appId).toBe('shop');
		expect(db.select().from(deploy).all()).toMatchObject([{ commit: 'abc123' }]);
	});

	// quality review 2026-12-26: the table of what a backup covers said so, and nothing did it
	it('comes back with its automatic deploy, and without it when the restore is taken back', async () => {
		const hook = {
			id: 'hook-1',
			targetKind: 'app' as const,
			targetId: 'shop',
			secretEnc: encryptSecret('push-secret', OTHER_KEY),
			githubHookId: 42,
			createdAt: NOW
		};
		saved.insert(deployHook).values(hook).run();
		const fails = { ...ok, app: () => Promise.reject(new Error('does not start')) };
		await expect(place('app', 'shop', { runners: fails })).rejects.toThrow('does not start');
		expect(db.select().from(deployHook).all()).toEqual([]);

		await place('app', 'shop', { runners: ok });
		const [row] = db.select().from(deployHook).all();
		expect(row).toMatchObject({ id: 'hook-1', targetId: 'shop', githubHookId: null });
		expect(decryptSecret(row.secretEnc, KEY)).toBe('push-secret');

		// security review 2026-12-26: turned off on an app that is there, it stays off
		db.delete(deployHook).run();
		await place('app', 'shop', { runners: ok });
		expect(db.select().from(deployHook).all()).toEqual([]);
	});

	it('is the old one again when the restored one does not start', async () => {
		createApp(input('shop'), db);
		db.update(app).set({ name: 'Current', currentRelease: '/srv/apps/shop/releases/9' }).run();
		db.insert(site)
			.values(siteRow({ kind: 'app', appId: 'shop', root: null }))
			.run();
		put('/srv/apps/shop/releases/9/server.js', 'current');
		const kinds: string[] = [];
		const start = (_row: unknown, o: { kind: string }) => {
			kinds.push(o.kind);
			return Promise.resolve(
				o.kind === 'restore' ? outcome({ status: 'failed', error: 'unhealthy' }) : outcome()
			);
		};
		await expect(place('app', 'shop', { runners: { ...ok, app: start } })).rejects.toThrow(
			'unhealthy'
		);
		expect(kinds).toEqual(['restore', 'rollback']);
		expect(read('/srv/apps/shop/releases/9/server.js')).toBe('current');
		expect(existsSync(real(release))).toBe(false);
		expect(getApp('shop', db)?.name).toBe('Current');
		// its site never lost the link
		expect(getSite('home', db)?.appId).toBe('shop');
	});
	// audit 2026-12-23: an app that was broken before the restore could not be started again on its
	// old release either; that step failed for ever, and the journal it kept refused every restore
	it('is put back as it was when it never started, and holds no other restore up', async () => {
		createApp(input('shop'), db);
		db.update(app).set({ name: 'Current', currentRelease: '/srv/apps/shop/releases/9' }).run();
		put('/srv/apps/shop/releases/9/server.js', 'current');
		const broken = () => Promise.resolve(outcome({ status: 'failed', error: 'unhealthy' }));
		const lines: string[] = [];
		saved.$client.close();
		await expect(
			follow(
				restoreItem(run, { kind: 'app', id: 'shop' }, 'admin', {
					runners: { ...ok, app: broken }
				}),
				(l) => lines.push(l)
			)
		).rejects.toThrow('unhealthy');
		expect(lines.join('\n')).toContain('Current was put back as it was, but does not start');
		expect(read('/srv/apps/shop/releases/9/server.js')).toBe('current');
		expect(getApp('shop', db)?.name).toBe('Current');
		expect(getSetting('restore_journal', db)).toBeUndefined();
		expect(pendingRestore(db)).toBeNull();
	});

	it('is left alone by the journal once it was deployed again, or when it was stopped before', async () => {
		createApp(input('shop'), db);
		db.update(app).set({ currentRelease: '/srv/apps/shop/releases/10' }).run();
		const started: string[] = [];
		const runners = {
			...ok,
			app: (_row: unknown, o: { kind: string }) => {
				started.push(o.kind);
				return Promise.resolve(outcome());
			}
		};
		const journal = (step: Record<string, unknown>) => {
			panelStartsAgain();
			setSetting(
				'restore_journal',
				{
					item: 'place:app:shop',
					startedAt: '2026-12-01T00:00:00.000Z',
					steps: [{ label: 'start again', op: 'app-start', app: 'shop', ...step }]
				} as never,
				db
			);
		};
		// the admin deployed release 10 since the restore that remembers release 9
		journal({ release: '/srv/apps/shop/releases/9' });
		expect(await endInterruptedRestore({ db, runners })).toEqual({ failed: [], look: [] });
		journal({ release: '/srv/apps/shop/releases/10', stopped: true });
		expect(await endInterruptedRestore({ db, runners })).toEqual({ failed: [], look: [] });
		expect(started).toEqual([]);
		// the one that ran and is on the release of the journal is started, and named when it fails
		journal({ release: '/srv/apps/shop/releases/10' });
		const broken = () => Promise.resolve(outcome({ status: 'failed', error: 'unhealthy' }));
		expect(await endInterruptedRestore({ db, runners: { ...ok, app: broken } })).toEqual({
			failed: [],
			look: ['shop was put back as it was, but does not start: unhealthy']
		});
		expect(getSetting('restore_journal', db)).toBeUndefined();
	});

	it('lets the admin give up on steps that cannot be taken back', async () => {
		put('/srv/x.before-1/f', 'old');
		put('/srv/x/f', 'somebody else');
		panelStartsAgain();
		setSetting(
			'restore_journal',
			{
				item: 'place:site:home',
				startedAt: '2026-12-01T00:00:00.000Z',
				steps: [
					{ label: 'old folder', op: 'rename', from: '/srv/x.before-1', to: '/srv/x' },
					{ label: 'look at it', op: 'note' }
				]
			} as never,
			db
		);
		const r = await endInterruptedRestore({ db, tell: false });
		expect(r?.failed).toHaveLength(1);
		expect(pendingRestore(db)).toEqual({ item: 'place:site:home', steps: ['old folder'] });
		expect(await dropPendingRestore(db)).toEqual({
			item: 'place:site:home',
			steps: ['old folder']
		});
		expect(pendingRestore(db)).toBeNull();
		// nothing was touched: what was set aside is still there for the admin
		expect(read('/srv/x.before-1/f')).toBe('old');
		expect(await endInterruptedRestore({ db })).toBeNull();
	});

	// review: starting the app again on its old release was only in the restore's memory: after a
	// cut its files came back but nothing ran; its release records were deleted, not set aside
	it('runs the old release again at the next start after a cut, with its release records', async () => {
		createApp(input('shop'), db);
		db.update(app).set({ name: 'Current', currentRelease: '/srv/apps/shop/releases/9' }).run();
		db.insert(deploy)
			.values(deployRow('app', 'shop', '/srv/apps/shop/releases/9', 'old999'))
			.run();
		put('/srv/apps/shop/releases/9/server.js', 'current');
		// the panel ends while the restored release starts
		const hung = (_row: unknown, o: { kind: string }) =>
			o.kind === 'restore' ? new Promise<never>(() => undefined) : Promise.resolve(outcome());
		saved.$client.close();
		void follow(
			restoreItem(run, { kind: 'app', id: 'shop' }, 'admin', { runners: { ...ok, app: hung } }),
			() => undefined
		).catch(() => undefined);
		await vi.waitFor(() =>
			expect(getSetting('restore_journal', db)?.steps.map((s) => s.op)).toContain('deploys')
		);
		await vi.waitFor(() => expect(getApp('shop', db)?.name).not.toBe('Current'));
		panelStartsAgain();
		const started: { kind: string; releaseDir?: string }[] = [];
		const back = await endInterruptedRestore({
			db,
			agent: { call } as AgentLike,
			caddy: () => Promise.resolve(),
			runners: {
				...ok,
				app: (_row, o) => {
					started.push(o);
					return Promise.resolve(outcome());
				}
			}
		});
		expect(back).toEqual({ failed: [], look: [] });
		expect(started).toEqual([
			expect.objectContaining({ kind: 'rollback', releaseDir: '/srv/apps/shop/releases/9' })
		]);
		expect(getApp('shop', db)?.name).toBe('Current');
		expect(read('/srv/apps/shop/releases/9/server.js')).toBe('current');
		expect(db.select({ commit: deploy.commit }).from(deploy).all()).toEqual([{ commit: 'old999' }]);
	});

	// regression: a record was taken back by deleting it and writing it again; the database's
	// foreign keys deleted the app's tasks with it and cut its sites loose
	it('is taken back at the next start without losing its tasks and sites', async () => {
		createApp(input('shop'), db);
		db.insert(site)
			.values(siteRow({ kind: 'app', appId: 'shop', root: null }))
			.run();
		db.insert(task)
			.values({
				id: 'nightly',
				name: 'Nightly',
				command: 'true',
				user: 'atc',
				appId: 'shop',
				cwd: '/tmp',
				schedule: '0 3 * * *',
				createdAt: NOW,
				updatedAt: NOW
			})
			.run();
		const before = { ...getApp('shop', db)!, name: 'Before' };
		setSetting(
			'restore_journal',
			{
				item: 'place:app:shop',
				startedAt: NOW,
				steps: [{ label: 'record', op: 'row', table: 'app', id: 'shop', before }]
			},
			db
		);
		expect(await endInterruptedRestore({ db, agent: { call } as AgentLike })).toEqual({
			failed: [],
			look: []
		});
		expect(getApp('shop', db)?.name).toBe('Before');
		expect(db.select().from(task).all()).toMatchObject([{ id: 'nightly', appId: 'shop' }]);
		expect(getSite('home', db)?.appId).toBe('shop');
	});
});

/** A mail server with two domains, as a panel database holds it. */
const mailOf = (into: Db, key?: string) => {
	const domain = (d: string) => ({
		domain: d,
		dkimKeyEnc: encryptSecret('key', key),
		createdAt: NOW
	});
	const box = (address: string, d: string) => ({
		address,
		domain: d,
		passwordHash: 'h',
		createdAt: NOW
	});
	into
		.insert(mailDomain)
		.values([domain('a.test'), domain('b.test')])
		.run();
	into
		.insert(mailAccount)
		.values([box('ali@a.test', 'a.test'), box('veli@b.test', 'b.test')])
		.run();
	into
		.insert(mailAlias)
		.values({ source: 'info@b.test', domain: 'b.test', target: 'ali@a.test', createdAt: NOW })
		.run();
	const relay = {
		host: 'smtp.x.test',
		port: 587,
		user: 'u',
		passwordEnc: encryptSecret('pw', key)
	};
	setSetting('mail', { hostname: 'mail.a.test', enabled: true, cert: null, relay }, into);
};

/** Made outside any restore: what runs in it is a stranger to the one at work. */
const stranger = new AsyncResource('stranger');
const outside = { run: <T>(work: () => T): T => stranger.runInAsyncScope(work) };

describe('the mail server', () => {
	const dir = () => `${state.root}/data/stacks/atc-mail`;
	beforeEach(() => {
		mail.switched = [];
		mail.during = () => Promise.resolve();
		world.project = 'atc-mail';
		mailOf(saved, OTHER_KEY);
		saved
			.insert(stack)
			.values({ name: 'atc-mail', dir: dir(), createdAt: NOW, updatedAt: NOW })
			.run();
		const source = { kind: 'stack', name: 'atc-mail', volumes: [], databases: [] };
		setSetting('docker_sources_enc', encryptSecret(JSON.stringify([source]), OTHER_KEY), saved);
		put(`${ROOT}${dir()}/compose.yaml`, 'compose of the backup');
	});

	it('comes back with its mailboxes and is started with files of this server', async () => {
		await place('docker', 'stack:atc-mail');
		expect(db.select().from(mailAccount).all()).toHaveLength(2);
		const s = getSetting('mail', db)!;
		expect(s).toMatchObject({ hostname: 'mail.a.test', enabled: true, cert: null });
		expect(decryptSecret(s.relay!.passwordEnc)).toBe('pw');
		expect(mail.switched).toEqual([true]);
	});

	/** What was made on this server after the backup. */
	const since = () => {
		db.insert(mailDomain)
			.values(['a.test', 'new.test'].map((domain) => ({ domain, createdAt: NOW })))
			.run();
		db.insert(mailAccount)
			.values({ address: 'yeni@new.test', domain: 'new.test', passwordHash: 'h', createdAt: NOW })
			.run();
		db.insert(mailAlias)
			.values({ source: 'x@a.test', domain: 'a.test', target: 'yeni@new.test', createdAt: NOW })
			.run();
		setSetting('mail_boxes_left', ['veli@b.test'], db);
	};
	const names = () => [
		listDomains(db).map((d) => d.domain),
		listAccounts(db).map((a) => a.address),
		listAliases(db).map((a) => a.source)
	];

	it('is as it was at the backup: what was made since has no mail in it and goes', async () => {
		since();
		await place('docker', 'stack:atc-mail');
		expect(names()).toEqual([['a.test', 'b.test'], ['ali@a.test', 'veli@b.test'], ['info@b.test']]);
		expect(getSetting('mail_boxes_left', db)).toBeUndefined();
	});

	// regression: the mail of a removed mailbox came back with the volume, and nobody knew of it
	it('goes on deleting what was still to be deleted at the backup', async () => {
		setSetting('mail_boxes_left', ['eski@b.test', 'veli@b.test'], saved);
		await place('docker', 'stack:atc-mail');
		expect(getSetting('mail_boxes_left', db)).toEqual(['eski@b.test']);
	});

	// regression: the restore had ended by then, and the failure was a line of its clean-up
	it('is taken back when the mail server does not start with the files of this server', async () => {
		since();
		const before = names();
		mail.during = () => Promise.reject(new Error('port 25 is taken'));
		await expect(place('docker', 'stack:atc-mail')).rejects.toThrow('port 25 is taken');
		expect(names()).toEqual(before);
	});

	// regression: ended without a fault, it passed for a helper that had done its work
	it('waits until the mail server runs, one that ended is not enough', async () => {
		mail.during = () => {
			world.says = { state: 'exited', status: 'Exited (0) 1 second ago' };
			setTimeout(() => (world.says = null), 300);
			return Promise.resolve();
		};
		await place('docker', 'stack:atc-mail');
		expect(world.says).toBeNull();
	});

	it('is taken back after a cut only when nothing else has the mail server', async () => {
		const cut = (item: string) =>
			setSetting(
				'restore_journal',
				{ item, startedAt: '2026-12-26T00:00:00.000Z', steps: [{ op: 'note', label: 'look' }] },
				db
			);
		const back = () => endInterruptedRestore({ db, agent: { call: state.call } as AgentLike });
		cut('place:docker:stack:atc-mail');
		await holdMail(async () => {
			await expect(outside.run(back)).rejects.toThrow(/geri yükleniyor|being restored/);
		});
		expect(await back()).toMatchObject({ failed: [], look: ['look'] });
		cut('place:docker:stack:other');
		await holdMail(async () => {
			expect(await outside.run(back)).toMatchObject({ look: ['look'] });
		});
	});

	it('lets nobody change a mailbox while it comes back', async () => {
		let said: unknown;
		mail.during = () =>
			new Promise((go) => {
				// from outside the restore, as a request is
				outside.run(() => {
					void removeAccount('ali@a.test', db)
						.catch((e: unknown) => (said = e))
						.finally(() => go(undefined));
				});
			});
		await place('docker', 'stack:atc-mail');
		expect(String(said)).toMatch(/yedekten geri yükleniyor|being restored/);
		expect(names()[1]).toContain('ali@a.test');
	});

	it('gives back what was made since when the restore fails', async () => {
		since();
		const before = names();
		world.failUp = 1;
		await expect(place('docker', 'stack:atc-mail')).rejects.toThrow();
		expect(names()).toEqual(before);
		expect(getSetting('mail_boxes_left', db)).toEqual(['veli@b.test']);
	});

	it('leaves no mailbox behind when it could not be started', async () => {
		world.failUp = 1;
		await expect(place('docker', 'stack:atc-mail')).rejects.toThrow();
		for (const t of [mailDomain, mailAccount, mailAlias, stack])
			expect(db.select().from(t).all()).toEqual([]);
		expect(getSetting('mail', db)).toBeUndefined();
		expect(mail.switched).toEqual([]);
	});
});

describe('a stack', () => {
	const file = (root = '') => `${root}${state.root}/data/stacks/shop/compose.yaml`;
	beforeEach(() => {
		const row = { name: 'shop', dir: dirname(file()), createdAt: NOW, updatedAt: NOW };
		saved.insert(stack).values(row).run();
		const source = {
			kind: 'stack',
			name: 'shop',
			volumes: [{ name: 'shop_data', path: volumeDir('shop_data') }],
			databases: []
		};
		setSetting('docker_sources_enc', encryptSecret(JSON.stringify([source]), OTHER_KEY), saved);
		put(file(ROOT), 'compose of the backup');
	});
	const current = () => {
		db.insert(stack)
			.values({ name: 'shop', dir: dirname(file()), createdAt: NOW, updatedAt: NOW })
			.run();
		put(file(), 'current compose');
		put(`${volumeDir('shop_data')}/file`, 'current data');
		Object.assign(world, { containers: ['shop-web-1'], volumes: ['shop_data'] });
	};

	it('comes back with its volumes', async () => {
		await place('docker', 'stack:shop');
		expect(read(`${volumeDir('shop_data')}/file`)).toBe('volume of the backup');
		expect(read(`${volumeDir('shop_data')}/fresh`)).toBeNull();
		expect(read(file())).toBe('compose of the backup');
		expect(world.containers).toEqual(['shop-web-1']);
		expect(db.select().from(stack).all()).toHaveLength(1);
	});

	// quality review 2026-12-26: Compose makes the volumes of the services it starts and no others.
	// The data of any other was passed over, its last copy deleted, and the restore ended as done
	it('brings back a volume no service of it uses, with the label of the stack', async () => {
		current();
		world.volumes.push('shop_old');
		put(`${volumeDir('shop_old')}/file`, 'current old');
		const names = ['shop_data', 'shop_old'];
		const source = {
			kind: 'stack',
			name: 'shop',
			volumes: names.map((name) => ({ name, path: volumeDir(name) })),
			databases: []
		};
		setSetting('docker_sources_enc', encryptSecret(JSON.stringify([source]), OTHER_KEY), saved);
		await place('docker', 'stack:shop');
		for (const v of names) expect(read(`${volumeDir(v)}/file`)).toBe('volume of the backup');
		expect(world.made).toEqual([{ name: 'shop_old', stack: 'shop' }]);
	});

	it('leaves a volume the backup does not know as it is', async () => {
		current();
		world.volumes.push('shop_new');
		put(`${volumeDir('shop_new')}/file`, 'made after the backup');
		const lines = await place('docker', 'stack:shop');
		expect(read(`${volumeDir('shop_new')}/file`)).toBe('made after the backup');
		expect(lines).toContain('-- volume shop_new is not in the backup: left as it is');
	});

	// a store app restored as a bare stack could no longer be updated from its template
	it('comes back as a store app, with its own template and answers readable here', async () => {
		const tpl = { id: 'wiki', template: '{}', createdAt: NOW, updatedAt: NOW };
		saved.insert(storeTemplate).values(tpl).run();
		saved
			.insert(storeInstall)
			.values({
				stack: 'shop',
				source: 'custom',
				templateId: 'wiki',
				name: 'Wiki',
				color: '#123456',
				version: '1.0.0',
				valuesEnc: encryptSecret('{"A":"b"}', OTHER_KEY),
				siteId: 'gone',
				createdAt: NOW,
				updatedAt: NOW
			})
			.run();
		await place('docker', 'stack:shop');
		const row = db.select().from(storeInstall).get()!;
		expect(row).toMatchObject({ stack: 'shop', templateId: 'wiki', siteId: null });
		expect(decryptSecret(row.valuesEnc)).toBe('{"A":"b"}');
		expect(
			db
				.select()
				.from(storeTemplate)
				.all()
				.map((t) => t.id)
		).toEqual(['wiki']);
	});

	// a restore created the stack from its tags: an image tag that moved on brought another version
	it('comes back with the images it ran, by digest; from its tags when the digest is gone', async () => {
		const pin = `nginx@sha256:${'b'.repeat(64)}`;
		const pinned = (images: Record<string, string>) =>
			setSetting(
				'docker_sources_enc',
				encryptSecret(
					JSON.stringify([
						{
							kind: 'stack',
							name: 'shop',
							volumes: [{ name: 'shop_data', path: volumeDir('shop_data') }],
							databases: [],
							images
						}
					]),
					OTHER_KEY
				),
				saved
			);
		pinned({ web: pin });
		const yaml = 'services:\n  web:\n    image: nginx:1 # web\n';
		put(file(ROOT), yaml);
		const lines = await place('docker', 'stack:shop');
		expect(read(file())).toBe(`services:\n  web:\n    image: ${pin}\n`);
		expect(lines).toContain(`-- images pinned: web ${pin}`);
	});

	describe('when the image of the backup cannot be had', () => {
		const pin = `nginx@sha256:${'c'.repeat(64)}`;
		const yaml = 'services:\n  web:\n    image: nginx:1\n';
		let answer = '';
		beforeEach(() => {
			setSetting(
				'docker_sources_enc',
				encryptSecret(
					JSON.stringify([
						{ kind: 'stack', name: 'shop', volumes: [], databases: [], images: { web: pin } }
					]),
					OTHER_KEY
				),
				saved
			);
			put(file(ROOT), yaml);
			state.call = (op, params, opts) => {
				if (op === 'docker.image.pull') return Promise.reject(new Error(answer));
				return call(op, params, opts);
			};
		});
		const lines: string[] = [];
		const restore = (newerImages: boolean) => {
			saved.$client.close();
			lines.length = 0;
			return follow(
				restoreItem(run, { kind: 'docker', id: 'stack:shop', newerImages }, 'admin', {
					runners: ok
				}),
				(l) => lines.push(l)
			);
		};

		// regression (audit): it went on with whatever the tag pointed to, on any error
		it('ends before anything is stopped', async () => {
			answer = 'manifest unknown';
			await expect(restore(false)).rejects.toThrow(pin);
			expect(world.calls).not.toContain('docker.compose');
		});
		it('takes the image of the tag when that was allowed', async () => {
			answer = 'manifest unknown';
			await restore(true);
			expect(read(file())).toBe(yaml);
			expect(lines.some((l) => l.includes(pin))).toBe(true);
		});
		it('does not take it because the registry did not answer', async () => {
			answer = 'dial tcp: i/o timeout';
			await expect(restore(true)).rejects.toThrow('i/o timeout');
			expect(world.calls).not.toContain('docker.compose');
		});
		it('does not ask the registry for an image that is here', async () => {
			answer = 'dial tcp: i/o timeout';
			const failing = state.call;
			state.call = (op, params, opts) =>
				op === 'docker.images'
					? Promise.resolve({ images: [{ digests: [pin] }] })
					: failing(op, params, opts);
			await restore(false);
			expect(read(file())).toContain(pin);
		});
	});

	// review: the old containers and the volumes set aside were only in the restore's memory: after
	// a cut the next start told the admin to look, and the stack stayed half restored
	it('brings the old containers and their data back at the next start after a cut', async () => {
		current();
		// the panel ends while the new containers start: the old volume waits set aside
		world.hang = (op, p) => op === 'docker.compose' && (p as { verb: string }).verb === 'up';
		void place('docker', 'stack:shop').catch(() => undefined);
		await vi.waitFor(() => expect(world.calls).toContain('docker.compose'));
		await vi.waitFor(() =>
			expect(getSetting('restore_journal', db)?.steps.map((s) => s.op)).toContain('compose-down')
		);
		await vi.waitFor(() =>
			expect(read(`${volumeDir('shop_data')}/file`)).toBe('volume of the backup')
		);
		world.hang = null;
		panelStartsAgain();
		const back = await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(back).toEqual({ failed: [], look: [] });
		expect(read(`${volumeDir('shop_data')}/file`)).toBe('current data');
		expect(read(file())).toBe('current compose');
		expect(world.containers).toEqual(['shop-web-1']);
		expect(getSetting('restore_journal', db)).toBeUndefined();
	});

	// review: a cut while two volumes went back left the old containers made and one volume still
	// waiting; the next start removed that volume first, which the engine refused while they used it
	it('brings the rest of the old data back after a cut in the middle of taking a restore back', async () => {
		current();
		world.volumes = ['shop_data', 'shop_logs'];
		world.inUse = ['shop_data', 'shop_logs'];
		put(`${volumeDir('shop_logs')}/file`, 'logs of the backup');
		const aside = '/var/lib/docker/atc-restore-1/before';
		put(`${aside}/shop_logs/file`, 'current logs');
		setSetting(
			'restore_journal',
			{
				item: 'docker',
				startedAt: NOW,
				steps: [
					{
						label: 'old containers',
						op: 'docker-back',
						name: 'shop',
						volumes: ['shop_data', 'shop_logs'],
						before: { shop_data: volumeDir('shop_data'), shop_logs: volumeDir('shop_logs') },
						// shop_data came back before the cut
						aside: { shop_data: `${aside}/shop_data`, shop_logs: `${aside}/shop_logs` },
						old: { kind: 'stack', name: 'shop', dir: dirname(file()) }
					}
				]
			},
			db
		);
		expect(await endInterruptedRestore({ db, agent: { call } as AgentLike })).toEqual({
			failed: [],
			look: []
		});
		expect(read(`${volumeDir('shop_logs')}/file`)).toBe('current logs');
		expect(read(`${volumeDir('shop_data')}/file`)).toBe('current data');
	});

	it('brings the old data back when the new containers do not start', async () => {
		current();
		world.failUp = 1;
		await expect(place('docker', 'stack:shop')).rejects.toThrow('already allocated');
		expect(read(`${volumeDir('shop_data')}/file`)).toBe('current data');
		expect(read(file())).toBe('current compose');
		expect(world.containers).toEqual(['shop-web-1']);
	});

	it('never deletes the old data while it is nowhere else', async () => {
		current();
		// neither the new nor the old one starts, and the volume cannot be made again
		world.failUp = 1;
		let rollingBack = false;
		state.call = (op, params, opts) => {
			if (op === 'docker.compose' && rollingBack)
				return Promise.reject(new Error('docker is down'));
			const done = call(op, params, opts);
			if (op === 'docker.compose' && (params as { verb: string }).verb === 'up') rollingBack = true;
			return done;
		};
		// nothing of the old one comes back before the new containers are gone: all of it waits
		await expect(place('docker', 'stack:shop')).rejects.toThrow(
			'old containers: waits for new containers'
		);
		// and stays written down where the old data is, for the next start to bring back
		const step = getSetting('restore_journal', db)?.steps.find((s) => s.op === 'docker-back');
		expect(step?.done).toBeUndefined();
		const aside = (step as { aside: Record<string, string> }).aside;
		expect(read(`${aside.shop_data}/file`)).toBe('current data');
	});
});

// review: the old container's variables (passwords, keys) were written into the journal as they
// were, and it was made again from its tag: another image, or none with the registry away
it('makes an old container again with its own image and variables, encrypted in the journal', async () => {
	const created: { image: string; env: Record<string, string> }[] = [];
	world.seen = (op, p) => {
		if (op === 'docker.container.create') created.push(p as (typeof created)[number]);
	};
	const old = journalDefinition({
		kind: 'container',
		name: 'web',
		imageId: 'sha256:abc',
		spec: {
			name: 'web',
			image: 'nginx:1',
			env: { PASSWORD: 's3cret' },
			ports: [],
			volumes: [],
			restartPolicy: 'unless-stopped',
			networks: [],
			memoryBytes: 0,
			nanoCpus: 0
		}
	});
	expect(JSON.stringify(old)).not.toContain('s3cret');
	setSetting(
		'restore_journal',
		{
			item: 'docker',
			startedAt: NOW,
			steps: [
				{
					label: 'old containers',
					op: 'docker-back',
					name: 'web',
					volumes: [],
					before: {},
					aside: {},
					old
				}
			]
		},
		db
	);
	try {
		expect(await endInterruptedRestore({ db, agent: { call } as AgentLike })).toEqual({
			failed: [],
			look: []
		});
	} finally {
		world.seen = null;
	}
	expect(created).toMatchObject([{ image: 'sha256:abc', env: { PASSWORD: 's3cret' } }]);
	expect(world.calls).not.toContain('docker.image.pull');
});

describe('old containers made again', () => {
	const DIGEST = `nginx@sha256:${'d'.repeat(64)}`;
	const web = (extra: { imageId?: string; imageRef?: string }) =>
		journalDefinition({
			kind: 'container',
			name: 'web',
			...extra,
			spec: {
				name: 'web',
				image: 'nginx:1',
				env: {},
				ports: [],
				volumes: [],
				restartPolicy: 'unless-stopped',
				networks: [],
				memoryBytes: 0,
				nanoCpus: 0
			}
		});
	const journal = (old: unknown) =>
		setSetting(
			'restore_journal',
			{
				item: 'docker',
				startedAt: NOW,
				steps: [
					{
						label: 'old containers',
						op: 'docker-back',
						name: 'web',
						volumes: [],
						before: {},
						aside: {},
						old
					}
				]
			} as never,
			db
		);
	const seen = (fn: (op: string, p: unknown) => void) => (world.seen = fn);
	afterEach(() => void (world.seen = null));

	// review: the state was kept per service, so replicas could not be told apart; and after a cut in
	// the middle of making them, the ones not made yet were never made
	it('starts again only the replicas that were running, after making the missing ones', async () => {
		const started: string[] = [];
		const verbs: string[] = [];
		seen((op, p) => {
			const c = p as { id?: string; action?: string; verb?: string };
			if (op === 'docker.container.action' && c.action === 'start') started.push(c.id ?? '');
			if (op === 'docker.compose' && c.verb !== 'config') verbs.push(c.verb ?? '');
		});
		const dir = '/srv/stacks/shop';
		put(`${dir}/compose.yaml`, `services:\n  web:\n    image: nginx:1\n`);
		// cut after the second replica was made, before the first
		Object.assign(world, { containers: ['shop-web-2'], stopped: ['shop-web-2'] });
		journal({ kind: 'stack', name: 'shop', dir, runningContainers: ['shop-web-1'] });
		expect((await endInterruptedRestore({ db, agent: { call } as AgentLike }))?.failed).toEqual([]);
		expect(verbs).toEqual(['create']);
		expect(world.containers.sort()).toEqual(['shop-web-1', 'shop-web-2']);
		expect(started).toEqual(['shop-web-1']);
		expect(world.stopped).toEqual(['shop-web-2']);
	});

	// review: a way of writing a service the line reader does not know left it on its tag; compose's
	// own reading of the pinned file is the check, and nothing is made when it disagrees
	it('makes nothing of a pinned file compose would read with another image', async () => {
		const dir = '/srv/stacks/shop';
		const pin = `shop@sha256:${'3'.repeat(64)}`;
		world.images = [{ id: '3'.repeat(12), tags: [], digests: [pin], size: 1, created: NOW }];
		put(`${dir}/compose.yaml`, `services:\n  web:\n    image: shop:3\n`);
		const made: string[] = [];
		state.call = (op, params, opts) => {
			const c = params as { verb?: string };
			if (op === 'docker.compose' && c.verb === 'config')
				return Promise.resolve({
					ok: true,
					output: JSON.stringify({ services: { web: { image: 'shop:3' } } })
				});
			if (op === 'docker.compose' && c.verb !== 'down') made.push(c.verb ?? '');
			return call(op, params, opts);
		};
		try {
			journal({ kind: 'stack', name: 'shop', dir, images: { web: pin } });
			const failed = (await endInterruptedRestore({ db, agent: { call: state.call } as AgentLike }))
				?.failed;
			expect(failed?.join(' ')).toContain(
				m.restore_error_unpinned({ name: 'shop', services: 'web' })
			);
			expect(made).toEqual([]);
		} finally {
			world.images = [];
		}
	});

	// review: a stack stopped on purpose, or a container stopped by hand, was started by a restore
	// that was taken back; only what ran before starts again
	it('starts again only the services and containers that were running', async () => {
		const started: string[] = [];
		const ups: string[] = [];
		seen((op, p) => {
			const c = p as { id?: string; action?: string; verb?: string };
			if (op === 'docker.container.action' && c.action === 'start') started.push(c.id ?? '');
			if (op === 'docker.compose' && c.verb === 'up') ups.push('up');
		});
		const dir = '/srv/stacks/shop';
		put(`${dir}/compose.yaml`, `services:\n  web:\n    image: nginx:1\n  db:\n    image: pg:1\n`);
		Object.assign(world, {
			containers: ['shop-web-1', 'shop-db-1'],
			services: { 'shop-db-1': 'db' },
			stopped: ['shop-web-1', 'shop-db-1']
		});
		const stack = (running?: string[]) => ({ kind: 'stack', name: 'shop', dir, running });
		const back = () => endInterruptedRestore({ db, agent: { call } as AgentLike });

		journal(stack(['db']));
		expect((await back())?.failed).toEqual([]);
		expect([started, ups]).toEqual([['shop-db-1'], []]);

		started.length = 0;
		journal(stack([]));
		expect((await back())?.failed).toEqual([]);
		expect([started, ups]).toEqual([[], []]);

		// all of them ran: up, which starts them in the order of their dependencies
		journal(stack(['web', 'db']));
		expect((await back())?.failed).toEqual([]);
		expect([started, ups]).toEqual([[], ['up']]);

		// a journal of an earlier version knows nothing of it: everything, as then
		ups.length = 0;
		journal(stack(undefined));
		await back();
		expect(ups).toEqual(['up']);

		world.containers = ['web'];
		journal({ ...web({ imageId: 'sha256:web' }), running: false });
		expect((await back())?.failed).toEqual([]);
		journal({ ...web({ imageId: 'sha256:web' }), running: true });
		expect((await back())?.failed).toEqual([]);
		expect(started).toEqual(['web']);
	});

	// review: an old image gone from the server was replaced by today's image of its tag
	it('brings the very image by digest when its id is gone here', async () => {
		const created: string[] = [];
		const pulled: string[] = [];
		seen((op, p) => {
			const image = (p as { image?: string }).image ?? '';
			if (op === 'docker.container.create') {
				if (image === 'sha256:gone') throw new Error('No such image: sha256:gone');
				created.push(image);
			}
			if (op === 'docker.image.pull') pulled.push(image);
		});
		journal(web({ imageId: 'sha256:gone', imageRef: DIGEST }));
		expect(await endInterruptedRestore({ db, agent: { call } as AgentLike })).toEqual({
			failed: [],
			look: []
		});
		expect(pulled).toEqual([DIGEST]);
		expect(created).toEqual([DIGEST]);
	});
	it('starts no other version when neither the id nor a digest is left', async () => {
		const created: string[] = [];
		seen((op, p) => {
			const image = (p as { image?: string }).image ?? '';
			if (op === 'docker.container.create') {
				if (image === 'sha256:gone') throw new Error('No such image: sha256:gone');
				created.push(image);
			}
		});
		journal(web({ imageId: 'sha256:gone' }));
		const back = await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(back?.failed.join(' ')).toContain(
			m.restore_error_old_image({ name: 'web', image: 'sha256:gone' })
		);
		expect(created).toEqual([]);
		expect(world.calls).not.toContain('docker.image.pull');
	});
	// review: the services of an old stack came back with whatever their tags named by then
	// review: the stack was made from a pinned file put back right after, then `up` from its own
	// file saw another config and made the containers again from the tag; a cut in between left the
	// pinned file in place of the stack's own
	it('makes and starts an old stack with the images its services ran, its own file never changed', async () => {
		const dir = '/srv/stacks/shop';
		const file = `services:\n  web:\n    image: nginx:1\n`;
		put(`${dir}/compose.yaml`, file);
		const ran: string[] = [];
		const own: (string | null)[] = [];
		// review: a file of the user's under the fixed name it had was written over and deleted
		put(`${dir}/.atc-old-images.yaml`, 'mine');
		seen((op, p) => {
			const c = p as { verb: string; file: string };
			if (op !== 'docker.compose' || c.verb === 'down' || c.verb === 'config') return;
			// compose applies the file it is given: the image the containers run is that one's
			ran.push(`${c.verb} ${/image: (\S+)/.exec(read(`${dir}/${c.file}`) ?? '')?.[1]}`);
			own.push(read(`${dir}/compose.yaml`));
		});
		journal({ kind: 'stack', name: 'shop', dir, images: { web: DIGEST } });
		expect((await endInterruptedRestore({ db, agent: { call } as AgentLike }))?.failed).toEqual([]);
		expect(ran).toEqual([`create ${DIGEST}`, `up ${DIGEST}`]);
		expect(new Set(own)).toEqual(new Set([file]));
		expect(read(`${dir}/compose.yaml`)).toBe(file);
		expect(read(`${dir}/.atc-old-images.yaml`)).toBe('mine');
		expect(read(`${dir}/${oldImagesFile({ web: DIGEST })}`)).toBeNull();
	});
	// review: the image id a container names (sha256: and 64 hex) never matched the 12 hex the
	// image list gives: an old stack of images built here was taken for one whose images were gone
	it('makes an old stack of images built here again with them', async () => {
		const dir = '/srv/stacks/shop';
		put(`${dir}/compose.yaml`, `services:\n  web:\n    image: shop-web:1\n`);
		const id = `sha256:${'1'.repeat(64)}`;
		world.images = [
			{ id: '1'.repeat(12), tags: ['shop-web:1'], digests: [], size: 1, created: NOW }
		];
		const ran: string[] = [];
		seen((op, p) => {
			const c = p as { verb: string; file: string };
			if (op === 'docker.compose' && c.verb !== 'down' && c.verb !== 'config')
				ran.push(`${c.verb} ${/image: (\S+)/.exec(read(`${dir}/${c.file}`) ?? '')?.[1]}`);
		});
		journal({ kind: 'stack', name: 'shop', dir, images: { web: id } });
		try {
			expect((await endInterruptedRestore({ db, agent: { call } as AgentLike }))?.failed).toEqual(
				[]
			);
		} finally {
			world.images = [];
		}
		expect(ran).toEqual([`create ${'1'.repeat(12)}`, `up ${'1'.repeat(12)}`]);
		expect(world.calls).not.toContain('docker.image.pull');
	});
	// review: a service whose image came from an anchor kept its tag, and the old stack came back
	// with the tag's new image; one that cannot be pinned is not started at all
	it('makes an old stack with an anchored image again with its own image, or not at all', async () => {
		const dir = '/srv/stacks/shop';
		const pin = `shop@sha256:${'2'.repeat(64)}`;
		world.images = [{ id: '2'.repeat(12), tags: [], digests: [pin], size: 1, created: NOW }];
		const ran: string[] = [];
		seen((op, p) => {
			const c = p as { verb: string; file: string };
			if (op === 'docker.compose' && c.verb !== 'down' && c.verb !== 'config')
				ran.push(`${c.verb} ${/ {4}image: (\S+)/.exec(read(`${dir}/${c.file}`) ?? '')?.[1]}`);
		});
		const base = `x-base: &base\n  image: shop:2\nservices:\n`;
		try {
			put(`${dir}/compose.yaml`, `${base}  web:\n    <<: *base\n`);
			journal({ kind: 'stack', name: 'shop', dir, images: { web: pin } });
			expect((await endInterruptedRestore({ db, agent: { call } as AgentLike }))?.failed).toEqual(
				[]
			);
			expect(ran).toEqual([`create ${pin}`, `up ${pin}`]);
			expect(read(`${dir}/compose.yaml`)).toBe(`${base}  web:\n    <<: *base\n`);

			ran.length = 0;
			world.containers = [];
			put(`${dir}/compose.yaml`, `${base}  web: *base\n`);
			journal({ kind: 'stack', name: 'shop', dir, images: { web: pin } });
			const failed = (await endInterruptedRestore({ db, agent: { call } as AgentLike }))?.failed;
			expect(failed?.join(' ')).toContain(
				m.restore_error_unpinned({ name: 'shop', services: 'web' })
			);
			expect(ran).toEqual([]);
		} finally {
			world.images = [];
		}
	});
	// review: an image built here is named by digest after its build; once its tag moved on, that
	// digest was asked for at a registry that never had it, and the restore ended
	it('finds an image here by its content, whatever its name now', () => {
		const hash = 'e'.repeat(64);
		const images = [
			{ id: 'e'.repeat(12), digests: [`shop-old@sha256:${hash}`] },
			{ id: 'f'.repeat(12), digests: [`nginx@sha256:${'f'.repeat(64)}`] }
		];
		expect(localImage(images, `nginx@sha256:${'f'.repeat(64)}`)).toBe(
			`nginx@sha256:${'f'.repeat(64)}`
		);
		expect(localImage(images, `shop-web@sha256:${hash}`)).toBe('e'.repeat(12));
		expect(localImage(images, `sha256:${hash}`)).toBe('e'.repeat(12));
		expect(localImage(images, `shop-web@sha256:${'a'.repeat(64)}`)).toBeNull();
		expect(localImage(images, 'shop-web:1')).toBeNull();
	});
	it('starts an old stack made before a cut from the same pinned images', async () => {
		const dir = '/srv/stacks/shop';
		put(`${dir}/compose.yaml`, `services:\n  web:\n    image: nginx:1\n`);
		// made before the panel ended: made to the end (compose adds only what is missing), then up
		world.containers = ['shop-web-1'];
		const ran: string[] = [];
		seen((op, p) => {
			const c = p as { verb: string; file: string };
			if (op === 'docker.compose' && c.verb !== 'down' && c.verb !== 'config')
				ran.push(`${c.verb} ${/image: (\S+)/.exec(read(`${dir}/${c.file}`) ?? '')?.[1]}`);
		});
		journal({ kind: 'stack', name: 'shop', dir, images: { web: DIGEST } });
		expect((await endInterruptedRestore({ db, agent: { call } as AgentLike }))?.failed).toEqual([]);
		expect(ran).toEqual([`create ${DIGEST}`, `up ${DIGEST}`]);
	});
});

// review: any failure to look at a database's folder was taken for "not there"
it('ends before anything changes when the folder cannot be looked at', async () => {
	put('/srv/pg/data/PG_VERSION', '16');
	world.fail = (op, p) => op === 'fs.stat' && (p as { path: string }).path === '/srv/pg/data';
	const steps: string[] = [];
	const ctx = {
		a: { call } as AgentLike,
		undo: { add: (label: string) => Promise.resolve(void steps.push(label)) },
		emit: () => undefined
	};
	try {
		await expect(freshFolder(ctx as never, '/srv/pg/data', null)).rejects.toThrow('unavailable');
	} finally {
		world.fail = null;
	}
	expect(steps).toEqual([]);
	expect(read('/srv/pg/data/PG_VERSION')).toBe('16');
});

it('counts a helper that ended well as running, an unhealthy container not', () => {
	const c = (s: string, status: string) => ({ state: s, status });
	expect(settledDown([c('running', 'Up 3 seconds'), c('exited', 'Exited (0) 1 second ago')])).toBe(
		true
	);
	expect(settledDown([c('running', 'Up 3 seconds (health: starting)')])).toBe(false);
	expect(settledDown([c('exited', 'Exited (1) 1 second ago')])).toBe(false);
	expect(settledDown([])).toBe(false);
});

describe('panel data', () => {
	it('brings the settings back and leaves what is not in the backup', async () => {
		setSetting('app_name', 'Saved', saved);
		setSetting('app_name', 'Current', db);
		setSetting('server_note', 'kept', db);
		await place('panel', 'settings');
		const rows = Object.fromEntries(
			db
				.select()
				.from(setting)
				.all()
				.map((r) => [r.key, r.value])
		);
		expect(rows).toMatchObject({ app_name: '"Saved"', server_note: '"kept"' });
	});

	it('runs the daily jobs at the time that came back, without a restart', async () => {
		setSetting('nightly', { maintenance: '01:30', updateCheck: '02:40' }, saved);
		await place('panel', 'settings');
		const job = scheduledTasks().find((t) => t.name === 'maintenance.prune');
		expect(job?.expr).toBe('30 1 * * *');
		unschedule('maintenance.prune');
		unschedule('updates.check');
	});

	it('brings uptime checks back with a fresh state', async () => {
		saved
			.insert(uptimeCheck)
			.values({
				id: 'u1',
				targetKind: 'url',
				targetId: '',
				name: 'Shop',
				url: 'https://shop.test/',
				state: 'down',
				failures: 4,
				createdAt: NOW
			})
			.run();
		await place('panel', 'uptime');
		expect(db.select().from(uptimeCheck).get()).toMatchObject({
			id: 'u1',
			state: 'unknown',
			failures: 0
		});
	});

	// a check or task of the same id was deleted and made again: its history went with it
	it('keeps the history of checks and tasks this server already has', async () => {
		const check = {
			id: 'u1',
			targetKind: 'url' as const,
			targetId: '',
			name: 'Shop',
			url: 'https://shop.test/',
			createdAt: NOW
		};
		saved
			.insert(uptimeCheck)
			.values({ ...check, name: 'Shop (backup)', state: 'down', measuredAt: NOW, lastMs: 900 })
			.run();
		db.insert(uptimeCheck)
			.values({
				...check,
				state: 'up',
				failures: 0,
				measuredAt: '2026-12-20T00:00:00.000Z',
				lastMs: 12
			})
			.run();
		db.insert(uptimeSample).values({ checkId: 'u1', at: NOW, ok: true, ms: 12 }).run();
		const job = {
			id: 'nightly',
			name: 'Nightly',
			command: 'true',
			user: 'atc',
			appId: null,
			cwd: '/tmp',
			schedule: '0 3 * * *',
			createdAt: NOW,
			updatedAt: NOW
		};
		saved
			.insert(task)
			.values({ ...job, command: 'echo restored', collectedUntil: NOW })
			.run();
		db.insert(task)
			.values({ ...job, collectedUntil: '2026-12-02T00:00:00.000Z' })
			.run();
		db.insert(taskRun).values({ taskId: 'nightly', inv: 'i1', ok: true, result: 'success' }).run();
		await place('panel', 'uptime');
		await place('panel', 'tasks');
		expect(db.select().from(uptimeCheck).get()).toMatchObject({
			name: 'Shop (backup)',
			state: 'up',
			// quality review 2026-12-26: from the backup, it made all measured since then a gap
			measuredAt: '2026-12-20T00:00:00.000Z',
			lastMs: 12
		});
		expect(db.select().from(uptimeSample).all()).toHaveLength(1);
		expect(db.select().from(task).get()).toMatchObject({
			command: 'echo restored',
			collectedUntil: '2026-12-02T00:00:00.000Z'
		});
		expect(db.select().from(taskRun).all()).toHaveLength(1);
	});

	// the records stayed changed when the server could not follow them
	it('puts the records back and applies the old state when the server refuses the new one', async () => {
		const vpn = (endpoint: string, key: string) => ({
			enabled: true,
			port: 51820,
			subnet: '10.8.0.0/24',
			endpoint,
			privateKeyEnc: key,
			publicKey: 'PUB',
			dns: false
		});
		setSetting('vpn', vpn('saved.test', encryptSecret('k', OTHER_KEY)), saved);
		saved
			.insert(vpnRule)
			.values({ id: 'r9', kind: 'port', target: '9000/tcp', devices: null, createdAt: NOW })
			.run();
		setSetting('vpn', vpn('here.test', encryptSecret('k')), db);
		db.insert(vpnDevice)
			.values({
				id: 'd1',
				name: 'Here',
				publicKey: 'P',
				pskEnc: encryptSecret('p'),
				address: '10.8.0.2',
				createdAt: NOW
			})
			.run();
		const applied: unknown[] = [];
		state.call = (op, params, opts) => {
			if (op !== 'vpn.apply') return call(op, params, opts);
			applied.push((params as { devices?: unknown[] }).devices);
			return applied.length === 1
				? Promise.reject(new Error('wg: address already in use'))
				: Promise.resolve({ active: true });
		};
		await expect(place('panel', 'vpn')).rejects.toThrow('address already in use');
		expect(getSetting('vpn', db)?.endpoint).toBe('here.test');
		expect(db.select().from(vpnRule).all()).toEqual([]);
		expect(db.select().from(vpnDevice).all()).toMatchObject([{ id: 'd1', name: 'Here' }]);
		// the old state was applied again
		expect(applied).toHaveLength(2);
	});

	it('brings tasks back, but not those of an app this server lacks', async () => {
		const row = (id: string, appId: string | null) => ({
			id,
			name: id,
			command: 'true',
			user: 'atc',
			appId,
			cwd: '/tmp',
			schedule: '0 3 * * *',
			collectedUntil: NOW,
			createdAt: NOW,
			updatedAt: NOW
		});
		// the backup's own app is not needed here: only that this server has no app of that id
		saved.$client.pragma('foreign_keys = OFF');
		saved
			.insert(task)
			.values([row('plain', null), row('of-app', 'gone')])
			.run();
		await place('panel', 'tasks');
		expect(db.select().from(task).all()).toMatchObject([{ id: 'plain', collectedUntil: null }]);
		expect(world.calls).toContain('tasks.sync');
	});

	// review: the steps of the panel's records were only named in the journal; after a power cut
	// the next start told the admin to look instead of putting them back
	it('puts the records of a part back at the next start when the panel ended in the middle', async () => {
		const row = (id: string) => ({
			id,
			name: id,
			command: 'true',
			user: 'atc',
			appId: null,
			cwd: '/tmp',
			schedule: '0 3 * * *',
			collectedUntil: NOW,
			createdAt: NOW,
			updatedAt: NOW
		});
		db.insert(task).values(row('mine')).run();
		saved.insert(task).values(row('backup')).run();
		// the panel ends while systemd is told of the new tasks: the records are already written
		world.hang = (op) => op === 'tasks.sync';
		void place('panel', 'tasks').catch(() => undefined);
		await vi.waitFor(() =>
			expect(
				db
					.select({ id: task.id })
					.from(task)
					.all()
					.map((r) => r.id)
			).toContain('backup')
		);
		world.hang = null;
		panelStartsAgain();
		// written with the records: only the one the restore added
		const step = getSetting('restore_journal', db)?.steps[0];
		expect(step).toMatchObject({ op: 'panel', rows: [{ key: 'backup', before: null }] });
		// review: taking back put the whole table back and deleted what another admin added meanwhile
		db.insert(task).values(row('theirs')).run();
		const back = await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(back).toEqual({ failed: [], look: [] });
		expect(
			db
				.select({ id: task.id })
				.from(task)
				.all()
				.map((r) => r.id)
				.sort()
		).toEqual(['mine', 'theirs']);
		expect(getSetting('restore_journal', db)).toBeUndefined();
	});

	// review: the step was marked done with the records, before systemd heard of them: a failure
	// there was not taken back at the next start. And a task the restore added that an admin edited
	// since went with the rest
	it('takes a part back until the server follows it, and keeps an added record edited since', async () => {
		const row = (id: string) => ({
			id,
			name: id,
			command: 'true',
			user: 'atc',
			appId: null,
			cwd: '/tmp',
			schedule: '0 3 * * *',
			collectedUntil: NOW,
			createdAt: NOW,
			updatedAt: NOW
		});
		saved
			.insert(task)
			.values([row('added'), row('edited')])
			.run();
		world.hang = (op) => op === 'tasks.sync';
		void place('panel', 'tasks').catch(() => undefined);
		await vi.waitFor(() => expect(db.select().from(task).all()).toHaveLength(2));
		world.hang = null;
		panelStartsAgain();
		db.update(task).set({ schedule: '0 4 * * *' }).where(eq(task.id, 'edited')).run();
		// systemd does not answer while it is taken back: the step stays to do
		let syncs = 0;
		world.fail = (op) => op === 'tasks.sync' && syncs++ === 0;
		try {
			const first = await endInterruptedRestore({ db, agent: { call } as AgentLike });
			expect(first?.failed).toHaveLength(1);
		} finally {
			world.fail = null;
		}
		expect(getSetting('restore_journal', db)?.steps[0].done).toBeFalsy();
		const back = await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(back?.failed).toEqual([]);
		expect(db.select({ id: task.id, schedule: task.schedule }).from(task).all()).toEqual([
			{ id: 'edited', schedule: '0 4 * * *' }
		]);
		expect(getSetting('restore_journal', db)).toBeUndefined();
	});

	it('brings the VPN back without the rules that could lock the admin out', async () => {
		setSetting(
			'vpn',
			{
				enabled: true,
				port: 51820,
				subnet: '10.8.0.0/24',
				endpoint: 'vpn.test',
				privateKeyEnc: encryptSecret('server-key', OTHER_KEY),
				publicKey: 'PUB',
				dns: false
			},
			saved
		);
		saved
			.insert(vpnDevice)
			.values({
				id: 'd1',
				name: 'Phone',
				publicKey: 'P1',
				pskEnc: encryptSecret('psk', OTHER_KEY),
				address: '10.8.0.2',
				createdAt: NOW
			})
			.run();
		saved
			.insert(vpnRule)
			.values([
				{ id: 'r1', kind: 'ssh', target: 'ssh', devices: null, createdAt: NOW },
				{ id: 'r2', kind: 'panel', target: 'panel', devices: null, createdAt: NOW },
				{ id: 'r3', kind: 'port', target: '8080/tcp', devices: '["d1","gone"]', createdAt: NOW }
			])
			.run();
		await place('panel', 'vpn');
		expect(decryptSecret(getSetting('vpn', db)!.privateKeyEnc)).toBe('server-key');
		expect(decryptSecret(db.select().from(vpnDevice).get()!.pskEnc)).toBe('psk');
		expect(db.select().from(vpnRule).all()).toMatchObject([{ id: 'r3', devices: '["d1"]' }]);
	});

	it('brings the DNS provider and the certificates of the sites here back, readable', async () => {
		db.insert(site)
			.values(siteRow({ domains: '["*.shop.test"]', tls: 'auto', enabled: true }))
			.run();
		setSetting(
			'dns_provider',
			{ kind: 'cloudflare', tokenEnc: encryptSecret('cf', OTHER_KEY), zones: [], checkedAt: NOW },
			saved
		);
		saved
			.insert(dnsCert)
			.values([
				{ name: '*.shop.test', keyEnc: encryptSecret('key', OTHER_KEY), createdAt: NOW },
				{ name: '*.elsewhere.test', keyEnc: encryptSecret('key', OTHER_KEY), createdAt: NOW }
			])
			.run();
		await place('panel', 'dns');
		expect(decryptSecret(getSetting('dns_provider', db)!.tokenEnc)).toBe('cf');
		const certs = db.select().from(dnsCert).all();
		expect(certs.map((c) => c.name)).toEqual(['*.shop.test']);
		expect(decryptSecret(certs[0].keyEnc!)).toBe('key');
	});

	it('brings mailboxes back, and keeps the key the DNS record of a domain is about', async () => {
		mailOf(saved, OTHER_KEY);
		db.insert(mailDomain)
			.values({ domain: 'a.test', dkimKeyEnc: encryptSecret('key here'), createdAt: NOW })
			.run();
		// here the address became an alias since, and another mailbox was made
		db.insert(mailAlias)
			.values({ source: 'ali@a.test', domain: 'a.test', target: 'b@c.test', createdAt: NOW })
			.run();
		db.insert(mailAccount)
			.values({ address: 'new@a.test', domain: 'a.test', passwordHash: 'h', createdAt: NOW })
			.run();
		await place('panel', 'mail');
		const key = (d: string) =>
			decryptSecret(
				db.select().from(mailDomain).where(eq(mailDomain.domain, d)).get()!.dkimKeyEnc!
			);
		expect([key('a.test'), key('b.test')]).toEqual(['key here', 'key']);
		expect(
			db
				.select()
				.from(mailAccount)
				.all()
				.map((a) => a.address)
				.sort()
		).toEqual(['ali@a.test', 'new@a.test', 'veli@b.test']);
		expect(
			db
				.select()
				.from(mailAlias)
				.all()
				.map((a) => a.source)
		).toEqual(['info@b.test']);
		// no mail server is set up here: the mailboxes wait for one
		expect(getSetting('mail', db)).toBeUndefined();
	});

	it('leaves the sending service alone when the records of the backup have none', async () => {
		mailOf(saved, OTHER_KEY);
		setSetting('mail', { ...getSetting('mail', saved)!, relay: null }, saved);
		const relay = { host: 'smtp.y.test', port: 587, user: 'u', passwordEnc: encryptSecret('p') };
		setSetting('mail', { hostname: 'mx.here.test', enabled: false, cert: null, relay }, db);
		await place('panel', 'mail');
		expect(getSetting('mail', db)).toMatchObject({ hostname: 'mx.here.test', relay });
	});

	it('brings own store templates back with their sources', async () => {
		db.insert(storeTemplate)
			.values({ id: 'kept', template: '{}', createdAt: NOW, updatedAt: NOW })
			.run();
		saved
			.insert(storeTemplate)
			.values({ id: 'wiki', template: '{}', source: '{"x":1}', createdAt: NOW, updatedAt: NOW })
			.run();
		await place('panel', 'templates');
		expect(
			db
				.select()
				.from(storeTemplate)
				.all()
				.map((t) => [t.id, t.source])
		).toEqual([
			['kept', null],
			['wiki', '{"x":1}']
		]);
	});
});

describe('the whole server', () => {
	it('puts what others need first and settings of the server nowhere', () => {
		const items = [
			{ kind: 'panel' as const, id: 'tasks' },
			{ kind: 'site' as const, id: 'a' },
			{ kind: 'panel' as const, id: 'dns' },
			{ kind: 'app' as const, id: 'b' },
			{ kind: 'docker' as const, id: 'c' },
			{ kind: 'panel' as const, id: 'git' },
			{ kind: 'database' as const, id: 'd' },
			{ kind: 'site' as const, id: 'e' }
		];
		expect(inOrder(items).map((i) => i.id)).toEqual([
			'git',
			'd',
			'c',
			'b',
			'a',
			'e',
			'dns',
			'tasks'
		]);
	});

	// regression: a restore of many items listed the repository's snapshots once per item
	it('reads the snapshot list once for all the items', async () => {
		const listed = snapshotsOnce(run, {});
		const first = await listed();
		await listed();
		expect(first.map((s) => s.id)).toContain('files1');
		expect(world.calls.filter((c) => c === 'restic.snapshot-list')).toHaveLength(1);
	});

	it('goes on after an item that fails and names it at the end', async () => {
		const release = '/srv/sites/home/releases/1';
		put(`${ROOT}${release}/index.html`, 'from the backup');
		saved.insert(site).values(siteRow()).run();
		saved
			.insert(deploy)
			.values(deployRow('site', 'home', release, null))
			.run();
		// the files of this one are not in the backup
		saved
			.insert(site)
			.values(siteRow({ id: 'bare', name: 'Bare', domains: '["bare.test"]' }))
			.run();
		saved
			.insert(deploy)
			.values(deployRow('site', 'bare', '/srv/sites/bare/releases/1', null))
			.run();
		saved.$client.close();
		const lines: string[] = [];
		const items = [
			{ kind: 'site' as const, id: 'bare', name: 'Bare' },
			{ kind: 'site' as const, id: 'home', name: 'Home' }
		];
		await expect(
			follow(restoreAll(run, items, 'admin', { runners: ok }), (l) => lines.push(l))
		).rejects.toThrow(/Bare: .*1\.12\.0/);
		expect(read(`${release}/index.html`)).toBe('from the backup');
		expect(getSite('bare', db)).toBeUndefined();
		expect(lines).toContain('== 1/2 Bare');
		expect(lines).toContain('== 2/2 Home');
		expect(
			listRuns(3, db)
				.filter((r) => r.kind.startsWith('place:'))
				.map((r) => [r.kind, r.status])
		).toEqual(
			expect.arrayContaining([
				['place:site:home', 'ok'],
				['place:site:bare', 'failed']
			])
		);
	});
});
