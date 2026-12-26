// What is written for a remote disk: its unit, its mount command, the settings of rclone.
import type { RemoteDisk, RemoteDiskStatus } from '../../../src/lib/shared/agent/ops.ts';
import { REMOTE_DISKS_DIR } from '../../../src/lib/shared/sensitive-paths.ts';
import { REMOTE_DISK_CACHE } from '../mounts.ts';
import { totalMemory } from '../os/memory.ts';
import { RCLONE_BIN } from './rclone.ts';

export const DISKS_DIR = REMOTE_DISKS_DIR;
const CACHE_DIR = REMOTE_DISK_CACHE;
export const UNIT_DIR = '/etc/systemd/system';
export const mountPath = (name: string): string => `/mnt/${name}`;
export const unitName = (name: string): string => `atc-disk-${name}.service`;
export const confDir = (name: string): string => `${DISKS_DIR}/${name}`;
export const cacheDir = (name: string): string => `${CACHE_DIR}/${name}`;

type Kernel = Extract<RemoteDisk, { kind: 'smb' | 'nfs' }>;
type Rclone = Exclude<RemoteDisk, Kernel>;
export const isKernel = (d: RemoteDisk): d is Kernel => d.kind === 'smb' || d.kind === 'nfs';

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

export const NET_FLAGS = ['--contimeout', '10s', '--timeout', '60s'];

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
export const upToDate = (unit: string): string => {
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
