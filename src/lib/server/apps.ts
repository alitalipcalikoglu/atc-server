// Hosted Node apps: one row per app, one unix user, one directory under /srv/apps/<id> with
// releases/, shared/ and logs/. Secrets (env, deploy key) are encrypted at rest. Pure helpers are
// exported for tests; everything that touches the server goes through the agent.
import { ownsProcess } from '#lib/server/app-names.js';
import { changeProcess, inAppTurn } from '#lib/server/app-turn.js';
import { removeGone } from '#lib/server/remove-files.js';
import { APPS_DIR } from '#lib/shared/paths.js';
import { removeRule } from '#lib/server/vpn/store.js';
import { removeUsage } from '#lib/server/usage.js';
import { and, asc, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { app, deploy, site } from '#lib/server/db/schema.js';
import { generateDeployKey } from '#lib/server/deploy.js';
import * as m from '#lib/paraglide/messages.js';
import { slugify } from '#lib/server/sites.js';
import { AgentError, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { because, retried } from '#lib/server/retry.js';

export type AppRow = typeof app.$inferSelect;
export type DeployRow = typeof deploy.$inferSelect;
export const PORT_RANGE = { min: 4000, max: 4999 } as const;

export const gitUrl = z
	.string()
	.trim()
	.max(500)
	.regex(
		/^(git@[\w.-]+:[\w./-]+(\.git)?|ssh:\/\/[\w.@-]+(:\d+)?\/[\w./-]+|https:\/\/[\w.-]+(:\d{1,5})?\/[\w./-]+(\.git)?)$/,
		'git url'
	);
export const branchName = z
	.string()
	.trim()
	.min(1)
	.max(100)
	.regex(/^[\w./-]+$/, 'branch')
	.refine((b) => !b.startsWith('-') && !b.includes('..'), 'branch');

export const recipeStep = z.object({
	name: z.string().trim().min(1).max(64),
	/** Shell words; run through the app user's shell-free argv split. */
	command: z.string().trim().min(1).max(500),
	timeoutMs: z.number().int().min(1000).max(3_600_000).default(600_000),
	/** false: kept in the list, left out of deploys. */
	enabled: z.boolean().optional()
});
export type RecipeStep = z.infer<typeof recipeStep>;
/** A release-relative path without `.`/`..` segments, made of [A-Za-z0-9_.-] segments only. */
export const sharedPath = z
	.string()
	.trim()
	.min(1)
	.max(200)
	.refine((p) => {
		const segs = p.replace(/\/+$/, '').split('/');
		return segs.every((s) => /^[\w.-]+$/.test(s) && s !== '.' && s !== '..');
	}, 'path')
	.transform((p) => p.replace(/\/+$/, ''));

/** Under shared/ these names are the panel's: the deploy key, copies made before a deploy, copies set aside. */
export const SHARED_RESERVED: readonly string[] = ['.ssh', '.before-deploy', '.replaced'];
/** A path the app keeps across deploys (it lives under shared/). */
export const keptPath = sharedPath.refine(
	(p) => !SHARED_RESERVED.some((r) => p === r || p.startsWith(`${r}/`)),
	'reserved'
);
/** A path inside another kept path is kept with it already: only the outer ones stay. */
export function outerPaths(paths: readonly string[]): string[] {
	const all = [...new Set(paths)];
	return all.filter((p) => !all.some((q) => q !== p && p.startsWith(`${q}/`)));
}

export const sourceSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('git'),
		url: gitUrl,
		branch: branchName,
		publicKey: z.string().optional(),
		/** Set when the repository was picked from an account (git-accounts.ts). */
		accountId: z.string().max(64).optional(),
		/** `owner/name` on the account's server. */
		repo: z.string().max(500).optional(),
		/** Private submodules on the same server are read with the account as well. */
		submodules: z.boolean().optional(),
		/** A site's: the folder of the repository that is published. */
		folder: sharedPath.optional(),
		/** Id of the deploy key registered in the repository through the account. */
		deployKeyId: z.number().int().optional()
	}),
	z.object({ kind: z.literal('archive') })
]);
export type AppSource = z.infer<typeof sourceSchema>;

/** A folder inside the repository; '' is its top. */
const folder = z.union([z.literal(''), sharedPath]);
export const DEFAULT_RECIPE: RecipeStep[] = [
	// with dev packages: NODE_ENV=production would leave out the build tools; `prune` drops them again
	{ name: 'install', command: 'npm ci --include=dev', timeoutMs: 600_000 },
	{ name: 'build', command: 'npm run build --if-present', timeoutMs: 900_000 },
	{ name: 'prune', command: 'npm prune --omit=dev', timeoutMs: 300_000 }
];

/** Keys the panel sets itself; user env may not override them. */
export const RESERVED_ENV = new Set([
	'PORT',
	'NODE_ENV',
	'HOME',
	'USER',
	'LOGNAME',
	'PATH',
	'PM2_HOME'
]);

export const envSchema = z
	.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(8192))
	.refine((e) => Object.keys(e).length <= 200, 'too many')
	.transform((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !RESERVED_ENV.has(k))));

/** A NODE_ENV value: production, development or anything short a framework may switch on. */
export const nodeEnvValue = z
	.string()
	.trim()
	.regex(/^[A-Za-z0-9_.-]{1,40}$/);
import { HEALTH_STATUSES_DEFAULT, NODE_ENV_PRESETS, parseStatusList } from '#lib/apps.js';
export { NODE_ENV_PRESETS };

export const appInput = z.object({
	name: z.string().trim().min(1).max(80),
	source: sourceSchema,
	/** Entry script relative to the release; empty = ecosystem file or package.json start (see start-plan.ts). */
	script: z
		.string()
		.trim()
		.max(200)
		.refine((s) => !s.startsWith('/') && !s.includes('..'), 'script')
		.default(''),
	rootDir: folder.default(''),
	/** One shell line run in the root folder. */
	startCommand: z
		.string()
		.trim()
		.max(500)
		.regex(/^[^\r\n\0]*$/, 'command')
		.default(''),
	staticDir: z.union([folder, z.literal('.')]).default(''),
	args: z.array(z.string().max(500)).max(50).default([]),
	execMode: z.enum(['fork', 'cluster']).default('fork'),
	instances: z.number().int().min(1).max(32).default(1),
	nodeVersion: z
		.string()
		.regex(/^v\d+\.\d+\.\d+$/)
		.nullable()
		.default(null),
	nodeEnv: nodeEnvValue.default('production'),
	env: envSchema.default({}),
	recipe: z.array(recipeStep).max(30).default(DEFAULT_RECIPE),
	sharedPaths: z.array(keptPath).max(50).default([]).transform(outerPaths),
	healthPath: z
		.string()
		.trim()
		.regex(/^\/[^\s]*$/, 'path')
		.max(200)
		.nullable()
		.default('/'),
	healthTimeoutMs: z.number().int().min(5000).max(600_000).default(30_000),
	healthStatuses: z
		.string()
		.trim()
		.max(100)
		.refine((t) => parseStatusList(t) !== null, 'statuses')
		.default(HEALTH_STATUSES_DEFAULT),
	maxMemory: z
		.string()
		.regex(/^\d+[KMG]$/)
		.nullable()
		.default(null),
	/** MiB; at least 16 (a release and its node_modules need room), at most 64 TiB. */
	diskLimitMb: z
		.number()
		.int()
		.min(16)
		.max(64 * 1024 * 1024)
		.nullable()
		.default(null)
});
export type AppInput = z.infer<typeof appInput>;

export class AppError extends Error {
	constructor(
		public readonly field: string,
		message: string
	) {
		super(message);
	}
}

export const appUser = (id: string) => `app-${id}`.slice(0, 32);
export const appDir = (id: string) => `${APPS_DIR}/${id}`;
/** Lowest free port in the range. */
export function allocatePort(
	used: number[],
	range: { min: number; max: number } = PORT_RANGE
): number {
	const taken = new Set(used);
	for (let p = range.min; p <= range.max; p++) if (!taken.has(p)) return p;
	throw new AppError('port', 'no free port');
}

export function listApps(db: Db = getDb()): AppRow[] {
	return db.select().from(app).orderBy(asc(app.name)).all();
}
/** One page of the apps in name order, and how many there are (the REST API). */
export function appsPage(
	{ limit, offset }: { limit: number; offset: number },
	db: Db = getDb()
): { rows: AppRow[]; total: number } {
	return {
		rows: db
			.select()
			.from(app)
			.orderBy(asc(app.name), asc(app.id))
			.limit(limit)
			.offset(offset)
			.all(),
		total:
			db
				.select({ n: sql<number>`count(*)` })
				.from(app)
				.get()?.n ?? 0
	};
}
export function getApp(id: string, db: Db = getDb()): AppRow | undefined {
	return db.select().from(app).where(eq(app.id, id)).get();
}
export function appEnv(row: Pick<AppRow, 'envEnc'>): Record<string, string> {
	return envSchema.parse(JSON.parse(decryptSecret(row.envEnc)));
}
export function appSource(row: Pick<AppRow, 'source'>): AppSource {
	return sourceSchema.parse(JSON.parse(row.source));
}
/**
 * The folder of a release the app lives in. A release keeps the root folder it was made with: the
 * setting may have changed since, and a rollback has to start the old one as it was.
 */
export function releaseRoot(
	row: Pick<AppRow, 'id' | 'rootDir'>,
	releaseDir: string,
	db: Db = getDb()
): string {
	const made = db
		.select({ rootDir: deploy.rootDir })
		.from(deploy)
		.where(
			and(
				eq(deploy.targetKind, 'app'),
				eq(deploy.targetId, row.id),
				eq(deploy.releaseDir, releaseDir),
				inArray(deploy.kind, ['git', 'archive', 'restore'])
			)
		)
		.orderBy(desc(deploy.id))
		.limit(1)
		.get();
	return made?.rootDir ?? row.rootDir;
}
/** Nothing chosen: the package.json `start` script may be what runs. */
export const startsWithNpm = (
	row: Pick<AppRow, 'script' | 'startCommand' | 'staticDir'>
): boolean => !row.script && !row.startCommand && !row.staticDir;
export const inRoot = (dir: string, root: string): string => (root ? `${dir}/${root}` : dir);
/** Where the live release runs; null before the first deploy. */
export const currentRoot = (row: AppRow, db?: Db): string | null =>
	row.currentRelease && inRoot(row.currentRelease, releaseRoot(row, row.currentRelease, db));
/** Every folder inside a release this app has lived in (the root folder setting, then and now). */
export function releaseRoots(row: Pick<AppRow, 'id' | 'rootDir'>, db: Db = getDb()): string[] {
	const made = db
		.selectDistinct({ rootDir: deploy.rootDir })
		.from(deploy)
		.where(and(eq(deploy.targetKind, 'app'), eq(deploy.targetId, row.id)))
		.all();
	return [...new Set([row.rootDir, ...made.map((r) => r.rootDir)])];
}
/** When the deploy that made the live release ended; null for a release no deploy recorded. */
export function releaseFinished(
	row: Pick<AppRow, 'id' | 'currentRelease'>,
	db: Db = getDb()
): string | null {
	if (!row.currentRelease) return null;
	return (
		db
			.select({ at: deploy.finishedAt })
			.from(deploy)
			.where(
				and(
					eq(deploy.targetId, row.id),
					eq(deploy.targetKind, 'app'),
					eq(deploy.releaseDir, row.currentRelease)
				)
			)
			.orderBy(desc(deploy.id))
			.limit(1)
			.get()?.at ?? null
	);
}
export function appRecipe(row: Pick<AppRow, 'recipe'>): RecipeStep[] {
	return z.array(recipeStep).parse(JSON.parse(row.recipe));
}

export function appSharedPaths(row: Pick<AppRow, 'sharedPaths'>): string[] {
	return outerPaths(z.array(z.string()).parse(JSON.parse(row.sharedPaths)));
}

/** One line per path -> list; blank lines dropped. */
export function parseSharedPaths(text: string): string[] {
	return text
		.split('\n')
		.map((l) => l.trim())
		.filter(Boolean);
}

/** The longest id whose account name (`app-<id>`) fits the 32 characters of a Linux user. */
const ID_MAX = 28;

/**
 * An id no other app has, nor the account made from it: shortened before the number is added, or
 * two apps with one long name would end up with one account and could read each other's files.
 */
export function uniqueId(name: string, rows: readonly Pick<AppRow, 'id' | 'user'>[]): string {
	const base = (slugify(name) || 'app').slice(0, ID_MAX).replace(/-+$/, '');
	const taken = new Set(rows.flatMap((r) => [r.id, r.user]));
	const free = (id: string) => !taken.has(id) && !taken.has(appUser(id));
	for (let i = 1; ; i++) {
		const end = i === 1 ? '' : `-${i}`;
		const id = base.slice(0, ID_MAX - end.length) + end;
		if (free(id)) return id;
	}
}

/** Inserts the row (port allocated, env encrypted). The directory and user are made by `provisionApp`. */
export function createApp(
	input: AppInput,
	db: Db = getDb(),
	/** Ports something on the server listens on (`busyPorts`). */
	busy: readonly number[] = []
): AppRow {
	const rows = listApps(db);
	const id = uniqueId(input.name, rows);
	const now = new Date().toISOString();
	db.insert(app)
		.values({
			id,
			name: input.name,
			user: appUser(id),
			dir: appDir(id),
			nodeVersion: input.nodeVersion,
			nodeEnv: input.nodeEnv,
			source: JSON.stringify(input.source),
			script: input.script,
			rootDir: input.rootDir,
			startCommand: input.startCommand,
			staticDir: input.staticDir,
			args: JSON.stringify(input.args),
			execMode: input.execMode,
			instances: input.instances,
			port: allocatePort([...rows.map((r) => r.port), ...busy]),
			envEnc: encryptSecret(JSON.stringify(input.env)),
			recipe: JSON.stringify(input.recipe),
			sharedPaths: JSON.stringify(input.sharedPaths),
			healthPath: input.healthPath,
			healthTimeoutMs: input.healthTimeoutMs,
			healthStatuses: input.healthStatuses,
			maxMemory: input.maxMemory,
			diskLimitMb: input.diskLimitMb,
			createdAt: now,
			updatedAt: now
		})
		.run();
	return getApp(id, db)!;
}

export function updateApp(
	id: string,
	input: Omit<AppInput, 'source'> & { source?: AppSource },
	db: Db = getDb()
): AppRow {
	const existing = getApp(id, db);
	if (!existing) throw new AppError('id', 'not found');
	db.update(app)
		.set({
			name: input.name,
			nodeVersion: input.nodeVersion,
			nodeEnv: input.nodeEnv,
			...(input.source ? { source: JSON.stringify(input.source) } : {}),
			script: input.script,
			rootDir: input.rootDir,
			startCommand: input.startCommand,
			staticDir: input.staticDir,
			args: JSON.stringify(input.args),
			execMode: input.execMode,
			instances: input.instances,
			envEnc: encryptSecret(JSON.stringify(input.env)),
			recipe: JSON.stringify(input.recipe),
			sharedPaths: JSON.stringify(input.sharedPaths),
			healthPath: input.healthPath,
			healthTimeoutMs: input.healthTimeoutMs,
			healthStatuses: input.healthStatuses,
			maxMemory: input.maxMemory,
			diskLimitMb: input.diskLimitMb,
			updatedAt: new Date().toISOString()
		})
		.where(eq(app.id, id))
		.run();
	return getApp(id, db)!;
}

export function setAppSource(id: string, source: AppSource, db: Db = getDb()): void {
	db.update(app)
		.set({ source: JSON.stringify(source), updatedAt: new Date().toISOString() })
		.where(eq(app.id, id))
		.run();
}

export function setZeroDowntime(id: string, on: boolean, db: Db = getDb()): void {
	db.update(app)
		.set({ zeroDowntime: on, updatedAt: new Date().toISOString() })
		.where(eq(app.id, id))
		.run();
}

export function setStartAfterDeploy(id: string, on: boolean, db: Db = getDb()): void {
	db.update(app)
		.set({ startAfterDeploy: on, updatedAt: new Date().toISOString() })
		.where(eq(app.id, id))
		.run();
}

export function setBackupBeforeDeploy(id: string, on: boolean, db: Db = getDb()): void {
	db.update(app)
		.set({ backupBeforeDeploy: on, updatedAt: new Date().toISOString() })
		.where(eq(app.id, id))
		.run();
}

/** Whether pm2 is meant to hold the app's processes: set by a start, cleared by "remove". */
export function setProcessExpected(id: string, expected: boolean, db: Db = getDb()): void {
	db.update(app).set({ processExpected: expected }).where(eq(app.id, id)).run();
}

export function setCurrentRelease(id: string, releaseDir: string | null, db: Db = getDb()): void {
	db.update(app)
		.set({ currentRelease: releaseDir, updatedAt: new Date().toISOString() })
		.where(eq(app.id, id))
		.run();
}

/** Removes deploy records (with their logs) once their release directories are gone. */
export function deleteDeployRows(ids: readonly number[], db: Db = getDb()): void {
	for (const id of ids) db.delete(deploy).where(eq(deploy.id, id)).run();
}

/** Deletes the row and detaches sites that pointed at it (they keep their domains, disabled). */
/** Removes every deploy record of an app or a site that is being removed. */
export function dropDeploys(kind: 'app' | 'site', id: string, db: Db = getDb()): number {
	return db
		.delete(deploy)
		.where(and(eq(deploy.targetKind, kind), eq(deploy.targetId, id)))
		.run().changes;
}

export function deleteAppRow(id: string, db: Db = getDb()): void {
	// one transaction: a stop half way would leave sites detached from an app that is still listed
	db.transaction(() => {
		db.update(site).set({ appId: null, enabled: false }).where(eq(site.appId, id)).run();
		// a site may have the same id: its history is its own
		dropDeploys('app', id, db);
		// the resource history went with the app row before it moved to the shared usage table
		removeUsage('app', id, db);
		removeRule('app', id, db);
		db.delete(app).where(eq(app.id, id)).run();
	});
}

/** A deploy record without its log (lists ship these; the log comes by id when a dialog opens). */
export type DeploySummary = Omit<DeployRow, 'log'>;
const deploySummary = {
	id: deploy.id,
	targetKind: deploy.targetKind,
	targetId: deploy.targetId,
	kind: deploy.kind,
	status: deploy.status,
	actor: deploy.actor,
	startedAt: deploy.startedAt,
	finishedAt: deploy.finishedAt,
	releaseDir: deploy.releaseDir,
	rootDir: deploy.rootDir,
	commit: deploy.commit,
	ref: deploy.ref,
	error: deploy.error,
	switchedAt: deploy.switchedAt,
	wasRunning: deploy.wasRunning,
	dbChange: deploy.dbChange
};
/** As `limit` of listDeploySummaries: every record. */
export const ALL_DEPLOYS = 10_000;
export function listDeploySummaries(
	targetId: string,
	limit = 20,
	db: Db = getDb(),
	targetKind?: DeployRow['targetKind']
): DeploySummary[] {
	return db
		.select(deploySummary)
		.from(deploy)
		.where(
			targetKind
				? and(eq(deploy.targetId, targetId), eq(deploy.targetKind, targetKind))
				: eq(deploy.targetId, targetId)
		)
		.orderBy(desc(deploy.id))
		.limit(limit)
		.all();
}
/**
 * What the releases tab counts about the deploys of one target, asked of the database: how many
 * failed, and which of the folders that are on the disk have a record (and a failed one). The tab
 * read every record for this, up to 10 000 of them on each visit and each live reload (audit
 * 2026-12-23); the folders on the disk are a handful.
 */
export function deployCounts(
	targetId: string,
	targetKind: DeployRow['targetKind'],
	dirsOnDisk: readonly string[],
	db: Db = getDb()
): { failed: number; knownDirs: Set<string>; failedDirs: Set<string> } {
	const mine = and(eq(deploy.targetId, targetId), eq(deploy.targetKind, targetKind));
	const failed =
		db
			.select({ n: sql<number>`count(*)` })
			.from(deploy)
			.where(and(mine, eq(deploy.status, 'failed')))
			.get()?.n ?? 0;
	const knownDirs = new Set<string>();
	const failedDirs = new Set<string>();
	// in pieces: a statement takes a limited number of values
	for (let i = 0; i < dirsOnDisk.length; i += 500) {
		const rows = db
			.selectDistinct({ dir: deploy.releaseDir, status: deploy.status })
			.from(deploy)
			.where(and(mine, inArray(deploy.releaseDir, dirsOnDisk.slice(i, i + 500))))
			.all();
		for (const r of rows) {
			if (r.dir === null) continue;
			knownDirs.add(r.dir);
			if (r.status === 'failed') failedDirs.add(r.dir);
		}
	}
	return { failed, knownDirs, failedDirs };
}
/** A script that pulled moved the live release to another commit: the deploy that made it says so. */
export function setReleaseCommit(releaseDir: string, commit: string, db: Db = getDb()): void {
	db.update(deploy)
		.set({ commit })
		.where(and(eq(deploy.releaseDir, releaseDir), eq(deploy.status, 'ok')))
		.run();
}

/** What the last successful deploy that started the app started (its `-- start:` log line), or null. */
export function lastStartedWith(appId: string, db: Db = getDb()): string | null {
	const rows = db
		.select({ log: deploy.log })
		.from(deploy)
		.where(and(eq(deploy.targetId, appId), eq(deploy.targetKind, 'app'), eq(deploy.status, 'ok')))
		.orderBy(desc(deploy.id))
		.limit(10)
		.all();
	for (const { log } of rows) {
		const line = log?.split('\n').find((l) => l.startsWith('-- start: '));
		const what = line?.slice('-- start: '.length).trim();
		if (what && !what.startsWith('off')) return what;
	}
	return null;
}

/**
 * The commit that runs: that of the newest good deploy, or of the one that made the release it went
 * back to. After a going back the last commit deployed was taken for it: "up to date", and a push
 * sent again was passed over as deployed already (audit 2026-12-26). Null when it is not known.
 */
export function liveCommit(
	targetId: string,
	targetKind: DeployRow['targetKind'],
	db: Db = getDb()
): string | null {
	const good = and(
		eq(deploy.targetId, targetId),
		eq(deploy.targetKind, targetKind),
		eq(deploy.status, 'ok')
	);
	const newest = db
		.select({ commit: deploy.commit, releaseDir: deploy.releaseDir })
		.from(deploy)
		.where(good)
		.orderBy(desc(deploy.id))
		.limit(1)
		.get();
	if (!newest || newest.commit || !newest.releaseDir) return newest?.commit ?? null;
	return (
		db
			.select({ commit: deploy.commit })
			.from(deploy)
			.where(and(good, eq(deploy.releaseDir, newest.releaseDir), isNotNull(deploy.commit)))
			.orderBy(desc(deploy.id))
			.limit(1)
			.get()?.commit ?? null
	);
}
/** The release folder a real path lies in; null for one that is in none. */
export function releaseOf(dir: string, real: string): string | null {
	const base = `${dir}/releases/`;
	const name = real.startsWith(base) ? real.slice(base.length).split('/')[0] : '';
	return name ? base + name : null;
}
/** One deploy's log and the fields its dialog shows. */
export function deployLog(
	id: number,
	db: Db = getDb()
): Pick<DeployRow, 'id' | 'targetKind' | 'targetId' | 'log'> | undefined {
	return db
		.select({
			id: deploy.id,
			targetKind: deploy.targetKind,
			targetId: deploy.targetId,
			log: deploy.log
		})
		.from(deploy)
		.where(eq(deploy.id, id))
		.get();
}

export function listDeploys(
	targetId: string,
	limit = 20,
	db: Db = getDb(),
	targetKind?: DeployRow['targetKind']
): DeployRow[] {
	return db
		.select()
		.from(deploy)
		.where(
			targetKind
				? and(eq(deploy.targetId, targetId), eq(deploy.targetKind, targetKind))
				: eq(deploy.targetId, targetId)
		)
		.orderBy(desc(deploy.id))
		.limit(limit)
		.all();
}

// ---- server-side provisioning -------------------------------------------------------------------

/** Creates the unix user and the directory layout; idempotent. */
export async function provisionApp(
	row: AppRow,
	a: Pick<typeof agent, 'call'> = agent
): Promise<void> {
	const users = (await a.call('users.list', {})).users;
	const account = users.find((u) => u.name === row.user);
	// an account of the server, or of something else on it, is never taken over
	if (account && !account.home.startsWith(`${APPS_DIR}/`))
		throw new AppError('name', m.apps_error_user_taken({ user: row.user }));
	if (!account) {
		await a.call(
			'users.create',
			{ name: row.user, home: row.dir, shell: '/usr/sbin/nologin', system: true },
			{ timeoutMs: 60_000 }
		);
	}
	for (const sub of ['', '/releases', '/shared', '/shared/.ssh', '/logs']) {
		await a.call('fs.mkdir', { path: `${row.dir}${sub}` }).catch(() => undefined);
	}
	await a.call('fs.chown', { path: row.dir, user: row.user, group: row.user, recursive: true });
	await a.call('fs.chmod', { path: `${row.dir}/shared/.ssh`, mode: 0o700, recursive: false });
	// last: the steps above hand everything in it to the app's account
	await a.call('apps.secure', { dir: row.dir, user: row.user });
}

/** Generates the app's deploy key once and stores the public half in the source. */
export async function ensureDeployKey(row: AppRow, db: Db = getDb()): Promise<string> {
	const source = appSource(row);
	if (source.kind !== 'git') throw new AppError('source', 'not a git source');
	if (source.publicKey) return source.publicKey;
	const pub = await generateDeployKey(agent, row.user, row.dir);
	setAppSource(row.id, { ...source, publicKey: pub }, db);
	return pub;
}

/** pm2 says it has no such process: for a removal that is the wanted end, not a failure. */
const noSuchProcess = (err: unknown): boolean =>
	err instanceof AgentError && err.code === 'not_found';

/**
 * Takes one pm2 process away. One pm2 does not have counts as taken; any other answer, and no
 * answer after three tries, is thrown with the name: a process that stays goes on running the old
 * code while the panel shows it gone (audit 2026-12-23).
 */
export async function deleteProcess(
	name: string,
	a: Pick<typeof agent, 'call'> = agent
): Promise<void> {
	try {
		await retried(() => changeProcess(a, 'pm2.action', { name, action: 'delete' }), {
			final: noSuchProcess
		});
	} catch (err) {
		if (noSuchProcess(err)) return;
		throw new Error(because(`process ${name} was not removed`, err), { cause: err });
	}
}

/** The names of the app's processes pm2 holds now; throws when pm2 did not say. */
export async function ownProcessNames(
	id: string,
	a: Pick<typeof agent, 'call'> = agent
): Promise<string[]> {
	try {
		const r = await retried(() => a.call('pm2.list', {}, { timeoutMs: 15_000 }));
		return r.processes.map((p) => p.name).filter((n) => ownsProcess(id, n));
	} catch (err) {
		throw new Error(because('the processes could not be listed', err), { cause: err });
	}
}

/**
 * Takes every pm2 process of the app away; its files stay. Throws when pm2 did not list them or
 * one of them stays.
 */
export async function removeProcesses(
	id: string,
	a: Pick<typeof agent, 'call'> = agent
): Promise<void> {
	for (const name of await ownProcessNames(id, a)) await deleteProcess(name, a);
}

/** Removes the process, the directory and the user. */
export async function destroyApp(
	row: AppRow,
	db: Db = getDb(),
	a: Pick<typeof agent, 'call'> = agent,
	{ emit = () => undefined, signal }: { emit?: (line: string) => void; signal?: AbortSignal } = {}
): Promise<void> {
	emit('stopping the processes');
	// a deploy or a restart at its last steps would start them again
	await inAppTurn(row.id, () => removeNow(row, db, a, emit, signal));
}

async function removeNow(
	row: AppRow,
	db: Db,
	a: Pick<typeof agent, 'call'>,
	emit: (line: string) => void,
	signal?: AbortSignal
): Promise<void> {
	await removeProcesses(row.id, a);
	emit(`removing the user ${row.user}`);
	await a
		.call('users.delete', { name: row.user, removeHome: false }, { timeoutMs: 60_000 })
		// an account that is gone already answers like this too: said, and the work goes on
		.catch((err: unknown) => emit(`-- ${because(`the user ${row.user} was not removed`, err)}`));
	emit(`deleting ${row.dir}`);
	// stopped or failed here, the record stays: deleting the app again finishes the work. Only a
	// folder that is gone counts as deleted; one the disk or the agent kept would otherwise stay
	// where no page shows it.
	await removeGone(a, row.dir, { recursive: true, timeoutMs: UNLIMITED_MS, signal });
	signal?.throwIfAborted();
	deleteAppRow(row.id, db);
	emit('removed the record');
}
