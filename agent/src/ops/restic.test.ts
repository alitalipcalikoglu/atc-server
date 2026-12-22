import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	backupArgs,
	assetFor,
	exitMeaning,
	forgetArgs,
	initLock,
	lockedCommand,
	ownForget,
	passwordArgs,
	pruneLine,
	repoEnv,
	repoFolder,
	inPages,
	SNAPSHOT_PAGE,
	toSnapshot,
	wipeRepoFolder
} from './restic.ts';
import { findSum } from '../download.ts';
import { MAX_FRAME_BYTES } from '../../../src/lib/shared/agent/protocol.ts';
import { exec } from '../exec.ts';
import { spawn } from 'node:child_process';

describe('restic helpers', () => {
	it('says what a cleanup did instead of passing on its JSON', () => {
		const summary = { message_type: 'summary', blobs: { remove_total: 19, remaining: 3584 } };
		expect(pruneLine(summary)).toBe('prune: removed 19 blobs, 3584 remain');
		expect(pruneLine({ message_type: 'status' })).toBeNull();
	});
	it('keeps a repository out of a folder that holds other files', () => {
		expect(repoFolder('/mnt/nas', [])).toBe('/mnt/nas');
		expect(repoFolder('/mnt/nas', ['config', 'data', 'keys'])).toBe('/mnt/nas');
		expect(repoFolder('/mnt/nas', ['photos'])).toBe('/mnt/nas/atc-restic');
		expect(repoFolder('/', ['etc'])).toBe('/atc-restic');
	});

	it('builds repository strings and env per backend', () => {
		expect(
			repoEnv({ kind: 'local', path: '/srv/backups/restic', password: 'pw-12345678' })
		).toEqual({ repository: '/srv/backups/restic', env: {}, args: [] });
		const sftp = repoEnv({
			kind: 'sftp',
			user: 'backup',
			host: 'nas.local',
			port: 2222,
			path: '/vol/restic',
			keyFile: '/etc/atc-server/keys/sftp',
			password: 'pw-12345678'
		});
		expect(sftp.repository).toBe('sftp://backup@nas.local:2222//vol/restic');
		expect(sftp.args[0]).toBe('-o');
		expect(sftp.args[1]).toContain('-i /etc/atc-server/keys/sftp');
		expect(sftp.args[1]).toContain('BatchMode=yes');
		const s3 = repoEnv({
			kind: 's3',
			endpoint: 'https://minio.example.com:9000/',
			bucket: 'atc',
			prefix: '/srv1/',
			region: 'eu-central-1',
			accessKey: 'AK',
			secretKey: 'SK',
			password: 'pw-12345678'
		});
		expect(s3.repository).toBe('s3:https://minio.example.com:9000/atc/srv1');
		expect(s3.env).toEqual({
			AWS_ACCESS_KEY_ID: 'AK',
			AWS_SECRET_ACCESS_KEY: 'SK',
			AWS_DEFAULT_REGION: 'eu-central-1'
		});
	});

	it('turns a policy into forget flags and maps exit codes', () => {
		expect(
			forgetArgs({
				keepLast: 3,
				keepHourly: 0,
				keepDaily: 7,
				keepWeekly: 4,
				keepMonthly: 12,
				keepYearly: 3
			})
		).toEqual([
			'--keep-last',
			'3',
			'--keep-daily',
			'7',
			'--keep-weekly',
			'4',
			'--keep-monthly',
			'12',
			'--keep-yearly',
			'3'
		]);
		expect(exitMeaning(0)).toBe('ok');
		expect(exitMeaning(3)).toBe('warning');
		expect(exitMeaning(11)).toBe('locked');
		expect(exitMeaning(12)).toBe('wrong_password');
		expect(exitMeaning(7)).toBe('failed');
	});

	// regression: in a repository shared by two servers, one thinned out the snapshots of the other
	it('applies the rule to the snapshots of this server only', () => {
		const policy = {
			keepLast: 3,
			keepHourly: 0,
			keepDaily: 0,
			keepWeekly: 0,
			keepMonthly: 0,
			keepYearly: 0
		};
		const args = ownForget(policy, 'web-1');
		expect(args.slice(0, 3)).toEqual(['forget', '--host', 'web-1']);
		expect(args.slice(-2)).toEqual(['--keep-last', '3']);
	});

	it('maps snapshots and release assets', () => {
		expect(
			toSnapshot({
				id: 'abcdef1234567890',
				time: '2026-12-14T03:30:00Z',
				hostname: 'srv',
				paths: ['/srv'],
				tags: ['files'],
				summary: { total_bytes_processed: 10, total_files_processed: 2, data_added: 5 }
			})
		).toEqual({
			id: 'abcdef1234567890',
			shortId: 'abcdef12',
			time: '2026-12-14T03:30:00Z',
			hostname: 'srv',
			paths: ['/srv'],
			tags: ['files'],
			summary: { totalBytesProcessed: 10, totalFilesProcessed: 2, dataAdded: 5 }
		});
		expect(assetFor('aarch64')).toBe('restic_0.20.0_linux_arm64.bz2');
		expect(assetFor('x86_64')).toBe('restic_0.20.0_linux_amd64.bz2');
		expect(() => assetFor('riscv64')).toThrow();
		expect(
			findSum(
				'deadbeef'.repeat(8) + '  restic_0.20.0_linux_arm64.bz2\n',
				'restic_0.20.0_linux_arm64.bz2'
			)
		).toBe('deadbeef'.repeat(8));
	});
});

// review: retention listed `snapshots --latest 1000`, the last ones of each path, and a whole list
// in one answer passes the 1 MiB frame limit of a big repository
describe('inPages', () => {
	it('sends a whole list in pages small enough for one frame each', () => {
		const ids = Array.from({ length: SNAPSHOT_PAGE * 2 + 7 }, (_, i) => i);
		const pages: number[][] = [];
		inPages(ids, SNAPSHOT_PAGE, (p) => void pages.push(p));
		expect(pages.map((p) => p.length)).toEqual([SNAPSHOT_PAGE, SNAPSHOT_PAGE, 7]);
		expect(pages.flat()).toEqual(ids);
		// a page of the longest snapshots restic gives stays far below the limit
		const long = toSnapshot({
			id: 'a'.repeat(64),
			time: '2026-12-14T03:30:00.123456789Z',
			hostname: 'h'.repeat(64),
			paths: [`/${'p'.repeat(200)}`],
			tags: ['files', 'listed', 'partial', `only:${'s'.repeat(60)}`],
			summary: { total_bytes_processed: 1e12, total_files_processed: 1e9, data_added: 1e12 }
		});
		const frame = JSON.stringify({
			id: 'x',
			event: 'progress',
			data: { snapshots: Array(SNAPSHOT_PAGE).fill(long) }
		});
		expect(Buffer.byteLength(frame)).toBeLessThan(MAX_FRAME_BYTES / 2);
	});
});

describe('passwordArgs', () => {
	it('asks restic for an unencrypted repository only when the password is empty', () => {
		expect(passwordArgs('')).toEqual(['--insecure-no-password']);
		expect(passwordArgs('pw-12345678')).toEqual([]);
	});
});

describe('wipeRepoFolder', () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), 'wipe-'));
		for (const d of ['data/00', 'index', 'keys', 'locks', 'snapshots'])
			await mkdir(join(dir, 'repo', d), { recursive: true });
		await writeFile(join(dir, 'repo', 'config'), 'x');
	});
	afterEach(() => rm(dir, { recursive: true, force: true }));

	it('removes the repository with its folder', async () => {
		await wipeRepoFolder(join(dir, 'repo'));
		expect(await readdir(dir)).toEqual([]);
	});
	it('keeps every file that is not of the repository', async () => {
		await writeFile(join(dir, 'repo', 'holiday.jpg'), 'x');
		await wipeRepoFolder(join(dir, 'repo'));
		expect(await readdir(join(dir, 'repo'))).toEqual(['holiday.jpg']);
	});
	it('touches nothing in a folder without a repository, nor the default one', async () => {
		await mkdir(join(dir, 'other', 'data'), { recursive: true });
		await expect(wipeRepoFolder(join(dir, 'other'))).rejects.toThrow('no backup repository');
		expect(await readdir(join(dir, 'other'))).toEqual(['data']);
		await expect(wipeRepoFolder('/var/backups/atc-restic')).rejects.toThrow('protected');
	});
});

describe('restic init lock', () => {
	// regression: an install restarted the agent while its restic init ran on (KillMode=process); the
	// new agent's init ran beside it, the repository got two keys and could not be opened
	it('waits for a lock another process holds, not only this one', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'atc-lock-'));
		const lock = join(dir, 'init.lock');
		const holder = spawn('flock', [lock, 'sleep', '0.6'], { detached: true, stdio: 'ignore' });
		await new Promise((r) => setTimeout(r, 150));
		const run = lockedCommand(lock, { cmd: 'true', args: [] });
		expect(run).toEqual({ cmd: 'flock', args: [lock, 'true'] });
		const started = Date.now();
		await exec(run.cmd, run.args);
		expect(Date.now() - started).toBeGreaterThanOrEqual(300);
		holder.unref();
		await rm(dir, { recursive: true, force: true });
	});

	it('names one lock per repository', () => {
		expect(initLock('/var/backups/atc-restic')).toBe(initLock('/var/backups/atc-restic'));
		expect(initLock('/var/backups/atc-restic')).not.toBe(initLock('sftp:backup@host:/r'));
		expect(initLock('/x')).toMatch(/^\/run\/atc-server\/restic-init-[0-9a-f]{16}\.lock$/);
	});
});

// review: the list of a backup's parts was one argument of at most 2000 characters
describe('backupArgs', () => {
	it('reads a text to save from a file, never from an argument', () => {
		const repo = { kind: 'local' as const, path: '/r', password: '' };
		const text = 'x'.repeat(100_000);
		const args = backupArgs({
			repo,
			paths: [],
			exclude: [],
			tags: ['manifest'],
			stdinText: text,
			stdinFilename: 'list.json'
		});
		expect(args.slice(-6)).toEqual([
			'--stdin-filename',
			'list.json',
			'--',
			'cat',
			'--',
			'{stdinFile}'
		]);
		expect(args.join(' ')).not.toContain('xxx');
	});
});
