// Remote disks under /mnt/<name>: SMB and NFS through the kernel, SFTP, S3 and WebDAV through rclone.
// Each disk is one systemd unit that mounts it, so systemd brings it back after a boot or a failure
// and nothing else waits for it. Secrets sit in root-only files next to it, never on a command line.
// The empty mount folder is immutable: while the disk is away nothing can be written to the local
// disk by mistake. Research: docs/research/remote-disks.md.
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { mapLimit } from '../../../src/lib/shared/limit.ts';
import { notUndone } from '../undone.ts';
import { REMOTE_DISKS_DIR } from '../../../src/lib/shared/sensitive-paths.ts';
import { cleanup } from '../cancel.ts';
import { randomBytes } from 'node:crypto';
import { chmod, cp, mkdir, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { exec, type ExecOptions } from '../exec.ts';
import { log } from '../log.ts';
import { platform } from '../os/index.ts';
import type { Step } from '../os/types.ts';
import type { SystemPackageId } from '../../../src/lib/shared/deps.ts';
import { mountPoints, REMOTE_DISK_CACHE } from '../mounts.ts';
import { defineOp, type OpContext } from './registry.ts';
import { installRclone, RCLONE_BIN, rcloneVersion } from './rclone.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type { RemoteDisk, RemoteDiskStatus } from '../../../src/lib/shared/agent/ops.ts';
import { totalMemory } from '../os/memory.ts';

export const DISKS_DIR = REMOTE_DISKS_DIR;
const CACHE_DIR = REMOTE_DISK_CACHE;
const UNIT_DIR = '/etc/systemd/system';
export const mountPath = (name: string): string => `/mnt/${name}`;
export const unitName = (name: string): string => `atc-disk-${name}.service`;
const confDir = (name: string): string => `${DISKS_DIR}/${name}`;
const cacheDir = (name: string): string => `${CACHE_DIR}/${name}`;

type Emit = OpContext['emit'];
type Kernel = Extract<RemoteDisk, { kind: 'smb' | 'nfs' }>;
type Rclone = Exclude<RemoteDisk, Kernel>;
const isKernel = (d: RemoteDisk): d is Kernel => d.kind === 'smb' || d.kind === 'nfs';

// ---- pure helpers (unit-tested) ------------------------------------------------------------------
/** One argument of `ExecStart=`: quoted, with systemd's specifiers and variables switched off. */
export const unitArg = (arg: string): string =>
	`"${arg.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%').replace(/\$/g, '$$$$')}"`;

const trimSlashes = (s: string): string => s.replace(/^\/+|\/+$/g, '');

/** Arguments of `mount` for a kernel file system; the password is only in the credentials file. */
export function mountArgs(d: Kernel, dir: string, target: string): string[] {
	const common = [d.readOnly ? 'ro' : 'rw', 'nosuid', 'nodev', '_netdev', 'soft'];
	if (d.kind === 'nfs')
		return [
			'-t',
			'nfs',
			'-o',
			[
				...common,
				`vers=${d.version}`,
				'timeo=100',
				'retrans=3',
				// version 3 locks through extra services on this server; without them it needs nolock
				...(d.version === '3' ? ['nolock'] : [])
			].join(','),
			`${d.host}:${d.path}`,
			target
		];
	return [
		'-t',
		'cifs',
		'-o',
		[
			...common,
			`credentials=${dir}/credentials`,
			`port=${d.port}`,
			`uid=${d.uid}`,
			`gid=${d.gid}`,
			'forceuid',
			'forcegid',
			'file_mode=0664',
			'dir_mode=0775',
			'iocharset=utf8',
			'echo_interval=15'
		].join(','),
		`//${d.host}/${trimSlashes(d.share)}`,
		target
	];
}

/** The path behind the rclone remote `disk:`. */
export function rclonePath(d: Rclone): string {
	if (d.kind === 's3') return [d.bucket, trimSlashes(d.prefix)].filter(Boolean).join('/');
	return d.kind === 'sftp' ? d.path : '';
}

/** rclone's config file; `obscured` is the password in rclone's own encoding. */
export function rcloneConf(d: Rclone, dir: string, obscured: string): string {
	const lines: Record<string, string> =
		d.kind === 'sftp'
			? {
					type: 'sftp',
					host: d.host,
					port: String(d.port),
					user: d.user,
					known_hosts_file: `${dir}/known_hosts`,
					...(d.privateKey ? { key_file: `${dir}/key` } : { pass: obscured }),
					// no helper commands on the other side: many servers allow files only
					shell_type: 'none'
				}
			: d.kind === 's3'
				? {
						type: 's3',
						provider: 'Other',
						endpoint: d.endpoint,
						region: d.region,
						access_key_id: d.accessKey,
						secret_access_key: d.secretKey
					}
				: {
						type: 'webdav',
						url: d.url,
						vendor: 'other',
						...(d.user ? { user: d.user, pass: obscured } : {})
					};
	return `[disk]\n${Object.entries(lines)
		.map(([k, v]) => `${k} = ${v}\n`)
		.join('')}`;
}

const NET_FLAGS = ['--contimeout', '10s', '--timeout', '60s'];

export function rcloneMountArgs(d: Rclone, dir: string, target: string, cache: string): string[] {
	return [
		'mount',
		`disk:${rclonePath(d)}`,
		target,
		'--config',
		`${dir}/rclone.conf`,
		'--allow-other',
		'--vfs-cache-mode',
		'writes',
		'--cache-dir',
		cache,
		'--vfs-cache-max-size',
		'5G',
		'--vfs-cache-min-free-space',
		'1G',
		// every listing is a paid request on S3
		'--dir-cache-time',
		d.kind === 's3' ? '5m' : '1m',
		'--uid',
		String(d.uid),
		'--gid',
		String(d.gid),
		'--umask',
		'002',
		...NET_FLAGS,
		// up only: reading a backup back is never held
		...(d.uploadLimit > 0 ? ['--bwlimit', `${d.uploadLimit}M:off`] : []),
		...(d.readOnly ? ['--read-only'] : [])
	];
}

/**
 * systemd tries a few times in a row and stops; from there on the agent tries, less and less often
 * (see `retryStoppedDisks`). Without a limit a server that refuses was asked twice a minute for good.
 */
const START_LIMIT = 'StartLimitIntervalSec=900\nStartLimitBurst=4';
/** A unit written before there was a limit, brought up to date; null when it is. */
export const withStartLimit = (unit: string): string | null =>
	unit.includes('StartLimitIntervalSec=0\n')
		? unit.replace('StartLimitIntervalSec=0', START_LIMIT)
		: null;

const MIB = 1024 * 1024;
/**
 * What the rclone of one mount may hold. Go lets its heap grow to twice what is in use before it
 * collects, and the files on their way up count as the unit's memory too. Measured with rclone
 * 1.76.1 over WebDAV (2026-12-24, 100 000 files walked, 1 GiB written and read back): without a
 * limit it stood at 611 MB of its own and 1163 MB with the page cache; with GOMEMLIMIT 256 MiB and
 * MemoryHigh 512 MB at 274 MB and 507 MB, no slower (write 10.4 s against 11.3 s, read 2.1 s
 * against 1.9 s). With 96 MiB and 192 MB the write took half as long again and the read five times
 * as long, so the floor is the pair that cost nothing. A sixteenth of the server's memory above
 * that, up to 1 GiB.
 */
export function rcloneMemory(totalBytes = totalMemory()): { goMb: number; highMb: number } {
	const goMb = Math.min(1024, Math.max(256, Math.floor(totalBytes / MIB / 16)));
	return { goMb, highMb: goMb * 2 };
}
/**
 * Ended before the apps and the databases when the server runs out of memory (they are at 0, a
 * scheduled task at 900): the mount comes back by itself, what it had not sent yet waits in its
 * cache on the disk.
 */
const RCLONE_OOM_SCORE = 500;
const memoryCare = (totalBytes?: number): string[] => {
	const { goMb, highMb } = rcloneMemory(totalBytes);
	return [
		`Environment=GOMEMLIMIT=${goMb}MiB`,
		`MemoryHigh=${highMb}M`,
		`OOMScoreAdjust=${RCLONE_OOM_SCORE}`
	];
};
/** The unit of an rclone mount written before it had these, brought up to date; null when it is. */
export const withMemoryCare = (unit: string, totalBytes?: number): string | null =>
	unit.includes('\nType=notify\n') &&
	!unit.includes('\nOOMScoreAdjust=') &&
	unit.includes('\nRestartSec=30\n')
		? unit.replace('\nRestartSec=30\n', `\n${memoryCare(totalBytes).join('\n')}\nRestartSec=30\n`)
		: null;
/** A unit of an earlier version as this one writes it. */
const upToDate = (unit: string): string => {
	const limited = withStartLimit(unit) ?? unit;
	return withMemoryCare(limited) ?? limited;
};

export function unitFile(d: RemoteDisk, totalBytes?: number): string {
	const dir = confDir(d.name);
	const target = mountPath(d.name);
	const line = (cmd: string, args: readonly string[]) => [cmd, ...args.map(unitArg)].join(' ');
	const service = isKernel(d)
		? [
				'Type=oneshot',
				'RemainAfterExit=yes',
				`ExecStart=${line('/usr/bin/mount', mountArgs(d, dir, target))}`,
				`ExecStop=${line('/usr/bin/umount', ['-l', target])}`,
				'Restart=on-failure'
			]
		: [
				'Type=notify',
				// a crashed rclone leaves a dead mount behind
				`ExecStartPre=-${line('/usr/bin/umount', ['-l', target])}`,
				`ExecStart=${line(RCLONE_BIN, rcloneMountArgs(d, dir, target, cacheDir(d.name)))}`,
				`ExecStopPost=-${line('/usr/bin/umount', ['-l', target])}`,
				'Restart=always',
				...memoryCare(totalBytes)
			];
	return `# Written by ATC Server; changes are overwritten.
[Unit]
Description=ATC remote disk ${d.name}
Wants=network-online.target
After=network-online.target
${START_LIMIT}

[Service]
${service.join('\n')}
RestartSec=30
TimeoutStartSec=60
TimeoutStopSec=30

[Install]
WantedBy=multi-user.target
`;
}

/** Where a TCP connection tells whether the server is there. */
export function endpointOf(d: RemoteDisk): { host: string; port: number } {
	if (d.kind === 'nfs') return { host: d.host, port: 2049 };
	if (d.kind === 'smb' || d.kind === 'sftp') return { host: d.host, port: d.port };
	const u = new URL(d.kind === 's3' ? d.endpoint : d.url);
	return { host: u.hostname, port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80) };
}

/** The place the files live in; files that wait for their upload must never end up in another one. */
export const locationOf = (d: RemoteDisk): string =>
	JSON.stringify([
		d.kind,
		endpointOf(d),
		d.kind === 'smb'
			? d.share
			: d.kind === 'nfs'
				? d.path
				: d.kind === 'webdav'
					? d.url
					: rclonePath(d)
	]);

/** `stat -f -c '%b %f %a %S'` → sizes; servers without a size report zero blocks. */
export function parseStatfs(
	text: string
): Pick<RemoteDiskStatus, 'totalBytes' | 'usedBytes' | 'availableBytes'> {
	const [blocks, free, avail, size] = text.trim().split(/\s+/).map(Number);
	// 1 PiB is what rclone claims when the server does not tell
	if (!blocks || !size || blocks * size >= 2 ** 50)
		return { totalBytes: null, usedBytes: null, availableBytes: null };
	return {
		totalBytes: blocks * size,
		usedBytes: (blocks - (free ?? 0)) * size,
		availableBytes: (avail ?? 0) * size
	};
}

/** The reason in the output of mount or rclone: the last line that says something. */
export function failureLine(text: string): string | null {
	const lines = text
		.split('\n')
		.map((l) =>
			l
				.replace(/^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d\s+/, '')
				.replace(/^<[^>]*>:\s*/, '')
				.replace(/^(CRITICAL|ERROR|NOTICE|Failed to \w+)\s*:\s*/, '')
				.trim()
		)
		.filter((l) => l && !/^(Refer to the |dmesg|Usage|Use "rclone)/i.test(l));
	return lines.at(-1)?.slice(0, 500) ?? null;
}

// ---- helpers -------------------------------------------------------------------------------------
export const remoteDiskNames = (): Promise<string[]> => readdir(DISKS_DIR).catch(() => []);
const isMounted = async (path: string): Promise<boolean> => (await mountPoints()).includes(path);

/** Runs a command and turns its failure into the server's own words. */
async function attempt(cmd: string, args: readonly string[], opts: ExecOptions): Promise<string> {
	try {
		return (await exec(cmd, args, opts)).stdout;
	} catch (e) {
		const stderr = e instanceof AgentError && (e.detail as { stderr?: string })?.stderr;
		throw new AgentError('exec_failed', (stderr && failureLine(stderr)) || errMessage(e));
	}
}

/**
 * A package a feature needs: installed where it is missing. One that comes with install.sh counts
 * too: a server may have lost it, or was installed before the feature needed it.
 */
export async function ensurePackage(id: SystemPackageId, emit: Emit): Promise<void> {
	const { packages, packageNames } = platform();
	const names = packageNames[id];
	if (!names || (await packages.installed(names)).size > 0) return;
	const step: Step = async (cmd, args, opts) => void (await attempt(cmd, args, opts ?? {}));
	emit('log', { line: `installing ${names[0]}` });
	// a repository that does not answer must not stop a package another one has
	await packages.refresh(step).catch(() => undefined);
	await packages.install(names.slice(0, 1), step, { recommended: false });
}

const RPCBIND = ['rpcbind.socket', 'rpcbind.service'];
/**
 * The NFS client brings rpcbind, which listens on every address; a client does not need it. Closed
 * each time an NFS disk is applied and looked at afterwards. Audit 2026-12-23: it was closed once,
 * right after the package was installed, the answer was not read, and a close that failed then was
 * never tried again: the service stayed open to everyone and nothing said so. Gives back what to
 * tell the administrator when it still runs.
 */
export async function closeRpcbind(emit: Emit): Promise<string[]> {
	await exec('systemctl', ['disable', '--now', ...RPCBIND], { okCodes: [0, 1, 5] }).catch(
		() => undefined
	);
	const running: string[] = [];
	for (const unit of RPCBIND) {
		const state = await exec('systemctl', ['is-active', unit], { okCodes: [0, 3, 4] }).then(
			(r) => r.stdout.trim(),
			() => 'unknown'
		);
		if (state === 'active' || state === 'activating' || state === 'unknown') running.push(unit);
	}
	if (!running.length) return [];
	const warning = `${running.join(' and ')} could not be stopped and may listen on every address of the server; a disk does not need it: systemctl disable --now ${RPCBIND.join(' ')}`;
	emit('log', { line: `!! ${warning}` });
	log.warn({ running }, 'rpcbind could not be stopped');
	return [warning];
}

/** What the kind of disk needs on the server; gives back what the administrator should hear. */
async function prepare(d: RemoteDisk, ctx: OpContext): Promise<string[]> {
	if (d.kind === 'smb') {
		await ensurePackage('cifs-utils', ctx.emit);
		return [];
	}
	if (d.kind === 'nfs') {
		await ensurePackage('nfs-common', ctx.emit);
		return closeRpcbind(ctx.emit);
	}
	await ensurePackage('fuse3', ctx.emit);
	if (!(await rcloneVersion())) await installRclone(ctx);
	return [];
}

/** Host keys are learned on the first connection and kept: a changed server is refused later. */
async function knownHosts(
	d: Extract<RemoteDisk, { kind: 'sftp' }>,
	previous: string | null
): Promise<string> {
	const label = d.port === 22 ? d.host : `[${d.host}]:${d.port}`;
	if (previous?.split('\n').some((l) => l.startsWith(`${label} `))) return previous;
	const r = await exec('ssh-keyscan', ['-T', '8', '-p', String(d.port), d.host], {
		timeoutMs: 20_000,
		okCodes: [0, 1]
	});
	const keys = r.stdout
		.split('\n')
		.filter((l) => l && !l.startsWith('#'))
		.join('\n');
	if (!keys) throw new AgentError('exec_failed', `${d.host}:${d.port}: no SSH server answers`);
	return `${keys}\n`;
}

async function writeSecrets(d: RemoteDisk, dir: string, previousHosts: string | null) {
	const put = (file: string, text: string) => writeFile(`${dir}/${file}`, text, { mode: 0o600 });
	await mkdir(dir, { recursive: true, mode: 0o700 });
	await chmod(dir, 0o700);
	await put('disk.json', JSON.stringify({ ...endpointOf(d), location: locationOf(d) }));
	// the unit once more: the agent's start writes it again when it is gone (see `unitRepair`)
	await put(UNIT_COPY, unitFile(d));
	if (d.kind === 'smb')
		await put(
			'credentials',
			`username=${d.user}\npassword=${d.password}\n${d.domain ? `domain=${d.domain}\n` : ''}`
		);
	if (isKernel(d)) return;
	if (d.kind === 'sftp') {
		await put('known_hosts', await knownHosts(d, previousHosts));
		if (d.privateKey) await put('key', `${d.privateKey.replace(/\r/g, '').trim()}\n`);
	}
	const password = d.kind === 's3' ? '' : d.password;
	const obscured = password
		? (await exec(RCLONE_BIN, ['obscure', '-'], { input: password })).stdout.trim()
		: '';
	await put('rclone.conf', rcloneConf(d, dir, obscured));
}

/** Connects once in a scratch folder: lists the folder and, unless read-only, writes a small file. */
async function trial(d: RemoteDisk, emit: Emit, previousHosts: string | null): Promise<void> {
	const dir = `/run/atc-server/disk-${randomBytes(6).toString('hex')}`;
	const probe = `.atc-check-${randomBytes(4).toString('hex')}`;
	await mkdir(dir, { recursive: true, mode: 0o700 });
	try {
		await writeSecrets(d, dir, previousHosts);
		emit('log', { line: 'connecting' });
		if (isKernel(d)) {
			const target = `${dir}/mnt`;
			await mkdir(target);
			await attempt('mount', mountArgs(d, dir, target), { timeoutMs: 60_000 });
			try {
				await attempt('ls', [target], { timeoutMs: 30_000 });
				if (!d.readOnly) {
					emit('log', { line: 'writing a test file' });
					await attempt('sh', ['-c', 'echo ok > "$1" && rm "$1"', 'sh', `${target}/${probe}`], {
						timeoutMs: 30_000
					});
				}
			} finally {
				await cleanup(() => exec('umount', ['-l', target], { okCodes: [0, 1, 32] }));
			}
			return;
		}
		const flags = [
			'--config',
			`${dir}/rclone.conf`,
			'--retries',
			'1',
			'--low-level-retries',
			'2',
			...NET_FLAGS
		];
		const base = rclonePath(d);
		const opts = { timeoutMs: 60_000 };
		await attempt(RCLONE_BIN, ['lsf', `disk:${base}`, '--max-depth', '1', ...flags], opts);
		if (d.readOnly) return;
		emit('log', { line: 'writing a test file' });
		const file = `disk:${base && !base.endsWith('/') ? `${base}/` : base}${probe}`;
		await attempt(RCLONE_BIN, ['rcat', file, ...flags], { ...opts, input: 'ok' });
		await attempt(RCLONE_BIN, ['deletefile', file, ...flags], opts);
	} finally {
		// only plain files of ours are left: never walk into a mount that did not come off
		if (!(await isMounted(`${dir}/mnt`))) await rm(dir, { recursive: true, force: true });
	}
}

/** Disks whose state is read at one time. */
const STATUS_AT_ONCE = 2;
/** Asks systemd, or tells it something that may find nothing to do (a unit that is not there). */
const systemctl = (args: string[], timeoutMs = 100_000) =>
	exec('systemctl', args, { timeoutMs, okCodes: [0, 1, 3, 4, 5] });
/**
 * Tells systemd something that must happen. The loose codes above are what a question needs; used
 * for changes too, an `enable` that failed left a disk that mounted now and not after the next
 * restart of the server, with the job ended as done (audit 2026-12-23).
 */
const systemctlDo = (args: string[], timeoutMs = 100_000) => exec('systemctl', args, { timeoutMs });

/** Enables the unit and looks whether systemd has it so: it starts with the server, or it does not. */
async function enableUnit(name: string): Promise<void> {
	await systemctlDo(['enable', unitName(name)]);
	const r = await systemctl(['is-enabled', unitName(name)]);
	if (!enabledState(r.stdout))
		throw new AgentError(
			'exec_failed',
			`${unitName(name)} is not set to start with the server (${r.stdout.trim() || 'no answer'})`
		);
}
/** What `systemctl is-enabled` says of a unit that starts with the server. */
export const enabledState = (out: string): boolean =>
	/^(enabled|enabled-runtime)$/.test(out.trim());

/** What the user is told when the empty mount folder could not be closed to writing. */
export const UNGUARDED_FOLDER =
	'the empty folder could not be closed to writing (the file system refuses it): while the disk is not connected, what is written there lands on the disk of the server';

/**
 * Creates the empty mount folder. `+i` is refused by some file systems, which is no reason to
 * stop; false then, so that the owner hears that the folder is not guarded.
 */
async function prepareFolder(path: string): Promise<boolean> {
	if (await isMounted(path)) return true;
	await mkdir(path, { recursive: true, mode: 0o755 });
	if ((await readdir(path)).length > 0)
		throw new AgentError('conflict', `${path}: the folder is not empty`);
	const r = await exec('chattr', ['+i', path], { okCodes: [0, 1] }).catch(() => null);
	return r?.code === 0;
}

async function unitError(name: string): Promise<string | null> {
	const r = await exec(
		'journalctl',
		['-u', unitName(name), '-o', 'cat', '-n', '30', '--no-pager'],
		{ okCodes: [0, 1] }
	);
	return failureLine(
		r.stdout
			.split('\n')
			.filter((l) => !l.startsWith('atc-disk-') && !/ATC remote disk|^umount: /.test(l))
			.join('\n')
	);
}

async function restartAndWait(name: string): Promise<void> {
	retries.delete(name);
	await systemctl(['reset-failed', unitName(name)]);
	// --no-block and a poll of our own: the first failure is enough, systemd goes on trying
	await systemctl(['restart', '--no-block', unitName(name)]);
	const end = Date.now() + 70_000;
	while (Date.now() < end) {
		await sleep(500);
		const r = await systemctl(['show', '-p', 'ActiveState,SubState', unitName(name)]);
		if (/ActiveState=active/.test(r.stdout) && (await isMounted(mountPath(name)))) return;
		if (/ActiveState=failed|SubState=auto-restart/.test(r.stdout)) break;
	}
	throw new AgentError(
		'exec_failed',
		(await unitError(name)) ?? 'the disk did not come up in time'
	);
}

async function teardown(name: string): Promise<void> {
	const path = mountPath(name);
	await systemctl(['disable', '--now', unitName(name)]);
	if (await isMounted(path)) await exec('umount', ['-l', path]);
	// a unit systemd still has enabled would be started at the next boot from a file that is gone
	// by then only if the removal below works: looked at before the file goes
	const still = await systemctl(['is-enabled', unitName(name)]);
	if (enabledState(still.stdout))
		throw new AgentError('exec_failed', `${unitName(name)} could not be switched off`);
	await rm(`${UNIT_DIR}/${unitName(name)}`, { force: true });
	await systemctlDo(['daemon-reload']);
	await systemctl(['reset-failed', unitName(name)]);
	if (await isMounted(path)) throw new AgentError('conflict', `${path}: still mounted`);
	await exec('chattr', ['-i', path], { okCodes: [0, 1] });
	// rmdir only removes an empty folder: data of the remote side can never be deleted here
	await rmdir(path).catch(() => undefined);
	await rm(confDir(name), { recursive: true, force: true });
	await rm(cacheDir(name), { recursive: true, force: true });
}

function reachable(host: string, port: number): Promise<boolean> {
	return new Promise((done) => {
		const socket = connect({ host, port });
		const end = (ok: boolean) => {
			socket.destroy();
			done(ok);
		};
		socket.setTimeout(4000, () => end(false));
		socket.once('connect', () => end(true));
		socket.once('error', () => end(false));
	});
}

// ---- trying again --------------------------------------------------------------------------------
const RETRY_FIRST_MS = 5 * 60_000;
const RETRY_MAX_MS = 60 * 60_000;
/** Minutes until the next try after `tries` that did not help: 5, 10, 20, 40, then every hour. */
export const retryWait = (tries: number): number =>
	Math.min(RETRY_FIRST_MS * 2 ** tries, RETRY_MAX_MS);

/**
 * The server answered and refused, or what was asked for is not there: trying again changes
 * nothing, somebody has to. (Another host key, a wrong password or key, a share that is gone.)
 */
export const isLasting = (error: string | null): boolean =>
	error !== null &&
	/host key|knownhosts|known_hosts|REMOTE HOST IDENTIFICATION|unable to authenticate|permission denied|access denied|logon.?failure|mount error\((1|2|13)\)|InvalidAccessKeyId|SignatureDoesNotMatch|NoSuchBucket|\b(401|403)\b|unauthorized|invalid credentials/i.test(
		error
	);

/** Disks systemd stopped trying: when the next try is (null: none, it needs a hand). */
const retries = new Map<string, { tries: number; at: number | null }>();
const retryAt = (name: string): string | null | undefined => {
	const r = retries.get(name);
	return r && (r.at === null ? null : new Date(r.at).toISOString());
};

/** `systemctl show -p Id -p ActiveState a b …`: a block of lines for each unit, by its name. */
export function parseActiveStates(out: string): Map<string, string> {
	const states = new Map<string, string>();
	for (const block of out.split(/\n\s*\n/)) {
		const id = /^Id=(.+)$/m.exec(block)?.[1];
		const state = /^ActiveState=(.+)$/m.exec(block)?.[1];
		if (id && state) states.set(id.trim(), state.trim());
	}
	return states;
}

/** Every minute: starts the disks whose time has come. */
export async function retryStoppedDisks(now = Date.now()): Promise<void> {
	const names = await remoteDiskNames();
	for (const known of retries.keys()) if (!names.includes(known)) retries.delete(known);
	if (names.length === 0) return;
	// one program for all of them: each disk had its own, every minute (audit 2026-12-23)
	const states = parseActiveStates(
		(await systemctl(['show', '-p', 'Id', '-p', 'ActiveState', ...names.map(unitName)])).stdout
	);
	for (const name of names) {
		const state = states.get(unitName(name));
		if (state === 'active') retries.delete(name);
		if (state !== 'failed') continue;
		const known = retries.get(name);
		if (known?.at === null) continue;
		if (known && now < known.at) continue;
		const error = await unitError(name);
		if (isLasting(error)) {
			log.warn({ name, error }, 'remote disk refused, not tried again');
			retries.set(name, { tries: known?.tries ?? 0, at: null });
			continue;
		}
		if (known) {
			await systemctl(['reset-failed', unitName(name)]);
			await systemctl(['start', '--no-block', unitName(name)]);
		}
		const tries = known ? known.tries + 1 : 0;
		retries.set(name, { tries, at: now + retryWait(tries) });
	}
}

/** The unit of a disk as it was written last, kept beside its secrets (see `unitRepair`). */
const UNIT_COPY = 'unit';

/**
 * What the agent's start writes for one disk, from its unit and the copy kept beside its secrets.
 * Taking the panel off with `--stop-hosting` deletes the units and keeps the records; a unit was
 * written only when a disk was saved, so after the panel was installed again no disk came back and
 * "connect again" had nothing to start (audit 2026-12-23). A disk saved before there was a copy
 * gets one from its unit.
 */
export function unitRepair(
	unit: string | null,
	copy: string | null
): { unit?: string; copy?: string; lost?: true } {
	if (unit === null) {
		if (copy === null) return { lost: true };
		return { unit: upToDate(copy) };
	}
	const text = upToDate(unit);
	return { ...(text !== unit ? { unit: text } : {}), ...(copy !== text ? { copy: text } : {}) };
}

/**
 * At the agent's start: units of earlier versions get the limit, a unit that is gone is written
 * again and started, and the minute look begins.
 */
export async function watchRemoteDisks(): Promise<void> {
	let changed = false;
	const back: string[] = [];
	for (const name of await remoteDiskNames()) {
		const path = `${UNIT_DIR}/${unitName(name)}`;
		const kept = `${confDir(name)}/${UNIT_COPY}`;
		const unit = await readFile(path, 'utf8').catch(() => null);
		const fix = unitRepair(unit, await readFile(kept, 'utf8').catch(() => null));
		if (fix.lost) log.warn({ name }, 'remote disk without a unit: save it again in the panel');
		if (fix.copy !== undefined) await writeFile(kept, fix.copy, { mode: 0o600 });
		if (fix.unit === undefined) continue;
		await writeFile(path, fix.unit, { mode: 0o644 });
		changed = true;
		if (unit === null) back.push(name);
	}
	if (changed) await systemctlDo(['daemon-reload']);
	for (const name of back) {
		await prepareFolder(mountPath(name));
		await mkdir(cacheDir(name), { recursive: true, mode: 0o700 });
		await enableUnit(name);
		await systemctl(['reset-failed', unitName(name)]);
		await systemctl(['start', '--no-block', unitName(name)]);
		log.info({ name }, 'remote disk unit written again');
	}
	setInterval(
		() =>
			void retryStoppedDisks().catch((err: unknown) =>
				log.warn({ err }, 'remote disks not looked at')
			),
		60_000
	).unref();
}

type SavedServer = { host: string; port: number; location: string };
const savedServer = (name: string): Promise<SavedServer | null> =>
	readFile(`${confDir(name)}/disk.json`, 'utf8').then(
		(t) => JSON.parse(t) as SavedServer,
		() => null
	);

/**
 * Files in rclone's write cache that still wait for their upload. No cache at all is none; a cache
 * that cannot be read rejects: "unknown" must not pass for "nothing waits" (audit 2026-12-23).
 */
export async function pendingUploads(
	name: string,
	meta = `${cacheDir(name)}/vfsMeta`
): Promise<number> {
	const r = await exec('grep', ['-rlE', '"Dirty": *true', '--include=*', meta], {
		okCodes: [0, 1, 2]
	});
	// no cache yet, or a record rclone removed between the listing and the read: no error of it
	const errors = r.stderr.split('\n').filter((l) => l && !/No such file or directory/.test(l));
	if (r.code === 2 && errors.length > 0)
		throw new Error(`the upload cache of ${name} cannot be read: ${errors[0]}`);
	return r.stdout.split('\n').filter(Boolean).length;
}

/** Throws while files of the disk wait for their upload, or while nobody can tell. */
export async function refuseWaitingUploads(
	name: string,
	count: (name: string) => Promise<number> = pendingUploads
): Promise<void> {
	const waiting = await count(name).catch((e: unknown) => {
		throw new AgentError(
			'conflict',
			`whether files still wait for their upload to the current server cannot be told, so nothing was changed: ${errMessage(e)}`
		);
	});
	if (waiting > 0)
		throw new AgentError(
			'conflict',
			`${waiting} files still wait for their upload to the current server`
		);
}

async function statusOf(name: string, countPending = true): Promise<RemoteDiskStatus> {
	const none = { totalBytes: null, usedBytes: null, availableBytes: null };
	// not known is not none: a backup counted as arrived while its files lay here (audit 2026-12-26)
	const pending = countPending ? await pendingUploads(name).catch(() => null) : 0;
	const path = mountPath(name);
	if (!(await isMounted(path))) {
		const r = await systemctl(['show', '-p', 'ActiveState', unitName(name)]);
		const trying = /ActiveState=(activating|deactivating)/.test(r.stdout);
		return {
			name,
			state: trying ? 'connecting' : 'stopped',
			...none,
			pending,
			error: await unitError(name),
			...(trying ? {} : { retryAt: retryAt(name) })
		};
	}
	const server = await savedServer(name);
	if (server && !(await reachable(server.host, server.port)))
		return { name, state: 'unreachable', ...none, pending, error: null };
	// in children with a hard limit: a dead server blocks these calls, and with them a thread here
	const limited = (args: string[]) =>
		exec('timeout', ['-k', '1', '8', ...args], { timeoutMs: 12_000 }).catch(() => null);
	// an answering server may still refuse (new host key, changed password): the folder must open
	if (!(await limited(['ls', '-U', path])))
		return { name, state: 'failing', ...none, pending, error: await unitError(name) };
	const stat = await limited(['stat', '-f', '-c', '%b %f %a %S', path]);
	return {
		name,
		state: 'connected',
		...(stat ? parseStatfs(stat.stdout) : none),
		pending,
		error: null
	};
}

// ---- ops -----------------------------------------------------------------------------------------
defineOp('remotedisk.apply', async ({ disk, create }, ctx) => {
	const { name } = disk;
	const dir = confDir(name);
	const unit = `${UNIT_DIR}/${unitName(name)}`;
	const known = (await remoteDiskNames()).includes(name);
	if (create && known) throw new AgentError('conflict', `${name}: already exists`);
	if (create) {
		const there = await readdir(mountPath(name)).catch(() => []);
		if (there.length > 0 || (await isMounted(mountPath(name))))
			throw new AgentError('conflict', `${mountPath(name)}: the folder is in use`);
	}
	const moved = known && (await savedServer(name))?.location !== locationOf(disk);
	if (moved) await refuseWaitingUploads(name);
	const warnings = await prepare(disk, ctx);
	const hosts = await readFile(`${dir}/known_hosts`, 'utf8').catch(() => null);
	await trial(disk, ctx.emit, hosts);

	const backup = known ? `/run/atc-server/disk-old-${randomBytes(6).toString('hex')}` : null;
	const oldUnit = await readFile(unit, 'utf8').catch(() => null);
	let backupKept = false;
	if (backup) await cp(dir, backup, { recursive: true, mode: 0 });
	try {
		ctx.emit('log', { line: `mounting ${mountPath(name)}` });
		if (known) await systemctl(['stop', unitName(name)]);
		// counted again now that nothing can write any more: the disk was mounted and written to
		// while packages were installed and the new server was tried, and what came in then went
		// with the cache (audit 2026-12-23). Refused here, the settings of before come back below.
		if (moved) await refuseWaitingUploads(name);
		await rm(dir, { recursive: true, force: true });
		await writeSecrets(disk, dir, hosts);
		if (moved) await rm(cacheDir(name), { recursive: true, force: true });
		await mkdir(cacheDir(name), { recursive: true, mode: 0o700 });
		await writeFile(unit, unitFile(disk), { mode: 0o644 });
		await systemctlDo(['daemon-reload']);
		if (!(await prepareFolder(mountPath(name)))) warnings.push(UNGUARDED_FOLDER);
		await enableUnit(name);
		await restartAndWait(name);
	} catch (e) {
		const failed = await cleanup(async () => {
			if (!backup) return teardown(name);
			// a known disk always gets its settings back, also one whose unit file is missing: the
			// teardown it got then deleted its cache too, with the files that wait for their upload
			await systemctl(['stop', unitName(name)]);
			await rm(dir, { recursive: true, force: true });
			await cp(backup, dir, { recursive: true });
			await chmod(dir, 0o700);
			if (oldUnit === null) {
				await systemctl(['disable', unitName(name)]);
				await rm(unit, { force: true });
			} else await writeFile(unit, oldUnit, { mode: 0o644 });
			await systemctlDo(['daemon-reload']);
			await systemctl(['reset-failed', unitName(name)]);
			if (oldUnit === null) return;
			await systemctl(['restart', '--no-block', unitName(name)]);
			ctx.emit('log', { line: 'the previous settings are back in use' });
		}).then(
			() => null,
			(err: unknown) => ({ err })
		);
		if (failed === null) throw e;
		// The copy of the settings of before is the only one left: it stays where it is, named in
		// the error, instead of going with the `finally` below (audit 2026-12-23).
		const kept = backup;
		backupKept = kept !== null;
		throw notUndone(e, [
			{
				what: kept
					? `the settings of ${name} of before (a copy is in ${kept} until the server restarts)`
					: `what was written for ${name}`,
				err: failed.err
			}
		]);
	} finally {
		if (backup && !backupKept) await rm(backup, { recursive: true, force: true });
	}
	log.info({ name, kind: disk.kind }, 'remote disk mounted');
	return { ok: true as const, ...(warnings.length ? { warnings } : {}) };
});

defineOp('remotedisk.status', async ({ names, pending }) => ({
	// each one asks its server and starts programs of its own: a few at a time
	disks: await mapLimit(names, STATUS_AT_ONCE, (name) => statusOf(name, pending))
}));

defineOp('remotedisk.reconnect', async ({ name }) => {
	if (!(await remoteDiskNames()).includes(name))
		throw new AgentError('not_found', `${name}: no such disk`);
	// a mount that still holds files must not be taken down for a server that is not there
	const server = await savedServer(name);
	if (server && !(await reachable(server.host, server.port)))
		throw new AgentError('exec_failed', `${server.host}:${server.port} does not answer`);
	await restartAndWait(name);
	return { ok: true as const };
});

defineOp('remotedisk.remove', async ({ name }) => {
	await teardown(name);
	log.info({ name }, 'remote disk removed');
	return { ok: true as const };
});
