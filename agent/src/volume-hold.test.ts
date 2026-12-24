import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { holdVolume, mountArgs, releaseHeldVolumes, releaseVolume } from './volume-hold.ts';

const POINT = '/var/lib/docker/volumes/shop_media/_data';
const nfs = {
	Driver: 'local',
	Mountpoint: POINT,
	Options: { type: 'nfs', o: 'addr=10.0.0.5,rw,nfsvers=4', device: ':/export/media' }
};

let dir: string;
let mounts: string[];
let ran: string[];
const deps = () => ({
	dir,
	mounted: () => Promise.resolve(mounts),
	run: (cmd: string, args: string[]) => {
		ran.push([cmd, ...args].join(' '));
		if (cmd === 'mount') mounts.push(args.at(-1)!);
		else mounts.splice(mounts.lastIndexOf(args.at(-1)!), 1);
		return Promise.resolve();
	}
});
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'atc-volume-hold-'));
	mounts = [];
	ran = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// audit 2026-12-23: a volume with driver options is mounted only while a container runs; the backup
// of a stack that was down read its empty folder and counted as whole
it('mounts a volume the way Docker does, and only one Docker mounts on demand', () => {
	expect(mountArgs(nfs)).toEqual([
		...['-i', '-t', 'nfs', '-o', 'addr=10.0.0.5,rw,nfsvers=4', '--'],
		...[':/export/media', POINT]
	]);
	const bind = { type: 'none', o: 'bind', device: '/srv/media' };
	expect(mountArgs({ ...nfs, Options: bind })?.slice(0, 5)).toEqual([
		'-i',
		'-t',
		'none',
		'-o',
		'bind'
	]);
	expect(mountArgs({ ...nfs, Options: { device: '/dev/sdb1' } })).toEqual([
		...['-i', '-t', 'none', '--', '/dev/sdb1', POINT]
	]);
	// an ordinary volume, the volume of a plugin, memory that holds nothing while nothing runs
	expect(mountArgs({ ...nfs, Options: null })).toBeNull();
	expect(mountArgs({ ...nfs, Options: {} })).toBeNull();
	expect(mountArgs({ ...nfs, Driver: 'rclone' })).toBeNull();
	expect(mountArgs({ ...nfs, Options: { type: 'tmpfs', device: 'tmpfs' } })).toBeNull();
});

it('holds a volume nothing has mounted and takes exactly that mount off again', async () => {
	expect(await holdVolume('shop_media', nfs, deps())).toBe(true);
	expect(mounts).toEqual([POINT]);
	expect(readdirSync(dir)).toEqual(['shop_media']);
	expect(await releaseVolume('shop_media', deps())).toBe(true);
	expect(mounts).toEqual([]);
	expect(readdirSync(dir)).toEqual([]);
	// nothing of ours to take off: what Docker has mounted stays
	mounts = [POINT];
	expect(await releaseVolume('shop_media', deps())).toBe(false);
	expect(mounts).toEqual([POINT]);
});

it('leaves a volume Docker has mounted alone', async () => {
	mounts = [POINT];
	expect(await holdVolume('shop_media', nfs, deps())).toBe(false);
	expect(ran).toEqual([]);
	expect(readdirSync(dir)).toEqual([]);
});

it('keeps no mark of a mount that failed', async () => {
	const failing = {
		...deps(),
		run: () => Promise.reject(new Error('mount: connection timed out'))
	};
	await expect(holdVolume('shop_media', nfs, failing)).rejects.toThrow('timed out');
	expect(readdirSync(dir)).toEqual([]);
});

it('takes off at its start what an agent that ended during a backup had mounted', async () => {
	await holdVolume('shop_media', nfs, deps());
	await holdVolume(
		'shop_db',
		{ ...nfs, Mountpoint: '/var/lib/docker/volumes/shop_db/_data' },
		deps()
	);
	// Docker has taken one off itself since (its container ran and stopped)
	mounts = [POINT];
	expect((await releaseHeldVolumes(deps())).sort()).toEqual(['shop_db', 'shop_media']);
	expect(mounts).toEqual([]);
	expect(readdirSync(dir)).toEqual([]);
});
