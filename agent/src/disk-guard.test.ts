import { expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	diskVerdict,
	GROWING,
	guardDisk,
	HOLD_THEMSELVES,
	RELEASE_BYTES,
	uploadCaches
} from './disk-guard.ts';
import { Holds } from '../../src/lib/shared/disk-room.ts';
import { LEFTOVER_CONFLICTS } from './limiter.ts';
import { ops, type OpName } from '../../src/lib/shared/agent/ops.ts';

const GB = 1024 ** 3;
const disk = { free: 10 * GB };
const ask = () =>
	Promise.resolve({ blocks: 40 * GB, bavail: disk.free, bfree: disk.free, bsize: 1, disk: '8:1' });
const watch = { ask, lookMs: 5, held: new Holds(), remote: () => Promise.resolve([]) };
const backup = { repo: { kind: 'local', path: '/srv/b' } } as never;

// a test container filled a server's disk; the same could have come from a backup or a build
it('refuses work that fills the disk when little is left, and says how much', async () => {
	const stop = vi.fn();
	disk.free = 1.5 * GB;
	await expect(guardDisk('restic.backup', backup, stop, watch)).rejects.toMatchObject({
		code: 'no_space',
		detail: { disk: { path: '/srv/b', free: 1.5 * GB, need: 2 * GB } }
	});
	// what frees space, takes back or only starts something goes on
	for (const [op, params] of [
		['restic.forget-snapshots', backup],
		['restic.forget', backup],
		['restic.repair', backup],
		['restic.check', backup],
		['fs.delete', { paths: ['/srv/x'] }],
		['fs.transfer', { from: '/a', to: '/b', move: true }],
		// review: going back to a release that is there was refused like an update
		['panel.update.start', { source: { kind: 'release', path: '/opt/atc-server/releases/1' } }],
		['docker.compose', { verb: 'up' }],
		['docker.compose', { verb: 'down' }],
		['docker.container.action', { action: 'start' }],
		['job.runSteps', { cwd: '/srv/a' }]
	] as const)
		expect((await guardDisk(op, params as never, stop, watch)).end()).toBeNull();
	expect(stop).not.toHaveBeenCalled();
});

it('stops running work once when the disk gets nearly full, and says why', async () => {
	disk.free = 10 * GB;
	const stop = vi.fn();
	const guard = await guardDisk('restic.backup', backup, stop, watch);
	disk.free = 1.2 * GB;
	await new Promise((r) => setTimeout(r, 30));
	expect(stop).not.toHaveBeenCalled();
	disk.free = 0.9 * GB;
	await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
	await new Promise((r) => setTimeout(r, 30));
	expect(stop).toHaveBeenCalledTimes(1);
	expect(guard.end()).toMatchObject({ code: 'no_space' });

	// a rollback that began without room is not stopped either; one that had room is
	const rollback = await guardDisk('job.runSteps', { cwd: '/srv' } as never, stop, watch);
	await new Promise((r) => setTimeout(r, 30));
	expect(rollback.end()).toBeNull();
	expect(stop).toHaveBeenCalledTimes(1);
});

// review: a copy began before its room was given, so a quick one was over before it was refused
// audit 2026-12-23: a prune writes what it keeps of half-used packs again, a check the metadata of
// the repository into a cache; neither was watched and either could fill the disk
it('watches cleaning up, repairing and checking a repository, which are never refused', async () => {
	for (const op of [
		'restic.forget',
		'restic.forget-snapshots',
		'restic.repair',
		'restic.check'
	] as const) {
		disk.free = 10 * GB;
		const stop = vi.fn();
		const guard = await guardDisk(op, backup, stop, watch);
		disk.free = 0.9 * GB;
		await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
		expect(guard.end()).toMatchObject({ code: 'no_space' });
	}
	// only looking at what a policy would remove writes nothing
	disk.free = 10 * GB;
	expect(
		GROWING['restic.forget']?.({ ...(backup as object), dryRun: true } as never, vi.fn())
	).toBeNull();
});

it('gives a copy its room before it begins, and a move once it turns out to be one', async () => {
	disk.free = 10 * GB;
	const params = (move: boolean) => ({ from: '/a', to: '/mnt/b', move }) as never;
	const held = new Holds();
	const own = { ...watch, held };
	const first = vi.fn();
	const move = await guardDisk('fs.transfer', params(true), first, own);
	expect(held.on('8:1')).toBe(0);
	await move.room(5 * GB);
	expect(held.on('8:1')).toBe(5 * GB);

	// 10 GB are free, but 5 of them are promised
	const second = vi.fn();
	const copy = await guardDisk('fs.transfer', params(false), second, own);
	await expect(copy.room(4 * GB)).rejects.toMatchObject({ code: 'no_space' });
	expect(held.on('8:1')).toBe(5 * GB);
	expect(copy.end()).toBeNull();

	move.seen({ bytes: 4 * GB, total: 5 * GB });
	expect(held.on('8:1')).toBe(GB);
	disk.free = 0.9 * GB;
	await vi.waitFor(() => expect(first).toHaveBeenCalledTimes(1));
	expect(move.end()).toMatchObject({ code: 'no_space' });
	expect(held.on('8:1')).toBe(0);

	// a rename asks for nothing: it is not stopped on a full disk
	const rename = await guardDisk('fs.transfer', params(true), first, own);
	await new Promise((r) => setTimeout(r, 30));
	expect(rename.end()).toBeNull();
	expect(first).toHaveBeenCalledTimes(1);
});

// audit 2026-12-23: what is written to one of the panel's remote disks waits on the system disk
// until it is uploaded; a link slower than the writer filled that disk, and only the remote one
// was looked at
it('watches the disk where the uploads of a remote disk wait, without holding the copy on it', async () => {
	const free = { remote: 500 * GB, system: 10 * GB };
	const two = (path: string) => {
		const on = path.startsWith('/mnt/') ? 'remote' : 'system';
		const blocks = on === 'remote' ? 1000 * GB : 40 * GB;
		return Promise.resolve({ blocks, bavail: free[on], bfree: free[on], bsize: 1, disk: on });
	};
	const held = new Holds();
	const own = { ask: two, lookMs: 5, held, remote: () => Promise.resolve(['nas']) };
	expect(await uploadCaches(['/mnt/nas/a'], own.remote)).toEqual(['/var/cache/atc-server/disks']);
	expect(await uploadCaches(['/mnt/nasty/a', '/srv/x'], own.remote)).toEqual([]);

	// 100 GB to a disk with room: the 10 GB of the system disk do not have to take them
	const stop = vi.fn();
	const copy = await guardDisk(
		'fs.transfer',
		{ from: '/a', to: '/mnt/nas/a', move: false },
		stop,
		own
	);
	await copy.room(100 * GB);
	expect(held.on('remote')).toBe(100 * GB);
	expect(held.on('system')).toBe(0);
	// the link is slower than the copy: the system disk gets to its floor, and the copy is stopped
	free.system = 0.9 * GB;
	await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
	expect(copy.end()).toMatchObject({
		code: 'no_space',
		detail: { disk: { path: '/var/cache/atc-server/disks' } }
	});
	expect(held.on('remote')).toBe(0);

	// and none begins while the system disk is below its reserve
	free.system = 1.5 * GB;
	const params = { archive: '/mnt/nas/a.zip', paths: ['/srv/x'], format: 'zip' } as never;
	await expect(guardDisk('fs.compress', params, vi.fn(), own)).rejects.toMatchObject({
		code: 'no_space',
		detail: { disk: { path: '/var/cache/atc-server/disks' } }
	});
	expect(held.on('remote')).toBe(0);
	// a disk that is not the panel's is asked about alone
	const usb = await guardDisk(
		'fs.compress',
		{ ...(params as object), archive: '/mnt/usb/a.zip' } as never,
		vi.fn(),
		own
	);
	expect(usb.end()).toBeNull();
});

// audit 2026-12-23: a dump loaded into a database was no work that fills a disk; a large one took
// Docker's disk to zero, and every database on it with it
it('holds the size of a dump on the disk of Docker while it is loaded into a database', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-guard-'));
	const dump = join(dir, 'a.dump');
	writeFileSync(dump, Buffer.alloc(4096));
	try {
		const held = new Holds();
		const own = { ...watch, held };
		const load = { id: 'db', cmd: ['psql'], env: [], stdinFile: dump, timeoutMs: 1000 } as never;
		disk.free = 10 * GB;
		const stop = vi.fn();
		const guard = await guardDisk('docker.exec', load, stop, own);
		expect(held.on('8:1')).toBe(4096);
		disk.free = 0.9 * GB;
		await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
		expect(guard.end()).toMatchObject({ code: 'no_space' });
		// and it does not begin below the reserve
		disk.free = 1.5 * GB;
		await expect(guardDisk('docker.exec', load, vi.fn(), own)).rejects.toMatchObject({
			code: 'no_space',
			detail: { disk: { path: '/var/lib/docker' } }
		});
		// a command that reads and writes no file is not looked at
		const plain = { id: 'db', cmd: ['true'], env: [], timeoutMs: 1000 } as never;
		expect((await guardDisk('docker.exec', plain, vi.fn(), own)).end()).toBeNull();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

it('asks for the room a whole update takes on the disks it is made on', async () => {
	disk.free = 2 * GB + RELEASE_BYTES - 1;
	const update = { source: { kind: 'url' } } as never;
	await expect(guardDisk('panel.update.start', update, vi.fn(), watch)).rejects.toMatchObject({
		code: 'no_space',
		detail: { disk: { path: '/opt/atc-server' } }
	});
});

it('every operation that changes files, Docker or backups fills a disk or says why not', () => {
	// deletes, moves, renames, marks; small texts; or the panel's own answer to a full disk
	const NOT = [
		...['fs.write', 'fs.mkdir', 'fs.rename', 'fs.delete', 'fs.chmod', 'fs.chmodTree', 'fs.chown'],
		'fs.uploadEnd',
		...['users.delete', 'apps.secure', 'runtime.remove', 'pm2.start'],
		...['docker.container.create', 'docker.container.rename', 'docker.image.remove'],
		...['docker.network.remove', 'docker.network.update', 'docker.volume.remove', 'docker.prune'],
		'docker.volume.hold',
		...['restic.init', 'restic.wipe', 'restic.unlock', 'restic.cache'],
		...['remotedisk.remove', 'panel.release.remove']
	];
	const open = [...LEFTOVER_CONFLICTS].filter(
		(op) => !(op in GROWING) && !HOLD_THEMSELVES.includes(op)
	);
	expect(open.sort()).toEqual(NOT.sort());
	for (const op of Object.keys(GROWING)) expect(ops).toHaveProperty([op as OpName]);
});

// audit 2026-12-23: work the guard had stopped for the disk, and that answered `ok` all the same,
// lost the reason: the caller saw "dump exited with 137"
it('gives the full disk as the reason whatever shape the answer of the work has', async () => {
	const { AgentError } = await import('../../src/lib/shared/agent/protocol.ts');
	const full = new AgentError('no_space', 'the disk is full');
	const cut = { end: () => full, why: () => Promise.resolve(null) };
	expect(await diskVerdict({ ok: true, code: 137 }, cut)).toBe(full);
	expect(await diskVerdict({ files: [] }, cut)).toBe(full);
	// not stopped by the guard: only a "not ok" is asked about, between two looks
	const filled = { end: () => null, why: () => Promise.resolve(full) };
	expect(await diskVerdict({ ok: false }, filled)).toBe(full);
	expect(await diskVerdict({ ok: true }, filled)).toBeNull();
});
