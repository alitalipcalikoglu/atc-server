import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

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
	(t) => [index('audit_log_at_idx').on(t.at)]
);

export const user = sqliteTable('user', {
	id: integer('id').primaryKey({ autoIncrement: true }),
	username: text('username').notNull().unique(),
	/** argon2id PHC string. */
	passwordHash: text('password_hash').notNull(),
	/** `v1:iv:tag:ciphertext` produced by crypto.ts. */
	totpSecretEnc: text('totp_secret_enc'),
	totpEnabled: integer('totp_enabled', { mode: 'boolean' }).notNull().default(false),
	/** Last accepted TOTP time counter; an equal or older counter is a replay. */
	totpLastCounter: integer('totp_last_counter'),
	/** JSON array of argon2 hashes of unused recovery codes. */
	recoveryCodes: text('recovery_codes'),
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
		userAgent: text('user_agent'),
		sudoUntil: text('sudo_until')
	},
	(t) => [index('session_user_idx').on(t.userId, t.createdAt)]
);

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
		index('login_attempt_user_idx').on(t.username, t.at)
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
