import { eq } from 'drizzle-orm';
import { AUDIT_EXPORT_KINDS } from '#lib/audit-export.js';
import { DNS_KINDS } from '#lib/dns-providers.js';
import { journalStep } from '#lib/server/platform/undo-steps.js';
import { z } from 'zod';
import { log } from '#lib/server/log.js';
import { PROJECT_REPO } from '#lib/docs-links.js';
import { getDb, type Db, type DbOrTx } from './db/index.js';
import { setting } from './db/schema.js';
import { CLOCKS, DATE_STYLES } from '#lib/datetime.js';
import { DAY_TIME } from '#lib/maintenance.js';
import { SESSION_DAYS, SESSION_MAX } from '#lib/session-lifetime.js';
import { CHECK_PRESETS, CRON_PRESETS, RETENTION_PRESETS } from '#lib/backups.js';
import { MAIL_SCORE_IDS, MAIL_SCORE_STATES } from '#lib/mail.js';

// a fresh server starts on presets the plan page names: nightly 03:00, check Sunday 05:00, balanced
const preset = <T extends { id: string }>(list: readonly T[], id: string): T =>
	list.find((p) => p.id === id)!;
const DEFAULT_CRON = preset(CRON_PRESETS, 'nightly').cron;
const DEFAULT_CHECK_CRON = preset(CHECK_PRESETS, 'weekly').cron;
const DEFAULT_POLICY = preset(RETENTION_PRESETS, 'balanced').policy;

/** A DNS record as the panel writes it (dns/types.ts, `NewRecord`). */
const writtenRecord = z.object({
	type: z.enum(['A', 'AAAA', 'TXT', 'CNAME', 'MX']),
	name: z.string(),
	content: z.string(),
	proxied: z.boolean().optional(),
	priority: z.number().optional()
});

/** One zod schema per setting key. Unknown keys are rejected at compile time. */
export const settingSchemas = {
	app_name: z.string().trim().min(1).max(40),
	/** How every date in the panel is shown: zone, date order and clock. */
	datetime_display: z.object({
		zone: z.string().trim().min(1).max(64).default('UTC'),
		dateStyle: z.enum(DATE_STYLES).default('ymd'),
		clock: z.enum(CLOCKS).default('24')
	}),
	/** Days without use after which a sign-in ends (0 = never). */
	session_days: z.literal(SESSION_DAYS),
	/** Sign-ins a user can have open at once; a new one over it ends the oldest. */
	session_max: z.number().int().min(SESSION_MAX.min).max(SESSION_MAX.max),
	/** The owner's own words about this server (Server › Settings › Identity). */
	server_note: z.string().trim().min(1).max(500),
	/** The address the internet sees, as last asked by the user. */
	public_ip: z.object({
		ip: z.string().max(45),
		/** The IPv6 address beside an IPv4 one. */
		ip6: z.string().max(45).nullable().default(null),
		checkedAt: z.string()
	}),
	/** The ACME account the panel orders wildcard certificates with: key encrypted. */
	acme_account: z.object({
		directory: z.string(),
		keyEnc: z.string()
	}),
	/**
	 * The validation records the panel opened at the DNS provider and has not seen removed: one that
	 * outlives its order (the panel ended meanwhile, the provider refused) is removed by this list.
	 */
	acme_challenges: z
		.array(
			z.object({
				name: z.string().max(260),
				record: z.string().max(260),
				zone: z.object({ id: z.string().max(200), name: z.string().max(260) }),
				id: z.string().max(200)
			})
		)
		.max(1000),
	/** What the owner sets for Caddy as a whole (caddy/options.ts). */
	caddy_options: z.object({
		email: z.string().max(254).optional(),
		headers: z.array(z.string().max(64)).max(50).default([])
	}),
	/** Proxies in front of the server whose word on the visitor's address is believed. */
	trusted_proxies: z.object({
		/** `auto`: while one of the server's names is answered by Cloudflare (trusted-proxies.ts). */
		cloudflare: z.union([z.boolean(), z.literal('auto')]).default('auto'),
		ranges: z.array(z.string().max(64)).max(200).default([]),
		/** PEM of the authorities a connection from Cloudflare must show a certificate of. */
		clientCa: z.string().max(32_768).optional()
	}),
	/** When this panel learned the `__Host-` name of the session cookie (auth/sessions.ts). */
	host_cookie_since: z.string(),
	/** Whether the panel ran over HTTPS when it last started (sessions.ts: sessionsFollowScheme). */
	sessions_secure: z.boolean(),
	/** How often systemd had started the panel's units again by itself at the last look (unit-restarts.ts). */
	unit_restarts: z.object({
		boot: z.string().max(64),
		counts: z.record(z.string().max(80), z.number().int().nonnegative())
	}),
	/** The VPN's rules still have to be set again after an undone change (security-undone.ts). */
	vpn_reapply: z.object({
		since: z.string(),
		tries: z.number().int().nonnegative(),
		nextAt: z.string()
	}),
	/** The number of the encryption policy each mail domain last had in DNS (mail/policy-watch.ts). */
	mail_policy_ids: z.record(z.string(), z.string()),
	/** The mail records a removal or a write is changing, as they were (mail/dns-undo.ts). */
	mail_dns_undo: z
		.array(
			z.discriminatedUnion('action', [
				z.object({
					action: z.enum(['update', 'remove']),
					id: z.string(),
					from: z.object({
						id: z.string(),
						type: z.string(),
						name: z.string(),
						content: z.string(),
						proxied: z.boolean(),
						priority: z.number().optional()
					}),
					/** What an update wrote; a note from before 1.88.0 has neither. */
					record: writtenRecord.optional(),
					beside: z.array(z.string()).optional(),
					/** The domain whose records are being written; missing: the mail server is removed. */
					write: z.string().optional()
				}),
				z.object({
					action: z.literal('create'),
					/** Null until the provider has said it. */
					id: z.string().nullable(),
					record: writtenRecord,
					beside: z.array(z.string()),
					write: z.string()
				})
			])
		)
		.max(10_000),
	/** The DMARC policies the panel made, as it wrote them (mail/dns-policy.ts). */
	mail_dmarc_made: z.array(z.object({ id: z.string(), text: z.string() })).max(1000),
	/** The ends for want of memory that were told (memory-ends.ts). */
	memory_ends_told: z.string().max(20_000),
	/** The last end of the panel and of the agent that nobody asked for. */
	unit_ends: z.partialRecord(
		z.enum(['panel', 'agent']),
		z.object({
			at: z.string(),
			reason: z.string().max(40).nullable(),
			restarts: z.number().int().nonnegative()
		})
	),
	/** The names of this server whose address was one of Cloudflare's when they were last looked up. */
	cloudflare_seen: z.object({
		at: z.string(),
		names: z.array(z.string().max(255)).max(10),
		/**
		 * Carried over by the update from a version that always believed Cloudflare: believed until
		 * the first look that got answers.
		 */
		assumed: z.boolean().optional()
	}),
	/** Cloudflare's address list as it was read last; without it the built-in one counts. */
	cloudflare_ranges: z.object({ ranges: z.array(z.string().max(64)).max(200) }),
	/** Each site as Caddy last took it, by id: a mark of its config (caddy/load.ts, `loadSites`). */
	caddy_accepted: z.record(z.string().max(80), z.string().max(64)),
	/** Until when Caddy holds a certificate for the names of sites that are off (caddy/held-certs.ts). */
	held_certs: z.record(z.string().max(255), z.string().max(40)),
	/** Installed Node versions that have a newer release in their line (app-runtime.ts). */
	runtime_newer: z.record(z.string().max(40), z.string().max(40)),
	/** Apps a "keep this path" stopped and still owes a start (release-writes.ts). */
	persist_restart: z.array(z.string().max(80)).max(1000),
	/** Paths being moved under shared/ (release-writes.ts), by app: a move the panel ended in goes on. */
	persist_moves: z.record(z.string().max(80), z.string().max(200)),
	/** WordPress installations under way, by app: the database made for each, or nothing. */
	wordpress_installs: z.record(
		z.string().max(80),
		z.object({ id: z.string().max(80), createdAt: z.string().max(40) }).nullable()
	),
	/** Deleted sites whose files may still be on the disk (site-leftovers.ts). */
	site_leftovers: z.object({ ids: z.array(z.string().max(80)).max(2000).default([]) }),
	/** How the panel's own address redirects (Sites › Panel address); absent: HTTPS on, no twin. */
	panel_routing: z.object({
		https: z.boolean(),
		canonical: z.enum(['none', 'www', 'apex'])
	}),
	/** The DNS provider the panel opens records with (Settings › DNS): the token encrypted. */
	dns_provider: z.object({
		kind: z.enum(DNS_KINDS),
		tokenEnc: z.string(),
		/** The zones the token could see at the last check. */
		zones: z.array(z.string()).default([]),
		checkedAt: z.string()
	}),
	/** Encrypted JSON of the restic repository spec (see `backups.ts`). */
	backup_plan: z.object({
		/** On from the start: a fresh server backs up nightly into the default local repository. */
		enabled: z.boolean().default(true),
		/** 5-field cron in the server's local time. */
		cron: z.string().trim().min(9).max(60).default(DEFAULT_CRON),
		includeData: z.boolean().default(true),
		includeApps: z.boolean().default(true),
		includeSites: z.boolean().default(true),
		includeDatabases: z.boolean().default(true),
		/** Volumes and databases of the panel's stacks and containers. */
		includeDocker: z.boolean().default(true),
		extraPaths: z
			.array(z.string().regex(/^\/[^\0]*$/))
			.max(200)
			.default([]),
		/** What may stay out of the backups by the word of the administrator (ids of backup-gaps.ts). */
		accepted: z.array(z.string().max(4200)).max(500).default([]),
		exclude: z.array(z.string().max(300)).max(100).default([]),
		/** Stopped for a moment while they are copied: `app:<id>`, `stack:<name>`, `container:<name>`. */
		pause: z.array(z.string().max(140)).max(200).default([]),
		policy: z
			.object({
				keepLast: z.number().int().min(0).default(DEFAULT_POLICY.keepLast),
				keepHourly: z.number().int().min(0).default(DEFAULT_POLICY.keepHourly),
				keepDaily: z.number().int().min(0).default(DEFAULT_POLICY.keepDaily),
				keepWeekly: z.number().int().min(0).default(DEFAULT_POLICY.keepWeekly),
				keepMonthly: z.number().int().min(0).default(DEFAULT_POLICY.keepMonthly),
				keepYearly: z.number().int().min(0).default(DEFAULT_POLICY.keepYearly)
			})
			.default({ ...DEFAULT_POLICY }),
		/** Weekly structure check with a rotating read-data subset; empty = off. */
		checkCron: z.string().trim().max(60).default(DEFAULT_CHECK_CRON)
	}),
	/** Record retention applied by the nightly maintenance run (Settings › Maintenance). */
	maintenance: z.object({
		eventsDays: z.number().int().min(7).max(3650).default(90),
		outboxDays: z.number().int().min(1).max(365).default(30),
		auditDays: z.number().int().min(30).max(3650).default(365),
		loginAttemptsDays: z.number().int().min(1).max(365).default(30),
		backupRuns: z.number().int().min(50).max(10_000).default(500),
		deploys: z.number().int().min(10).max(1000).default(50),
		metricsDays: z.number().int().min(7).max(365).default(30),
		/** Hourly sums of the uptime checks; the charts of up to 30 days always have their data. */
		uptimeDays: z.number().int().min(30).max(365).default(30),
		/** Release folders kept per app and site: the live one and the ones to go back to. */
		appReleases: z.number().int().min(2).max(50).default(5),
		/** Caches of the package managers of one app: emptied by the nightly run above this. */
		appCacheMb: z.number().int().min(100).max(102_400).default(1024),
		appLogsMaxMb: z.number().int().min(1).max(2048).default(50),
		appLogsKeep: z.number().int().min(1).max(52).default(7),
		dockerLogsMaxMb: z.number().int().min(1).max(10_240).default(100),
		journalDays: z.number().int().min(1).max(3650).default(30),
		journalMaxMb: z.number().int().min(64).max(65_536).default(1024)
	}),
	/** When the panel's own daily jobs run (HH:MM, server time). */
	nightly: z.object({
		maintenance: z.string().regex(DAY_TIME).default('04:45'),
		updateCheck: z.string().regex(DAY_TIME).default('04:23')
	}),
	/** Encrypted JSON of what the last backup found in Docker; a restore reads it out of that backup. */
	docker_sources_enc: z.string().min(1),
	/** The scheduler's last minute tick: minutes after it are caught up on boot. */
	scheduler_tick: z.iso.datetime(),
	/** The last night's database care: what it did and how long each step took (ms). */
	db_care: z.object({
		at: z.iso.datetime(),
		checkpointed: z.number(),
		busyNights: z.number().default(0),
		freed: z.number(),
		check: z.string().nullable(),
		ms: z.object({
			checkpoint: z.number(),
			vacuumStepMax: z.number(),
			check: z.number().nullable()
		})
	}),
	/**
	 * The settings whose stored value this release cannot read, and the values that were written
	 * over while they could not be read, as they were. Kept by `checkSettings` and `setSetting`.
	 */
	settings_unreadable: z.object({
		keys: z.array(z.string().max(100)).max(500),
		kept: z.record(z.string(), z.object({ value: z.string().max(200_000), at: z.string() }))
	}),
	/** Firewall, SSH and fail2ban as the last backup found them (server-copy.ts); null: not there. */
	server_copy: z.object({
		firewall: z
			.object({
				active: z.boolean(),
				rules: z.array(
					z.object({
						to: z.string(),
						action: z.string(),
						direction: z.string(),
						from: z.string(),
						v6: z.boolean(),
						comment: z.string().nullable(),
						ports: z.string().optional()
					})
				)
			})
			.nullable(),
		ssh: z
			.object({
				port: z.number().int(),
				permitRootLogin: z.string(),
				passwordAuthentication: z.boolean()
			})
			.nullable(),
		fail2ban: z
			.object({
				active: z.boolean(),
				config: z.object({
					maxretry: z.number().int(),
					findtime: z.string(),
					bantime: z.string(),
					ignoreip: z.array(z.string())
				})
			})
			.nullable(),
		/**
		 * The people who sign in to the server: their names, whether they may use sudo, their public
		 * keys and their disk limits. No password and no hash of one. Not in a copy of before 1.62.6.
		 */
		users: z
			.array(
				z.object({
					name: z.string(),
					sudo: z.boolean(),
					keys: z.array(z.string().max(16_384)).max(200),
					limitMb: z.number().int().nullable()
				})
			)
			.max(500)
			.nullable()
			.optional(),
		/** Time zone, swap and automatic security patches. Not in a copy of before 1.62.6. */
		system: z
			.object({
				timezone: z.string(),
				swapBytes: z.number().int().min(0),
				autoUpdates: z.boolean().nullable()
			})
			.nullable()
			.optional(),
		/** When each part was read from the server; a part that could not be read keeps its older copy. */
		readAt: z.record(z.string(), z.string()).optional()
	}),
	/** Containers a replacement set aside and could not remove: taken away at the next start. */
	container_leftovers: z.array(z.string()),
	/** The agent's registry accounts may differ from the panel's: handed over again when it can. */
	registry_sync_due: z.literal(true),
	/**
	 * Snapshots retention began to let go of, by repository: written before the first is let go, so
	 * a run cut short is finished by the next one before the policy is weighed again.
	 */
	retention_pending: z.record(z.string(), z.array(z.string())),
	/**
	 * The names this server had before: its backups under those names are its own, and the retention
	 * goes on thinning them. Written when the name is changed in the panel, or by the administrator
	 * for a repository that came with the server from another one.
	 */
	former_hostnames: z.array(z.string().min(1).max(253)).max(50),
	/**
	 * Who this server is in its backups (platform/own-identity.ts): the identity its snapshots carry, the
	 * machine it belongs to and since when, the identities it had before, and the names under which
	 * backups without an identity are its own by the word of the administrator.
	 */
	server_identity: z.object({
		id: z.string().regex(/^[0-9a-f]{16}$/),
		machine: z.string().max(64),
		since: z.string(),
		former: z.array(z.string().regex(/^[0-9a-f]{16}$/)).max(50),
		claimed: z.array(z.string().min(1).max(253)).max(50)
	}),
	/** Repositories snapshots were let go of in since their last prune: their data still waits. */
	retention_prune_due: z.record(z.string(), z.literal(true)),
	/**
	 * Container replacements under way: the old one set aside under `aside`. Left over after a stop
	 * of the panel, each is finished or undone when it starts; containers not listed are not touched.
	 */
	container_swaps: z.array(
		z.object({
			name: z.string(),
			aside: z.string(),
			start: z.boolean(),
			/** A database moving to another version: its row changes once the new container runs. */
			upgrade: z
				.object({
					database: z.string(),
					image: z.string(),
					volume: z.string(),
					oldVolume: z.string()
				})
				.optional()
		})
	),
	/** The steps that take back a restore under way; the next start takes them back if it was cut. */
	restore_journal: z.object({
		item: z.string(),
		startedAt: z.string(),
		steps: z.array(journalStep)
	}),
	/** What a running backup has stopped; left over, the panel starts it again when it starts. */
	backup_paused: z.object({
		since: z.string(),
		processes: z.array(z.string()),
		containers: z.array(z.string())
	}),
	/**
	 * The containers of databases their owner keeps stopped that a backup started for a dump:
	 * written before each start, so that a panel that ends meanwhile stops them when it is back.
	 */
	backup_started: z.array(z.string().max(255)).max(1000),
	/** How long the last backup kept the chosen apps stopped. */
	backup_downtime: z.object({ at: z.string(), seconds: z.number() }),
	/** When each backup repository was last pruned (repository id → ISO time). */
	restic_pruned_at: z.record(z.string().max(64), z.string().max(40)),
	/** Alert rules: thresholds and pacing. */
	notify_rules: z.object({
		diskPercent: z.number().int().min(50).max(99).default(90),
		cpuPercent: z.number().int().min(50).max(100).default(95),
		memoryPercent: z.number().int().min(50).max(100).default(95),
		/** Minutes a CPU/memory condition must hold before it fires. */
		sustainMinutes: z.number().int().min(1).max(60).default(5),
		/** Minutes before a still-firing event is announced again (0 = never repeat). */
		repeatMinutes: z.number().int().min(0).max(1440).default(360),
		/** Alert when a certificate is this close to expiry and still not renewed. */
		certDays: z.number().int().min(1).max(30).default(7),
		/** Fill level of an app's disk limit that warns, and the one that is critical. */
		appDiskPercent: z.number().int().min(50).max(99).default(80),
		appDiskCriticalPercent: z.number().int().min(50).max(100).default(95),
		/** Share of an app's memory restart limit that warns when it holds for ten minutes. */
		appMemoryPercent: z.number().int().min(50).max(99).default(85),
		failedLogins: z.number().int().min(3).max(100).default(10),
		notifyDeploys: z.boolean().default(true),
		notifyBackups: z.boolean().default(true),
		notifySecurityUpdates: z.boolean().default(true),
		/** Apps and containers that stopped on their own or keep restarting. */
		notifyCrashes: z.boolean().default(true),
		/** Messages that are not critical wait between these hours (local time); both set or neither. */
		quietFrom: z.number().int().min(0).max(23).nullable().default(null),
		quietTo: z.number().int().min(0).max(23).nullable().default(null),
		/** Language of the text the channels send. */
		language: z.enum(['tr', 'en']).default('tr')
	}),
	/** Encrypted JSON { publicKey, privateKey } for web push. */
	vapid_keys_enc: z.string().min(1),
	/** Encrypted address of an outside watcher the panel calls every minute (notify/heartbeat.ts). */
	heartbeat_url_enc: z.string().min(1),
	/** WireGuard: set when the VPN was set up. The private key is encrypted with APP_KEY. */
	vpn: z.object({
		enabled: z.boolean(),
		port: z.number().int().min(1).max(65535),
		subnet: z.string(),
		/** The address devices reach the server at (public IP or hostname). */
		endpoint: z.string().min(1).max(253),
		privateKeyEnc: z.string(),
		publicKey: z.string(),
		/** Private DNS on the VPN address. */
		dns: z.boolean()
	}),
	/** The mail server (Posta); absent while there is none. Its mailboxes have tables of their own. */
	mail: z.object({
		/** The name other mail servers and mail programs reach it under; its certificate is for it. */
		hostname: z.string().min(1).max(253),
		enabled: z.boolean(),
		/** What the mail server shows; `self`: signed by itself until a real one is there. */
		cert: z.object({ source: z.enum(['authority', 'self']), notAfter: z.string() }).nullable(),
		/** The sending service mail goes out through; absent: straight to the receiving servers. */
		relay: z
			.object({
				host: z.string().min(1).max(253),
				port: z.number().int().min(1).max(65535),
				user: z.string().min(1).max(256),
				passwordEnc: z.string()
			})
			.nullable()
			.optional(),
		/** What the container was started with, of the things it reads only then. */
		started: z.string().optional()
	}),
	/** The backup service for other servers; absent while there is none. They have a table of their own. */
	depot: z.object({
		/** The folder the backups lie in, on the disk the owner chose. */
		folder: z.string().startsWith('/').max(500),
		/** Where that disk is mounted; null: the system's own. Without it nothing is made there. */
		mount: z.string().startsWith('/').max(500).nullable(),
		enabled: z.boolean(),
		/** Its removal began: nothing else can be done to it until that is through. */
		leaving: z.boolean().optional()
	}),
	/** Stand-ins that keep the visitors of an app: neither release answers on its own port (standby.ts). */
	standbys: z.record(z.string().max(64), z.object({ port: z.number().int(), dir: z.string() })),
	/** Ports set aside for stand-ins, by app: until their process is known to be gone (host-ports.ts). */
	standby_ports: z.record(z.string().max(64), z.number().int()),
	/** Mailboxes that were removed while their mail could not be deleted yet (mail/edit.ts). */
	mail_boxes_left: z.array(z.string().max(254)).max(10_000),
	/** The delivery score of the mail server as it was measured last. */
	mail_score: z.object({
		at: z.string(),
		v4: z.string().nullable(),
		checks: z.array(
			z.object({
				id: z.enum(MAIL_SCORE_IDS),
				state: z.enum(MAIL_SCORE_STATES),
				found: z.array(z.string())
			})
		)
	}),
	/** The log server that gets every line of the audit log (platform/audit-export.ts). */
	audit_export: z.object({
		kind: z.enum(AUDIT_EXPORT_KINDS),
		url: z.string(),
		host: z.string(),
		port: z.number(),
		tls: z.boolean(),
		allowPrivate: z.boolean(),
		tokenEnc: z.string().nullable(),
		/** The authority of its certificate, when it is not one everybody knows (PEM). */
		ca: z.string().nullable(),
		/** Another one with each save: the same values set again are told from ones nobody touched. */
		rev: z.string().optional()
	}),
	/** Counts every save and every stop of it: one that is under way is told from both. */
	audit_export_turn: z.number().int(),
	/** The last line that reached it, and since when and why the next ones wait. */
	audit_export_state: z.object({
		sent: z.number(),
		at: z.string().nullable(),
		error: z.string().nullable(),
		since: z.string().nullable(),
		/** Lines that went from the full log before they could be sent, and how many of them were told. */
		lost: z.number().optional(),
		lostTold: z.number().optional()
	}),
	/** Where self-updates come from. */
	update_source: z.object({
		repo: z
			.string()
			.regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)
			.default(PROJECT_REPO),
		/** Encrypted GitHub token for private repositories; null = public access. */
		tokenEnc: z.string().nullable().default(null),
		includePrerelease: z.boolean().default(false),
		/** Only releases that have been out for a while, and security ones at once. */
		settled: z.boolean().default(false),
		autoCheck: z.boolean().default(true)
	}),
	/** The last self-update job, so the UI can show it after the panel restarted. */
	update_state: z.object({
		id: z.string(),
		version: z.string(),
		startedAt: z.string(),
		/** Its failure or its good end was looked at and, when it failed, announced. */
		told: z.boolean().optional()
	}),
	/** The last GitHub release check, so a restart does not hide a known update until the next daily check. */
	update_check: z
		.object({
			at: z.string(),
			info: z
				.object({
					version: z.string(),
					tag: z.string(),
					name: z.string(),
					notes: z.string(),
					publishedAt: z.string(),
					prerelease: z.boolean(),
					downloadUrl: z.string(),
					sha256: z.string().nullable(),
					prebuilt: z.boolean().optional(),
					htmlUrl: z.string()
				})
				.nullable(),
			error: z.string().nullable()
		})
		.nullable()
} as const;

export type SettingKey = keyof typeof settingSchemas;
export type SettingValue<K extends SettingKey> = z.infer<(typeof settingSchemas)[K]>;

export function getSetting<K extends SettingKey>(
	key: K,
	database: DbOrTx = getDb()
): SettingValue<K> | undefined {
	const row = database.select().from(setting).where(eq(setting.key, key)).get();
	if (!row) return undefined;
	const read = readable(key, row.value);
	if (read.ok) return read.value as SettingValue<K>;
	// "cannot be read" is not "never set": said once, by the name and never by the value
	if (!unreadSaid.has(key)) {
		unreadSaid.add(key);
		log.warn({ key }, 'settings: a stored setting cannot be read; its default is used');
	}
	return undefined;
}

const unreadSaid = new Set<string>();
/** The stored text of a setting as its value, when this release can read it. */
function readable(key: SettingKey, text: string): { ok: true; value: unknown } | { ok: false } {
	try {
		const schema: z.ZodType = settingSchemas[key];
		const parsed = schema.safeParse(JSON.parse(text));
		return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
	} catch {
		return { ok: false };
	}
}

/**
 * Looks at every stored setting once, at the panel's start: the names of those this release cannot
 * read (a schema that got narrower, a damaged row). Before, such a setting fell back to its
 * default without a trace, pages showed the default as the setting, and the next save wrote over
 * it. The names are kept for the home page and for `atc doctor`.
 */
export function checkSettings(database: Db = getDb()): string[] {
	const bad = database
		.select()
		.from(setting)
		.all()
		.filter((r) => r.key in settingSchemas && !readable(r.key as SettingKey, r.value).ok)
		.map((r) => r.key)
		.filter((k) => k !== 'settings_unreadable')
		.sort();
	const before = getSetting('settings_unreadable', database);
	if (bad.length || before?.keys.length)
		setSetting('settings_unreadable', { keys: bad, kept: before?.kept ?? {} }, database);
	for (const key of bad) {
		if (unreadSaid.has(key)) continue;
		unreadSaid.add(key);
		log.warn({ key }, 'settings: a stored setting cannot be read; its default is used');
	}
	return bad;
}
/** The names `checkSettings` found, minus those saved again since. */
export const unreadableSettings = (database: Db = getDb()): string[] =>
	getSetting('settings_unreadable', database)?.keys ?? [];

export function setSetting<K extends SettingKey>(
	key: K,
	value: SettingValue<K>,
	database: DbOrTx = getDb()
): void {
	const parsed = settingSchemas[key].parse(value);
	const row = { key, value: JSON.stringify(parsed), updatedAt: new Date().toISOString() };
	if (key !== 'settings_unreadable') keepUnreadable(key, row.updatedAt, database);
	database
		.insert(setting)
		.values(row)
		.onConflictDoUpdate({
			target: setting.key,
			set: { value: row.value, updatedAt: row.updatedAt }
		})
		.run();
}

/**
 * Before a setting is written over: a stored value this release could not read is put aside as it
 * was, so that what the administrator had chosen is not lost to the save of a page that showed
 * the default. The setting is readable from here on.
 */
function keepUnreadable(key: SettingKey, at: string, database: DbOrTx): void {
	const old = database.select().from(setting).where(eq(setting.key, key)).get();
	const listed = getSetting('settings_unreadable', database);
	const wasBad = old !== undefined && !readable(key, old.value).ok;
	if (!wasBad && !listed?.keys.includes(key)) return;
	const kept = { ...listed?.kept };
	if (wasBad && old.value.length <= 200_000) kept[key] = { value: old.value, at };
	setSetting(
		'settings_unreadable',
		{ keys: (listed?.keys ?? []).filter((k) => k !== key), kept },
		database
	);
	unreadSaid.delete(key);
}

export function deleteSetting(key: SettingKey, database: DbOrTx = getDb()): void {
	database.delete(setting).where(eq(setting.key, key)).run();
}
