import { expect, it, vi } from 'vitest';
import { GROWING, guardDisk, HOLD_THEMSELVES, RELEASE_BYTES } from './disk-guard.ts';
import { Holds } from '../../src/lib/shared/disk-room.ts';
import { LEFTOVER_CONFLICTS } from './limiter.ts';
import { ops, type OpName } from '../../src/lib/shared/agent/ops.ts';

const GB = 1024 ** 3;
const disk = { free: 10 * GB };
const ask = () =>
	Promise.resolve({ blocks: 40 * GB, bavail: disk.free, bfree: disk.free, bsize: 1, disk: '8:1' });
const watch = { ask, lookMs: 5, held: new Holds() };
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
		...['sqlite.putBack', 'users.delete', 'apps.secure', 'runtime.remove', 'pm2.start'],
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
