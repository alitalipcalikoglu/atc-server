import { describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { remoteDisk, type RemoteDisk } from '../../../src/lib/shared/agent/ops.ts';
import { parseMountPoints } from '../mounts.ts';
import { mountsWithin } from '../../../src/lib/shared/node/disk-ask.ts';
import { parseActiveStates, isLasting, retryWait, unitRepair } from './remote-disk-watch.ts';
import {
	endpointOf,
	failureLine,
	locationOf,
	mountArgs,
	parseStatfs,
	rcloneConf,
	rcloneMountArgs,
	unitArg,
	rcloneMemory,
	unitFile,
	withMemoryCare,
	withStartLimit
} from './remote-disk-config.ts';
import { pendingUploads, refuseWaitingUploads } from './remote-disks.ts';

type Of<K extends RemoteDisk['kind']> = Extract<RemoteDisk, { kind: K }>;
const disk = <K extends RemoteDisk['kind']>(d: { kind: K } & Record<string, unknown>): Of<K> =>
	remoteDisk.parse({ name: 'media', ...d }) as Of<K>;
const smb = disk({
	kind: 'smb',
	host: 'nas.lan',
	share: 'Ortak Dosyalar/video',
	user: 'ali',
	password: 'se,cr%et',
	uid: 999
});

describe('remote disks', () => {
	it('keeps the password out of the unit and the command line', () => {
		const s3 = disk({
			kind: 's3',
			endpoint: 'https://s3.example.com',
			bucket: 'data',
			accessKey: 'AK',
			secretKey: 'TOPSECRET'
		});
		for (const d of [smb, s3]) {
			const text = unitFile(d);
			expect(text).not.toContain('se,cr');
			expect(text).not.toContain('TOPSECRET');
			expect(text).toContain('StartLimitIntervalSec=900\nStartLimitBurst=4\n');
			expect(withStartLimit(text)).toBeNull();
		}
		expect(mountArgs(smb, '/d', '/mnt/media').join(' ')).toContain('credentials=/d/credentials');
	});
	it('quotes unit arguments so that systemd expands nothing', () => {
		expect(unitArg('a b')).toBe('"a b"');
		expect(unitArg('100% $HOME "x" \\')).toBe('"100%% $$HOME \\"x\\" \\\\"');
		expect(unitFile(smb)).toContain('"//nas.lan/Ortak Dosyalar/video"');
	});
	it('gives up on a dead server instead of hanging, and locks version 3 locally', () => {
		const nfs = (version: string) =>
			mountArgs(disk({ kind: 'nfs', host: 'n', path: '/e', version }), '/d', '/m').join(' ');
		expect(nfs('4')).toContain('soft,vers=4,timeo=100');
		expect(nfs('4')).not.toContain('nolock');
		expect(nfs('3')).toContain('nolock');
	});
	it('writes the rclone remote with a host key file, and the prefix behind the bucket', () => {
		const sftp = disk({ kind: 'sftp', host: 'h', user: 'u', path: 'in', password: 'p' });
		const conf = rcloneConf(sftp, '/d', 'OBSCURED');
		expect(conf).toContain('known_hosts_file = /d/known_hosts');
		expect(conf).toContain('pass = OBSCURED');
		const key = rcloneConf({ ...sftp, privateKey: 'K' }, '/d', '');
		expect(key).toContain('key_file = /d/key');
		expect(key).not.toContain('pass =');
		const s3 = disk({
			kind: 's3',
			endpoint: 'http://h:9000',
			bucket: 'b1',
			prefix: '/x/y/',
			accessKey: 'a',
			secretKey: 's',
			readOnly: true
		});
		const args = rcloneMountArgs(s3, '/d', '/mnt/media', '/c');
		expect(args[1]).toBe('disk:b1/x/y');
		expect(args).toContain('--read-only');
		expect(endpointOf(s3)).toEqual({ host: 'h', port: 9000 });
	});
	// audit 2026-12-23: an upload to a remote disk took the whole line of the server
	it('holds the upload to the speed that was asked for, and never the download', () => {
		const s3 = disk({
			kind: 's3',
			endpoint: 'http://h:9000',
			bucket: 'b1',
			accessKey: 'a',
			secretKey: 's'
		});
		expect(rcloneMountArgs(s3, '/d', '/mnt/media', '/c')).not.toContain('--bwlimit');
		const held = rcloneMountArgs({ ...s3, uploadLimit: 12 }, '/d', '/mnt/media', '/c');
		expect(held.slice(held.indexOf('--bwlimit'), held.indexOf('--bwlimit') + 2)).toEqual([
			'--bwlimit',
			'12M:off'
		]);
		// the same place: nothing is connected anew for it
		expect(locationOf({ ...s3, uploadLimit: 12 })).toBe(locationOf(s3));
		expect(remoteDisk.safeParse({ ...s3, uploadLimit: -1 }).success).toBe(false);
		expect(remoteDisk.safeParse({ ...smb, uploadLimit: 5 }).data).not.toHaveProperty('uploadLimit');
	});
	it('a new password keeps the location, a new folder changes it', () => {
		const dav = disk({ kind: 'webdav', url: 'https://h/a', user: 'u', password: 'p' });
		expect(locationOf({ ...dav, password: 'q', readOnly: true })).toBe(locationOf(dav));
		expect(locationOf({ ...dav, url: 'https://h/b' })).not.toBe(locationOf(dav));
		expect(locationOf({ ...smb, share: 'x' })).not.toBe(locationOf(smb));
	});
	it('refuses values that could leave their line or option', () => {
		const bad = (over: Record<string, unknown>) =>
			remoteDisk.safeParse({ ...smb, ...over }).success;
		expect(bad({})).toBe(true);
		expect(bad({ password: 'a\nExecStart=x' })).toBe(false);
		expect(bad({ host: 'a,b' })).toBe(false);
		expect(bad({ host: '-oProxyCommand' })).toBe(false);
		expect(bad({ name: '../etc' })).toBe(false);
	});
	it('reads sizes and leaves unknown ones empty', () => {
		expect(parseStatfs('100 40 30 1024\n')).toEqual({
			totalBytes: 102400,
			usedBytes: 61440,
			availableBytes: 30720
		});
		expect(parseStatfs('0 0 0 4096').totalBytes).toBeNull();
		expect(parseStatfs('274877906944 274877906944 274877906944 4096').totalBytes).toBeNull();
	});
	it('picks the line that explains the failure', () => {
		expect(
			failureLine(
				'mount error(13): Permission denied\nRefer to the mount.cifs(8) manual page (e.g. man mount.cifs)\n'
			)
		).toBe('mount error(13): Permission denied');
		expect(failureLine('2026/12/17 00:00:00 CRITICAL: Failed to lsf: directory not found\n')).toBe(
			'Failed to lsf: directory not found'
		);
	});
});

describe('mount table', () => {
	it('finds the mounts inside a folder', () => {
		const points = parseMountPoints(
			'1 0 8:1 / / rw - ext4 /dev/sda rw\n2 1 0:5 / /mnt/a\\040b rw - cifs //x rw\n'
		);
		expect(points).toEqual(['/', '/mnt/a b']);
		expect(mountsWithin(points, '/mnt')).toEqual(['/mnt/a b']);
		expect(mountsWithin(points, '/mnt/a')).toEqual([]);
		expect(mountsWithin(points, '/home')).toEqual([]);
	});
});

// a server that refused was asked every 30 seconds for good: hundreds of failed logins a day
describe('a disk that does not come up', () => {
	it('is tried less and less often', () => {
		expect([0, 1, 2, 3, 4, 20].map((n) => retryWait(n) / 60_000)).toEqual([5, 10, 20, 40, 60, 60]);
	});
	it('is not tried again when the server refuses', () => {
		for (const e of [
			"couldn't connect SSH: ssh: handshake failed: knownhosts: key mismatch",
			'ssh: unable to authenticate, attempted methods [none password]',
			'mount error(13): Permission denied',
			'InvalidAccessKeyId: The AWS Access Key Id you provided does not exist',
			'mount.nfs: access denied by server while mounting nas:/x'
		])
			expect(isLasting(e), e).toBe(true);
		for (const e of [
			'dial tcp 10.0.0.9:22: connect: no route to host',
			'mount error(113): could not connect to 10.0.0.9',
			'mount.nfs: Connection timed out',
			null
		])
			expect(isLasting(e), String(e)).toBe(false);
	});
	// audit 2026-12-23: after `--stop-hosting` and a new installation no disk came back
	it('a unit that is gone is written again from the copy kept beside the secrets', () => {
		const unit = unitFile(smb);
		const old = unit.replace(
			'StartLimitIntervalSec=900\nStartLimitBurst=4',
			'StartLimitIntervalSec=0'
		);
		expect(unitRepair(null, unit)).toEqual({ unit });
		expect(unitRepair(null, old)).toEqual({ unit });
		// saved before there was a copy: the unit in use becomes it
		expect(unitRepair(unit, null)).toEqual({ copy: unit });
		expect(unitRepair(old, null)).toEqual({ unit, copy: unit });
		expect(unitRepair(unit, unit)).toEqual({});
		expect(unitRepair(null, null)).toEqual({ lost: true });
	});
	// audit 2026-12-23: an rclone mount had no bound on its memory and no place in the order in
	// which the system ends processes
	it('an rclone mount is bounded by the memory of the server and ended before the apps', () => {
		const GIB = 1024 ** 3;
		expect(rcloneMemory(1 * GIB)).toEqual({ goMb: 256, highMb: 512 });
		expect(rcloneMemory(4 * GIB)).toEqual({ goMb: 256, highMb: 512 });
		expect(rcloneMemory(8 * GIB)).toEqual({ goMb: 512, highMb: 1024 });
		expect(rcloneMemory(64 * GIB)).toEqual({ goMb: 1024, highMb: 2048 });
		const s3 = remoteDisk.parse({
			name: 'bucket',
			kind: 's3',
			endpoint: 'https://s3.example.com',
			bucket: 'data',
			accessKey: 'AK',
			secretKey: 'TOPSECRET'
		});
		const unit = unitFile(s3, 8 * GIB);
		expect(unit).toContain(
			'Restart=always\nEnvironment=GOMEMLIMIT=512MiB\nMemoryHigh=1024M\nOOMScoreAdjust=500\nRestartSec=30\n'
		);
		// a mount of the kernel is no process of its own
		expect(unitFile(smb, 8 * GIB)).not.toContain('MemoryHigh');
		expect(withMemoryCare(unitFile(smb), 8 * GIB)).toBeNull();
		// a unit of an earlier version gets them at the agent's start, once
		const old = unit.replace(/Environment=GOMEMLIMIT[^]*OOMScoreAdjust=500\n/, '');
		expect(old).not.toContain('MemoryHigh');
		expect(withMemoryCare(old, 8 * GIB)).toBe(unit);
		expect(withMemoryCare(unit, 8 * GIB)).toBeNull();
		const fixed = unitRepair(old, old);
		expect(fixed.unit).toContain('OOMScoreAdjust=500');
		expect(fixed.copy).toBe(fixed.unit);
	});
	it('units of earlier versions get the limit', () => {
		const old = '[Unit]\nDescription=x\nStartLimitIntervalSec=0\n\n[Service]\nRestartSec=30\n';
		expect(withStartLimit(old)).toBe(
			'[Unit]\nDescription=x\nStartLimitIntervalSec=900\nStartLimitBurst=4\n\n[Service]\nRestartSec=30\n'
		);
	});
});

// audit 2026-12-23: a cache that could not be read counted as "nothing waits", and what was
// written while the new server was tried was never counted; both went with the cache
describe('files of a remote disk that wait for their upload', () => {
	it('counts them, takes a missing cache for none and an unreadable one for unknown', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'atc-vfs-'));
		try {
			expect(await pendingUploads('media', join(dir, 'none'))).toBe(0);
			mkdirSync(join(dir, 'a/b'), { recursive: true });
			writeFileSync(join(dir, 'a/one'), '{"Dirty": true}');
			writeFileSync(join(dir, 'a/b/two'), '{"Dirty":true}');
			writeFileSync(join(dir, 'a/b/done'), '{"Dirty": false}');
			expect(await pendingUploads('media', dir)).toBe(2);
			// root reads everything: nothing is unreadable for it
			if (process.getuid?.() !== 0) {
				chmodSync(join(dir, 'a/b'), 0);
				await expect(pendingUploads('media', dir)).rejects.toThrow('cannot be read');
				chmodSync(join(dir, 'a/b'), 0o700);
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
	it('refuses to go on while some wait or nobody can tell', async () => {
		await expect(refuseWaitingUploads('media', () => Promise.resolve(0))).resolves.toBeUndefined();
		await expect(refuseWaitingUploads('media', () => Promise.resolve(3))).rejects.toMatchObject({
			code: 'conflict',
			message: '3 files still wait for their upload to the current server'
		});
		await expect(
			refuseWaitingUploads('media', () => Promise.reject(new Error('Permission denied')))
		).rejects.toMatchObject({
			code: 'conflict',
			message: expect.stringContaining('nothing was changed') as string
		});
	});
});

// audit 2026-12-23: the minute's look started one `systemctl show` for each disk
describe('the state of every disk from one answer of systemd', () => {
	it('is read by the name of the unit', () => {
		const out =
			'Id=atc-disk-a.service\nActiveState=active\n\nId=atc-disk-b.service\nActiveState=failed\n\nId=atc-disk-c.service\nActiveState=inactive\n';
		expect([...parseActiveStates(out)]).toEqual([
			['atc-disk-a.service', 'active'],
			['atc-disk-b.service', 'failed'],
			['atc-disk-c.service', 'inactive']
		]);
		expect(parseActiveStates('').size).toBe(0);
	});
});
