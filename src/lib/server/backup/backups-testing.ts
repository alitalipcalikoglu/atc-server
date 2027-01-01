// What the tests of the backups share: an agent that keeps the snapshots it is asked for, and stand-ins
// for the folder of the panel, the disk and its room. A test imports this file first.
import { vi } from 'vitest';
import { hostname } from 'node:os';
import { createDb } from '#lib/server/db/index.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';
import { database } from '#lib/server/db/schema.js';
import type { Job } from '#lib/server/platform/jobs.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { runBackup as runWith } from '#lib/server/backup/backups.js';
import { isOriginTag } from '#lib/backups.js';
import type { AgentLike } from '#lib/server/agent/client.js';

vi.mock('#lib/server/config.js', async () => {
	const actual =
		await vi.importActual<typeof import('#lib/server/config.js')>('#lib/server/config.js');
	return {
		config: {
			...actual.config,
			APP_KEY: Buffer.alloc(32, 7).toString('base64'),
			DATA_DIR: '/var/lib/atc-test'
		}
	};
});

// what is put on the disk, in order with the agent's calls
const order = vi.hoisted(() => [] as string[]);
/** A disk without room for a backup: `refuse` names the paths that lie on it. */
const room = vi.hoisted(() => ({ refuse: null as null | ((paths: string[]) => boolean) }));
vi.mock('#lib/server/platform/room.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/platform/room.js')>()),
	needRoom: (...paths: string[]) =>
		room.refuse?.(paths) ? Promise.reject(new Error('no space left')) : Promise.resolve()
}));
vi.mock('#lib/server/db/durable.js', () => ({
	onDisk: () => {
		order.push('disk');
		return Promise.resolve();
	}
}));

export const repo = {
	kind: 'local' as const,
	path: '/srv/backups/restic',
	password: 'secret-password'
};
/** With a stand-in for the copy of the panel's database: here it lies in memory. */
export const runBackup: typeof runWith = (trigger, deps) =>
	runWith(trigger, { copyPanel: () => Promise.resolve('/copy'), ...deps });
export const done = (job: Job) =>
	new Promise<Job>((r) => {
		const t = setInterval(() => {
			if (job.status !== 'running') {
				clearInterval(t);
				r(job);
			}
		}, 5);
	});

/** What a snapshot id of the fake says of its part after its first 16: the tags, in hex. */
export const snapOf = (tags: readonly string[]): string =>
	Buffer.from(`${tags.join('-')}snap`)
		.toString('hex')
		.slice(0, 48)
		.padEnd(16, '0');
/** What the fakes of one test made, as `restic snapshots` lists it. */
export const made = new WeakMap<object, ResticSnapshot[]>();
export let madeCount = 0;
export function fakeAgent(
	calls: { op: string; params: unknown }[],
	fail: Set<string> = new Set(),
	/** A database part comes back with a warning (restic wrote to stderr). */
	dbWarns = true
): AgentLike {
	return {
		async call(op, params, o) {
			await Promise.resolve();
			// the tag of the server is on every snapshot alike: kept on what is made, left out of what
			// a test reads of the calls (backup-owner.spec.ts has the tests of it)
			const asked = params as { tags?: string[] };
			calls.push({
				op,
				params: asked.tags ? { ...asked, tags: asked.tags.filter((t) => !isOriginTag(t)) } : params
			});
			if (fail.has(op)) throw new Error(`${op} boom`);
			switch (op) {
				case 'restic.init':
					return { ok: true, id: 'x', existed: false } as never;
				case 'restic.backup': {
					const p = params as { tags: string[]; paths: string[]; stdinFilename?: string };
					const list = made.get(calls) ?? [];
					made.set(calls, list);
					// hex like restic's own: new in its first 16 (a short id tells snapshots apart, as
					// restic's random ones do), then which part it is (the tags spelled in hex)
					const id = `${(madeCount++).toString(16).padStart(16, '0')}${snapOf(p.tags.filter((t) => !isOriginTag(t)))}`;
					list.push({
						id,
						shortId: id.slice(0, 8),
						time: new Date(Date.now() + madeCount).toISOString(),
						hostname: hostname(),
						paths: p.stdinFilename ? [`/${p.stdinFilename}`] : p.paths,
						tags: p.tags,
						summary: null
					});
					return {
						ok: true,
						snapshotId: id,
						filesNew: 1,
						filesChanged: 0,
						filesUnmodified: 0,
						dataAdded: 5,
						totalBytesProcessed: 100,
						totalFilesProcessed: 3,
						durationSec: 1,
						warnings: dbWarns && p.tags.includes('db') ? ['x'] : []
					} as never;
				}
				case 'restic.snapshot-list': {
					const tags = (params as { tags?: string[] }).tags ?? [];
					const all = [...(made.get(calls) ?? [])]
						.reverse()
						.filter((s) => tags.every((t) => s.tags.includes(t)));
					for (let i = 0; i < all.length; i += 500)
						o?.onEvent?.('progress', { snapshots: all.slice(i, i + 500) });
					return { count: all.length } as never;
				}
				case 'restic.forget-snapshots':
					made.set(
						calls,
						(made.get(calls) ?? []).filter(
							(s) => !(params as { snapshots: string[] }).snapshots.includes(s.id)
						)
					);
					return {
						ok: true,
						removed: (params as { snapshots: string[] }).snapshots.length
					} as never;
				case 'fs.du':
					return { bytes: 2048, files: 3 } as never;
				case 'sqlite.copies':
					return { files: [] } as never;
				case 'firewall.status':
				case 'fail2ban.status':
					return { installed: false } as never;
				case 'ssh.config':
					return { port: 22, permitRootLogin: 'no', passwordAuthentication: false } as never;
				case 'users.list':
					return { users: [] } as never;
				case 'users.groups':
					return { groups: [] } as never;
				case 'system.settings':
					return {
						timezone: 'Etc/UTC',
						swap: { totalBytes: 0 },
						autoUpdates: { installed: false }
					} as never;
				case 'docker.exec':
					o?.onEvent?.('log', { stream: 'out', line: 'done' });
					return { exitCode: 0 } as never;
				default:
					return { ok: true } as never;
			}
		}
	};
}

export const addDatabase = (db: ReturnType<typeof createDb>) =>
	db
		.insert(database)
		.values({
			id: 'db1',
			name: 'shop',
			engine: 'postgres',
			version: '18',
			image: 'postgres:18',
			containerName: 'atc-db-db1',
			volume: 'atc-db-db1',
			port: 5001,
			dbName: 'shop',
			dbUser: 'shop',
			passwordEnc: encryptSecret('pw'),
			rootPasswordEnc: null,
			status: 'running',
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString()
		} as never)
		.returning()
		.get();

// (what is hoisted cannot be exported where it is made)
export { order, room };
