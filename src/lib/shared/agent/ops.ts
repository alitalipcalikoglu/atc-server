// Every privileged operation the agent offers: name, params schema, result schema.
// The panel client and the agent server both import this file, so the two sides cannot drift.
import { ipv4, peerStatus, VPN_MAX_DEVICES, vpnSubnet, wgKey } from '../vpn.ts';
import { SORT_KEYS } from '../fs-sort.ts';
import { UNLIMITED_MS, UPLOAD_CHUNK_CHARS } from './protocol.ts';
import { z } from 'zod';

/** The repository every server has: a folder the panel never removes, moves or lets go of. */
export const DEFAULT_REPO_PATH = '/var/backups/atc-restic';

const nonNeg = z.number().int().nonnegative();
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
 * from strangers (review). The agent makes it at its start.
 */
export const GIT_USER = 'atc-git';
export const unixName = z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/);
/** A scheduled task: also its unit name `atc-task-<id>`. */
export const TASK_ID = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
/** A position in a task's run log: the file (device:inode) and a byte offset. */
const RUN_CURSOR = z.object({ file: z.string().max(64), offset: z.number().int().min(0) }).strict();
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
const registryAccount = z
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
	})
]);
export type ResticRepo = z.infer<typeof resticRepo>;
// ---- remote disks --------------------------------------------------------------------------------
/** No control characters: these values end up in mount options, unit files and config files. */
const plain = (max: number) =>
	z
		.string()
		.max(max)
		// eslint-disable-next-line no-control-regex
		.regex(/^[^\x00-\x1f\x7f]*$/);
/** Also the folder name under /mnt and the name of the systemd unit. */
export const remoteDiskName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/);
const netHost = z
	.string()
	.max(253)
	.regex(/^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/);
const tcpPort = z.number().int().min(1).max(65535);
const diskBase = {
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
		privateKey: z.string().max(20_000).default('')
	}),
	z.object({
		...diskBase,
		kind: z.literal('s3'),
		endpoint: plain(500).regex(/^https?:\/\/[^\s/]+\/?$/),
		region: plain(64).default('us-east-1'),
		bucket: plain(200).regex(/^[A-Za-z0-9][A-Za-z0-9._-]+$/),
		prefix: plain(500).default(''),
		accessKey: plain(256).min(1),
		secretKey: plain(512).min(1)
	}),
	z.object({
		...diskBase,
		kind: z.literal('webdav'),
		url: plain(1000).regex(/^https?:\/\/\S+$/),
		user: plain(256).default(''),
		password: plain(512).default('')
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
	/** Files written here that the remote side has not received yet. */
	pending: nonNeg,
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
	scheduled: z.boolean().optional()
});
export type Pm2Process = z.infer<typeof pm2Process>;

/** Most entries one listing returns. */
export const FS_LIST_MAX = 2000;
/**
 * Most entries a listing keeps in memory to put them in order. A bigger directory is read as a
 * stream (`opendir`) and paged in the order it is stored on disk: memory stays at one page, however
 * many entries it has; the panel says the listing is not sorted.
 */
export const FS_SORT_MAX = 20_000;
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
	opWaits: z.number().int().nonnegative().optional()
});
export type SelfUsage = z.infer<typeof selfUsageSchema>;

/** The most one `fs.download` call sends when asked for a piece. */
export const DOWNLOAD_WINDOW_MAX = 8 * 1024 * 1024;

export const ops = {
	'agent.cancel': {
		// Aborts an in-flight op on the same connection (its OpContext.signal fires). Handled by the server itself.
		params: z.object({ id: z.string().min(1).max(64) }).strict(),
		result: z.object({ cancelled: z.boolean() })
	},
	'agent.ping': {
		params: z.object({}).strict(),
		result: z.object({
			version: z.string(),
			protocol: z.number().int(),
			pid: nonNeg,
			uptimeSec: nonNeg,
			/** Optional: an agent older than the panel during an update does not send it. */
			usage: selfUsageSchema.optional()
		})
	},
	'system.info': {
		params: z.object({}).strict(),
		result: z.object({
			hostname: z.string(),
			os: z.object({ id: z.string(), name: z.string(), version: z.string() }),
			kernel: z.string(),
			arch: z.string(),
			uptimeSec: nonNeg,
			bootTime: z.string(), // ISO
			loadavg: z.tuple([z.number(), z.number(), z.number()]),
			cpu: z.object({ model: z.string(), cores: nonNeg }),
			memory: z.object({
				totalBytes: nonNeg,
				availableBytes: nonNeg,
				swapTotalBytes: nonNeg,
				swapFreeBytes: nonNeg
			})
		})
	},
	'system.disks': {
		params: z.object({}).strict(),
		result: z.object({
			disks: z.array(
				z.object({
					mount: z.string(),
					device: z.string(),
					fstype: z.string(),
					totalBytes: nonNeg,
					usedBytes: nonNeg,
					availableBytes: nonNeg
				})
			)
		})
	},
	'system.stats': {
		params: z.object({}).strict(),
		result: z.object({
			at: z.string(),
			cpu: z.object({ usagePct: z.number(), cores: z.array(z.number()) }),
			memory: z.object({
				totalBytes: nonNeg,
				usedBytes: nonNeg,
				availableBytes: nonNeg,
				swapTotalBytes: nonNeg,
				swapUsedBytes: nonNeg
			}),
			loadavg: z.tuple([z.number(), z.number(), z.number()]),
			net: z.array(
				z.object({
					iface: z.string(),
					rxBytesPerSec: z.number(),
					txBytesPerSec: z.number(),
					rxBytes: nonNeg,
					txBytes: nonNeg
				})
			),
			diskIo: z.object({ readBytesPerSec: z.number(), writeBytesPerSec: z.number() }),
			uptimeSec: nonNeg,
			processes: nonNeg
		})
	},
	'system.processes': {
		/** `ps` ranks by the column and order asked for, so the top `limit` is right for every sort. */
		params: z
			.object({
				sort: z.enum(['cpu', 'mem', 'pid', 'user', 'rss', 'elapsed', 'command']).default('cpu'),
				order: z.enum(['asc', 'desc']).default('desc'),
				limit: z.number().int().min(1).max(500).default(100)
			})
			.strict(),
		result: z.object({
			processes: z.array(
				z.object({
					pid: nonNeg,
					ppid: nonNeg,
					user: z.string(),
					cpuPct: z.number(),
					memPct: z.number(),
					rssBytes: nonNeg,
					elapsed: z.string(),
					state: z.string(),
					command: z.string(),
					args: z.string()
				})
			)
		})
	},
	'process.kill': {
		params: z
			.object({
				pid: z.number().int().min(2),
				signal: z.enum(['TERM', 'KILL', 'HUP', 'INT']).default('TERM')
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'service.list': {
		params: z.object({}).strict(),
		result: z.object({
			services: z.array(
				z.object({
					name: z.string(),
					description: z.string(),
					load: z.string(),
					active: z.string(),
					sub: z.string(),
					enabled: z.string()
				})
			)
		})
	},
	'service.get': {
		params: z.object({ name: unitName }).strict(),
		result: z.object({
			name: z.string(),
			description: z.string(),
			load: z.string(),
			active: z.string(),
			sub: z.string(),
			enabled: z.string(),
			mainPid: nonNeg,
			startedAt: z.string().nullable(),
			memoryBytes: nonNeg.nullable(),
			cpuNs: nonNeg.nullable(),
			restarts: nonNeg,
			fragmentPath: z.string(),
			result: z.string()
		})
	},
	'service.action': {
		params: z
			.object({
				name: unitName,
				action: z.enum(['start', 'stop', 'restart', 'reload', 'enable', 'disable'])
			})
			.strict(),
		result: z.object({ ok: z.literal(true), active: z.string(), enabled: z.string() })
	},
	'journal.query': {
		params: z
			.object({
				unit: unitName.optional(),
				lines: z.number().int().min(1).max(2000).default(200),
				priority: z.number().int().min(0).max(7).optional(),
				since: z.string().max(64).optional(),
				grep: z.string().max(200).optional(),
				afterCursor: z.string().max(512).optional(),
				boot: z.boolean().default(false)
			})
			.strict(),
		result: z.object({ entries: z.array(journalEntry), cursor: z.string().nullable() })
	},
	'journal.follow': {
		// Streams `log` events (journalEntry) until the client disconnects; the response closes it.
		params: z
			.object({
				unit: unitName.optional(),
				priority: z.number().int().min(0).max(7).optional(),
				afterCursor: z.string().max(512).optional()
			})
			.strict(),
		result: z.object({ ended: z.literal(true) })
	},
	'events.follow': {
		// Streams `log` events of what changes on its own until the client disconnects:
		// `{ type: 'unit' }` (a systemd unit's new state, read once its changes settle) and
		// `{ type: 'container' }` (Docker's lifecycle actions). The panel follows it only while a
		// browser listens.
		params: z.object({}).strict(),
		result: z.object({ ended: z.literal(true) })
	},
	'packages.updates': {
		params: z.object({ refresh: z.boolean().default(false) }).strict(),
		result: z.object({
			packages: z.array(
				z.object({
					name: z.string(),
					current: z.string(),
					candidate: z.string(),
					security: z.boolean()
				})
			),
			checkedAt: z.string(),
			rebootRequired: z.boolean()
		})
	},
	'deps.status': {
		// The panel's own dependencies: system packages (the newest version is only as fresh as
		// the last refresh of the package lists; `refresh` runs one first),
		// the restic binary against the pinned release, and the pieces that ship with the panel.
		params: z.object({ refresh: z.boolean().default(false) }).strict(),
		result: z.object({
			items: z.array(
				z.object({
					id: z.string(),
					source: z.enum(['package', 'release', 'panel']),
					package: z.string().nullable(),
					installed: z.boolean(),
					version: z.string().nullable(),
					candidate: z.string().nullable(),
					unit: z.string().nullable(),
					active: z.boolean().nullable()
				})
			),
			checkedAt: z.string()
		})
	},
	'packages.upgrade': {
		// Long: streams `log` lines ({ line }) and ends with the summary.
		params: z
			.object({
				packages: z
					// no leading or trailing dash: the first is an option, the second means "remove" to apt
					.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9+._-]*[A-Za-z0-9+]$/))
					.max(500)
					.optional()
			})
			.strict(),
		result: z.object({ ok: z.literal(true), upgraded: nonNeg, rebootRequired: z.boolean() })
	},
	'system.reboot': { params: z.object({}).strict(), result: z.object({ ok: z.literal(true) }) },
	/** Clock and identity settings from timedatectl/hostnamectl. */
	'system.settings': {
		params: z.object({}).strict(),
		result: z.object({
			hostname: z.string(),
			timezone: z.string(),
			ntp: z.boolean(),
			ntpSynchronized: z.boolean(),
			localTime: z.string(),
			timezones: z.array(z.string()),
			/** Physical and bridge interfaces with their addresses (loopback and veth pairs left out). */
			network: z.array(
				z.object({
					name: z.string(),
					state: z.string(),
					mac: z.string().nullable(),
					ipv4: z.array(z.string()),
					ipv6: z.array(z.string())
				})
			),
			swap: z.object({ totalBytes: nonNeg, usedBytes: nonNeg, file: z.string().nullable() }),
			/** The system's automatic security patches: their switch, its runs and whether a patch waits for a reboot. */
			autoUpdates: z.object({
				installed: z.boolean(),
				enabled: z.boolean(),
				lastRunAt: z.string().nullable(),
				nextRunAt: z.string().nullable(),
				/** Daily start (HH:MM, server time); null when the schedule is not a daily time. */
				time: z.string().nullable(),
				/** It restarts the server by itself when a patch needs it (off by default). */
				autoReboot: z.boolean(),
				rebootTime: z.string().nullable(),
				rebootRequired: z.boolean()
			}),
			/** What this machine is: the distribution with its support dates, and the hardware or host. */
			identity: z.object({
				os: z.string(),
				/** End of the free security updates (YYYY-MM-DD). */
				supportEnd: z.string().nullable(),
				/** End of the updates with a paid or extra subscription, and its name. */
				extendedSupportEnd: z.string().nullable(),
				extendedSupportName: z.string().nullable(),
				/** `systemd-detect-virt`: "kvm", "vmware"…; null on a physical machine. */
				virtualization: z.string().nullable(),
				vendor: z.string().nullable(),
				product: z.string().nullable()
			}),
			dns: z.object({
				/** systemd-resolved answers for this host, so its servers can be set. */
				available: z.boolean(),
				/** Set from the panel; empty: the network's own are used. */
				own: z.array(z.string()),
				network: z.array(z.string())
			}),
			swappiness: z.number().int(),
			locale: z.object({ current: z.string(), all: z.array(z.string()) })
		})
	},
	/** The runs of the automatic security patches, newest first: what each installed and what it left out. */
	'system.patchRuns': {
		params: z.object({}).strict(),
		result: z.object({
			runs: z.array(
				z.object({
					startedAt: z.string(),
					/**
					 * `download`: a separate daily step that only fetches the packages; it logs a start
					 * and nothing else. `unknown`: an installation began and has no outcome (cut short).
					 */
					result: z.enum(['installed', 'nothing', 'download', 'failed', 'unknown']),
					packages: z.array(
						z.object({ name: z.string(), from: z.string().nullable(), to: z.string().nullable() })
					),
					kept: z.array(
						z.object({
							name: z.string(),
							reason: z.enum(['hold', 'excluded', 'config', 'related', 'failed', 'other'])
						})
					),
					error: z.string().nullable()
				})
			)
		})
	},
	'system.setSwap': {
		// Replaces the swap file (new one on, old one off, fstab); 0 removes it. Slow on big sizes.
		params: z
			.object({
				sizeBytes: z
					.number()
					.int()
					.min(0)
					.max(1024 * 1024 * 1024 * 1024)
			})
			.strict(),
		result: z.object({ ok: z.literal(true), totalBytes: nonNeg })
	},
	'system.setAutoUpdates': {
		// unattended-upgrades on/off through /etc/apt/apt.conf.d/20auto-upgrades.
		params: z.object({ enabled: z.boolean() }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'system.poweroff': { params: z.object({}).strict(), result: z.object({ ok: z.literal(true) }) },
	'system.selfUsage': {
		// What the given systemd units cost right now (cgroup memory + CPU since the previous call)
		// and how much disk the given directories take; for the panel's own footprint card.
		params: z
			.object({
				units: z.array(z.string().regex(/^[a-z0-9@._-]+\.service$/)).max(10),
				paths: z.array(absPath).max(10)
			})
			.strict(),
		result: z.object({
			units: z.array(
				z.object({
					unit: z.string(),
					/** The unit has a cgroup, i.e. it is running. */
					running: z.boolean(),
					memoryBytes: nonNeg,
					/** Share of one core since the previous call (a short window on the first). */
					cpuPct: z.number()
				})
			),
			paths: z.array(z.object({ path: z.string(), bytes: nonNeg }))
		})
	},
	'system.setDns': {
		// Every server is asked before anything is saved, and the host afterwards; on a failure the
		// previous servers are back. `silent`: the ones that did not answer. Empty list: the network's.
		params: z.object({ servers: z.array(z.union([z.ipv4(), z.ipv6()])).max(4) }).strict(),
		result: z.object({ ok: z.boolean(), silent: z.array(z.string()) })
	},
	'system.setPatchTime': {
		params: z
			.object({
				time: z.string().regex(HOUR_MINUTE_RE),
				reboot: z.boolean(),
				rebootTime: z.string().regex(HOUR_MINUTE_RE)
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'system.setSwappiness': {
		params: z.object({ value: z.number().int().min(0).max(100) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'system.setLocale': {
		// Generates the locale when it is missing (a minute on a slow disk).
		params: z.object({ locale: z.string().regex(LOCALE_RE) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'system.setTimezone': {
		params: z
			.object({ timezone: z.string().regex(/^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+){0,2}$/) })
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'system.setNtp': {
		params: z.object({ enabled: z.boolean() }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'system.setHostname': {
		params: z.object({ hostname: z.string().regex(HOSTNAME_RE) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	// ---- terminal (root pty) ---------------------------------------------------------------------
	'terminal.open': {
		params: z
			.object({
				cols: z.number().int().min(10).max(500),
				rows: z.number().int().min(3).max(200),
				cwd: absPath.optional(),
				/** The unix account the shell runs as; root when left out. */
				user: unixName.optional(),
				/** A shell inside this Docker container (`docker exec -it`) instead of a host shell. */
				container: dockerId.optional(),
				/** Variables for the shell, and folders that come first in its PATH. */
				env: z
					.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(8192))
					.optional(),
				path: z.array(absPath).max(10).optional()
			})
			.strict(),
		result: z.object({ id: z.string() })
	},
	'terminal.attach': {
		// Long-lived: replays the scrollback then streams `log` events { data: base64 } until the pty exits or the caller aborts.
		params: z.object({ id: z.string().min(1).max(64) }).strict(),
		result: z.object({ exitCode: z.number().int().nullable() })
	},
	'terminal.input': {
		params: z.object({ id: z.string().min(1).max(64), data: z.string().max(1_000_000) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'terminal.resize': {
		params: z
			.object({
				id: z.string().min(1).max(64),
				cols: z.number().int().min(10).max(500),
				rows: z.number().int().min(3).max(200)
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'terminal.close': {
		params: z.object({ id: z.string().min(1).max(64) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'terminal.list': {
		params: z.object({}).strict(),
		result: z.object({
			sessions: z.array(
				z.object({
					id: z.string(),
					startedAt: z.string(),
					attached: z.boolean(),
					cwd: z.string(),
					user: z.string()
				})
			)
		})
	},
	// ---- files (root) ----------------------------------------------------------------------------
	'fs.list': {
		/**
		 * One page of a directory, in the given order: sorted by name the agent stats only the page,
		 * so a directory of a million files costs a name list, not a million `lstat`s.
		 */
		params: z
			.object({
				path: absPath,
				hidden: z.boolean().default(true),
				/** Name ascending, the whole directory up to FS_LIST_MAX when left out. */
				sort: z.enum(SORT_KEYS).optional(),
				order: z.enum(['asc', 'desc']).optional(),
				offset: z.number().int().min(0).optional(),
				limit: z.number().int().min(1).max(FS_LIST_MAX).optional()
			})
			.strict(),
		result: z.object({
			path: z.string(),
			total: nonNeg,
			entries: z.array(fsEntry),
			/**
			 * False for a directory past FS_SORT_MAX entries (see FS_SORT_MAX): paged in the
			 * order it is stored on disk, whatever `sort` asked. Left out means sorted.
			 */
			sorted: z.boolean().optional()
		})
	},
	/** `id`: `dev:ino`, what the path is (a restore's undo removes only the folder it made). */
	'fs.stat': {
		params: z.object({ path: absPath }).strict(),
		result: fsEntry.extend({ id: z.string().optional() })
	},
	/**
	 * Where each path is on disk: symbolic links followed; a path that does not exist yet is its
	 * nearest existing parent's real path plus the rest. The panel's path claims compare these.
	 */
	'fs.realpath': {
		params: z.object({ paths: z.array(absPath).min(1).max(FS_REALPATH_MAX) }).strict(),
		result: z.object({ paths: z.array(z.string()) })
	},
	'fs.read': {
		params: z
			.object({
				path: absPath,
				maxBytes: z
					.number()
					.int()
					.min(1)
					.max(8 * 1024 * 1024)
					.default(2 * 1024 * 1024)
			})
			.strict(),
		result: z.object({
			path: z.string(),
			size: nonNeg,
			mtime: z.string(),
			/** What fs.write's `expectedVersion` takes (an agent before 1.44.0 sends none). */
			version: z.string().optional(),
			content: z.string(),
			encoding: z.enum(['utf8', 'base64']),
			truncated: z.boolean(),
			binary: z.boolean()
		})
	},
	'fs.write': {
		// Atomic: temp file + rename. `expectedMtime` detects a concurrent external edit; `createOnly` refuses to overwrite.
		params: z
			.object({
				path: absPath,
				content: z.string().max(8 * 1024 * 1024),
				encoding: z.enum(['utf8', 'base64']).default('utf8'),
				mode: z.number().int().min(0).max(0o7777).optional(),
				createOnly: z.boolean().default(false),
				expectedMtime: z.string().optional(),
				/** `version` of the file as it was read (fs.read): a save over a changed file is refused. */
				expectedVersion: z.string().max(80).optional()
			})
			.strict(),
		result: z.object({
			ok: z.literal(true),
			size: nonNeg,
			mtime: z.string(),
			version: z.string().optional()
		})
	},
	'fs.mkdir': {
		params: z
			.object({ path: absPath, mode: z.number().int().min(0).max(0o7777).optional() })
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fs.rename': {
		params: z
			.object({ from: absPath, to: absPath, overwrite: z.boolean().default(false) })
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fs.transfer': {
		// Job: streams `progress` { bytes, total }. Copies or moves to any disk; `to` is the new full path.
		params: z.object({ from: absPath, to: absPath, move: z.boolean() }).strict(),
		result: z.object({ ok: z.literal(true), bytes: nonNeg, files: nonNeg })
	},
	'fs.delete': {
		params: z
			.object({ paths: z.array(absPath).min(1).max(1000), recursive: z.boolean().default(false) })
			.strict(),
		result: z.object({ ok: z.literal(true), deleted: nonNeg })
	},
	'fs.chmod': {
		params: z
			.object({
				path: absPath,
				mode: z.number().int().min(0).max(0o7777),
				recursive: z.boolean().default(false)
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fs.chown': {
		params: z
			.object({
				path: absPath,
				user: z.string().max(64),
				group: z.string().max(64).optional(),
				recursive: z.boolean().default(false)
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fs.strayLinks': {
		// Symbolic links below a folder that lead out of it, or to a name in `hidden` inside it.
		params: z
			.object({ path: absPath, hidden: z.array(z.string().min(1).max(64)).max(20).default([]) })
			.strict(),
		result: z.object({
			links: z.array(z.object({ path: z.string(), target: z.string() })).max(20)
		})
	},
	'sqlite.copies': {
		// Clears `target` and puts a whole copy of every SQLite file under `roots` there, at its own
		// absolute path below it. A file that could not be copied comes back with the reason.
		params: z
			.object({
				roots: z.array(absPath).max(2000),
				exclude: z.array(absPath).max(2000),
				/** Folders under an excluded one that count all the same: the live release. */
				keep: z.array(absPath).max(2000).default([]),
				target: absPath
			})
			.strict(),
		result: z.object({
			files: z.array(z.object({ path: z.string(), bytes: nonNeg, error: z.string().optional() }))
		})
	},
	'sqlite.putBack': {
		// The other way round: every file under `from` takes the place of the one under `to`.
		params: z.object({ from: absPath, to: absPath }).strict(),
		result: z.object({ files: z.array(z.string()) })
	},
	'apps.secure': {
		// Gives an app's folder to root (sticky) so that its account changes its own files only.
		params: z.object({ dir: absPath, user: unixName }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fs.download': {
		// Streams `log` events { chunk: base64 } (256 KiB each): the whole file, or `length` bytes
		// from `offset`. The panel asks piece by piece, as fast as the browser takes them: sent whole,
		// a big file waited in the panel's memory for a slow reader (review).
		params: z
			.object({
				path: absPath,
				offset: nonNeg.default(0),
				length: z.number().int().min(1).max(DOWNLOAD_WINDOW_MAX).optional()
			})
			.strict(),
		/** `size` and `sha256` are of what was sent; `total` is the size of the file. */
		result: z.object({ size: nonNeg, sha256: z.string(), total: nonNeg })
	},
	'fs.uploadBegin': {
		params: z
			.object({
				path: absPath,
				size: nonNeg,
				mode: z.number().int().min(0).max(0o7777).optional(),
				overwrite: z.boolean().default(false)
			})
			.strict(),
		result: z.object({ uploadId: z.string() })
	},
	'fs.uploadChunk': {
		params: z
			.object({ uploadId: z.string().min(1).max(64), data: z.string().max(UPLOAD_CHUNK_CHARS) })
			.strict(),
		result: z.object({ received: nonNeg })
	},
	'fs.uploadEnd': {
		params: z
			.object({ uploadId: z.string().min(1).max(64), abort: z.boolean().default(false) })
			.strict(),
		result: z.object({ ok: z.literal(true), size: nonNeg })
	},
	'fs.extract': {
		// Job: streams `progress` { entries } and `log` { line }. Zip-slip safe; expansion cap max(2 GB, 100 × archive size).
		params: z
			.object({ archive: absPath, dest: absPath, stripTop: z.boolean().default(false) })
			.strict(),
		result: z.object({ ok: z.literal(true), entries: nonNeg, bytes: nonNeg })
	},
	'fs.compress': {
		params: z
			.object({
				paths: z.array(absPath).min(1).max(1000),
				archive: absPath,
				format: z.enum(['zip', 'tar.gz'])
			})
			.strict(),
		result: z.object({ ok: z.literal(true), size: nonNeg })
	},
	'fs.du': {
		/** `files: false` skips the file count (a second walk of the tree); `files` is then 0. */
		params: z.object({ path: absPath, files: z.boolean().optional() }).strict(),
		result: z.object({ bytes: nonNeg, files: nonNeg })
	},
	'fs.search': {
		params: z
			.object({
				path: absPath,
				query: z.string().min(1).max(200),
				limit: z.number().int().min(1).max(1000).default(200)
			})
			.strict(),
		result: z.object({
			matches: z.array(
				z.object({ path: z.string(), type: z.enum(['file', 'dir', 'symlink', 'other']) })
			),
			truncated: z.boolean(),
			/** Folders that could not be read, or the walk ended in an error: matches may be missing. */
			incomplete: z.boolean().default(false)
		})
	},
	// ---- docker (Engine API over /var/run/docker.sock; root-only, never exposed to users) ---------
	'docker.status': {
		params: z.object({}).strict(),
		result: z.object({
			installed: z.boolean(),
			running: z.boolean(),
			version: z.string().nullable(),
			apiVersion: z.string().nullable(),
			containers: z.object({ total: nonNeg, running: nonNeg }),
			images: nonNeg
		})
	},
	'docker.install': {
		// Job: official Docker apt repository (docs.docker.com/engine/install/ubuntu), streams `log` lines.
		params: z.object({}).strict(),
		result: z.object({ ok: z.literal(true), version: z.string().nullable() })
	},
	'docker.containers': {
		params: z
			.object({ all: z.boolean().default(true), managed: z.boolean().default(false) })
			.strict(),
		result: z.object({ containers: z.array(dockerContainer) })
	},
	'docker.container.inspect': {
		params: z.object({ id: dockerId }).strict(),
		result: z.object({
			id: z.string(),
			name: z.string(),
			image: z.string(),
			state: z.string(),
			status: z.string(),
			created: z.string(),
			startedAt: z.string().nullable(),
			exitCode: nonNeg.nullable(),
			/** The kernel ended it because memory ran out. */
			oomKilled: z.boolean().optional(),
			restartPolicy: z.string(),
			env: z.array(z.string()),
			/** Environment defaults of the image the container was created from. */
			imageEnv: z.array(z.string()),
			/** Command set on the container itself; empty when it runs the image's default. */
			cmd: z.array(z.string()),
			labels: z.record(z.string(), z.string()),
			ports: z.array(dockerPort),
			mounts: z.array(z.object({ type: z.string(), source: z.string(), destination: z.string() })),
			networks: z.array(z.string()),
			/** Limits of the container; 0 or absent: none. */
			memoryBytes: nonNeg.optional(),
			nanoCpus: nonNeg.optional(),
			tty: z.boolean(),
			health: z.string().nullable(),
			/** Id of the image the container runs, and its `repo@sha256:…` digests (none: built here). */
			imageId: z.string().optional(),
			imageDigests: z.array(z.string()).optional()
		})
	},
	'docker.container.action': {
		params: z
			.object({
				id: dockerId,
				action: z.enum(['start', 'stop', 'restart', 'kill', 'remove']),
				timeoutSec: z.number().int().min(1).max(600).default(10)
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'docker.container.rename': {
		params: z.object({ id: dockerId, name: dockerName }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'docker.container.create': {
		// Panel-managed containers: loopback-only port bindings, atc.managed label, unless-stopped.
		params: z
			.object({
				name: dockerName,
				image: z.string().min(1).max(200),
				env: z.record(z.string().max(128), z.string().max(8192)).default({}),
				cmd: z.array(z.string().max(8192)).max(50).optional(),
				labels: z.record(z.string().max(128), z.string().max(512)).default({}),
				ports: z
					.array(
						z.object({
							container: z.number().int().min(1).max(65535),
							host: z.number().int().min(1).max(65535),
							proto: z.enum(['tcp', 'udp']).default('tcp')
						})
					)
					.max(20)
					.default([]),
				volumes: z
					.array(z.object({ name: dockerName, path: absPath }))
					.max(20)
					.default([]),
				binds: z
					.array(
						z.object({ source: absPath, target: absPath, readOnly: z.boolean().default(false) })
					)
					.max(20)
					.default([]),
				network: dockerName.optional(),
				/** Joined after `network`, before the container starts. */
				extraNetworks: z.array(dockerName).max(50).optional(),
				restartPolicy: z
					.enum(['no', 'always', 'unless-stopped', 'on-failure'])
					.default('unless-stopped'),
				memoryBytes: nonNeg.optional(),
				nanoCpus: nonNeg.optional(),
				nofile: z.number().int().min(1024).max(1_048_576).optional(),
				healthcheck: z
					.object({
						test: z.array(z.string()).min(1).max(20),
						intervalSec: z.number().int().min(1).max(3600).default(10),
						retries: z.number().int().min(1).max(20).default(5)
					})
					.optional(),
				start: z.boolean().default(true)
			})
			.strict(),
		result: z.object({ ok: z.literal(true), id: z.string() })
	},
	'docker.image.pull': {
		// Job: streams `progress` { status, id?, current?, total? } from the engine.
		params: z.object({ image: z.string().min(1).max(200) }).strict(),
		result: z.object({ ok: z.literal(true), image: z.string() })
	},
	'docker.images': {
		params: z.object({}).strict(),
		result: z.object({
			images: z.array(
				z.object({
					id: z.string(),
					tags: z.array(z.string()),
					/** `repo@sha256:…` references. */
					digests: z.array(z.string()).optional(),
					size: nonNeg,
					created: z.string(),
					dangling: z.boolean()
				})
			)
		})
	},
	'docker.image.remove': {
		// Removes one image by (short) id or reference; refuses while a container uses it.
		params: z.object({ id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,199}$/) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'docker.volumes': {
		params: z.object({}).strict(),
		result: z.object({
			volumes: z.array(
				z.object({
					name: z.string(),
					driver: z.string(),
					mountpoint: z.string(),
					created: z.string().nullable(),
					labels: z.record(z.string(), z.string()),
					inUse: z.boolean()
				})
			)
		})
	},
	'docker.volume.remove': {
		params: z.object({ name: dockerName }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'docker.volume.create': {
		params: z.object({ name: dockerName }).strict(),
		result: z.object({ ok: z.literal(true), name: z.string() })
	},
	'docker.networks': {
		/** `containers: false` skips the per-network inspect; `containers` of each network is then empty. */
		params: z.object({ containers: z.boolean().default(true) }).strict(),
		result: z.object({ networks: z.array(dockerNetwork) })
	},
	'docker.network.create': {
		// A user-defined bridge; `internal` networks have no route to the outside.
		params: z.object({ name: dockerName, internal: z.boolean().default(false) }).strict(),
		result: z.object({ ok: z.literal(true), id: z.string() })
	},
	'docker.network.remove': {
		// The built-in networks (bridge, host, none) and the panel's `atc` bridge are refused.
		params: z.object({ name: dockerName }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'docker.network.update': {
		// Docker cannot change a network in place: the empty network is removed and created again
		// under the same name with the new settings. Refused while a container is attached.
		params: z
			.object({ name: dockerName, newName: dockerName.optional(), internal: z.boolean() })
			.strict(),
		result: z.object({ ok: z.literal(true), id: z.string() })
	},
	'docker.image.tags': {
		// Docker Hub tags of one repository, newest first; "nginx" means library/nginx.
		params: z
			.object({ name: z.string().min(1).max(200), limit: nonNeg.max(100).default(50) })
			.strict(),
		result: z.object({
			tags: z.array(z.object({ name: z.string(), updatedAt: z.string().nullable() }))
		})
	},
	'docker.image.updates': {
		// Whether the registry has a newer image for each tag than the one pulled here (HEAD requests).
		params: z.object({ images: z.array(z.string().min(1).max(200)).max(50) }).strict(),
		result: z.object({
			images: z.array(
				z.object({
					image: z.string(),
					local: z.string().nullable(),
					remote: z.string().nullable(),
					update: z.boolean(),
					error: z.string().nullable()
				})
			)
		})
	},
	'docker.registries.set': {
		// The logins of private image registries, all of them at once; kept in a root-only file.
		params: z.object({ accounts: z.array(registryAccount).max(50) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'docker.registry.check': {
		// Signs in to the registry with the login; nothing is stored.
		params: registryAccount,
		result: z.object({ ok: z.literal(true) })
	},
	'docker.image.config': {
		// Config of an image read from its registry without pulling it; a local copy is the fallback.
		// `local`: only the copy that is here, the one a container would be created from.
		params: z.object({ image: z.string().min(1).max(200), local: z.boolean().optional() }).strict(),
		result: z.object({
			/** Environment defaults of the image; only with `local`. */
			env: z.array(z.string()).optional(),
			supported: z.boolean(),
			architectures: z.array(z.string()),
			shellOnly: z.boolean(),
			ports: z.array(z.object({ port: nonNeg, proto: z.enum(['tcp', 'udp']) })),
			volumes: z.array(z.string())
		})
	},
	'docker.image.search': {
		// Docker Hub search through the engine; `term` as typed, up to `limit` results.
		params: z
			.object({ term: z.string().min(1).max(200), limit: nonNeg.max(50).default(15) })
			.strict(),
		result: z.object({
			images: z.array(
				z.object({
					name: z.string(),
					description: z.string(),
					stars: nonNeg,
					official: z.boolean()
				})
			)
		})
	},
	'docker.prune': {
		// `images` removes untagged (dangling) images only; `unusedImages` every image no container uses.
		params: z
			.object({
				what: z.enum(['containers', 'images', 'unusedImages', 'volumes', 'buildCache', 'networks'])
			})
			.strict(),
		result: z.object({
			ok: z.literal(true),
			reclaimedBytes: nonNeg,
			deleted: nonNeg,
			/** Unused volumes left alone: they hold a PostgreSQL cluster no container uses. */
			kept: nonNeg.optional()
		})
	},
	'docker.logs': {
		params: z
			.object({
				id: dockerId,
				tail: z.number().int().min(1).max(5000).default(200),
				since: nonNeg.optional()
			})
			.strict(),
		result: z.object({
			lines: z.array(z.object({ stream: z.enum(['out', 'err']), line: z.string() }))
		})
	},
	'docker.logs.follow': {
		// Streams `log` events { stream: 'out'|'err', line, at } until aborted.
		params: z
			.object({ id: dockerId, tail: z.number().int().min(0).max(1000).default(50) })
			.strict(),
		result: z.object({ ended: z.literal(true) })
	},
	'docker.stats': {
		// One-shot stats for every running container (polled by the UI, not streamed).
		params: z.object({ ids: z.array(dockerId).max(100).optional() }).strict(),
		result: z.object({
			stats: z.array(
				z.object({
					id: z.string(),
					cpuPct: z.number(),
					memoryBytes: nonNeg,
					memoryLimit: nonNeg,
					netRx: nonNeg,
					netTx: nonNeg
				})
			)
		})
	},
	'docker.exec': {
		// Runs argv inside a container as a job: stdout to `stdoutFile` (root-owned 0600) or streamed as
		// `log` lines; stdin from `stdinFile`. Used for database dumps and restores.
		params: z
			.object({
				id: dockerId,
				cmd: z.array(z.string().max(2000)).min(1).max(50),
				env: z.array(z.string().max(8192)).max(50).default([]),
				stdoutFile: absPath.optional(),
				stdinFile: absPath.optional(),
				/** Unpacks a gzip `stdinFile` on the way; a damaged one is refused before anything runs. */
				gunzip: z.boolean().optional(),
				timeoutMs: z.number().int().min(1000).max(UNLIMITED_MS).default(600_000)
			})
			.strict(),
		result: z.object({ ok: z.literal(true), exitCode: z.number().int(), bytes: nonNeg })
	},
	'docker.network.ensure': {
		// A user-defined bridge whose published ports bind to 127.0.0.1 by default.
		params: z.object({ name: dockerName }).strict(),
		result: z.object({ ok: z.literal(true), id: z.string(), created: z.boolean() })
	},
	'docker.compose': {
		// Job: `docker compose -p <project> --project-directory <dir> -f <file> <verb>` as root with the
		// file validated first (no privileged, host pid/network, docker.sock or binds outside dir).
		params: z
			.object({
				project: dockerName,
				dir: absPath,
				file: z
					.string()
					.regex(/^[A-Za-z0-9._-]+\.ya?ml$/)
					.default('compose.yaml'),
				/** `create`: the containers and volumes are made but nothing starts. */
				verb: z.enum(['up', 'create', 'down', 'pull', 'restart', 'ps', 'config']),
				removeVolumes: z.boolean().default(false)
			})
			.strict(),
		result: z.object({ ok: z.literal(true), output: z.string() })
	},
	// ---- panel (its own env file; the panel cannot write /etc/atc-server itself) ----------------
	'panel.config.get': {
		params: z.object({}).strict(),
		result: z.object({ origin: z.string(), domain: z.string().nullable(), tls: z.boolean() })
	},
	'panel.config.set': {
		// Rewrites ORIGIN/DOMAIN/SESSION_SECURE in panel.env (atomic, other keys kept).
		params: z
			.object({
				domain: z
					.string()
					.regex(/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/)
					.nullable(),
				tls: z.boolean(),
				/** Host used in ORIGIN when there is no domain (the primary IP). */
				// a host name or an address, with a port at most
				fallbackHost: z
					.string()
					.min(1)
					.max(253)
					.regex(/^[A-Za-z0-9.:[\]-]+$/)
					.optional()
			})
			.strict(),
		result: z.object({ ok: z.literal(true), origin: z.string() })
	},
	'panel.restart': {
		// Restarts atc-panel.service after `delayMs` so the caller's response gets out first.
		params: z.object({ delayMs: z.number().int().min(0).max(60_000).default(1500) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'panel.update.start': {
		// Starts install/update.sh as a transient systemd unit and returns at once; poll `panel.update.status`.
		params: z
			.object({
				source: z.discriminatedUnion('kind', [
					z.object({
						kind: z.literal('url'),
						url: z.url().max(2000),
						sha256: z.string().regex(/^[0-9a-f]{64}$/),
						/** The archive's signature; update.sh checks it with the running release's key. */
						signatureUrl: z.url().max(2000),
						/** Sent as `Authorization: Bearer` from a root-only file, never on argv. */
						token: z.string().max(500).optional(),
						/**
						 * Where the releases in between are listed: a server that missed signing-key
						 * rotations installs them one by one until it trusts the target's key.
						 */
						chain: z
							.object({
								repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
								version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
								includePrerelease: z.boolean()
							})
							.strict()
							.optional()
					}),
					// an installed release, by its own folder: nothing else is switched to
					z.object({
						kind: z.literal('release'),
						path: z
							.string()
							.regex(/^\/opt\/atc-server\/releases\/[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/)
					})
				])
			})
			.strict(),
		result: z.object({ ok: z.literal(true), id: z.string() })
	},
	'panel.update.status': {
		params: z.object({ id: z.string().regex(/^[0-9a-z-]{1,40}$/) }).strict(),
		result: z.object({
			id: z.string(),
			status: z.enum(['running', 'done', 'failed', 'rolled_back', 'unknown']),
			phase: z.string(),
			previous: z.string().nullable(),
			release: z.string().nullable(),
			error: z.string().nullable(),
			at: z.string().nullable(),
			log: z.array(z.string())
		})
	},
	'panel.releases': {
		params: z.object({}).strict(),
		result: z.object({
			current: z.string().nullable(),
			/** The release the pm2 daemon runs from; it cannot be removed either. */
			pm2: z.string().nullable().optional(),
			releases: z.array(
				z.object({
					path: z.string(),
					version: z.string(),
					installedAt: z.string(),
					/** The pm2 this release brings along. */
					pm2Version: z.string().nullable().optional()
				})
			)
		})
	},
	'panel.release.remove': {
		// Deletes one installed release directory; the active one, the one
		// pm2 runs from and paths outside releases/ are refused.
		params: z.object({ path: z.string().min(1).max(500) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	// ---- caddy (admin API on the root-only unix socket) ----------------------------------------
	'caddy.status': {
		params: z.object({}).strict(),
		result: z.object({
			running: z.boolean(),
			version: z.string().nullable(),
			configLoaded: z.boolean()
		})
	},
	'caddy.config.get': { params: z.object({}).strict(), result: z.object({ config: z.unknown() }) },
	'caddy.config.load': {
		// Whole-config replace: atomic in Caddy, old config kept on error. Also written to /etc/caddy/atc.json.
		params: z.object({ config: z.record(z.string(), z.unknown()) }).strict(),
		result: z.object({ ok: z.literal(true), warnings: z.array(z.string()) })
	},
	'caddy.upstreams': {
		params: z.object({}).strict(),
		result: z.object({
			upstreams: z.array(z.object({ address: z.string(), numRequests: nonNeg, fails: nonNeg }))
		})
	},
	'caddy.certs': {
		params: z.object({}).strict(),
		result: z.object({
			certs: z.array(
				z.object({
					/** `<issuer directory>/<domain directory>` in Caddy's storage. */
					id: z.string(),
					domain: z.string(),
					issuer: z.string(),
					sans: z.array(z.string()),
					notBefore: z.string(),
					notAfter: z.string(),
					path: z.string()
				})
			)
		})
	},
	/** Sets the certificate of a served domain aside and waits for a new one; the old one comes back on failure. */
	'caddy.cert.renew': {
		params: z
			.object({
				domain: z
					.string()
					.max(253)
					.regex(/^(\*\.)?([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/)
			})
			.strict(),
		result: z.object({ ok: z.literal(true), notAfter: z.string() })
	},
	'caddy.cert.remove': {
		params: z
			.object({
				id: z
					.string()
					.max(400)
					.regex(/^[A-Za-z0-9_-][A-Za-z0-9._-]*\/[A-Za-z0-9_-][A-Za-z0-9._-]*$/)
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'caddy.certs.sync': {
		// The wildcard certificates the panel got itself: written as <fingerprint>.crt/.key into the
		// directory Caddy loads them from (root:caddy, 0640); any other pair there is removed.
		params: z
			.object({
				files: z
					.array(
						z
							.object({
								name: z.string().regex(/^[a-f0-9]{64}$/),
								cert: z
									.string()
									.min(1)
									.max(64 * 1024),
								key: z
									.string()
									.min(1)
									.max(16 * 1024)
							})
							.strict()
					)
					.max(500)
			})
			.strict(),
		result: z.object({ ok: z.literal(true), dir: z.string() })
	},
	'caddy.reload': { params: z.object({}).strict(), result: z.object({ ok: z.literal(true) }) },
	// ---- pm2 (single root daemon, apps run as their own unix users) -------------------------------
	'pm2.status': {
		params: z.object({}).strict(),
		result: z.object({
			daemon: z.boolean(),
			version: z.string().nullable(),
			unitActive: z.boolean()
		})
	},
	'pm2.list': {
		params: z.object({}).strict(),
		result: z.object({ processes: z.array(pm2Process) })
	},
	'pm2.describe': {
		params: z.object({ name: pm2Name }).strict(),
		result: z.object({ processes: z.array(pm2Process) })
	},
	/** What each running instance of a process was started with: `/proc/<pid>/environ` as `KEY=value`. */
	'pm2.env': {
		params: z.object({ name: pm2Name }).strict(),
		result: z.object({
			processes: z.array(
				z.object({ pmId: nonNeg, pid: nonNeg, env: z.array(z.string()).max(4000) })
			)
		})
	},
	/** Installs git-lfs when the server does not have it. */
	'git.lfs.ensure': { params: z.object({}).strict(), result: z.object({ ok: z.literal(true) }) },
	'pm2.start': {
		params: z
			.object({
				name: pm2Name,
				script: absPath,
				cwd: absPath,
				user: unixName,
				/** Absolute path of the interpreter, or 'none' for binaries. */
				interpreter: z.union([absPath, z.literal('none')]).optional(),
				args: z.array(z.string().max(500)).max(50).default([]),
				nodeArgs: z.array(z.string().max(200)).max(20).default([]),
				env: z.record(z.string().max(128), z.string().max(8192)).default({}),
				instances: z.number().int().min(1).max(64).default(1),
				execMode: z.enum(['fork', 'cluster']).default('fork'),
				maxMemoryRestart: z
					.string()
					.regex(/^\d+[KMG]$/)
					.optional(),
				logDir: absPath,
				/** Set when an app has several processes: each writes `<logName>.out.log` of its own. */
				logName: z
					.string()
					.regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,59}$/)
					.optional(),
				killTimeoutMs: z.number().int().min(1000).max(120_000).default(5000),
				/** false: a one-shot process, not started again when it exits. */
				autorestart: z.boolean().default(true),
				cronRestart: z.string().max(100).optional(),
				replace: z.boolean().default(true)
			})
			.strict(),
		result: z.object({ ok: z.literal(true), processes: z.array(pm2Process) })
	},
	'pm2.action': {
		params: z
			.object({ name: pm2Name, action: z.enum(['stop', 'restart', 'reload', 'delete']) })
			.strict(),
		result: z.object({ ok: z.literal(true), processes: z.array(pm2Process) })
	},
	/**
	 * Restarts the pm2 daemon from the active release. Every app is down for a moment; the saved list
	 * brings them back. `missing` are those that ran before and did not come back.
	 */
	'pm2.renew': {
		params: z.object({}).strict(),
		result: z.object({ restored: nonNeg, missing: z.array(z.string()) })
	},
	'pm2.save': { params: z.object({}).strict(), result: z.object({ ok: z.literal(true) }) },
	'pm2.logs': {
		params: z
			.object({
				name: pm2Name,
				lines: z.number().int().min(1).max(5000).default(200),
				/** Leaves out the errors of earlier starts. */
				sinceStart: z.boolean().optional()
			})
			.strict(),
		result: z.object({ out: z.array(z.string()), err: z.array(z.string()) })
	},
	'pm2.follow': {
		// Streams `log` events { stream: 'out'|'err'|'event', line, at } until aborted.
		params: z.object({ name: pm2Name }).strict(),
		result: z.object({ ended: z.literal(true) })
	},
	'pm2.flush': {
		params: z.object({ name: pm2Name }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	// ---- log files: sizes, limits and clearing (Settings › Maintenance) --------------------------
	'logs.usage': {
		// Bytes used by the hosted apps' pm2 logs, the containers' json logs and the systemd journal.
		params: z.object({ parts: z.array(z.enum(['apps', 'docker', 'journal'])).optional() }).strict(),
		result: z.object({ appsBytes: nonNeg, dockerBytes: nonNeg, journalBytes: nonNeg })
	},
	'logs.configure': {
		// Writes the journald retention drop-in, restarts journald and vacuums to the new limits.
		params: z
			.object({
				journalDays: z.number().int().min(1).max(3650),
				journalMaxMb: z.number().int().min(64).max(65_536)
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'logs.trimApps': {
		// Rotates every app log above maxBytes (copy + truncate so pm2 keeps writing), keeping `keep` copies.
		params: z.object({ maxBytes: nonNeg, keep: z.number().int().min(1).max(52) }).strict(),
		result: z.object({ rotated: nonNeg })
	},
	'logs.trimDocker': {
		// Truncates container json logs above maxBytes.
		params: z.object({ maxBytes: nonNeg }).strict(),
		result: z.object({ truncated: nonNeg })
	},
	'logs.clear': {
		// journal: rotate + vacuum everything; docker: one container's log; apps: every app log file.
		params: z
			.object({ target: z.enum(['journal', 'docker', 'apps']), id: dockerId.optional() })
			.strict(),
		result: z.object({ ok: z.literal(true), freedBytes: nonNeg })
	},
	// ---- jobs: ordered steps as a unix user, one lock per working directory -----------------------
	'job.runSteps': {
		// Streams `log` { step, stream: 'out'|'err'|'sys', line } and `progress` { step, status }.
		params: z
			.object({
				lockKey: z.string().min(1).max(512),
				user: unixName,
				cwd: absPath,
				env: z.record(z.string().max(128), z.string().max(8192)).default({}),
				path: z.array(absPath).max(10).default([]),
				steps: z
					.array(
						z.object({
							name: z.string().min(1).max(64),
							cmd: z.string().min(1).max(256),
							// a bash script is an argument (`bash -c <script>`): room for the long ones
							args: z.array(z.string().max(16_000)).max(200).default([]),
							cwd: absPath.optional(),
							timeoutMs: z.number().int().min(1000).max(3_600_000).default(600_000),
							okCodes: z.array(z.number().int()).default([0])
						})
					)
					.min(1)
					.max(30),
				stopOnError: z.boolean().default(true)
			})
			.strict(),
		result: z.object({
			ok: z.boolean(),
			steps: z.array(
				z.object({
					name: z.string(),
					code: z.number().int().nullable(),
					ms: nonNeg,
					status: z.enum(['ok', 'failed', 'skipped', 'timeout'])
				})
			)
		})
	},
	'job.cancel': {
		params: z.object({ lockKey: z.string().min(1).max(512) }).strict(),
		result: z.object({ ok: z.literal(true), cancelled: z.boolean() })
	},
	// ---- unix users for hosted apps ------------------------------------------------------------
	// Scheduled tasks (src/lib/server/tasks.ts): one systemd service + timer per task.
	'tasks.sync': {
		params: z
			.object({
				tasks: z
					.array(
						z
							.object({
								id: TASK_ID,
								user: unixName,
								cwd: absPath,
								script: z.string().min(1).max(65_536),
								env: z
									.record(
										z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/),
										z.string().max(65_536)
									)
									.default({}),
								calendars: z
									.array(z.string().regex(/^[A-Za-z0-9*,./:~ -]{1,300}$/))
									.min(1)
									.max(4),
								timeoutSec: z.number().int().min(60).max(86_400),
								persistent: z.boolean(),
								enabled: z.boolean()
							})
							.strict()
					)
					.max(500)
			})
			.strict(),
		/** Tasks systemd refused (their old units stay); the rest are in place. */
		result: z.object({ problems: z.array(z.object({ id: z.string(), error: z.string() })) })
	},
	'tasks.runs': {
		params: z
			.object({
				ids: z.array(TASK_ID).max(500),
				/** Where the last read of each log stopped: only what came after is read and sent. */
				cursors: z.record(TASK_ID, RUN_CURSOR).optional()
			})
			.strict(),
		result: z.object({
			cursors: z.record(z.string(), RUN_CURSOR).default({}),
			runs: z.array(
				z.object({
					id: z.string(),
					inv: z.string(),
					startedAt: z.string().nullable(),
					finishedAt: z.string().nullable(),
					/** systemd's SERVICE_RESULT: success, exit-code, timeout, signal… */
					result: z.string().nullable(),
					code: z.number().int().nullable()
				})
			)
		})
	},
	'tasks.output': {
		params: z.object({ inv: z.string().regex(/^[0-9a-f]{32}$/) }).strict(),
		result: z.object({ output: z.string() })
	},
	'tasks.start': {
		params: z.object({ id: TASK_ID }).strict(),
		result: z.object({})
	},
	'tasks.crontabs': {
		params: z.object({}).strict(),
		result: z.object({
			entries: z.array(
				z.object({
					file: z.string(),
					line: nonNeg,
					text: z.string(),
					user: z.string(),
					schedule: z.string(),
					command: z.string(),
					/** Variables set above the line in the same crontab. */
					env: z.record(z.string(), z.string())
				})
			)
		})
	},
	'tasks.crontabDisable': {
		params: z
			.object({
				file: absPath,
				line: z.number().int().min(1).max(100_000),
				text: z.string().max(4096)
			})
			.strict(),
		result: z.object({})
	},
	'users.list': {
		params: z.object({}).strict(),
		result: z.object({
			users: z.array(
				z.object({
					name: z.string(),
					uid: nonNeg,
					gid: nonNeg,
					home: z.string(),
					shell: z.string(),
					system: z.boolean()
				})
			)
		})
	},
	'users.create': {
		params: z
			.object({
				name: unixName,
				home: absPath,
				shell: z.enum(['/usr/sbin/nologin', '/bin/bash']).default('/usr/sbin/nologin'),
				system: z.boolean().default(true)
			})
			.strict(),
		result: z.object({ ok: z.literal(true), uid: nonNeg, gid: nonNeg })
	},
	'users.delete': {
		params: z.object({ name: unixName, removeHome: z.boolean().default(false) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'users.setPassword': {
		params: z.object({ name: unixName, password: z.string().min(8).max(256) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'users.setSudo': {
		params: z.object({ name: unixName, sudo: z.boolean() }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'users.groups': {
		params: z.object({ name: unixName }).strict(),
		result: z.object({ groups: z.array(z.string()), sudo: z.boolean() })
	},
	// ---- firewall, ssh, fail2ban -------------------------------------------------------
	'firewall.status': {
		params: z.object({}).strict(),
		result: z.object({
			/** Name of the firewall program ("ufw"). */
			tool: z.string(),
			installed: z.boolean(),
			active: z.boolean(),
			defaultIncoming: z.string().nullable(),
			defaultOutgoing: z.string().nullable(),
			rules: z.array(firewallRule),
			/** Every port sshd listens on; empty when its settings could not be read (never a guess). */
			sshPorts: z.array(nonNeg)
		})
	},
	'firewall.set': {
		// enable adds an allow for the live sshd port first (lockout guard).
		params: z.object({ active: z.boolean() }).strict(),
		result: z.object({ ok: z.literal(true), active: z.boolean() })
	},
	'firewall.rule.add': {
		params: z
			.object({
				action: z.enum(['allow', 'deny', 'limit']),
				port: z.string().regex(/^\d{1,5}(:\d{1,5})?(,\d{1,5}(:\d{1,5})?){0,14}$/),
				proto: z.enum(['tcp', 'udp', 'any']).default('tcp'),
				from: z.string().max(64).optional(),
				comment: z.string().max(60).optional()
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'firewall.rule.delete': {
		// Deletes by rule spec (both address families), read back from `status numbered`.
		params: z.object({ num: z.number().int().min(1).max(10_000) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'ssh.config': {
		params: z.object({}).strict(),
		result: sshConfig
	},
	'ssh.config.set': {
		// Writes /etc/ssh/sshd_config.d/10-atc.conf, validates with sshd -t, reloads. Refuses to turn
		// password login off while no sudo-capable user has an authorized key.
		params: z
			.object({
				port: z.number().int().min(1).max(65535).optional(),
				permitRootLogin: z.enum(['yes', 'prohibit-password', 'no']).optional(),
				passwordAuthentication: z.boolean().optional()
			})
			.strict(),
		result: sshConfig
	},
	'ssh.keys.list': {
		params: z.object({ user: unixName }).strict(),
		result: z.object({ keys: z.array(sshKey) })
	},
	'ssh.keys.add': {
		params: z.object({ user: unixName, key: z.string().min(20).max(16_384) }).strict(),
		result: z.object({ ok: z.literal(true), key: sshKey })
	},
	'ssh.keys.remove': {
		params: z.object({ user: unixName, fingerprint: z.string().min(10).max(200) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fail2ban.status': {
		params: z.object({}).strict(),
		result: z.object({
			installed: z.boolean(),
			active: z.boolean(),
			config: fail2banConfig.nullable(),
			jails: z.array(
				z.object({
					name: z.string(),
					currentlyFailed: nonNeg,
					totalFailed: nonNeg,
					currentlyBanned: nonNeg,
					totalBanned: nonNeg,
					bannedIps: z.array(z.string())
				})
			)
		})
	},
	// ---- disk limits (user quota) ---------------------------------------------------------
	'quota.status': {
		// The file system holding /srv/apps: `on` enforces limits; `off` can be switched on with
		// quota.enable; `unsupported` says why not (a container, XFS needing a boot option, a
		// file system without user quota).
		params: z.object({}).strict(),
		result: z.object({
			mount: z.string(),
			fstype: z.string(),
			tools: z.boolean(),
			state: z.enum(['on', 'off', 'unsupported']),
			reason: z.enum(['container', 'xfs', 'fstype']).optional()
		})
	},
	'quota.enable': {
		// Job: installs `quota`, adds journaled user quota to the mount's fstab line (backup kept,
		// restored if the remount refuses), remounts, quotacheck, quotaon; streams `log`.
		params: z.object({}).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'quota.set': {
		// Hard block limit of a user; null removes it.
		params: z
			.object({
				user: z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/),
				limitMb: z
					.number()
					.int()
					.min(1)
					.max(64 * 1024 * 1024)
					.nullable()
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'quota.usage': {
		params: z.object({}).strict(),
		result: z.object({
			users: z.record(z.string(), z.object({ usedKb: nonNeg, limitKb: nonNeg, files: nonNeg }))
		})
	},
	'vpn.status': {
		params: z.object({}).strict(),
		result: z.object({
			/** `wg` and dnsmasq are on the server. */
			installed: z.boolean(),
			/** The wg0 interface is up. */
			active: z.boolean(),
			/**
			 * Something of the VPN is on the server (its configuration, interface or DNS); false only
			 * when nothing is. Older agents leave it out.
			 */
			configured: z.boolean().optional(),
			dnsActive: z.boolean(),
			port: z.number().int().nullable(),
			/**
			 * Packets the firewall let in on the VPN port since boot (its ufw rule's counter); null
			 * where it cannot be read. 0 with a device that never connected: nothing reaches the
			 * server, so a firewall in front of it (the provider's) or a wrong address is to blame.
			 */
			portPackets: nonNeg.nullable().optional(),
			peers: z.array(peerStatus).max(VPN_MAX_DEVICES * 2)
		})
	},
	'vpn.install': {
		// Job: installs wireguard-tools and dnsmasq-base (the binary, no service of its own); streams `log`.
		params: z.object({}).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'vpn.apply': {
		/**
		 * Brings the server to this state: the wg0 interface with these devices (or down), the
		 * private DNS, and the guards that keep VPN-only ports closed to everything but the devices
		 * a rule lets in (ufw allows per device ahead of a deny; for a published container port the
		 * same in DOCKER-USER for IPv4 and IPv6, plus the ufw pair for the docker-proxy path). The
		 * guards stay
		 * while the VPN is off: a VPN-only service is then closed, never open. The keys travel in the
		 * frame only: the agent writes them to root-only files, never to argv or a log.
		 */
		params: z
			.object({
				enabled: z.boolean(),
				privateKey: wgKey,
				address: ipv4,
				subnet: vpnSubnet,
				port: z.number().int().min(1).max(65535),
				peers: z
					.array(z.object({ publicKey: wgKey, presharedKey: wgKey, address: ipv4 }).strict())
					.max(VPN_MAX_DEVICES),
				dns: z
					.object({
						enabled: z.boolean(),
						names: z.array(z.string().regex(/^[a-z0-9.-]{1,253}$/)).max(1000)
					})
					.strict(),
				guards: z
					.array(
						z
							.object({
								port: z.number().int().min(1).max(65535),
								proto: z.enum(['tcp', 'udp']),
								/** `docker`: a published container port (DOCKER-USER), `host`: ufw. */
								via: z.enum(['host', 'docker']),
								/** The VPN addresses let in; null: every device on wg0. */
								devices: z.array(ipv4).max(VPN_MAX_DEVICES).nullable()
							})
							.strict()
					)
					.max(500)
			})
			.strict(),
		result: z.object({ ok: z.literal(true), active: z.boolean() })
	},
	'vpn.remove': {
		// Stops and removes wg0, the private DNS and every guard (the VPN is taken out entirely).
		params: z.object({}).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fail2ban.install': {
		// Job: apt install + /etc/fail2ban/jail.d/atc.local for sshd on the live port; streams `log`.
		params: z.object({}).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fail2ban.set': {
		// Starts it and turns it on at boot, or stops it and keeps it off; jail.local and the
		// package stay, so turning it on again needs no install.
		params: z.object({ active: z.boolean() }).strict(),
		result: z.object({ ok: z.literal(true), active: z.boolean() })
	},
	'fail2ban.config.set': {
		params: fail2banConfig.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fail2ban.ban': {
		params: z
			.object({
				jail: z.string().regex(/^[a-z0-9_-]{1,40}$/),
				ip: ipAddress,
				unban: z.boolean().default(false)
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	// ---- restic backups (official pinned binary in /opt/atc-server/bin) -----------------------
	'restic.status': {
		params: z.object({}).strict(),
		result: z.object({ installed: z.boolean(), version: z.string().nullable() })
	},
	'restic.install': {
		// Job: downloads the pinned release for this arch, verifies SHA256SUMS, installs the binary.
		params: z.object({}).strict(),
		result: z.object({ ok: z.literal(true), version: z.string() })
	},
	'restic.init': {
		/**
		 * `ownFolder`: a folder that already holds other files gets the repository in a folder of its
		 * own; `path` is where it ended up. `path` and `mount` are null for repositories off this server.
		 * `setAside`: a repository there that the password does not open is renamed, never deleted, and
		 * a new one takes its place; `movedTo` is the old one's new path.
		 */
		params: z
			.object({
				repo: resticRepo,
				ownFolder: z.boolean().optional(),
				setAside: z.boolean().optional()
			})
			.strict(),
		result: z.object({
			ok: z.literal(true),
			id: z.string().nullable(),
			existed: z.boolean(),
			path: z.string().nullable(),
			mount: z.string().nullable(),
			movedTo: z.string().optional()
		})
	},
	'restic.open': {
		/** Reaches the repository and opens it with its password; creates nothing. */
		params: z.object({ repo: resticRepo }).strict(),
		result: z.object({ ok: z.literal(true), mount: z.string().nullable() })
	},
	'restic.wipe': {
		/** Deletes the files of a repository on a disk of this server; other files there stay. */
		params: z.object({ repo: resticRepo }).strict(),
		result: z.object({ ok: z.literal(true), path: z.string() })
	},
	'rclone.install': {
		params: z.object({}).strict(),
		result: z.object({ ok: z.literal(true), version: z.string() })
	},
	'remotedisk.apply': {
		// Job: installs what is missing, tries the connection, then writes the unit and mounts; streams
		// `log` { line }. Nothing is changed when the trial fails.
		params: z.object({ disk: remoteDisk, create: z.boolean() }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'remotedisk.status': {
		// `pending: false` leaves the files still waiting to be sent uncounted (reported as 0): that
		// count searches the disk's whole cache, which the alert rules asked for every minute (review)
		params: z
			.object({ names: z.array(remoteDiskName).max(200), pending: z.boolean().default(true) })
			.strict(),
		result: z.object({ disks: z.array(remoteDiskStatus) })
	},
	'remotedisk.reconnect': {
		params: z.object({ name: remoteDiskName }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'remotedisk.remove': {
		params: z.object({ name: remoteDiskName }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'restic.backup': {
		// Job: streams `progress` { percent, filesDone, bytesDone, totalBytes } and `log` lines; the
		// summary comes back as the result. With `stdinCommand` the data is the command's stdout.
		params: z
			.object({
				repo: resticRepo,
				paths: z.array(absPath).max(1000).default([]),
				exclude: z.array(z.string().max(300)).max(1000).default([]),
				tags: z.array(resticTag).max(10).default([]),
				stdinCommand: z.array(z.string().max(2000)).min(1).max(50).optional(),
				/** Secrets for the stdin command: written to a root-only file whose path replaces the
				 *  `{envFile}` placeholder in `stdinCommand` (e.g. `docker exec --env-file {envFile} …`). */
				stdinEnv: z.record(z.string().regex(/^[A-Z_][A-Z0-9_]*$/), z.string().max(8192)).optional(),
				stdinFilename: z.string().max(200).optional(),
				/** The data itself, when it is a text the panel has (it goes through a file, not argv). */
				stdinText: z.string().max(1_000_000).optional(),
				host: z.string().max(64).optional()
			})
			.strict()
			.refine((p) => !(p.stdinText !== undefined && p.stdinCommand), {
				message: 'stdinText or stdinCommand, not both'
			}),
		result: z.object({
			ok: z.literal(true),
			snapshotId: z.string().nullable(),
			filesNew: nonNeg,
			filesChanged: nonNeg,
			filesUnmodified: nonNeg,
			dataAdded: nonNeg,
			totalBytesProcessed: nonNeg,
			totalFilesProcessed: nonNeg,
			durationSec: z.number(),
			warnings: z.array(z.string())
		})
	},
	'restic.snapshot-list': {
		// Every snapshot carrying all of `tags`, as `progress` events
		// `{ snapshots }` of at most 500 and a quarter of a frame; the result is how many there were.
		params: z.object({ repo: resticRepo, tags: z.array(resticTag).max(10).default([]) }).strict(),
		result: z.object({ count: nonNeg })
	},
	'restic.snapshot': {
		// One snapshot by id or prefix; null when the repository has none.
		params: z.object({ repo: resticRepo, id: z.string().regex(/^[a-f0-9]{8,64}$/) }).strict(),
		result: z.object({ snapshot: resticSnapshot.nullable() })
	},
	'restic.forget': {
		// Job (prune can take long): applies the policy per tag group, optionally prunes.
		params: z
			.object({
				repo: resticRepo,
				policy: resticPolicy,
				tags: z.array(resticTag).max(10).default([]),
				prune: z.boolean().default(true),
				dryRun: z.boolean().default(false)
			})
			.strict(),
		result: z.object({ ok: z.literal(true), removed: nonNeg, kept: nonNeg })
	},
	'restic.forget-snapshots': {
		// Job: forgets the given snapshots by id and (with `prune`) drops the data only they used.
		params: z
			.object({
				repo: resticRepo,
				/** None, with `prune`: only the data snapshots let go of earlier left behind goes. */
				snapshots: z.array(z.string().regex(/^[0-9a-f]{8,64}$/)).max(100),
				prune: z.boolean().default(true)
			})
			.strict()
			.refine((p) => p.snapshots.length > 0 || p.prune, 'nothing to do'),
		result: z.object({ ok: z.literal(true), removed: nonNeg })
	},
	'restic.check': {
		// Job: structure check plus an optional rotating read-data subset (e.g. "3/12").
		params: z
			.object({
				repo: resticRepo,
				readDataSubset: z
					.string()
					.regex(/^\d+\/\d+$|^\d+%$/)
					.optional()
			})
			.strict(),
		result: z.object({
			ok: z.literal(true),
			errors: nonNeg,
			suggestPrune: z.boolean(),
			suggestRepairIndex: z.boolean()
		})
	},
	'restic.restore': {
		// Job: restores a snapshot (or paths inside it) under `target`, which must be an empty or new dir.
		params: z
			.object({
				repo: resticRepo,
				snapshot: z.string().regex(/^[0-9a-f]{8,64}$|^latest$/),
				target: absPath,
				include: z.array(z.string().max(500)).max(50).default([])
			})
			.strict(),
		result: z.object({ ok: z.literal(true), filesRestored: nonNeg, bytesRestored: nonNeg })
	},
	'restic.dump': {
		// Writes one file of a snapshot to `outFile` (0600 root): used to pull a DB dump out of the repo.
		params: z
			.object({
				repo: resticRepo,
				snapshot: z.string().regex(/^[0-9a-f]{8,64}$|^latest$/),
				path: z.string().min(1).max(500),
				outFile: absPath
			})
			.strict(),
		result: z.object({ ok: z.literal(true), bytes: nonNeg })
	},
	'restic.stats': {
		params: z.object({ repo: resticRepo }).strict(),
		result: z.object({
			totalSize: nonNeg,
			totalFileCount: nonNeg,
			snapshotsCount: nonNeg,
			rawSize: nonNeg.nullable()
		})
	},
	'restic.unlock': {
		params: z.object({ repo: resticRepo }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	// ---- node runtimes for hosted apps (/opt/atc-server/runtimes) ------------------------------
	'runtime.list': {
		params: z.object({}).strict(),
		result: z.object({
			runtimes: z.array(z.object({ version: z.string(), path: z.string(), bin: z.string() }))
		})
	},
	'runtime.install': {
		// Streams `progress` { phase, pct }. Checksum-verified official tarball.
		params: z.object({ version: z.string().regex(/^v\d+\.\d+\.\d+$/) }).strict(),
		result: z.object({ ok: z.literal(true), path: z.string(), bin: z.string() })
	},
	'runtime.remove': {
		params: z.object({ version: z.string().regex(/^v\d+\.\d+\.\d+$/) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'runtime.resolve': {
		// The release to install for a range (`pickNodeRelease`: nearest supported LTS, else the newest
		// stable one with lts null), from nodejs.org/dist/index.json, cached 1 h.
		params: z.object({ range: z.string().max(64) }).strict(),
		result: z.object({ version: z.string().nullable(), lts: z.string().nullable() })
	}
} as const;

export type OpName = keyof typeof ops;
export type OpParams<N extends OpName> = z.infer<(typeof ops)[N]['params']>;
export type OpResult<N extends OpName> = z.infer<(typeof ops)[N]['result']>;

export function isOpName(name: string): name is OpName {
	return Object.prototype.hasOwnProperty.call(ops, name);
}
