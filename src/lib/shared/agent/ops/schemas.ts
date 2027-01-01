// Every privileged operation the agent offers: name, params schema, result schema.
// The panel client and the agent server both import this file, so the two sides cannot drift.
import { z } from 'zod';

/** The repository every server has: a folder the panel never removes, moves or lets go of. */
export const DEFAULT_REPO_PATH = '/var/backups/atc-restic';

export const nonNeg = z.number().int().nonnegative();
export const unitName = z
	.string()
	.min(1)
	.max(256)
	.regex(/^[A-Za-z0-9:_.@\\-]+$/);
export const journalEntry = z.object({
	cursor: z.string(),
	at: z.string(), // ISO
	priority: z.number().int().min(0).max(7),
	unit: z.string().nullable(),
	identifier: z.string().nullable(),
	pid: nonNeg.nullable(),
	message: z.string()
});
export type JournalEntry = z.infer<typeof journalEntry>;
/** Absolute, normalized, NUL-free path. */
export const absPath = z
	.string()
	.min(1)
	.max(4096)
	.refine(
		(p) => p.startsWith('/') && !p.includes('\0') && !/(^|\/)\.\.(\/|$)/.test(p),
		'absolute path required'
	);
export const fsEntry = z.object({
	name: z.string(),
	path: z.string(),
	type: z.enum(['file', 'dir', 'symlink', 'other']),
	size: nonNeg,
	mode: nonNeg,
	uid: nonNeg,
	gid: nonNeg,
	user: z.string(),
	group: z.string(),
	mtime: z.string(),
	target: z.string().nullable()
});
export type FsEntry = z.infer<typeof fsEntry>;
/**
 * The account that talks to Git servers with the token of a Git account, or reads a repository
 * before its app exists. Neither the app's own account (it must not see the token) nor the panel's:
 * whoever is in the panel's group may ask the root agent for anything, and what git reads here comes
 * from strangers. The agent makes it at its start.
 */
export const GIT_USER = 'atc-git';
export const unixName = z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/);
/**
 * What the password of a Linux account may be made of: `chpasswd` reads one `name:password` record a
 * line, so a line end in it starts a second record, and a NUL ends the text for the programs behind it.
 */
export const PASSWORD_TEXT = /^[^\r\n\0]*$/;
/** The password of a Linux account, for the form and for the agent alike. */
export const accountPassword = (min: number, says: { short?: string; text?: string } = {}) =>
	z.string().min(min, says.short).max(256).regex(PASSWORD_TEXT, says.text);
/** A scheduled task: also its unit name `atc-task-<id>`. */
export const TASK_ID = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
/** A position in a task's run log: the file (device:inode) and a byte offset. */
export const RUN_CURSOR = z
	.object({ file: z.string().max(64), offset: z.number().int().min(0) })
	.strict();
/** RFC 1123 host name: dot-separated labels of lowercase letters, digits and inner dashes. */
export const HOUR_MINUTE_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const LOCALE_RE = /^[A-Za-z]{1,8}(?:_[A-Z]{2})?(?:\.(?:UTF-8|utf8))?(?:@[a-z]+)?$/;
export const HOSTNAME_RE =
	/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
export const dockerId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/);
/** `host[:port]` of an image registry, as image names start with it; Docker Hub is `docker.io`. */
export const registryHost = z
	.string()
	.max(200)
	.regex(/^(?=.*[.:])[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/);
export const registryAccount = z
	.object({
		host: registryHost,
		user: z
			.string()
			.min(1)
			.max(200)
			.regex(/^[^\s:]+$/),
		password: z.string().min(1).max(10_000)
	})
	.strict();
/** The name of a container, volume or network as the forms take it. */
export const newDockerName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/);
/** Any that is there: longer, since the panel sets a container aside under its name and a suffix. */
export const dockerName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/);
export const dockerPort = z.object({
	ip: z.string().nullable(),
	host: nonNeg.nullable(),
	container: nonNeg,
	proto: z.string()
});
export const dockerContainer = z.object({
	id: z.string(),
	name: z.string(),
	image: z.string(),
	/** The image it runs: its name may stand for a newer one by now. An agent before 1.86.1 sends none. */
	imageId: z.string().optional(),
	state: z.string(),
	status: z.string(),
	created: z.string(),
	labels: z.record(z.string(), z.string()),
	ports: z.array(dockerPort),
	managed: z.boolean(),
	composeProject: z.string().nullable(),
	/** Addresses on the networks it is attached to right now; empty while stopped. */
	addresses: z.array(z.string()),
	/** Shares the network of the server: its ports are the server's ports. */
	hostNetwork: z.boolean(),
	/** The image on disk is newer than the one the container was created from. */
	imageUpdate: z.boolean()
});
export type DockerContainer = z.infer<typeof dockerContainer>;
export const dockerNetwork = z.object({
	id: z.string(),
	name: z.string(),
	driver: z.string(),
	scope: z.string(),
	internal: z.boolean(),
	subnet: z.string().nullable(),
	/** Names of the containers attached right now. */
	containers: z.array(z.string()),
	/** bridge / host / none: part of the engine, cannot be removed. */
	builtin: z.boolean(),
	managed: z.boolean()
});
export type DockerNetwork = z.infer<typeof dockerNetwork>;
export const ipAddress = z.string().regex(/^[0-9a-fA-F.:]{3,45}(\/\d{1,3})?$/);
export const firewallRule = z.object({
	num: nonNeg,
	to: z.string(),
	action: z.string(),
	direction: z.string(),
	from: z.string(),
	v6: z.boolean(),
	comment: z.string().nullable(),
	/** What an application profile named in `to` stands for: `22/tcp`, `80,443/tcp|443/udp`. */
	ports: z.string().optional()
});
export type FirewallRule = z.infer<typeof firewallRule>;
export const sshConfig = z.object({
	/** The main port: the one the panel writes. */
	port: nonNeg,
	/** Every port sshd listens on, the main one first. */
	ports: z.array(nonNeg),
	permitRootLogin: z.string(),
	passwordAuthentication: z.boolean(),
	pubkeyAuthentication: z.boolean(),
	/** Users with sudo rights that have at least one authorized key (lockout guard input). */
	sudoUsersWithKeys: z.array(z.string()),
	/** root has an authorized key: "key only" root login lets someone in. */
	rootHasKey: z.boolean(),
	/** root and every administrator with a login shell, with what each could sign in with. */
	admins: z.array(z.object({ name: z.string(), key: z.boolean(), password: z.boolean() }))
});
export type SshConfig = z.infer<typeof sshConfig>;
export const sshKey = z.object({
	type: z.string(),
	fingerprint: z.string(),
	bits: nonNeg,
	comment: z.string()
});
export type SshKey = z.infer<typeof sshKey>;
export const resticTag = z.string().regex(/^[a-z0-9][A-Za-z0-9:_.-]{0,150}$/);
/** Empty = unencrypted repository (restic `--insecure-no-password`); otherwise at least 8 characters. */
export const repoPassword = z
	.string()
	.max(512)
	.refine((p) => p === '' || p.length >= 8, 'empty or at least 8 characters');
/** An http address that holds no secret: no user, no password and no query. */
export function plainHttpAddress(text: string): boolean {
	const u = URL.parse(text);
	return (
		u !== null &&
		(u.protocol === 'https:' || u.protocol === 'http:') &&
		!u.username &&
		!u.password &&
		!/[?#\s]/.test(text)
	);
}
/** The address of a backup server, without a slash at the end; user and password go beside it. */
const backupServerUrl = z
	.string()
	.max(500)
	.refine(plainHttpAddress, 'an http or https address')
	.transform((text) => text.replace(/\/+$/, ''));
export const resticRepo = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('local'),
		path: absPath,
		/**
		 * The disk the folder is on when that is not the system disk. While it is not mounted nothing
		 * runs: the empty mount folder would take the backup onto the server's own disk.
		 */
		mount: absPath.optional(),
		password: repoPassword
	}),
	z.object({
		kind: z.literal('sftp'),
		user: z.string().regex(/^[a-z_][a-z0-9_.-]{0,31}$/),
		// a name or an address: it goes into an ssh command line, where a leading dash is an option
		host: z
			.string()
			.min(1)
			.max(253)
			.regex(/^[A-Za-z0-9[][A-Za-z0-9.:[\]-]*$/),
		port: z.number().int().min(1).max(65535).default(22),
		path: z.string().min(1).max(500),
		/** Private key file on this server (root-only, 0600). */
		// the ssh arguments are one string split at spaces: a space in a path would add an option
		keyFile: absPath.refine((p) => !/\s/.test(p)),
		knownHostsFile: absPath.refine((p) => !/\s/.test(p)).optional(),
		password: repoPassword
	}),
	z.object({
		kind: z.literal('s3'),
		/** `s3.eu-central-1.amazonaws.com` or `https://minio.example.com:9000`. */
		endpoint: z.string().min(1).max(253),
		bucket: z.string().min(1).max(200),
		prefix: z.string().max(200).default(''),
		region: z.string().max(64).default('us-east-1'),
		accessKey: z.string().min(1).max(256),
		secretKey: z.string().min(1).max(512),
		password: repoPassword
	}),
	z.object({
		/** A backup server (restic's rest-server), which can refuse to delete what it was given. */
		kind: z.literal('rest'),
		url: backupServerUrl,
		user: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/),
		secret: z.string().min(1).max(512),
		/** What the server said last: it refuses to delete, it deletes, or it used to refuse. */
		undeletable: z.enum(['yes', 'no', 'lost']).default('no'),
		// off this server, on a machine others may read: never without encryption
		password: z.string().min(8).max(512)
	})
]);
export type ResticRepo = z.infer<typeof resticRepo>;
// ---- remote disks --------------------------------------------------------------------------------
/** No control characters: these values end up in mount options, unit files and config files. */
export const plain = (max: number) =>
	z
		.string()
		.max(max)
		// eslint-disable-next-line no-control-regex
		.regex(/^[^\x00-\x1f\x7f]*$/);
/** Also the folder name under /mnt and the name of the systemd unit. */
export const remoteDiskName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/);
export const netHost = z
	.string()
	.max(253)
	.regex(/^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/);
export const tcpPort = z.number().int().min(1).max(65535);
/** A public host key as `ssh-keyscan` writes it: its type and the key itself. */
export const hostKey = z
	.string()
	.regex(/^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp\d{3}) [A-Za-z0-9+/=]{40,2000}$/);
/** Used for the calls of one installation and never stored. */
const login = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('password'), password: plain(512).min(1) }).strict(),
	z
		.object({
			kind: z.literal('key'),
			privateKey: z.string().min(1).max(20_000),
			passphrase: plain(512).default('')
		})
		.strict()
]);
export const remoteLogin = z
	.object({ host: netHost, port: tcpPort, user: unixName, login, hostKey })
	.strict();
export type RemoteLogin = z.infer<typeof remoteLogin>;
/**
 * The most a disk mounted through rclone uploads, in MiB a second; 0 for no limit. Without one a
 * backup to the disk takes the whole line of the server.
 */
const uploadLimit = z.number().int().min(0).max(10_000).default(0);
export const diskBase = {
	name: remoteDiskName,
	readOnly: z.boolean().default(false),
	/** Who owns the files as seen on this server (NFS keeps the owners of its server). */
	uid: z.number().int().min(0).max(65534).default(0),
	gid: z.number().int().min(0).max(65534).default(0)
};
export const remoteDisk = z.discriminatedUnion('kind', [
	z.object({
		...diskBase,
		kind: z.literal('smb'),
		host: netHost,
		port: tcpPort.default(445),
		/** `share` or `share/folder`. */
		share: plain(400).regex(/^[^/\\,][^\\]*$/),
		user: plain(256),
		password: plain(512),
		domain: plain(256).default('')
	}),
	z.object({
		...diskBase,
		kind: z.literal('nfs'),
		host: netHost,
		path: absPath.and(plain(1000)),
		version: z.enum(['4', '3']).default('4')
	}),
	z.object({
		...diskBase,
		kind: z.literal('sftp'),
		host: netHost,
		port: tcpPort.default(22),
		user: plain(256).min(1),
		path: plain(1000).default(''),
		password: plain(512).default(''),
		privateKey: z.string().max(20_000).default(''),
		/** The keys the server showed and the administrator confirmed; none: from before they were asked for. */
		hostKeys: z.array(hostKey).min(1).max(8).optional(),
		uploadLimit
	}),
	z.object({
		...diskBase,
		kind: z.literal('s3'),
		endpoint: plain(500).regex(/^https?:\/\/[^\s/]+\/?$/),
		region: plain(64).default('us-east-1'),
		bucket: plain(200).regex(/^[A-Za-z0-9][A-Za-z0-9._-]+$/),
		prefix: plain(500).default(''),
		accessKey: plain(256).min(1),
		secretKey: plain(512).min(1),
		uploadLimit
	}),
	z.object({
		...diskBase,
		kind: z.literal('webdav'),
		url: plain(1000).regex(/^https?:\/\/\S+$/),
		user: plain(256).default(''),
		password: plain(512).default(''),
		uploadLimit
	})
]);
export type RemoteDisk = z.infer<typeof remoteDisk>;
export const remoteDiskStatus = z.object({
	name: remoteDiskName,
	/** connecting: the unit keeps trying; unreachable: mounted, but the server does not answer;
	 * failing: it answers but the folder cannot be read. */
	state: z.enum(['connected', 'unreachable', 'failing', 'connecting', 'stopped']),
	totalBytes: nonNeg.nullable(),
	usedBytes: nonNeg.nullable(),
	availableBytes: nonNeg.nullable(),
	/** Files written here that the remote side has not received yet; null when nobody can tell. */
	pending: nonNeg.nullable(),
	error: z.string().nullable(),
	/** A stopped disk: when it is tried again; null when it is not, because the server refuses it. */
	retryAt: z.string().nullable().optional()
});
export type RemoteDiskStatus = z.infer<typeof remoteDiskStatus>;

export const resticPolicy = z.object({
	keepLast: nonNeg.default(3),
	keepHourly: nonNeg.default(0),
	keepDaily: nonNeg.default(7),
	keepWeekly: nonNeg.default(4),
	keepMonthly: nonNeg.default(12),
	keepYearly: nonNeg.default(3)
});
export type ResticPolicy = z.infer<typeof resticPolicy>;
export const resticSnapshot = z.object({
	id: z.string(),
	shortId: z.string(),
	time: z.string(),
	hostname: z.string(),
	paths: z.array(z.string()),
	tags: z.array(z.string()),
	/** The id it had before restic wrote it again (a repair, a change of tags by hand). */
	original: z.string().optional(),
	summary: z
		.object({ totalBytesProcessed: nonNeg, totalFilesProcessed: nonNeg, dataAdded: nonNeg })
		.nullable()
});
export type ResticSnapshot = z.infer<typeof resticSnapshot>;
export const fail2banConfig = z.object({
	maxretry: z.number().int().min(1).max(100),
	findtime: z.string().regex(/^\d+[smhd]?$/),
	bantime: z.string().regex(/^-?\d+[smhdw]?$/),
	/** Addresses and networks never banned (`ignoreip`); the loopbacks are always added. */
	ignoreip: z.array(z.string().regex(/^[0-9A-Fa-f:.]{2,45}(\/\d{1,3})?$/)).max(50)
});
/** `app-<id>` or `app-<id>:<entry>` for one entry of an ecosystem file. */
export const pm2Name = z
	.string()
	.regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}(:[A-Za-z0-9][A-Za-z0-9_.-]{0,39})?$/);
export const pm2Process = z.object({
	name: z.string(),
	pmId: nonNeg,
	pid: nonNeg.nullable(),
	status: z.string(),
	restarts: nonNeg,
	unstableRestarts: nonNeg,
	uptimeMs: nonNeg.nullable(),
	cpuPct: z.number(),
	memoryBytes: nonNeg,
	execMode: z.string(),
	instances: nonNeg,
	cwd: z.string().nullable(),
	script: z.string().nullable(),
	user: z.string().nullable(),
	interpreter: z.string().nullable(),
	outLog: z.string().nullable(),
	errLog: z.string().nullable(),
	version: z.string().nullable(),
	/** Runs on a schedule and exits by itself: stopped is its normal state. */
	scheduled: z.boolean().optional(),
	/** The version its web server was started with; absent for what is no PHP app. */
	php: z.string().optional()
});
export type Pm2Process = z.infer<typeof pm2Process>;

/** Most entries one listing returns. */
export const FS_LIST_MAX = 2000;
export { FS_SORT_MAX } from '../../fs-limits.js';
/** Paths one fs.realpath call resolves (a compress of many files sends them all). */
export const FS_REALPATH_MAX = 1100;

/** What a process of ATC Server costs itself (memory, event loop delay over the last minute). */
export const selfUsageSchema = z.object({
	rssBytes: nonNeg,
	heapUsedBytes: nonNeg,
	uptimeSec: nonNeg,
	/** Milliseconds; null in the first minute. */
	loopDelayP99Ms: z.number().nonnegative().nullable(),
	loopDelayMaxMs: z.number().nonnegative().nullable(),
	/** Share of one core over the last minute, in percent; null in the first minute. */
	cpuPct: z.number().nonnegative().nullable().optional(),
	fds: z.number().int().nonnegative().nullable().optional(),
	/** How long heavy ops waited for a slot over the last minute (the agent), and how many there were. */
	opWaitP95Ms: z.number().nonnegative().nullable().optional(),
	opWaits: z.number().int().nonnegative().optional(),
	/** Promises rejected with nothing handling them since the process started; it went on each time. */
	unhandled: z.number().int().nonnegative().optional()
});
export type SelfUsage = z.infer<typeof selfUsageSchema>;

/** The most one `fs.download` call sends when asked for a piece. */
export const DOWNLOAD_WINDOW_MAX = 8 * 1024 * 1024;

/** Images by the name a Dockerfile knows them by, with the digest that name stood for. */
export const baseImages = z
	.record(
		z
			.string()
			.max(300)
			.regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/),
		z.string().regex(/^sha256:[0-9a-f]{64}$/)
	)
	.refine((b) => Object.keys(b).length <= 50);

/**
 * One argument of a command that runs in a container. The scripts that dump and load a database are
 * the longest (`databases/engines`); a backup and a dump by hand run the same ones.
 */
export const commandArg = z.string().max(16_000);
