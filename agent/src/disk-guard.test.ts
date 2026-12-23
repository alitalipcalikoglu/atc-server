import { expect, it, vi } from 'vitest';
import { GROWING, guardDisk } from './disk-guard.ts';
import { LEFTOVER_CONFLICTS } from './limiter.ts';
import { ops, type OpName } from '../../src/lib/shared/agent/ops.ts';

const GB = 1024 ** 3;
const disk = { free: 10 * GB };
const stat = (() => Promise.resolve({ blocks: 40 * GB, bavail: disk.free, bsize: 1 })) as never;
const watch = { stat, lookMs: 5 };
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
		['restic.forget-snapshots', {}],
		['fs.delete', { paths: ['/srv/x'] }],
		['fs.transfer', { from: '/a', to: '/b', move: true }],
		['docker.compose', { verb: 'up' }],
		['docker.compose', { verb: 'down' }],
		['docker.container.action', { action: 'start' }],
		['job.runSteps', { cwd: '/srv/a' }]
	] as const)
		expect((await guardDisk(op, params as never, stop, watch)).end()).toBeNull();
	disk.free = 10 * GB;
	const upload = { path: '/srv/f', size: 9 * GB } as never;
	await expect(guardDisk('fs.uploadBegin', upload, stop, watch)).rejects.toMatchObject({
		code: 'no_space'
	});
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

it('every operation that changes files, Docker or backups fills a disk or says why not', () => {
	// deletes, moves, renames, marks; small texts; or the panel's own answer to a full disk
	const NOT = [
		...['fs.write', 'fs.mkdir', 'fs.rename', 'fs.delete', 'fs.chmod', 'fs.chown', 'fs.uploadEnd'],
		...['sqlite.putBack', 'users.delete', 'apps.secure', 'runtime.remove', 'pm2.start'],
		...['docker.container.create', 'docker.container.rename', 'docker.image.remove'],
		...['docker.network.remove', 'docker.network.update', 'docker.volume.remove', 'docker.prune'],
		...['restic.init', 'restic.wipe', 'restic.unlock', 'restic.forget', 'restic.forget-snapshots'],
		...['restic.check', 'remotedisk.remove', 'panel.release.remove']
	];
	const open = [...LEFTOVER_CONFLICTS].filter((op) => !(op in GROWING));
	expect(open.sort()).toEqual(NOT.sort());
	for (const op of Object.keys(GROWING)) expect(ops).toHaveProperty([op as OpName]);
});
