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
	'system.reboot': { params: z.object({}).strict(), result: z.object({ ok: z.literal(true) }) }
} as const;

export type OpName = keyof typeof ops;
export type OpParams<N extends OpName> = z.infer<(typeof ops)[N]['params']>;
export type OpResult<N extends OpName> = z.infer<(typeof ops)[N]['result']>;

export function isOpName(name: string): name is OpName {
	return Object.prototype.hasOwnProperty.call(ops, name);
}
