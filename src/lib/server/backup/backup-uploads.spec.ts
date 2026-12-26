import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

vi.mock('#lib/server/config.js', async () => {
	const actual =
		await vi.importActual<typeof import('#lib/server/config.js')>('#lib/server/config.js');
	return { config: { ...actual.config, APP_KEY: Buffer.alloc(32, 7).toString('base64') } };
});

import { createDb, MIGRATIONS_FOLDER, type Db } from '#lib/server/db/index.js';
import { remoteDiskOf, uploadsLeft, uploadTiming } from './backup-uploads.js';
import { saveRemoteDisk } from '#lib/server/host/remote-disks.js';
import { evaluateUploads, resetUploads, UPLOADS_STUCK_MS } from '#lib/server/notify/rules.js';
import { openEvents } from '#lib/server/notify/events.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { eq } from 'drizzle-orm';
import { backupRepo, backupRun } from '#lib/server/db/schema.js';
import { addRepo } from './backup-repos.js';
import { allBackupsHere, staleAway } from './backup-view.js';

let db: Db;
beforeEach(() => {
	db = createDb(':memory:');
	migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
	resetUploads();
});
afterEach(() => db.$client.close());

const nas = {
	kind: 'sftp' as const,
	name: 'nas',
	readOnly: false,
	uid: 0,
	gid: 0,
	host: 'nas.example.com',
	port: 22,
	user: 'backup',
	path: '/srv',
	password: 'x',
	privateKey: ''
};

/** An agent whose remote disk says these numbers of waiting files, one per look, the last for ever. */
function disk(pending: number[], state = 'connected'): AgentLike & { looks: number } {
	const self = {
		looks: 0,
		call: (op: string) => {
			if (op !== 'remotedisk.status') return Promise.reject(new Error(op));
			const now = pending[Math.min(self.looks++, pending.length - 1)];
			return Promise.resolve({
				disks: [
					{
						name: 'nas',
						state,
						totalBytes: null,
						usedBytes: null,
						availableBytes: null,
						pending: now,
						error: null
					}
				]
			});
		}
	};
	return self as unknown as AgentLike & { looks: number };
}

/** A clock that moves only when the wait is called. */
function clock() {
	let t = 0;
	return {
		now: () => t,
		wait: (ms: number) => {
			t += ms;
			return Promise.resolve();
		}
	};
}
const run = (a: AgentLike, lines: string[] = []) => ({
	a,
	signal: new AbortController().signal,
	emit: (line: string) => lines.push(line),
	...clock()
});

// audit 2026-12-23: a backup to a remote disk was "successful" when restic ended, with its packs
// still in the cache of the mount on this server
describe('a repository on a remote disk', () => {
	it('is told from one on a disk of the server by where it is mounted', () => {
		saveRemoteDisk(nas as never, db);
		const local = { kind: 'local' as const, password: 'x' };
		expect(remoteDiskOf({ ...local, path: '/mnt/nas/atc', mount: '/mnt/nas' }, db)).toBe('nas');
		expect(remoteDiskOf({ ...local, path: '/mnt/usb/atc', mount: '/mnt/usb' }, db)).toBeNull();
		expect(remoteDiskOf({ ...local, path: '/var/backups/atc-restic' }, db)).toBeNull();
	});

	it('has the backup when nothing waits any more', async () => {
		const lines: string[] = [];
		const a = disk([5, 3, 1, 0]);
		expect(await uploadsLeft('nas', run(a, lines))).toBe(0);
		expect(a.looks).toBe(4);
		expect(lines).toEqual(['waiting for the remote disk: 5 files still to upload']);
	});

	it('does not have it when no file goes through for the time allowed, and says how many', async () => {
		const a = disk([7, 4, 4]);
		expect(await uploadsLeft('nas', run(a))).toBe(4);
		// it asked for as long as the limit, from the last file that went through
		expect(a.looks).toBe(2 + uploadTiming.stallMs / uploadTiming.lookMs);
	});

	it('goes on waiting while files go through, but not for ever', async () => {
		let n = 1_000_000;
		const a = {
			call: () => Promise.resolve({ disks: [{ name: 'nas', state: 'connected', pending: n-- }] })
		};
		const left = await uploadsLeft('nas', run(a as unknown as AgentLike));
		expect(left).toBe(1_000_000 - uploadTiming.maxMs / uploadTiming.lookMs);
	});

	it('counts a disk that cannot be asked, or is not connected, as waiting', async () => {
		expect(await uploadsLeft('nas', run(disk([0], 'unreachable')))).toBe(1);
		const dead = { call: () => Promise.reject(new Error('no agent')) } as unknown as AgentLike;
		expect(await uploadsLeft('nas', run(dead))).toBe(1);
		// audit 2026-12-26: connected, but its cache could not be read: that is not "nothing waits"
		const unknown = {
			call: () => Promise.resolve({ disks: [{ name: 'nas', state: 'connected', pending: null }] })
		};
		expect(await uploadsLeft('nas', run(unknown as unknown as AgentLike))).toBe(1);
	});

	it('stops waiting when the backup is stopped', async () => {
		const stop = new AbortController();
		const a = disk([3]);
		const waiting = uploadsLeft('nas', {
			a,
			signal: stop.signal,
			emit: () => undefined,
			wait: () => {
				stop.abort(new Error('stopped'));
				return Promise.resolve();
			}
		});
		await expect(waiting).rejects.toThrow('stopped');
	});
});

// audit 2026-12-23: the rules read the disks without what waits; an upload that never ended was
// told to nobody
describe('files that wait for a remote disk', () => {
	const t0 = new Date('2026-12-24T10:00:00Z').getTime();
	const at = (minutes: number) => ({ db, now: () => new Date(t0 + minutes * 60_000) });
	const open = () => openEvents(db).map((e) => `${e.kind}:${e.key}:${e.severity}`);
	const nasWith = (pending: number) => [{ name: 'nas', mount: '/mnt/nas', pending }];

	it('are announced when none has gone through for an hour, and closed when all are there', () => {
		evaluateUploads(nasWith(12), at(0));
		evaluateUploads(nasWith(12), at(30));
		expect(open()).toEqual([]);
		evaluateUploads(nasWith(12), at(UPLOADS_STUCK_MS / 60_000));
		expect(open()).toEqual(['disk.uploads:nas:warning']);
		expect(openEvents(db)[0].title).toContain('12');
		evaluateUploads(nasWith(0), at(90));
		expect(open()).toEqual([]);
	});

	it('are not announced while they go through, however long it takes', () => {
		for (let i = 0; i < 30; i++) evaluateUploads(nasWith(1000 - i), at(i * 10));
		expect(open()).toEqual([]);
	});

	it('are forgotten with a disk that was removed', () => {
		evaluateUploads(nasWith(3), at(0));
		evaluateUploads(nasWith(3), at(70));
		expect(open()).toEqual(['disk.uploads:nas:warning']);
		evaluateUploads([], at(80));
		expect(open()).toEqual([]);
	});
});

// audit 2026-12-23: "all backups are on this server" looked only at whether a repository elsewhere
// was connected, not at whether anything had been backed up to it lately
describe('the repositories outside this server', () => {
	const local = { kind: 'local' as const, password: 'secret-password' };
	const now = new Date('2026-12-24T10:00:00Z');
	const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
	const backupAt = (repoId: string, at: string, status: 'ok' | 'failed') =>
		db
			.insert(backupRun)
			.values({ repoId, kind: 'backup', trigger: 'schedule', status, startedAt: at, log: '' })
			.run();
	const connect = (path: string, mount: string | undefined, createdAt: string) => {
		const repo = addRepo({ ...local, path, ...(mount ? { mount } : {}) }, '', db);
		db.update(backupRepo).set({ createdAt }).where(eq(backupRepo.id, repo.id)).run();
		return repo;
	};

	it('are no second copy when none of them has a good backup of the last days', () => {
		saveRemoteDisk(nas as never, db);
		connect('/var/backups/atc-restic', undefined, hoursAgo(500));
		expect(allBackupsHere(db)).toBe(true);
		expect(staleAway(db, now)).toEqual([]);

		const away = connect('/mnt/nas/atc', '/mnt/nas', hoursAgo(500));
		expect(allBackupsHere(db)).toBe(false);
		// never backed up to, and connected long ago
		expect(staleAway(db, now)).toEqual([{ name: away.name, lastGoodAt: null }]);
		// the backups to it fail
		backupAt(away.id, hoursAgo(300), 'ok');
		backupAt(away.id, hoursAgo(5), 'failed');
		expect(staleAway(db, now)).toEqual([{ name: away.name, lastGoodAt: hoursAgo(300) }]);
		backupAt(away.id, hoursAgo(2), 'ok');
		expect(staleAway(db, now)).toEqual([]);
	});

	it('get the time of a first backup when they were just connected', () => {
		saveRemoteDisk(nas as never, db);
		connect('/mnt/nas/atc', '/mnt/nas', hoursAgo(3));
		expect(staleAway(db, now)).toEqual([]);
	});
});
