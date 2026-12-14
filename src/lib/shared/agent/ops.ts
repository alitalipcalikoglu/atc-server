// Every privileged operation the agent offers: name, params schema, result schema.
// The panel client and the agent server both import this file, so the two sides cannot drift.
import { z } from 'zod';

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

export const ops = {
	'agent.ping': {
		params: z.object({}).strict(),
		result: z.object({
			version: z.string(),
			protocol: z.number().int(),
			pid: nonNeg,
			uptimeSec: nonNeg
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
		params: z
			.object({
				sort: z.enum(['cpu', 'mem']).default('cpu'),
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
	'apt.updates': {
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
	'apt.upgrade': {
		// Long: streams `log` lines ({ line }) and ends with the summary.
		params: z
			.object({
				packages: z
					.array(z.string().regex(/^[a-z0-9][a-z0-9+.-]+$/))
					.max(500)
					.optional()
			})
			.strict(),
		result: z.object({ ok: z.literal(true), upgraded: nonNeg, rebootRequired: z.boolean() })
	},
	'system.reboot': { params: z.object({}).strict(), result: z.object({ ok: z.literal(true) }) },
	// ---- terminal (root pty) ---------------------------------------------------------------------
	'terminal.open': {
		params: z
			.object({
				cols: z.number().int().min(10).max(500),
				rows: z.number().int().min(3).max(200),
				cwd: absPath.optional()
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
				z.object({ id: z.string(), startedAt: z.string(), attached: z.boolean(), cwd: z.string() })
			)
		})
	},
	// ---- files (root) ----------------------------------------------------------------------------
	'fs.list': {
		params: z.object({ path: absPath, hidden: z.boolean().default(true) }).strict(),
		result: z.object({ path: z.string(), entries: z.array(fsEntry) })
	},
	'fs.stat': { params: z.object({ path: absPath }).strict(), result: fsEntry },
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
				expectedMtime: z.string().optional()
			})
			.strict(),
		result: z.object({ ok: z.literal(true), size: nonNeg, mtime: z.string() })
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
	'fs.copy': {
		params: z.object({ from: absPath, to: absPath }).strict(),
		result: z.object({ ok: z.literal(true) })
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
	'fs.download': {
		// Streams `log` events { chunk: base64 } (256 KiB each) until the file ends.
		params: z.object({ path: absPath }).strict(),
		result: z.object({ size: nonNeg, sha256: z.string() })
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
			.object({ uploadId: z.string().min(1).max(64), data: z.string().max(1_400_000) })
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
		params: z.object({ path: absPath }).strict(),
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
		result: z.object({ matches: z.array(z.string()), truncated: z.boolean() })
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
	'caddy.reload': { params: z.object({}).strict(), result: z.object({ ok: z.literal(true) }) }
} as const;

export type OpName = keyof typeof ops;
export type OpParams<N extends OpName> = z.infer<(typeof ops)[N]['params']>;
export type OpResult<N extends OpName> = z.infer<(typeof ops)[N]['result']>;

export function isOpName(name: string): name is OpName {
	return Object.prototype.hasOwnProperty.call(ops, name);
}
