// What the agent can be asked about hosted apps: pm2, logs, jobs, accounts and scheduled tasks. Part of ops.ts, which everything imports.
import { z } from 'zod';
import {
	nonNeg,
	absPath,
	accountPassword,
	unixName,
	TASK_ID,
	RUN_CURSOR,
	dockerId,
	pm2Name,
	pm2Process
} from './schemas.ts';

/**
 * The apps (folder names under /srv/apps) whose logs were left out: root writes and empties log
 * files only in a `logs` folder the app itself cannot change, and theirs is not such a one.
 */
const skippedApps = z.array(z.string().max(255)).max(10_000).optional();

export const appsOps = {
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
				/**
				 * The wait before a process that ended is started again. Without any of these the
				 * agent gives a wait that grows from 100 ms to 15 s and starts over after a calm run.
				 */
				restart: z
					.object({
						backoffMs: z.number().int().min(100).max(15_000).optional(),
						delayMs: z.number().int().min(100).max(60_000).optional(),
						maxRestarts: z.number().int().min(1).max(1000).optional(),
						minUptimeMs: z.number().int().min(1000).max(3_600_000).optional()
					})
					.strict()
					.optional(),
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
		result: z.object({
			appsBytes: nonNeg,
			dockerBytes: nonNeg,
			/** Null when journalctl did not say. */
			journalBytes: nonNeg.nullable(),
			skipped: skippedApps
		})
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
		// `emptied`: of the rotated, how many without a copy (no room for one); `failed`: file and reason.
		result: z.object({
			rotated: nonNeg,
			emptied: nonNeg.optional(),
			failed: z.array(z.string().max(500)).max(100).optional(),
			skipped: skippedApps
		})
	},
	'logs.trimDocker': {
		// Truncates container json logs above maxBytes.
		params: z.object({ maxBytes: nonNeg }).strict(),
		result: z.object({
			truncated: nonNeg,
			failed: z.array(z.string().max(500)).max(100).optional()
		})
	},
	'logs.clear': {
		// journal: rotate + vacuum everything; docker: one container's log; apps: every app log file.
		params: z
			.object({ target: z.enum(['journal', 'docker', 'apps']), id: dockerId.optional() })
			.strict(),
		/** `freedBytes` null: cleared, and the sizes before or after could not be read. */
		result: z.object({ ok: z.literal(true), freedBytes: nonNeg.nullable(), skipped: skippedApps })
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
				stopOnError: z.boolean().default(true),
				/**
				 * `log`: the output is shown to people. Of what comes faster than a log keeps, the
				 * first lines of each second and the newest go on and a `sys` line says how many did
				 * not. `all`: every line, for a caller that reads them.
				 */
				output: z.enum(['all', 'log']).default('all')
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
					.max(500),
				/**
				 * Every task there is, when `tasks` is only a part of them (a change of one task, or
				 * one piece of many: all tasks with their variables may not fit one frame). Units of
				 * tasks not named here go. Absent: `tasks` is all of them.
				 */
				keep: z.array(TASK_ID).max(2000).optional()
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
			/** Tasks whose run is going now. */
			active: z.array(z.string()).default([]),
			/** When the timer of a task last started it (ISO), by task. */
			triggers: z.record(z.string(), z.string()).default({}),
			/** systemd's `Result` of the last run of a task, by task: what is known of a run that left no record. */
			results: z.record(z.string(), z.string()).default({}),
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
	// Ends the run that is going (systemctl stop); the task stays and runs again at its next time.
	'tasks.stop': {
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
		/** `warning`: the account is gone, its home folder could not be removed whole. */
		result: z.object({ ok: z.literal(true), warning: z.string().optional() })
	},
	'users.setPassword': {
		params: z.object({ name: unixName, password: accountPassword(8) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'users.setSudo': {
		params: z.object({ name: unixName, sudo: z.boolean() }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'users.groups': {
		params: z.object({ name: unixName }).strict(),
		result: z.object({ groups: z.array(z.string()), sudo: z.boolean() })
	}
} as const;
