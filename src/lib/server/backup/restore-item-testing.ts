// What the tests of the restore of one item share: a server in a folder (the file operations are real,
// Docker is a list), a database with one backup run and the panel's modules that look at them. A test
// imports this file first: it stands in for modules the others load.
import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	readlinkSync,
	renameSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { afterEach, beforeEach, vi } from 'vitest';
import type { OpParams, ResticSnapshot } from '#lib/shared/agent/ops.js';
import { createDb, runMigrations, type Db } from '#lib/server/db/index.js';
import { addRepo } from './backup-repos.js';
import type { BackupRunRow } from '#lib/server/backup/backup-types.js';
import { forgetRunningRestore } from './restore-journal.js';
import { resetTurns } from '#lib/server/platform/turns.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { backupRun, mailAccount, mailAlias, mailDomain, site } from '#lib/server/db/schema.js';
import type { DeployOutcome } from '#lib/server/apps/deploy-context.js';
import { follow, resetJobs, startJob } from '#lib/server/platform/jobs.js';
import { resetPathClaims } from '#lib/server/apps/path-claims.js';
import { restoreItem } from './restore-item.js';
import { setSetting } from '#lib/server/settings.js';
import { testDb } from '#lib/server/db/db-testing.js';

export const KEY = Buffer.alloc(32, 7).toString('base64');
export const OTHER_KEY = Buffer.alloc(32, 9).toString('base64');
export type State = {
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
vi.mock('#lib/server/agent/client.js', () => {
	const agent = {
		call: (op: string, params: unknown, opts?: unknown) => state.call(op, params, opts)
	};
	return { agent };
});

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

/**
 * What `docker compose config` makes of a file, for the files of these tests: the image of each
 * service, its own line or the one of the anchor it merges (`<<: *name`); quoted names too.
 */
export function resolve(yaml: string): string {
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
export const world = {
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
	/** Where a path really is, and the paths somebody else may lead elsewhere. */
	leads: {} as Record<string, string>,
	loose: [] as string[],
	/** Looks at each call before it runs. */
	seen: null as null | ((op: string, params: unknown) => void)
};
export const real = (p: string) => (p.startsWith(state.root) ? p : `${state.root}/disk${p}`);
export const put = (path: string, text: string) => {
	mkdirSync(dirname(real(path)), { recursive: true });
	writeFileSync(real(path), text);
};
export const read = (path: string) =>
	existsSync(real(path)) ? readFileSync(real(path), 'utf8') : null;
export const volumeDir = (v: string) => `/var/lib/docker/volumes/${v}/_data`;

export async function call(op: string, params: unknown, opts?: unknown): Promise<unknown> {
	await Promise.resolve();
	if (world.hang?.(op, params)) return new Promise(() => undefined);
	if (world.fail?.(op, params)) throw new AgentError('internal', 'agent socket unavailable');
	world.seen?.(op, params);
	world.calls.push(op);
	switch (op) {
		case 'walls.status':
			return { state: 'on' };
		case 'fs.realpath':
			return {
				paths: (params as { paths: string[] }).paths.map((p) => world.leads[p] ?? p),
				loose: world.loose
			};
		case 'fs.stat': {
			const path = real((params as { path: string }).path);
			const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
			if (!st) throw new AgentError('not_found', 'not found');
			return {
				id: `${st.dev}:${st.ino}`,
				type: st.isSymbolicLink() ? 'symlink' : st.isDirectory() ? 'directory' : 'file',
				...(st.isSymbolicLink() ? { target: readlinkSync(path) } : {})
			};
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
			// as the agent: the folder it goes into is not made on the way
			if (!existsSync(dirname(real(p.to))))
				throw new AgentError('not_found', `${dirname(p.to)}: not found`);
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
		case 'firewall.status':
			return { sshPorts: [22] };
		default:
			return {};
	}
}

export const snap = (
	id: string,
	time: string,
	tags: string[],
	paths: string[] = [],
	hostname = 'me'
) => ({ id, shortId: id, time, tags, hostname, paths, summary: null }) as ResticSnapshot;
export const snapshots = [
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

export const ROOT = '/opened';
export let db: Db;
export let saved: Db;
export let run: BackupRunRow;
export const NOW = '2026-12-01T00:00:00.000Z';
export const siteRow = (
	patch: Partial<typeof site.$inferInsert> = {}
): typeof site.$inferInsert => ({
	id: 'home',
	name: 'Home',
	domains: '["home.test"]',
	kind: 'static',
	root: '/srv/sites/home/current',
	createdAt: NOW,
	updatedAt: NOW,
	...patch
});
export const deployRow = (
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
export const outcome = (patch: Partial<DeployOutcome> = {}): DeployOutcome => ({
	id: 1,
	status: 'ok',
	releaseDir: null,
	commit: null,
	error: null,
	...patch
});

/** Whatever hung in the panel that ended runs no more. */
export const panelStartsAgain = () => {
	resetPathClaims();
	forgetRunningRestore();
	resetTurns();
};

beforeEach(() => {
	resetPathClaims();
	state.root = mkdtempSync(join(tmpdir(), 'atc-place-'));
	// what the installer makes, and nothing else: a new server never had a stack
	for (const dir of ['/srv/apps', '/srv/sites']) mkdirSync(real(dir), { recursive: true });
	state.call = call;
	db = testDb();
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
	world.leads = {};
	world.loose = [];
	resetJobs();
	rmSync(state.root, { recursive: true, force: true });
});

export const ok = { app: () => Promise.resolve(outcome()), site: () => Promise.resolve(outcome()) };
export async function place(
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
export const leftovers = (dir: string) =>
	readdirSync(real(dirname(dir))).filter((f) => /\.(restoring|before)-/.test(f));

/** A mail server with two domains, as a panel database holds it. */
export const mailOf = (into: Db, key?: string) => {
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

// (what is hoisted cannot be exported where it is made)
export { state, disk, mail };
