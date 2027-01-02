import { ROLES } from '../../access.js';
import { DNS_KINDS } from '../../dns-providers.js';
import { CHANNEL_KINDS } from '../../shared/notify.js';
import { sql } from 'drizzle-orm';
import {
	blob,
	index,
	integer,
	primaryKey,
	real,
	sqliteTable,
	text,
	uniqueIndex
} from 'drizzle-orm/sqlite-core';

export const setting = sqliteTable('setting', {
	key: text('key').primaryKey(),
	/** JSON encoded value. */
	value: text('value').notNull(),
	/** ISO 8601 timestamp. */
	updatedAt: text('updated_at').notNull()
});

export const auditLog = sqliteTable(
	'audit_log',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		/** ISO 8601 timestamp. */
		at: text('at').notNull(),
		actor: text('actor').notNull(),
		action: text('action').notNull(),
		target: text('target'),
		/** JSON encoded detail. */
		detail: text('detail'),
		ip: text('ip')
	},
	// the person filter lists everyone in the log: read from this index, not from every row
	// and by action: the lines of requests nobody signed in for have a bound of their own (audit.ts)
	(t) => [
		index('audit_log_at_idx').on(t.at),
		// with the time and the id: one person's lines come newest first without a sort of their own
		index('audit_log_actor_idx').on(t.actor, t.at, t.id),
		index('audit_log_action_idx').on(t.action)
	]
);

export const user = sqliteTable('user', {
	id: integer('id').primaryKey({ autoIncrement: true }),
	username: text('username').notNull().unique(),
	/** What it may do, see src/lib/access.ts. The first account and every one of before are administrators. */
	role: text('role', { enum: ROLES }).notNull().default('admin'),
	/** argon2id PHC string. */
	passwordHash: text('password_hash').notNull(),
	/** `v1:iv:tag:ciphertext` produced by crypto.ts. */
	totpSecretEnc: text('totp_secret_enc'),
	totpEnabled: integer('totp_enabled', { mode: 'boolean' }).notNull().default(false),
	/** Last accepted TOTP time counter; an equal or older counter is a replay. */
	totpLastCounter: integer('totp_last_counter'),
	/** JSON array of argon2 hashes of unused recovery codes. */
	recoveryCodes: text('recovery_codes'),
	/**
	 * Goes up with every change of the password or of two-step sign-in, also by recover.mjs: a sign-in
	 * begun before it does not end in a session.
	 */
	authVersion: integer('auth_version').notNull().default(0),
	createdAt: text('created_at').notNull(),
	updatedAt: text('updated_at').notNull()
});

export const session = sqliteTable(
	'session',
	{
		/** sha256 hex of the random cookie token. */
		id: text('id').primaryKey(),
		userId: integer('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		createdAt: text('created_at').notNull(),
		lastSeenAt: text('last_seen_at').notNull(),
		expiresAt: text('expires_at').notNull(),
		ip: text('ip'),
		/** The same browser's address of the other kind (IPv4 beside IPv6), see `otherAddress`. */
		otherIp: text('other_ip'),
		userAgent: text('user_agent'),
		sudoUntil: text('sudo_until')
	},
	(t) => [index('session_user_idx').on(t.userId, t.createdAt)]
);

/** Passkeys of the accounts (auth/passkeys.ts): the public half only, the other never leaves the device. */
export const passkey = sqliteTable(
	'passkey',
	{
		/** The device's id of it, base64url. */
		id: text('id').primaryKey(),
		userId: integer('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		/** The host name it was made at; it signs in only there. */
		rpId: text('rp_id').notNull(),
		publicKey: text('public_key').notNull(),
		counter: integer('counter').notNull().default(0),
		/** How the browser reaches it (usb, internal…), with blanks between. */
		transports: text('transports').notNull().default(''),
		createdAt: text('created_at').notNull(),
		lastUsedAt: text('last_used_at')
	},
	(t) => [index('passkey_user_idx').on(t.userId, t.createdAt), index('passkey_rp_idx').on(t.rpId)]
);

/** Open invitations to the panel (auth/accounts.ts); the link's token only as its sha256. */
export const userInvite = sqliteTable('user_invite', {
	id: text('id').primaryKey(),
	tokenHash: text('token_hash').notNull().unique(),
	username: text('username').notNull().unique(),
	role: text('role', { enum: ROLES }).notNull(),
	createdBy: integer('created_by')
		.notNull()
		.references(() => user.id, { onDelete: 'cascade' }),
	createdAt: text('created_at').notNull(),
	expiresAt: text('expires_at').notNull()
});

/** Wrong second-factor codes of an account at sign-in (security/second-factor-lock.ts). */
export const secondFactorLock = sqliteTable('second_factor_lock', {
	userId: integer('user_id')
		.primaryKey()
		.references(() => user.id, { onDelete: 'cascade' }),
	/** JSON array of the times (ms) within the last day. */
	failedAt: text('failed_at').notNull(),
	/** ISO 8601 timestamp; null while the limit is not reached. */
	lockedUntil: text('locked_until')
});

export const loginAttempt = sqliteTable(
	'login_attempt',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		at: text('at').notNull(),
		ip: text('ip').notNull(),
		username: text('username').notNull(),
		ok: integer('ok', { mode: 'boolean' }).notNull()
	},
	(t) => [
		index('login_attempt_ip_idx').on(t.ip, t.at),
		index('login_attempt_user_idx').on(t.username, t.at),
		// the prune of old attempts asks by time alone
		index('login_attempt_at_idx').on(t.at)
	]
);

/** Resource samples: `raw` every 5 s (kept 2 h), `1m` averages (48 h), `15m` averages (30 d). */
export const metricSample = sqliteTable(
	'metric_sample',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		/** ISO 8601 timestamp of the sample (bucket start for rollups). */
		at: text('at').notNull(),
		bucket: text('bucket', { enum: ['raw', '1m', '15m'] }).notNull(),
		cpuPct: real('cpu_pct').notNull(),
		memUsed: integer('mem_used').notNull(),
		memTotal: integer('mem_total').notNull(),
		swapUsed: integer('swap_used').notNull(),
		load1: real('load1').notNull(),
		netRx: integer('net_rx').notNull(),
		netTx: integer('net_tx').notNull(),
		diskRead: integer('disk_read').notNull(),
		diskWrite: integer('disk_write').notNull(),
		processes: integer('processes').notNull()
	},
	(t) => [index('metric_sample_bucket_at_idx').on(t.bucket, t.at)]
);
export type MetricSample = typeof metricSample.$inferSelect;

/** A Caddy site: domains routed to a static directory, a reverse-proxy upstream or a hosted app. */
export const site = sqliteTable(
	'site',
	{
		/** Slug, also the Caddy route id (`site-<id>`) and the directory name under /srv/sites. */
		id: text('id').primaryKey(),
		name: text('name').notNull(),
		/** JSON array of lowercase domains. */
		domains: text('domains').notNull(),
		kind: text('kind', { enum: ['static', 'proxy', 'app', 'container'] }).notNull(),
		/** static: document root (the `current` release symlink). */
		root: text('root'),
		/** proxy: host:port. container: the address found last, null while the container is not running. */
		upstream: text('upstream'),
		/** container: `<compose project>/<service>` or a container name (src/lib/docker.ts containerRef). */
		container: text('container'),
		/** container: the port the program listens on inside it. */
		containerPort: integer('container_port'),
		/** app: the hosted app whose PORT is proxied. */
		appId: text('app_id').references(() => app.id, { onDelete: 'set null' }),
		tls: text('tls', { enum: ['auto', 'none'] })
			.notNull()
			.default('auto'),
		spa: integer('spa', { mode: 'boolean' }).notNull().default(false),
		/** The certificate of an `https://` upstream is checked; null: by the address (local or not). */
		upstreamVerify: integer('upstream_verify', { mode: 'boolean' }),
		enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
		/** static: deploy source, JSON { kind: 'git', url, branch } | { kind: 'archive' } | null. */
		source: text('source'),
		/** Encrypted deploy key (private, OpenSSH) for git sources. */
		deployKeyEnc: text('deploy_key_enc'),
		/** static: how a deploy builds the files (site-build.ts), encrypted JSON; null = as they are. */
		build: text('build'),
		/** Access and redirect rules (JSON, src/lib/server/caddy/site-schema.ts siteRulesSchema); null = none. */
		rules: text('rules'),
		createdAt: text('created_at').notNull(),
		updatedAt: text('updated_at').notNull()
	},
	(t) => [index('site_app_idx').on(t.appId)]
);

/** A hosted Node or PHP application run by pm2 as its own unix user from /srv/apps/<id>. */
export const app = sqliteTable('app', {
	id: text('id').primaryKey(),
	name: text('name').notNull(),
	/** Unix user that owns the directory and runs the process (`app-<id>`). */
	user: text('user').notNull(),
	dir: text('dir').notNull(),
	/** Node version in use, e.g. v22.12.0; null = the panel's bundled runtime. */
	nodeVersion: text('node_version'),
	/** JSON `PhpSettings` of an app that runs on PHP (php-settings.ts); null = on Node. */
	php: text('php'),
	/** NODE_ENV of installs, builds and the running process; production unless overridden. */
	nodeEnv: text('node_env').notNull().default('production'),
	/** JSON { kind: 'git', url, branch } | { kind: 'archive' }. */
	source: text('source').notNull(),
	deployKeyEnc: text('deploy_key_enc'),
	/** Folder of the repository the app lives in (a monorepo); '' = the top. All paths below are in it. */
	rootDir: text('root_dir').notNull().default(''),
	/** At most one of the three says how it runs; none: found by itself (start-plan.ts). */
	startCommand: text('start_command').notNull().default(''),
	/** A folder served as files instead of a process of the app's own; `.` = the root folder. */
	staticDir: text('static_dir').notNull().default(''),
	/** Entry script relative to the release dir, e.g. build/index.js. */
	script: text('script').notNull(),
	/** JSON array of extra argv strings. */
	args: text('args').notNull().default('[]'),
	execMode: text('exec_mode', { enum: ['fork', 'cluster'] })
		.notNull()
		.default('fork'),
	instances: integer('instances').notNull().default(1),
	/** TCP port the app listens on (given as PORT); unique per server. */
	port: integer('port').notNull().unique(),
	/** Encrypted JSON object of environment variables. */
	envEnc: text('env_enc').notNull(),
	/** JSON array of recipe steps [{ name, cmd, args, timeoutMs }] run on every deploy. */
	recipe: text('recipe').notNull(),
	/** JSON array of release-relative paths kept under shared/ and linked into every release (uploads, SQLite files). */
	sharedPaths: text('shared_paths').notNull().default('[]'),
	/** HTTP path probed after a deploy; null disables the health check and the automatic rollback. */
	healthPath: text('health_path'),
	healthTimeoutMs: integer('health_timeout_ms').notNull().default(30_000),
	/** The status codes the health check accepts (`200-399`, `200,204`); see `parseStatusList`. */
	healthStatuses: text('health_statuses').notNull().default('200-399'),
	/** The code the last health check got; null before the first one. */
	healthCode: integer('health_code'),
	maxMemory: text('max_memory'),
	/** Hard disk limit of the app user (kernel user quota), in MiB; null = none. */
	diskLimitMb: integer('disk_limit_mb'),
	/** A deploy ends by starting the new release; off: it is prepared and linked, the user starts it. */
	startAfterDeploy: integer('start_after_deploy', { mode: 'boolean' }).notNull().default(true),
	/** Saves the app's databases before the steps of a deploy run. */
	backupBeforeDeploy: integer('backup_before_deploy', { mode: 'boolean' }).notNull().default(false),
	/** A deploy checks the new release beside the live one and moves the visitors over (standby.ts). */
	zeroDowntime: integer('zero_downtime', { mode: 'boolean' }).notNull().default(false),
	/** JSON array of the destinations it may connect to (lib/shared/walls.ts); null = anywhere. */
	egress: text('egress'),
	/** JSON array of the other services of this server it may reach (lib/walls.ts); null = all. */
	reach: text('reach'),
	/** Release directory currently linked as `current`. */
	currentRelease: text('current_release'),
	/**
	 * The panel put the app's processes into pm2 and the admin did not take them out: missing from
	 * pm2's list, the app is lost, not stopped by hand. null: not known (rows of before 1.62.9).
	 */
	processExpected: integer('process_expected', { mode: 'boolean' }),
	createdAt: text('created_at').notNull(),
	updatedAt: text('updated_at').notNull()
});

/** One deploy (or rollback) of an app or a static site, with its log. */
export const deploy = sqliteTable(
	'deploy',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		targetKind: text('target_kind', { enum: ['app', 'site', 'stack'] }).notNull(),
		targetId: text('target_id').notNull(),
		/** `resume`: a first deploy the panel's stop cut short, started from where it was. */
		kind: text('kind', { enum: ['git', 'archive', 'rollback', 'restore', 'resume'] }).notNull(),
		status: text('status', {
			enum: ['running', 'ok', 'failed', 'rolled_back', 'cancelled']
		}).notNull(),
		actor: text('actor').notNull(),
		startedAt: text('started_at').notNull(),
		finishedAt: text('finished_at'),
		/** The app's root folder when this release was made: a later change does not move old releases. */
		rootDir: text('root_dir').notNull().default(''),
		/** Release directory produced by this deploy. */
		releaseDir: text('release_dir'),
		commit: text('commit'),
		ref: text('ref'),
		/** Plain-text log, capped at 512 KiB. */
		log: text('log').notNull().default(''),
		error: text('error'),
		/** Set just before `current` moves: from here on a stop leaves something to put right. */
		switchedAt: text('switched_at'),
		/** Whether the app ran at that moment: going back does not start what was stopped. */
		wasRunning: integer('was_running', { mode: 'boolean' }),
		/** JSON `DbChange`: the steps that change a database, and what was saved before them. */
		dbChange: text('db_change'),
		/** JSON `ReleaseSettings`: what the release was last started with. */
		startedWith: text('started_with')
	},
	// by id: every list of a target's deploys is newest first by it (ids and start times rise together)
	(t) => [index('deploy_target_idx').on(t.targetKind, t.targetId, t.id)]
);

/**
 * A deploy the panel's stop cut short, until the app is put right: kept here so that neither an agent
 * that is late nor another stop of the panel makes it forgotten. One per app; `failed` stays until
 * the next deploy that succeeds.
 */
export const deployRecovery = sqliteTable('deploy_recovery', {
	appId: text('app_id')
		.primaryKey()
		.references(() => app.id, { onDelete: 'cascade' }),
	/** The release the cut deploy was making. */
	releaseDir: text('release_dir').notNull(),
	/** The release that was live; null for a first deploy. */
	previous: text('previous'),
	switched: integer('switched', { mode: 'boolean' }).notNull(),
	wasRunning: integer('was_running', { mode: 'boolean' }).notNull(),
	state: text('state', { enum: ['waiting', 'running', 'failed'] }).notNull(),
	attempts: integer('attempts').notNull().default(0),
	nextAt: text('next_at').notNull(),
	error: text('error'),
	createdAt: text('created_at').notNull()
});

/**
 * Automatic deploy of an app or a static site on a git push: the push service calls
 * `/hooks/deploy/<id>` signed with the secret. One row per target.
 */
export const deployHook = sqliteTable(
	'deploy_hook',
	{
		/** Random URL id (base64url), not the target's own id. */
		id: text('id').primaryKey(),
		targetKind: text('target_kind', { enum: ['app', 'site', 'stack'] }).notNull(),
		targetId: text('target_id').notNull(),
		/** Encrypted shared secret (HMAC key; GitLab sends it as a token). */
		secretEnc: text('secret_enc').notNull(),
		/** Id of the webhook the panel created on GitHub, to remove it again. */
		githubHookId: integer('github_hook_id'),
		lastAt: text('last_at'),
		/** started | queued | skipped | ignored | refused */
		lastResult: text('last_result'),
		lastCommit: text('last_commit'),
		/** The head of the branch at the last look for pushes that did not get here. */
		seenHead: text('seen_head'),
		createdAt: text('created_at').notNull()
	},
	(t) => [uniqueIndex('deploy_hook_target_idx').on(t.targetKind, t.targetId)]
);

/**
 * Uptime check of a site (through its domain) or an app (on its local port); one per target,
 * created for every target by `syncChecks` (src/lib/server/uptime/checks.ts).
 */
export const uptimeCheck = sqliteTable('uptime_check', {
	/** Random id (older rows: `site:<id>` or `app:<id>`). */
	id: text('id').primaryKey(),
	/** What is watched: a site (on its domain), an app (on its port) or any public address. */
	targetKind: text('target_kind', { enum: ['site', 'app', 'url'] }).notNull(),
	/** The site's or app's id; empty for an address. */
	targetId: text('target_id').notNull(),
	/** The name in the list and in notifications. */
	name: text('name').notNull().default(''),
	url: text('url').notNull(),
	/** The user set the address; otherwise it follows the target (domain, port) on every sync. */
	urlCustom: integer('url_custom', { mode: 'boolean' }).notNull().default(false),
	/** The target is on (a site that is not published is not checked); set by every sync. */
	targetOn: integer('target_on', { mode: 'boolean' }).notNull().default(true),
	intervalMin: integer('interval_min').notNull().default(5),
	/** Failed tries in a row after which the target counts as not responding. */
	downAfter: integer('down_after').notNull().default(2),
	timeoutMs: integer('timeout_ms').notNull().default(10_000),
	/** Expected HTTP status; null = any 2xx or 3xx. */
	expectStatus: integer('expect_status'),
	/** Text the page must contain; null = not checked. */
	keyword: text('keyword'),
	enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
	state: text('state', { enum: ['unknown', 'up', 'down'] })
		.notNull()
		.default('unknown'),
	/** Failed checks in a row. */
	failures: integer('failures').notNull().default(0),
	/** When the state last changed. */
	since: text('since'),
	lastAt: text('last_at'),
	lastStatus: integer('last_status'),
	lastMs: integer('last_ms'),
	lastError: text('last_error'),
	/**
	 * The last run that said something about the target; null while off and after a change. A run
	 * that could not (this server's DNS is down, the panel was off) leaves it, and the time since is
	 * written down as not measured.
	 */
	measuredAt: text('measured_at'),
	/** How long the last run waited in the queue before it started. */
	delayMs: integer('delay_ms'),
	/** Another address or another idea of a good answer since then: what was measured before is not shown. */
	historyFrom: text('history_from'),
	/**
	 * Up to then the time each look stands for was worked out afterwards, from the interval of that
	 * day (migrations 0090, 0091): the shares of that time are near, not exact.
	 */
	estimatedUntil: text('estimated_until'),
	createdAt: text('created_at').notNull()
});

/**
 * A stretch in which a check was on but did not run. Either nothing is known of it (the panel was
 * off, or this server's DNS), or the target was down and silent and was asked less often on purpose.
 */
export const uptimeGap = sqliteTable(
	'uptime_gap',
	{
		checkId: text('check_id')
			.notNull()
			.references(() => uptimeCheck.id, { onDelete: 'cascade' }),
		fromAt: text('from_at').notNull(),
		toAt: text('to_at').notNull(),
		/** The target was down before and after: taken for down, and told apart from what was measured. */
		down: integer('down', { mode: 'boolean' }).notNull().default(false)
	},
	(t) => [primaryKey({ columns: [t.checkId, t.fromAt] }), index('uptime_gap_to_idx').on(t.toAt)]
);

/** One run of an uptime check; kept 30 days. */
export const uptimeSample = sqliteTable(
	'uptime_sample',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		checkId: text('check_id')
			.notNull()
			.references(() => uptimeCheck.id, { onDelete: 'cascade' }),
		at: text('at').notNull(),
		ok: integer('ok', { mode: 'boolean' }).notNull(),
		ms: integer('ms').notNull(),
		status: integer('status'),
		/** The time it stands for: since the look before it, at most the interval of the check. */
		secs: integer('secs').notNull().default(60)
	},
	(t) => [
		index('uptime_sample_check_at_idx').on(t.checkId, t.at),
		index('uptime_sample_at_idx').on(t.at)
	]
);

/**
 * One hour of a check, summed from its samples: long ranges (uptime of 7 and 30 days, the week and
 * month charts) read these, so their cost follows the hours, not how often the check ran.
 */
export const uptimeHour = sqliteTable(
	'uptime_hour',
	{
		checkId: text('check_id')
			.notNull()
			.references(() => uptimeCheck.id, { onDelete: 'cascade' }),
		/** Hour start. */
		at: text('at').notNull(),
		/** Checks run in the hour, and how many succeeded. */
		n: integer('n').notNull(),
		ok: integer('ok').notNull(),
		/** Sum of the response times of the successful ones. */
		msSum: integer('ms_sum').notNull(),
		/** The time its checks stand for, and that of the ones that succeeded. */
		secs: integer('secs').notNull().default(0),
		okSecs: integer('ok_secs').notNull().default(0)
	},
	(t) => [primaryKey({ columns: [t.checkId, t.at] }), index('uptime_hour_at_idx').on(t.at)]
);

/** A command the server runs on a schedule: a systemd service + timer written by the agent. */
export const task = sqliteTable('task', {
	/** Slug; the unit is `atc-task-<id>`. */
	id: text('id').primaryKey(),
	name: text('name').notNull(),
	/** The shell commands, run by bash as `user` in `cwd`. */
	command: text('command').notNull(),
	user: text('user').notNull(),
	/** Runs with this app's directory and environment; the task goes with the app. */
	appId: text('app_id').references(() => app.id, { onDelete: 'cascade' }),
	cwd: text('cwd').notNull(),
	/** Five-field cron, local time. */
	schedule: text('schedule').notNull(),
	timeoutMin: integer('timeout_min').notNull().default(60),
	/** Run a missed time once the server is up again. */
	persistent: integer('persistent', { mode: 'boolean' }).notNull().default(false),
	notify: text('notify', { enum: ['fail', 'always', 'never'] })
		.notNull()
		.default('fail'),
	enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
	/**
	 * End time of the newest run already recorded: runs that ended before it are never taken again,
	 * even when the history kept fewer runs than the agent's log still lists.
	 */
	collectedUntil: text('collected_until'),
	createdAt: text('created_at').notNull(),
	updatedAt: text('updated_at').notNull()
});

/** One run of a task, as the agent's recorder and the journal tell it; the last 50 are kept. */
export const taskRun = sqliteTable(
	'task_run',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		taskId: text('task_id')
			.notNull()
			.references(() => task.id, { onDelete: 'cascade' }),
		/** systemd invocation id. */
		inv: text('inv').notNull(),
		startedAt: text('started_at'),
		finishedAt: text('finished_at'),
		ok: integer('ok', { mode: 'boolean' }).notNull(),
		/** systemd's result: success, exit-code, timeout, signal, … */
		result: text('result').notNull(),
		code: integer('code'),
		/** The last lines it printed. */
		output: text('output').notNull().default('')
	},
	(t) => [
		uniqueIndex('task_run_inv_idx').on(t.inv),
		index('task_run_task_started_idx').on(t.taskId, t.startedAt)
	]
);

/**
 * CPU and memory over time of what runs on the server: a hosted app (all its pm2 processes together)
 * or a Docker container (by name, so a recreated container keeps its history). Minute samples and
 * 15-minute averages.
 */
export const usageSample = sqliteTable(
	'usage_sample',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		kind: text('kind', { enum: ['app', 'container'] }).notNull(),
		/** The app id or the container name. */
		target: text('target').notNull(),
		bucket: text('bucket', { enum: ['1m', '15m'] }).notNull(),
		/** Minute or quarter-hour start. */
		at: text('at').notNull(),
		cpuPct: real('cpu_pct').notNull(),
		memBytes: integer('mem_bytes').notNull()
	},
	(t) => [
		// one row for each target every minute: by time first, so that they land on one page of the
		// index (by target first, each wrote a page of its own: most of what an idle panel wrote)
		index('usage_time_idx').on(t.bucket, t.at, t.kind, t.target),
		// a week or a month of one target
		index('usage_quarter_idx')
			.on(t.kind, t.target, t.at)
			.where(sql`${t.bucket} = '15m'`)
	]
);

/** The login of a private image registry; one per registry, the password encrypted with APP_KEY. */
export const registryAccount = sqliteTable('registry_account', {
	/** As image names start with it (`ghcr.io`, `registry.example.com:5000`); Docker Hub: `docker.io`. */
	host: text('host').primaryKey(),
	user: text('user').notNull(),
	passwordEnc: text('password_enc').notNull(),
	checkedAt: text('checked_at').notNull(),
	createdAt: text('created_at').notNull(),
	updatedAt: text('updated_at').notNull()
});

/** An account at a DNS provider; the token is encrypted with APP_KEY (dns/accounts.ts). */
export const dnsAccount = sqliteTable('dns_account', {
	id: text('id').primaryKey(),
	name: text('name').notNull().unique(),
	kind: text('kind', { enum: DNS_KINDS }).notNull(),
	tokenEnc: text('token_enc').notNull(),
	/** JSON: the zones whose records the token could read at the last check. */
	zones: text('zones').notNull().default('[]'),
	checkedAt: text('checked_at').notNull(),
	createdAt: text('created_at').notNull()
});

/** A GitHub account the panel may browse repositories with; the token is encrypted with APP_KEY. */
export const gitAccount = sqliteTable('git_account', {
	/** Slug of the login. */
	id: text('id').primaryKey(),
	provider: text('provider', { enum: ['github', 'gitlab', 'gitea'] })
		.notNull()
		.default('github'),
	/** Address of the server the account is on, without a slash at the end. */
	baseUrl: text('base_url').notNull().default('https://github.com'),
	login: text('login').notNull(),
	name: text('name'),
	avatarUrl: text('avatar_url'),
	tokenEnc: text('token_enc').notNull(),
	/** Personal access token pasted by the user, or an OAuth token from the device flow. */
	tokenKind: text('token_kind', { enum: ['pat', 'oauth'] }).notNull(),
	/** Comma-separated OAuth scopes the token carries; empty for fine-grained tokens. */
	scopes: text('scopes').notNull().default(''),
	/** The user's own OAuth App id (device flow). */
	oauthClientId: text('oauth_client_id'),
	status: text('status', { enum: ['ok', 'invalid'] })
		.notNull()
		.default('ok'),
	checkedAt: text('checked_at'),
	createdAt: text('created_at').notNull(),
	updatedAt: text('updated_at').notNull()
});

/** Compose stacks the panel runs with `docker compose`; the file lives under DATA_DIR/stacks/<name>/. */
export const stack = sqliteTable('stack', {
	/** The compose project name (also the directory name). */
	name: text('name').primaryKey(),
	dir: text('dir').notNull(),
	/** JSON { service: containers } of the last start that went well (docker/stack-plan.ts). */
	copies: text('copies'),
	copiesAt: text('copies_at'),
	/** JSON array of the destinations its containers may connect to; null = anywhere. */
	egress: text('egress'),
	/** JSON array of the other services of this server it may reach (lib/walls.ts); null = all. */
	reach: text('reach'),
	createdAt: text('created_at').notNull(),
	updatedAt: text('updated_at').notNull()
});

/** A stack whose image is built here from the Dockerfile of a repository (src/lib/server/images). */
export const imageApp = sqliteTable('image_app', {
	stack: text('stack')
		.primaryKey()
		.references(() => stack.name, { onDelete: 'cascade' }),
	/** JSON { kind: 'git', url, branch, … }, as of an app. */
	source: text('source').notNull(),
	/** Folder of the repository the image is built from; '' = its top. */
	folder: text('folder').notNull().default(''),
	/** The Dockerfile, inside that folder. */
	dockerfile: text('dockerfile').notNull().default('Dockerfile'),
	/** The port the program listens on inside the container (given as PORT). */
	port: integer('port').notNull(),
	/** Encrypted JSON object of environment variables. */
	envEnc: text('env_enc').notNull(),
	/** JSON array of folders inside the container that are kept, each in a volume of its own. */
	volumes: text('volumes').notNull().default('[]'),
	/** JSON array of Docker networks the container joins besides its own. */
	networks: text('networks').notNull().default('[]'),
	/** Memory limit of the container in MiB; null = none. */
	memoryMb: integer('memory_mb'),
	/** HTTP path asked after a deploy; '' = only that the container stays up. */
	healthPath: text('health_path').notNull().default(''),
	/** The image that runs goes into the backup as well (its size with every new version). */
	saveImage: integer('save_image', { mode: 'boolean' }).notNull().default(false),
	createdAt: text('created_at').notNull(),
	updatedAt: text('updated_at').notNull()
});

/** Panel-managed database containers (phase 9). Credentials are encrypted with APP_KEY. */
export const database = sqliteTable('database', {
	id: text('id').primaryKey(),
	name: text('name').notNull(),
	engine: text('engine', {
		enum: ['postgres', 'mysql', 'mariadb', 'mongodb', 'redis', 'valkey']
	}).notNull(),
	/** Pinned image, e.g. postgres:18. */
	image: text('image').notNull(),
	containerName: text('container_name').notNull().unique(),
	volume: text('volume').notNull(),
	/** Loopback host port for host (pm2) apps; null = reachable only on the docker network. */
	port: integer('port').unique(),
	/** Initial database / user ; null for key-value engines. */
	dbName: text('db_name'),
	dbUser: text('db_user'),
	/** Encrypted password of dbUser (or the root/requirepass secret for engines without users). */
	passwordEnc: text('password_enc').notNull(),
	/** Encrypted root password (MySQL, MariaDB) when it differs from the user password. */
	rootPasswordEnc: text('root_password_enc'),
	/**
	 * What a change under way turns the database into, written before the first step and cleared
	 * with the last: `{ passwordEnc?, dbName?, dbUser? }` as JSON. A panel that stopped in between
	 * finds here the password or the names the server may already have (databases/changes.ts).
	 */
	pending: text('pending'),
	/** Memory limit of the container in MiB; null = none. */
	memoryMb: integer('memory_mb'),
	/** MongoDB: a replica set of one, which transactions and change streams need. */
	replicaSet: integer('replica_set', { mode: 'boolean' }).notNull().default(false),
	/**
	 * Its container was started once, so its volume holds data. False from the moment it is asked
	 * for until then: an image that did not come can be asked for again.
	 */
	made: integer('made', { mode: 'boolean' }).notNull().default(true),
	/** It can be put back to any moment of this many days (databases/rewind.ts); null: to its dumps only. */
	rewindDays: integer('rewind_days'),
	/**
	 * It runs only while it is allowed to (standby/guard.ts): `{ tokenHash, armed }` as JSON; null:
	 * nobody else may take its place by itself.
	 */
	guard: text('guard'),
	/** The server that runs it now; its data here is of before and it stays stopped. */
	movedTo: text('moved_to'),
	movedBy: text('moved_by'), // the identity of that server; without `moved_to`: it is being handed over
	createdAt: text('created_at').notNull(),
	updatedAt: text('updated_at').notNull()
});

/** Copies of a whole database from which its log of changes is played on, under REWIND_DIR. */
export const dbBase = sqliteTable(
	'db_base',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		databaseId: text('database_id')
			.notNull()
			.references(() => database.id, { onDelete: 'cascade' }),
		/** The volume its data was in, which names the folder of the log. */
		volume: text('volume').notNull(),
		image: text('image').notNull(),
		/** The image it ran: the tag may name another one by now. */
		imageId: text('image_id'),
		dbName: text('db_name'),
		dbUser: text('db_user'),
		path: text('path').notNull(),
		size: integer('size').notNull().default(0),
		status: text('status', { enum: ['running', 'ok', 'failed'] }).notNull(),
		error: text('error'),
		startedAt: text('started_at').notNull(),
		finishedAt: text('finished_at'),
		/** When the database left the volume: its log ends there. */
		closedAt: text('closed_at')
	},
	(t) => [index('db_base_database_idx').on(t.databaseId, t.id)]
);

/** Dumps taken from a managed database, stored under DATA_DIR/dumps/<database id>/. */
export const dbDump = sqliteTable(
	'db_dump',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		databaseId: text('database_id')
			.notNull()
			.references(() => database.id, { onDelete: 'cascade' }),
		path: text('path').notNull(),
		size: integer('size').notNull().default(0),
		status: text('status', { enum: ['running', 'ok', 'failed'] }).notNull(),
		error: text('error'),
		createdAt: text('created_at').notNull(),
		finishedAt: text('finished_at')
	},
	(t) => [index('db_dump_database_idx').on(t.databaseId, t.id)]
);

/** Where backups go: any number of restic repositories; the whole specification is encrypted. */
export const backupRepo = sqliteTable('backup_repo', {
	id: text('id').primaryKey(),
	/** Empty: named after its target (the repository that existed before there could be several). */
	name: text('name').notNull(),
	configEnc: text('config_enc').notNull(),
	/** Part of the scheduled backups and checks. */
	scheduled: integer('scheduled', { mode: 'boolean' }).notNull().default(true),
	createdAt: text('created_at').notNull(),
	updatedAt: text('updated_at').notNull()
});

/** The servers that keep their backups here (the backup service, src/lib/server/depot). */
export const depotClient = sqliteTable('depot_client', {
	/** Its account: the name of its services, its folder on the disk and in the address. */
	user: text('user').primaryKey(),
	name: text('name').notNull(),
	/** The password of the account, and the one its backups are encrypted with. */
	secretEnc: text('secret_enc').notNull(),
	passwordEnc: text('password_enc').notNull(),
	keepDays: integer('keep_days').notNull(),
	/** Null: as much as the disk has. */
	maxBytes: integer('max_bytes'),
	/** Told of when no backup came for this many days; 0: never. */
	quietDays: integer('quiet_days').notNull(),
	/** What the last look found (depot/watch.ts). */
	usedBytes: integer('used_bytes'),
	lastBackupAt: text('last_backup_at'),
	lookedAt: text('looked_at'),
	/**
	 * What is being done to it, so that a panel that stopped half way finishes it: `start` (its services
	 * are brought in line), `remove`, `erase` (its backups go too). Null: nothing.
	 */
	work: text('work', { enum: ['start', 'remove', 'erase'] }),
	createdAt: text('created_at').notNull()
});

/** restic runs started by the scheduler or by hand (phase 11). */
export const backupRun = sqliteTable(
	'backup_run',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		/**
		 * backup | backup:stack:<name> (the whole backup with its outcome) | files | db:<database id> |
		 * stack:<name> | container:<name> | forget | check | restore | place:<item>
		 */
		kind: text('kind').notNull(),
		/** The repository; kept after its connection is removed. */
		repoId: text('repo_id'),
		trigger: text('trigger', { enum: ['schedule', 'manual'] }).notNull(),
		/** `partial` only on a whole backup: some parts were saved, some failed. */
		status: text('status', { enum: ['running', 'ok', 'warning', 'partial', 'failed'] }).notNull(),
		startedAt: text('started_at').notNull(),
		finishedAt: text('finished_at'),
		snapshotId: text('snapshot_id'),
		/** A part (files, a database, a stack…): the whole backup it was saved by. */
		parentId: integer('parent_id'),
		bytes: integer('bytes').notNull().default(0),
		files: integer('files').notNull().default(0),
		log: text('log').notNull().default(''),
		error: text('error')
	},
	(t) => [
		index('backup_run_started_idx').on(t.startedAt),
		index('backup_run_kind_idx').on(t.kind, t.startedAt),
		index('backup_run_snapshot_idx').on(t.snapshotId),
		index('backup_run_parent_idx').on(t.parentId)
	]
);

/**
 * The snapshots one whole backup is made of, by its file snapshot (`files_id`, a part of its own).
 * Not run history: clearing the history leaves it, so retention and restores keep putting the same
 * parts together. Written by the backup, or from the list the backup wrote into the repository.
 * `status`: the backup's outcome (ok | warning | partial | failed), null when not known.
 */
export const backupSet = sqliteTable(
	'backup_set',
	{
		repoId: text('repo_id').notNull(),
		filesId: text('files_id').notNull(),
		partId: text('part_id').notNull(),
		status: text('status'),
		/** A deletion of parts ended without anybody knowing what is left: compared with the next list. */
		unchecked: integer('unchecked', { mode: 'boolean' }).notNull().default(false)
	},
	(t) => [
		primaryKey({ columns: [t.repoId, t.partId] }),
		index('backup_set_files_idx').on(t.filesId)
	]
);

/** Notification channels (phase 12). `config_enc` is the encrypted JSON config of the channel. */
export const notificationChannel = sqliteTable('notification_channel', {
	id: text('id').primaryKey(),
	kind: text('kind', { enum: CHANNEL_KINDS }).notNull(),
	name: text('name').notNull(),
	enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
	configEnc: text('config_enc').notNull(),
	/** JSON array of event kinds, or ["*"]. */
	events: text('events').notNull().default('["*"]'),
	minSeverity: text('min_severity', { enum: ['info', 'warning', 'critical'] })
		.notNull()
		.default('info'),
	lastOkAt: text('last_ok_at'),
	lastError: text('last_error'),
	createdAt: text('created_at').notNull(),
	updatedAt: text('updated_at').notNull()
});

/** Alert events with an identity (`kind` + `key`) so "down" and "recovered" pair up. */
export const notificationEvent = sqliteTable(
	'notification_event',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		kind: text('kind').notNull(),
		key: text('key').notNull(),
		severity: text('severity', { enum: ['info', 'warning', 'critical'] }).notNull(),
		title: text('title').notNull(),
		body: text('body').notNull().default(''),
		/** JSON { title, body } before translation (notify/text.ts); null on events from before 1.32. */
		text: text('text'),
		/** JSON object with the numbers behind the message. */
		data: text('data').notNull().default('{}'),
		state: text('state', { enum: ['firing', 'resolved', 'oneshot'] }).notNull(),
		count: integer('count').notNull().default(1),
		firedAt: text('fired_at').notNull(),
		resolvedAt: text('resolved_at'),
		lastNotifiedAt: text('last_notified_at'),
		/** Told no more until it ends: the owner knows of it. */
		silencedAt: text('silenced_at')
	},
	(t) => [
		index('notification_event_open_idx').on(t.kind, t.key, t.state),
		index('notification_event_fired_idx').on(t.firedAt),
		// the open-alert count behind the app icon badge
		index('notification_event_state_idx').on(t.state)
	]
);

/** Deliveries waiting to go out, with retry state. */
export const notificationOutbox = sqliteTable(
	'notification_outbox',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		channelId: text('channel_id')
			.notNull()
			.references(() => notificationChannel.id, { onDelete: 'cascade' }),
		eventId: integer('event_id').references(() => notificationEvent.id, { onDelete: 'set null' }),
		/** JSON { kind, key, severity, state, title, body, data, at }. */
		payload: text('payload').notNull(),
		/**
		 * The delivery this row belongs to, set before its first attempt. Rows folded into one digest
		 * share it, and every retry sends the same rows under the same id.
		 */
		deliveryId: text('delivery_id'),
		status: text('status', { enum: ['pending', 'sent', 'dead'] })
			.notNull()
			.default('pending'),
		attempts: integer('attempts').notNull().default(0),
		nextAt: text('next_at').notNull(),
		lastError: text('last_error'),
		createdAt: text('created_at').notNull(),
		sentAt: text('sent_at')
	},
	(t) => [
		index('notification_outbox_due_idx').on(t.status, t.nextAt),
		// what a deleted event or channel looks its rows up by: without them the nightly prune of
		// events read the whole outbox once for every event it removed
		index('notification_outbox_event_idx').on(t.eventId),
		index('notification_outbox_channel_idx').on(t.channelId)
	]
);

/**
 * Browser push subscriptions. They go with their account; null: from before they had one
 * (`dropPushOf`).
 */
export const pushSubscription = sqliteTable('push_subscription', {
	id: text('id').primaryKey(),
	userId: integer('user_id').references(() => user.id, { onDelete: 'cascade' }),
	endpoint: text('endpoint').notNull().unique(),
	p256dh: text('p256dh').notNull(),
	auth: text('auth').notNull(),
	userAgent: text('user_agent').notNull().default(''),
	createdAt: text('created_at').notNull(),
	lastOkAt: text('last_ok_at')
});

/** Remote disks mounted by the agent under /mnt/<name>; the whole specification is encrypted. */
export const remoteDisk = sqliteTable('remote_disk', {
	name: text('name').primaryKey(),
	configEnc: text('config_enc').notNull(),
	createdAt: text('created_at').notNull(),
	updatedAt: text('updated_at').notNull()
});

/**
 * Background jobs (deploys, backups, copies, upgrades…), kept across panel restarts: the job tray
 * and job windows read them after a restart; a job that was running when the panel stopped ends
 * as interrupted on the next boot.
 */
export const job = sqliteTable(
	'job',
	{
		id: text('id').primaryKey(),
		kind: text('kind').notNull(),
		status: text('status', { enum: ['running', 'ok', 'failed'] }).notNull(),
		startedAt: text('started_at').notNull(),
		finishedAt: text('finished_at'),
		error: text('error'),
		/** Names (JSON) of the services it started that were not ready when it ended; null: none. */
		notReady: text('not_ready'),
		/** What it left undone although it ended well, as sentences (JSON); null: nothing. */
		warnings: text('warnings'),
		/** JSON of what the job returned; null when it returned nothing or it did not serialize. */
		result: text('result'),
		/** Lines dropped from the front past the line cap. */
		dropped: integer('dropped').notNull().default(0)
	},
	(t) => [index('job_started_idx').on(t.startedAt), index('job_status_idx').on(t.status)]
);

/** Output lines of a job, in order; the newest JOB_MAX_LINES are kept. */
export const jobLine = sqliteTable(
	'job_line',
	{
		jobId: text('job_id')
			.notNull()
			.references(() => job.id, { onDelete: 'cascade' }),
		seq: integer('seq').notNull(),
		line: text('line').notNull()
	},
	(t) => [primaryKey({ columns: [t.jobId, t.seq] })]
);

/**
 * Work waiting to start, kept across restarts: a deploy pushed while the previous one ran. One row
 * per key (a second push to the same target does not queue a second deploy).
 */
export const jobQueue = sqliteTable('job_queue', {
	key: text('key').primaryKey(),
	/** The registered handler that starts it. */
	handler: text('handler').notNull(),
	/** JSON parameters, checked by the handler's schema. */
	payload: text('payload').notNull(),
	/**
	 * `starting` while its handler runs, `running` while the job it started runs, `again` when the
	 * same work was asked for meanwhile: an entry left `starting`, `running` or `again` by a stop of
	 * the panel is started again at boot (see `job-queue.ts`).
	 */
	status: text('status', { enum: ['waiting', 'starting', 'running', 'again'] })
		.notNull()
		.default('waiting'),
	/** Failed starts so far; the entry is given up after a few. */
	attempts: integer('attempts').notNull().default(0),
	/** When a failed start is tried again (null: when its target's running job ends). */
	nextAt: text('next_at'),
	lastError: text('last_error'),
	createdAt: text('created_at').notNull()
});

/**
 * Wildcard certificates the panel gets itself (ACME DNS-01 through the DNS provider); Caddy loads
 * them from files the agent writes. One row per wildcard name (`*.example.com`).
 */
export const dnsCert = sqliteTable('dns_cert', {
	name: text('name').primaryKey(),
	/** PEM chain; null until the first one was issued. */
	cert: text('cert'),
	/** PEM private key, encrypted with APP_KEY. */
	keyEnc: text('key_enc'),
	/** SHA-256 of the certificate (hex): the file name, new with every renewal. */
	fingerprint: text('fingerprint'),
	notBefore: text('not_before'),
	notAfter: text('not_after'),
	issuer: text('issuer'),
	/** The last try: when, and why it failed (null when it worked). */
	triedAt: text('tried_at'),
	error: text('error'),
	createdAt: text('created_at').notNull()
});

/** A certificate the owner uploaded; served for the site names it covers while it is valid. */
export const uploadedCert = sqliteTable('uploaded_cert', {
	/** SHA-256 of the certificate (hex): the file name Caddy loads it under. */
	fingerprint: text('fingerprint').primaryKey(),
	/** JSON list of the names it is for. */
	names: text('names').notNull(),
	/** PEM: the certificate, then its issuers. */
	cert: text('cert').notNull(),
	/** PEM private key, encrypted with APP_KEY. */
	keyEnc: text('key_enc').notNull(),
	issuer: text('issuer').notNull(),
	notBefore: text('not_before').notNull(),
	notAfter: text('not_after').notNull(),
	createdAt: text('created_at').notNull()
});

/** A WireGuard device (phone, laptop…). Its private key is never stored: shown once when made. */
export const vpnDevice = sqliteTable(
	'vpn_device',
	{
		id: text('id').primaryKey(),
		name: text('name').notNull(),
		publicKey: text('public_key').notNull(),
		/** Pre-shared key (the server needs it for the peer), encrypted with APP_KEY. */
		pskEnc: text('psk_enc').notNull(),
		/** The device's address in the VPN subnet. */
		address: text('address').notNull(),
		enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
		createdAt: text('created_at').notNull(),
		/** Last handshake seen; WireGuard itself forgets it when the interface is set up again. */
		lastHandshakeAt: text('last_handshake_at'),
		/** Bytes received from and sent to the device since it was added. */
		rxTotal: integer('rx_total').notNull().default(0),
		txTotal: integer('tx_total').notNull().default(0),
		/** WireGuard's own counters at the last look: what they grew by since is added to the totals. */
		rxSeen: integer('rx_seen').notNull().default(0),
		txSeen: integer('tx_seen').notNull().default(0)
	},
	(t) => [uniqueIndex('vpn_device_address_idx').on(t.address)]
);

/**
 * "Only through the VPN" for one target: a site, an app, the panel, SSH or a port (`8080/tcp`).
 * `devices` is a JSON array of device ids; null = every device.
 */
export const vpnRule = sqliteTable(
	'vpn_rule',
	{
		id: text('id').primaryKey(),
		kind: text('kind', { enum: ['site', 'app', 'panel', 'ssh', 'port'] }).notNull(),
		target: text('target').notNull(),
		devices: text('devices'),
		createdAt: text('created_at').notNull()
	},
	(t) => [uniqueIndex('vpn_rule_target_idx').on(t.kind, t.target)]
);

/**
 * A key of the REST API (`/api/v1`). Only the SHA-256 of the token is kept; `prefix` is its first
 * characters, to tell keys apart. `scopes` is a JSON array (`apps:write`…), `allowIps` a JSON array
 * of addresses and CIDR ranges or null for any address.
 */
export const apiKey = sqliteTable(
	'api_key',
	{
		id: text('id').primaryKey(),
		name: text('name').notNull(),
		prefix: text('prefix').notNull(),
		tokenHash: text('token_hash').notNull(),
		scopes: text('scopes').notNull(),
		allowIps: text('allow_ips'),
		expiresAt: text('expires_at'),
		lastUsedAt: text('last_used_at'),
		lastUsedIp: text('last_used_ip'),
		/** Null: made by `atc pair` on the server itself, maybe before there is any account. */
		createdBy: integer('created_by').references(() => user.id, { onDelete: 'cascade' }),
		createdAt: text('created_at').notNull()
	},
	(t) => [uniqueIndex('api_key_hash_idx').on(t.tokenHash)]
);

/** Apps installed from the store (phase 42), one per stack; the answers encrypted with APP_KEY. */
export const storeInstall = sqliteTable('store_install', {
	stack: text('stack')
		.primaryKey()
		.references(() => stack.name, { onDelete: 'cascade' }),
	/** `builtin` or `custom`. */
	source: text('source').notNull(),
	templateId: text('template_id').notNull(),
	name: text('name').notNull(),
	color: text('color').notNull(),
	version: text('version').notNull(),
	valuesEnc: text('values_enc').notNull(),
	/** The site made at install, removed with the app. */
	siteId: text('site_id'),
	/** The registry has newer images for the template's tags than the ones pulled (daily check). */
	imageUpdate: integer('image_update', { mode: 'boolean' }).notNull().default(false),
	/** When the images were last compared with their registry. */
	imagesCheckedAt: text('images_checked_at'),
	/**
	 * JSON service → `repo@sha256:…` of the images the installed version runs (written after an
	 * install or update): a rollback brings back exactly these, even when their tags moved on.
	 */
	images: text('images'),
	/**
	 * SHA-256 of the compose file as the panel wrote it at the install or the last update: a file
	 * that no longer has it was edited by hand, and an update says so before it replaces it.
	 */
	fileHash: text('file_hash'),
	/**
	 * An update that has begun and not ended, encrypted JSON (`UpdateJournal`): the compose file,
	 * the `.env` and the images from before it. Written before anything changes, so a panel that
	 * ends half way knows at its next start what to put back.
	 */
	pendingUpdate: text('pending_update'),
	/**
	 * The image lines a failed update left pinned by digest in the compose file, JSON `PinnedLine[]`:
	 * the next update writes the lines from before back first, or it would bring nothing.
	 */
	pinned: text('pinned'),
	/** The address in the app's `.env` (empty: none); null: written before the panel kept it. */
	siteUrl: text('site_url'),
	/**
	 * What the installed version is known by when a newer one is judged against it, JSON
	 * `InstallShape`: where its page is, and which answers stand in an address.
	 */
	shape: text('shape'),
	createdAt: text('created_at').notNull(),
	updatedAt: text('updated_at').notNull()
});

/**
 * The answers of an app that was removed with its data kept, by the name of its stack: the
 * passwords its volumes were made with. An app installed again under that name gets them back;
 * database images set a password only on an empty volume, so new ones would lock it out of its
 * own data.
 */
export const storeKept = sqliteTable('store_kept', {
	stack: text('stack').primaryKey(),
	source: text('source').notNull(),
	templateId: text('template_id').notNull(),
	valuesEnc: text('values_enc').notNull(),
	removedAt: text('removed_at').notNull()
});

/** Store templates written in the panel; the template (compose included) as JSON. */
export const storeTemplate = sqliteTable('store_template', {
	id: text('id').primaryKey(),
	template: text('template').notNull(),
	/** Where it was imported from (`TemplateSource` JSON), null for one written in the panel. */
	source: text('source'),
	/** A newer compose file found at the source, waiting for the admin (`PendingSource` JSON). */
	pending: text('pending'),
	createdAt: text('created_at').notNull(),
	updatedAt: text('updated_at').notNull()
});

/**
 * The panel's own scheduled tasks, one row each: when the last run started and ended and how. A row
 * still `running` when the panel starts belongs to a run the panel's end cut short.
 */
export const scheduleState = sqliteTable('schedule_state', {
	task: text('task').primaryKey(),
	/** `running`, `ok`, `failed` or `interrupted`. */
	status: text('status').notNull(),
	startedAt: text('started_at').notNull(),
	finishedAt: text('finished_at'),
	error: text('error'),
	runs: integer('runs').notNull().default(0),
	failures: integer('failures').notNull().default(0),
	/** Failed runs since the last good one; the alert waits for a few, restarts or not. */
	failedInARow: integer('failed_in_a_row').notNull().default(0),
	interruptions: integer('interruptions').notNull().default(0)
});

/** Empty but for a moment: what is written and deleted here leaves free pages (db/reserve.ts). */
// written with plain SQL; stands here for the migrations. dup-check: allow unused
export const diskReserve = sqliteTable('disk_reserve', {
	filler: blob('filler')
});

/** What the panel and the agent cost the machine, one row a minute (kept 7 days). */
export const selfSample = sqliteTable('self_sample', {
	/** ISO minute. */
	at: text('at').primaryKey(),
	/** Share of one core over the minute, in percent. */
	panelCpu: real('panel_cpu').notNull(),
	panelRss: integer('panel_rss').notNull(),
	/** Null when the agent did not answer. */
	agentCpu: real('agent_cpu'),
	agentRss: integer('agent_rss')
});

/** The domains the mail server takes mail for. */
export const mailDomain = sqliteTable('mail_domain', {
	domain: text('domain').primaryKey(),
	/** The private key its mail is signed with (DKIM), encrypted; made when it is first needed. */
	dkimKeyEnc: text('dkim_key_enc'),
	/** `mta-sts.<domain>` and `autoconfig.<domain>` point here: Caddy answers for them. */
	mtaSts: integer('mta_sts', { mode: 'boolean' }).notNull().default(false),
	autoconfig: integer('autoconfig', { mode: 'boolean' }).notNull().default(false),
	createdAt: text('created_at').notNull()
});

/** The mailboxes. */
export const mailAccount = sqliteTable(
	'mail_account',
	{
		address: text('address').primaryKey(),
		domain: text('domain')
			.notNull()
			.references(() => mailDomain.domain),
		/** Argon2id, as the mail server reads it. */
		passwordHash: text('password_hash').notNull(),
		/** Null: no limit. */
		quotaMb: integer('quota_mb'),
		createdAt: text('created_at').notNull()
	},
	(t) => [index('mail_account_domain_idx').on(t.domain)]
);

/** Addresses without a mailbox: their mail goes to `target`. */
export const mailAlias = sqliteTable(
	'mail_alias',
	{
		source: text('source').primaryKey(),
		domain: text('domain')
			.notNull()
			.references(() => mailDomain.domain),
		/** One address or several, with commas. */
		target: text('target').notNull(),
		createdAt: text('created_at').notNull()
	},
	(t) => [index('mail_alias_domain_idx').on(t.domain)]
);

/** DMARC reports of receivers, read out of the mailbox they came to; kept for a month. */
export const mailReport = sqliteTable(
	'mail_report',
	{
		/** The mail it came in: mailbox, folder and number. */
		key: text('key').primaryKey(),
		domain: text('domain')
			.notNull()
			.references(() => mailDomain.domain, { onDelete: 'cascade' }),
		/** Null, like the end of its time: the mail held no report and is not opened again. */
		org: text('org'),
		endedAt: text('ended_at'),
		/** JSON: the senders the receiver saw. */
		rows: text('rows').notNull(),
		readAt: text('read_at').notNull()
	},
	(t) => [index('mail_report_domain_idx').on(t.domain)]
);

/** Copies kept here of databases of other servers, which follow every change (standby/standby.ts). */
export const dbStandby = sqliteTable('db_standby', {
	id: text('id').primaryKey(),
	serverId: text('server_id')
		.notNull()
		.references(() => remoteServer.id),
	/** Its id and its name there. */
	remoteId: text('remote_id').notNull(),
	name: text('name').notNull(),
	image: text('image').notNull().default(''),
	dbName: text('db_name'),
	dbUser: text('db_user'),
	memoryMb: integer('memory_mb'),
	/** The volume its data is in there: its log goes with that one and no other. */
	remoteVolume: text('remote_volume'),
	/** `taking`: it takes the place; `telling`: it did, and the other server does not know yet. */
	state: text('state', {
		enum: ['copying', 'following', 'broken', 'taking', 'telling']
	}).notNull(),
	/** The last piece of the log that is here. */
	lastPiece: text('last_piece'),
	/** Everything the other server had written until then is in the copy. */
	syncedAt: text('synced_at'),
	error: text('error'),
	/** Takes the place by itself, when this other server agrees (`db_witness` there). */
	witnessId: text('witness_id').references(() => remoteServer.id),
	/** Opens the guard of the database there, encrypted; set with `witnessId`. */
	tokenEnc: text('token_enc'),
	/** JSON { dbName, dbUser }: renamed there; its own once the copy has read as far. */
	renamed: text('renamed'),
	/** Is being turned off: takes no place by itself any more, whoever has been told so far. */
	ending: integer('ending', { mode: 'boolean' }).notNull().default(false),
	/** The name somebody here asked to take it under; null: what the other server says starts nothing. */
	wanted: text('wanted'),
	/** The database it became here. */
	databaseId: text('database_id'),
	createdAt: text('created_at').notNull()
});

/**
 * Databases this server watches for two others: while it reaches the one that runs it, that one may
 * go on. Closed: it never says so again, and the copy may take its place.
 */
export const dbWitness = sqliteTable('db_witness', {
	/** The id of the copy, as the server that has it says. */
	id: text('id').primaryKey(),
	url: text('url').notNull(),
	remoteId: text('remote_id').notNull(),
	tokenEnc: text('token_enc').notNull(),
	closedAt: text('closed_at'),
	heardAt: text('heard_at'), // when the database's server last answered, to the hour
	createdAt: text('created_at').notNull()
});

/** Another server whose panel this one asks, once a minute, how it is doing. */
export const remoteServer = sqliteTable('remote_server', {
	id: text('id').primaryKey(),
	name: text('name').notNull().unique(),
	/** What its owner calls the servers it belongs with; empty: none. */
	group: text('group_name').notNull().default(''),
	/** The origin of its panel, without a path. */
	url: text('url').notNull(),
	/** An API key of that panel, encrypted. */
	keySecret: text('key_secret').notNull(),
	/** Opens the first account of a panel installed from here, encrypted; null once it has one. */
	setupSecret: text('setup_secret'),
	/** The identity of the machine the key was given for; null: another row has the same one. */
	machine: text('machine').unique(),
	state: text('state', { enum: ['unknown', 'up', 'down', 'refused', 'changed'] })
		.notNull()
		.default('unknown'),
	/** Tries in a row without an answer. */
	failures: integer('failures').notNull().default(0),
	/** When the state last changed. */
	since: text('since'),
	/** When it last answered, and JSON { figures, alerts } of that answer. */
	lastAt: text('last_at'),
	answer: text('answer').notNull().default('{}'),
	lastError: text('last_error'),
	createdAt: text('created_at').notNull()
});
