// What the agent can be asked about the machine: metrics, processes, services, journal, packages, settings. Part of ops.ts, which everything imports.
import { z } from 'zod';
import {
	nonNeg,
	unitName,
	journalEntry,
	absPath,
	HOUR_MINUTE_RE,
	LOCALE_RE,
	HOSTNAME_RE,
	selfUsageSchema
} from './schemas.ts';
import { undoneList } from '../../undo.ts';

export const systemOps = {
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
			usage: selfUsageSchema.optional(),
			/** How heavy work runs: with its limits, without them, or held back for old workers. */
			workers: z.enum(['limited', 'unlimited', 'waiting']).optional(),
			/** Whether the loop that holds the memory limits of hosted apps is running. */
			limitsWatched: z.boolean().optional(),
			/** The limits hosted apps run without, because the system does not hold them. */
			appLimitsMissing: z.array(z.enum(['cpu', 'memory', 'pids'])).optional(),
			/** Commands the agent started since its own start (the idle budget reads the difference). */
			spawned: nonNeg.optional(),
			/** Apps (folder names) whose folder could not be brought to its safe layout; none: left out. */
			unsecured: z.array(z.string().max(255)).max(10_000).optional(),
			/** Changes to SSH or the firewall that nobody kept and that were put back; none: left out. */
			undone: undoneList.optional(),
			/** What was ended because the server had no memory left, oldest first; none: left out. */
			memoryEnds: z
				.array(
					z.object({
						at: z.string(),
						kind: z.enum(['container', 'app']),
						name: z.string().max(255),
						bytes: nonNeg,
						freeBytes: nonNeg,
						/** It kept coming back and was stopped for good. */
						stopped: z.boolean(),
						/** It should have been, and still runs or may come back. */
						stopFailed: z.boolean().optional(),
						/** The app filled what it may take; the server itself had memory left. */
						ownLimit: z.boolean().optional(),
						/** Background work of the panel (a build, a backup), not an app. */
						work: z.boolean().optional(),
						/** Nothing was ended: what takes the memory is not among what may be ended. */
						unknown: z.boolean().optional()
					})
				)
				.max(20)
				.optional()
		})
	},
	'system.setMemoryGuard': {
		// Whether what takes the last memory of the server is ended (agent/src/memory-watch.ts).
		params: z.object({ enabled: z.boolean() }).strict(),
		result: z.object({ ok: z.literal(true) })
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
					availableBytes: nonNeg,
					/** File entries (inodes); left out where the file system counts none. */
					inodesTotal: nonNeg.optional(),
					inodesFree: nonNeg.optional()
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
					/** When it began, in the kernel's own count: with the pid, the one process it is. */
					start: z.string().optional(),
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
				/** Only this one: another process may have the number by now. */
				start: z
					.string()
					.regex(/^\d{1,20}$/)
					.optional(),
				signal: z.enum(['TERM', 'KILL', 'HUP', 'INT']).default('TERM')
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'service.list': {
		/**
		 * `enabled: false`: without whether each one starts with the server (`enabled` is then
		 * `unknown`): that is a second program, and the alert rule reads the state alone.
		 */
		params: z.object({ enabled: z.boolean().optional() }).strict(),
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
			cpuMs: nonNeg.nullable(),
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
		result: z.object({
			ok: z.literal(true),
			active: z.string(),
			enabled: z.string(),
			/** systemd still works on it: the state is the one on the way, not a failure. */
			pending: z.boolean().optional()
		})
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
	'docker.events.follow': {
		// Streams `log` events of Docker's containers alone, from the engine's socket, until the
		// client disconnects: `{ type: 'opened' }` each time the engine's stream opens (what changed
		// before is not told: read the whole state once) and `{ type: 'container' }`. The panel
		// follows it while a site leads to a container, in place of asking for the list every five
		// seconds.
		params: z.object({}).strict(),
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
					active: z.boolean().nullable(),
					/** Stopped on purpose until it is needed (pm2 with no app under it). */
					resting: z.boolean().optional()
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
					.optional(),
				/**
				 * Starts nothing: reads on the upgrade that is running (or has just ended) from line
				 * `after`. The upgrade is a run of its own that neither the agent's restart nor the end
				 * of this call ends; a caller that lost its call asks again this way.
				 */
				attach: z.object({ after: nonNeg }).strict().optional()
			})
			.strict(),
		result: z.object({
			ok: z.literal(true),
			upgraded: nonNeg,
			rebootRequired: z.boolean(),
			/** An upgrade of everything left these as they are; their reasons are in the log too. */
			keptBack: z
				.array(
					z.object({ name: z.string(), reason: z.enum(['held', 'removal', 'deferred']) }).strict()
				)
				.optional()
		})
	},
	'packages.upgrading': {
		params: z.object({}).strict(),
		result: z.object({ running: z.boolean() })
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
				/** Publishers of installed repositories whose packages these patches leave out. */
				uncovered: z.array(z.string()),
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
			/** Absent from an agent older than the panel. */
			memoryGuard: z.boolean().optional(),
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
			/** `incomplete`: a part of the folder could not be read, the figure is a lower bound. */
			paths: z.array(
				z.object({ path: z.string(), bytes: nonNeg, incomplete: z.boolean().optional() })
			)
		})
	},
	'system.unitRestarts': {
		// How often systemd started the given units again by itself since the server booted (a
		// restart somebody asked for does not count), and why the last of them ended. `boot` names
		// the boot the counts belong to: they start at 0 with every boot.
		params: z
			.object({
				units: z
					.array(z.string().regex(/^[a-z0-9@._-]+\.service$/))
					.min(1)
					.max(10)
			})
			.strict(),
		result: z.object({
			boot: z.string().max(64),
			units: z.array(
				z.object({
					unit: z.string(),
					restarts: nonNeg,
					/** systemd's word for the end: oom-kill, exit-code, signal, timeout, watchdog…; null: unknown. */
					reason: z.string().max(40).nullable(),
					/** When that end was written down, ISO; null with no reason. */
					at: z.string().nullable()
				})
			)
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
		/** `warning`: the name is set but the server's own /etc/hosts could not be written. */
		result: z.object({ ok: z.literal(true), warning: z.string().optional() })
	}
} as const;
