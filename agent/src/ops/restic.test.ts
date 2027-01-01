import { chmod, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	backupArgs,
	checkOutcome,
	notForgotten,
	initLock,
	repackLimit,
	repairArgs,
	pruneLine,
	repoFolder,
	toSnapshot,
	wipeRepoFolder,
	resticProgress,
	savedPaths,
	excludesFor
} from './restic.ts';
import { assetFor } from './restic-install.ts';
import {
	exitMeaning,
	failFrom,
	cacheArgs,
	goMemoryLimit,
	RESTIC_LIMITS,
	resticCommand,
	lockedCommand,
	passwordArgs,
	repoEnv
} from './restic-run.ts';
import { sweepCheckCaches, sweepOldCaches, CACHE_MAX_AGE_MS } from './restic-cache.ts';
import { findSum } from '../download.ts';
import { exec } from '../exec.ts';
import { spawn } from 'node:child_process';

// review (whole-project analysis): the ssh arguments are one string split at spaces
describe('an sftp repository', () => {
	it('takes no host or key file that would read as an ssh option', async () => {
		const { resticRepo } = await import('../../../src/lib/shared/agent/ops.ts');
		const repo = (over: Record<string, unknown>) =>
			resticRepo.safeParse({
				kind: 'sftp',
				user: 'backup',
				host: 'backup.example.com',
				path: 'repo',
				keyFile: '/etc/atc-server/keys/backup',
				password: 'x'.repeat(20),
				...over
			}).success;
		expect(repo({})).toBe(true);
		expect(repo({ host: '[2001:db8::1]' })).toBe(true);
		expect(repo({ host: '-oProxyCommand=x' })).toBe(false);
		expect(repo({ host: 'a b' })).toBe(false);
		expect(repo({ keyFile: '/etc/k -o ProxyCommand=x' })).toBe(false);
		expect(repo({ knownHostsFile: '/etc/h -o ProxyCommand=x' })).toBe(false);
	});
});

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

	it('maps exit codes', () => {
		expect(exitMeaning(0)).toBe('ok');
		expect(exitMeaning(3)).toBe('warning');
		expect(exitMeaning(11)).toBe('locked');
		expect(exitMeaning(12)).toBe('wrong_password');
		expect(exitMeaning(7)).toBe('failed');
	});

	it('says what the number 507 of a backup server means', () => {
		const said = (stderr: string) =>
			failFrom({ code: 1, stdout: '', stderr, exitError: null }, 'restic backup').message;
		expect(
			said(
				'Fatal: unable to save snapshot: unexpected HTTP response (507): 507 Insufficient Storage'
			)
		).toContain('has used up its room on the backup server');
		expect(said('Fatal: unexpected HTTP response (502): 502 Bad Gateway')).not.toContain('room');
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

// regression: the list of a backup's parts was one argument of at most 2000 characters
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

	// regression: the second pass of a backup with stopped apps read every file again
	it('compares files with the snapshot made just before', () => {
		const repo = { kind: 'local' as const, path: '/r', password: '' };
		const p = { repo, paths: ['/srv/a'], exclude: [], tags: [] };
		const args = backupArgs({ ...p, parent: 'abcdef12' });
		expect(args.slice(-4)).toEqual(['--parent', 'abcdef12', '--', '/srv/a']);
		expect(backupArgs(p)).not.toContain('--parent');
		const listed = backupArgs({ ...p, parent: 'abcdef12' }, true);
		expect(listed.slice(-4)).toEqual(['--parent', 'abcdef12', '--files-from-raw', '{stdinFile}']);
	});

	// regression (analysis of 1.94.0): a folder moved to another disk with a link in its place was
	// saved as the link alone, and the backup called good
	it('gives restic what a link leads to, under the name that was asked for', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'atc-links-'));
		try {
			await mkdir(join(dir, 'disk/shop'), { recursive: true });
			await writeFile(join(dir, 'disk/list.txt'), 'x');
			await mkdir(join(dir, 'empty'));
			const to = async (name: string, target: string) => {
				await symlink(join(dir, target), join(dir, name));
				return join(dir, name);
			};
			const plain = join(dir, 'disk');
			expect(await savedPaths([plain, join(dir, 'none')])).toEqual({
				paths: [plain, join(dir, 'none')],
				lost: [],
				followed: []
			});
			const apps = await to('apps', 'disk');
			const file = await to('file', 'disk/list.txt');
			const empty = await to('bare', 'empty');
			const gone = await to('gone', 'nowhere');
			const { paths, lost } = await savedPaths([apps, file, empty, gone]);
			expect(paths.slice(0, 2).sort()).toEqual([join(apps, 'list.txt'), join(apps, 'shop')]);
			expect(paths[2]).toBe(file);
			expect(paths[3]).toMatch(/\/disk\/list\.txt$/);
			expect(paths.slice(4)).toEqual([empty, gone]);
			expect(lost).toEqual([`${gone}: a link that leads nowhere (ENOENT)`]);
			// what is left out is left out under the link's name too: a repository on the same disk
			const repo = `${join(await realpath(plain), 'repo')}`;
			expect(await excludesFor([apps], [repo, `!${repo}/x`, '*.log'])).toEqual([
				repo,
				join(apps, 'repo'),
				`!${repo}/x`,
				`!${join(apps, 'repo/x')}`,
				'*.log'
			]);
			// review: root followed a link somebody else could turn to any folder of the system
			await chmod(dir, 0o777);
			const theirs = await savedPaths([apps]);
			expect(theirs.paths).toEqual([apps]);
			expect(theirs.lost).toEqual([expect.stringContaining('others than root can change')]);
			await chmod(dir, 0o700);
			await symlink('/etc/ssl', join(dir, 'system'));
			const system = await savedPaths([join(dir, 'system')]);
			expect(system.paths).toEqual([join(dir, 'system')]);
			expect(system.lost).toEqual([expect.stringContaining('a folder of the system')]);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

// regression: Go does not know the memory limit of the worker it runs in
describe('the memory restic may use', () => {
	it('is told to Go, a little below the limit of the worker', () => {
		const MB = 1024 * 1024;
		expect(goMemoryLimit(512 * MB)).toBe('409MiB');
		expect(goMemoryLimit(2048 * MB)).toBe('1638MiB');
		expect(goMemoryLimit()).toMatch(/^\d+MiB$/);
	});
});

// regression: reading a dump out of a backup went past the run of every other restic
describe('every run of restic', () => {
	it('waits for the lock of another run, a page excepted', () => {
		expect(resticCommand(['backup', '/x'], {}).args.slice(0, 3)).toEqual([
			'--json',
			'--retry-lock',
			'5m'
		]);
		expect(resticCommand(['snapshots'], { foreground: true }).args).toEqual([
			'--json',
			'--no-lock',
			'snapshots'
		]);
	});

	it('of a dump too, with its output sent to the file by a shell', () => {
		const run = resticCommand(['dump', 'abc', '/db.sql'], { outFile: '/var/x/out.sql' });
		expect(run.cmd).toBe('sh');
		expect(run.args.slice(0, 2)).toEqual(['-c', 'exec "$0" "$@" > "$OUT"']);
		expect(run.args).toContain('--retry-lock');
		// the path is no part of the program text
		expect(run.args.join(' ')).not.toContain('/var/x/out.sql');
	});

	it('is held to its share of the processors and the memory', () => {
		expect(Object.keys(RESTIC_LIMITS())).toEqual([
			'GOMAXPROCS',
			'GOMEMLIMIT',
			'RESTIC_READ_CONCURRENCY'
		]);
	});
});

// regression: the limit was all or nothing by the room at the start; with room above the
// reserve but less than there was to write again, the prune filled the disk
describe('what a prune may write again', () => {
	const GB = 1024 ** 3;
	it('is what is free above the reserve of the disk', () => {
		// 100 GB: the reserve is 3 GB
		expect(repackLimit([{ total: 100 * GB, free: 13 * GB }])).toEqual([
			'--max-repack-size',
			'10240M'
		]);
	});
	it('is nothing at the reserve and below it: only packs nothing uses go', () => {
		expect(repackLimit([{ total: 100 * GB, free: 3 * GB }])).toEqual(['--max-repack-size', '0']);
		expect(repackLimit([{ total: 100 * GB, free: 1 * GB }])).toEqual(['--max-repack-size', '0']);
	});
	it('goes by the tightest of the disks it writes to', () => {
		expect(
			repackLimit([
				{ total: 1000 * GB, free: 500 * GB },
				{ total: 100 * GB, free: 4 * GB }
			])
		).toEqual(['--max-repack-size', '1024M']);
	});
	it('is not set when nobody can tell the room', () => {
		expect(repackLimit([])).toEqual([]);
	});
});

// regression: a check that was killed left the metadata of the repository on the system disk
describe('what a killed check left behind', () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), 'check-cache-'));
		await mkdir(join(dir, 'restic-check-cache-123/abc'), { recursive: true });
		await mkdir(join(dir, '0f0f0f'), { recursive: true });
	});
	afterEach(() => rm(dir, { recursive: true, force: true }));

	it('is removed when the agent starts, the cache of the repositories is not', async () => {
		expect(await sweepCheckCaches(dir, () => Promise.resolve(false))).toBe(1);
		expect(await readdir(dir)).toEqual(['0f0f0f']);
	});
	it('stays while a restic runs: the agent before this one may have started a check', async () => {
		expect(await sweepCheckCaches(dir, () => Promise.resolve(true))).toBe(0);
		expect((await readdir(dir)).sort()).toEqual(['0f0f0f', 'restic-check-cache-123']);
	});
	it('is nothing on a server without the folder', async () => {
		expect(await sweepCheckCaches(join(dir, 'none'))).toBe(0);
	});
});

// regression: the cache kept a second copy of the metadata of a repository on the same disk
describe('the cache of restic', () => {
	it('is not kept for a repository on the disks of the server itself', () => {
		expect(cacheArgs({ kind: 'local', path: '/var/backups/atc-restic', password: 'x' })).toEqual([
			'--no-cache'
		]);
	});
	it('is kept for a disk that is mounted and for a repository elsewhere', () => {
		expect(
			cacheArgs({ kind: 'local', path: '/mnt/nas/repo', mount: '/mnt/nas', password: 'x' })
		).toEqual([]);
	});
});

// regression: restic removes old caches when it uses its cache, which a server whose
// repositories are all its own never does
describe('the cache of a repository nothing used for a week', () => {
	let dir: string;
	const old = 'a'.repeat(64);
	const fresh = 'b'.repeat(64);
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), 'restic-cache-'));
		await mkdir(join(dir, old, 'index'), { recursive: true });
		await mkdir(join(dir, fresh, 'index'), { recursive: true });
		await mkdir(join(dir, 'restic-check-cache-9'), { recursive: true });
		await writeFile(join(dir, 'CACHEDIR.TAG'), 'x');
	});
	afterEach(() => rm(dir, { recursive: true, force: true }));
	const later = () => Date.now() + CACHE_MAX_AGE_MS + 60_000;

	it('is removed, the others and what is no cache of a repository stay', async () => {
		const { utimes } = await import('node:fs/promises');
		await utimes(join(dir, fresh), new Date(later()), new Date(later()));
		expect(await sweepOldCaches(dir, later(), () => Promise.resolve(false))).toBe(1);
		expect((await readdir(dir)).sort()).toEqual(['CACHEDIR.TAG', fresh, 'restic-check-cache-9']);
	});
	it('stays while a restic runs, and while it is in use', async () => {
		expect(await sweepOldCaches(dir, later(), () => Promise.resolve(true))).toBe(0);
		expect(await sweepOldCaches(dir, Date.now(), () => Promise.resolve(false))).toBe(0);
		expect(await readdir(dir)).toHaveLength(4);
	});
});

// regression: a check could say "repair the index" and the panel had nothing to do it with
describe('repairing a repository', () => {
	it('builds the index anew, or writes the damaged snapshots again without what is lost', () => {
		expect(repairArgs('index')).toEqual(['repair', 'index']);
		expect(repairArgs('snapshots')).toEqual(['repair', 'snapshots', '--forget']);
	});
});

// regression: restic ends a forget with 3 when it removed some snapshots and not others;
// all of them counted as gone
describe('a forget that left snapshots behind', () => {
	const run = { code: 3, stderr: 'unable to remove 7c1e pack file\n', exitError: null };

	it('names the ones the repository still has, by the ids that were asked for', () => {
		const there = new Set(['a'.repeat(64), 'c'.repeat(64)]);
		const e = notForgotten(['aaaaaaaa', 'bbbbbbbb', 'c'.repeat(64)], there, run);
		expect(e.code).toBe('exec_failed');
		expect(e.message).toBe(
			'restic forget: 2 of 3 snapshots were not removed (aaaaaaaa, cccccccc): unable to remove 7c1e pack file'
		);
		expect(e.detail).toEqual({ exit: 3, left: ['aaaaaaaa', 'c'.repeat(64)] });
	});

	it('is still not a clean end when every snapshot went', () => {
		const e = notForgotten(['aaaaaaaa'], new Set(), run);
		expect(e.message).toContain('ended with a warning after the snapshots were removed');
		expect(e.detail).toEqual({ exit: 3, left: [] });
	});
});

// regression: a check that could not run at all ended with 1 like one that found damage, and
// was recorded as "1 error in the repository"
describe('the outcome of a check', () => {
	const ended = (code: number, stderr = '') => ({ code, stdout: '', stderr, exitError: null });

	it('is what the summary of restic says', () => {
		expect(checkOutcome(ended(0), { num_errors: 0, suggest_prune: true })).toEqual({
			ok: true,
			errors: 0,
			suggestPrune: true,
			suggestRepairIndex: false
		});
		expect(checkOutcome(ended(1), { num_errors: 4 }).errors).toBe(4);
		// an older restic that says nothing of the number: damage all the same
		expect(checkOutcome(ended(1), {}).errors).toBe(1);
		expect(checkOutcome(ended(0), null).errors).toBe(0);
	});

	it('is the reason of restic itself when the check did not finish', () => {
		const run = ended(1, 'Fatal: unable to create lock in backend: no space left on device\n');
		expect(() => checkOutcome(run, null)).toThrow(
			/no space left on device \(the check did not finish: nothing is known of the repository\)/
		);
		expect(() => checkOutcome(ended(11, 'repository is already locked'), null)).toThrow(/locked/);
	});
});

describe('resticProgress', () => {
	it('tells each whole percent once, by the counters of the command, and hands over the summary', () => {
		const told: unknown[] = [];
		const ends: unknown[] = [];
		const read = resticProgress(
			{ emit: (_event: string, data: unknown) => void told.push(data) },
			{ files: 'files_restored', bytes: 'bytes_restored' },
			(j) => ends.push(j)
		);
		read({ message_type: 'status', percent_done: 0.101, files_restored: 1, bytes_restored: 5 });
		read({ message_type: 'status', percent_done: 0.109, files_restored: 2, bytes_restored: 6 });
		read({ message_type: 'status', percent_done: 0.2, files_done: 9, total_bytes: 50 });
		read({ message_type: 'verbose_status' });
		read({ message_type: 'summary', files_restored: 3 });
		expect(told).toEqual([
			{ percent: 10, filesDone: 1, bytesDone: 5, totalBytes: 0 },
			{ percent: 20, filesDone: 0, bytesDone: 0, totalBytes: 50 }
		]);
		expect(ends).toEqual([{ message_type: 'summary', files_restored: 3 }]);
	});
});
