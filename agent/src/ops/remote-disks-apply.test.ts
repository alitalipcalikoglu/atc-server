// regression: a disk whose unit file was gone got the way back of a new one when its
// save failed: its settings and its cache were deleted, with the files that waited for their upload
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import { remoteDisk } from '../../../src/lib/shared/agent/ops.ts';

const host = vi.hoisted(() => ({ root: '', asked: [] as string[], state: 'failed' }));
vi.mock('../exec.ts', async (actual) => ({
	...(await actual<typeof import('../exec.ts')>()),
	exec: (cmd: string, args: string[]) => {
		host.asked.push([cmd, ...args].join(' '));
		const said = (stdout: string) => Promise.resolve({ code: 0, stdout, stderr: '' });
		if (args[0] === 'is-enabled') return said('enabled');
		// the disk does not come up with the new settings
		if (args[0] === 'show') return said(`ActiveState=${host.state}`);
		return said('');
	}
}));
vi.mock('./rclone.ts', () => ({
	RCLONE_BIN: 'rclone',
	rcloneVersion: () => Promise.resolve('1.0'),
	installRclone: () => Promise.resolve()
}));
vi.mock('../os/index.ts', () => ({
	platform: () => ({
		packages: { installed: () => Promise.resolve(new Set(['fuse3'])) },
		packageNames: { fuse3: ['fuse3'] }
	})
}));
vi.mock('node:fs/promises', async (actual) => {
	const real = await actual<typeof import('node:fs/promises')>();
	const at = (p: string) => (/^\/(etc|run|var|mnt|srv)\//.test(p) ? join(host.root, p) : p);
	return {
		...real,
		chmod: (p: string, m: number) => real.chmod(at(p), m),
		cp: (a: string, b: string, o: { recursive: boolean }) =>
			real.cp(at(a), at(b), { recursive: o.recursive }),
		mkdir: (p: string, o?: object) => real.mkdir(at(p), o),
		readdir: (p: string) => real.readdir(at(p)),
		readFile: (p: string, o: 'utf8') => real.readFile(at(p), o),
		rm: (p: string, o?: object) => real.rm(at(p), o),
		rmdir: (p: string) => real.rmdir(at(p)),
		writeFile: (p: string, t: string, o?: object) => real.writeFile(at(p), t, o),
		open: (p: string, f?: string, m?: number) => real.open(at(p), f, m),
		rename: (a: string, b: string) => real.rename(at(a), at(b))
	};
});

const UNIT_DIR = '/etc/systemd/system';
const { DISKS_DIR, locationOf } = await import('./remote-disk-config.ts');
await import('./remote-disks.ts');
const { REMOTE_DISK_CACHE } = await import('../mounts.ts');
const { withSignal } = await import('../cancel.ts');
const { callOp } = await import('./op-call.ts');

const base = mkdtempSync(join(tmpdir(), 'disk-apply-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const put = (path: string, text: string) => {
	mkdirSync(dirname(join(host.root, path)), { recursive: true });
	writeFileSync(join(host.root, path), text);
};
beforeEach(() => {
	host.root = mkdtempSync(join(base, 'r-'));
	host.asked = [];
	host.state = 'failed';
	for (const d of [UNIT_DIR, '/run/atc-server']) mkdirSync(join(host.root, d), { recursive: true });
});

it('a known disk keeps its settings and the files that wait, without a unit file too', async () => {
	const settings = `${DISKS_DIR}/films/disk.json`;
	const waiting = `${REMOTE_DISK_CACHE}/films/vfs/holiday.mp4`;
	const disk = remoteDisk.parse({
		kind: 'webdav',
		name: 'films',
		url: 'https://203.0.113.5/dav',
		readOnly: true
	});
	put(settings, JSON.stringify({ host: '203.0.113.5', port: 443, location: locationOf(disk) }));
	put(waiting, 'not uploaded yet');
	const saved = readFileSync(join(host.root, settings), 'utf8');
	await expect(callOp('remotedisk.apply', { create: false, disk })).rejects.toMatchObject({
		code: 'exec_failed'
	});
	expect(existsSync(join(host.root, waiting))).toBe(true);
	expect(readFileSync(join(host.root, settings), 'utf8')).toBe(saved);
});

// regression: whatever key an SFTP server showed on the first connection was trusted
it('signs in to an SFTP server with the confirmed keys only', async () => {
	const key = `ssh-ed25519 ${'A'.repeat(60)}`;
	const sftp = { kind: 'sftp', name: 'nas', host: '203.0.113.5', user: 'u', password: 'p' };
	const apply = (more: object) =>
		callOp('remotedisk.apply', { create: true, disk: remoteDisk.parse({ ...sftp, ...more }) });
	await expect(apply({})).rejects.toMatchObject({ code: 'forbidden' });
	expect(host.asked.some((c) => /keyscan|lsf/.test(c))).toBe(false);
	// this one gets as far as the mount, which fails in this test
	await expect(apply({ hostKeys: [key] })).rejects.toMatchObject({ code: 'exec_failed' });
	expect(host.asked.some((c) => c.includes('lsf'))).toBe(true);
});

// regression: the wait for the disk went on for over a minute after the panel had gone, with the new
// settings in place, since every question to systemd is refused at once by then
it('goes back at once when the panel that asked is gone', async () => {
	host.state = 'activating';
	const gone = new AbortController();
	setTimeout(() => gone.abort(), 100);
	const from = Date.now();
	const disk = remoteDisk.parse({
		kind: 'webdav',
		name: 'films',
		url: 'https://203.0.113.5/dav',
		readOnly: true
	});
	await expect(
		withSignal(gone.signal, () => callOp('remotedisk.apply', { create: true, disk }))
	).rejects.toMatchObject({ code: 'cancelled' });
	expect(Date.now() - from).toBeLessThan(5000);
});
