// Hosted Node apps: one row per app, one unix user, one directory under /srv/apps/<id> with
// releases/, shared/ and logs/. Secrets (env, deploy key) are encrypted at rest. Pure helpers are
// exported for tests; everything that touches the server goes through the agent.
import { storedJson } from '#lib/server/platform/stored-list.js';
import { HEALTH_STATUSES_DEFAULT, parseStatusList } from '#lib/apps.js';
import * as m from '#lib/paraglide/messages.js';
import { agent } from '#lib/server/agent/client.js';
import { ownsProcess } from '#lib/server/apps/app-names.js';
import { changeProcess, inAppTurn } from '#lib/server/apps/app-turn.js';
import { generateDeployKey } from '#lib/server/apps/deploy-key.js';
import { type PhpSettings, phpSettings } from '#lib/server/apps/php-settings.js';
import { folder, sharedPath } from '#lib/server/apps/release-path.js';
import { dropDeploys } from '#lib/server/apps/deploy-records.js';
import { SHARED_RESERVED } from '#lib/server/apps/shared-paths.js';
import { slugify } from '#lib/server/platform/slug.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { app, deploy, site } from '#lib/server/db/schema.js';
import { removeGone } from '#lib/server/host/remove-files.js';
import { removeUsage } from '#lib/server/host/usage.js';
import { because, retried } from '#lib/server/platform/retry.js';
import { removeRule } from '#lib/server/vpn/store.js';
import { AgentError, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { APPS_DIR } from '#lib/shared/paths.js';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

export type AppRow = typeof app.$inferSelect;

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

export const DEFAULT_RECIPE: RecipeStep[] = [
	// with dev packages: NODE_ENV=production would leave out the build tools; `prune` drops them again
	{ name: 'install', command: 'npm ci --include=dev', timeoutMs: 600_000 },
	{ name: 'build', command: 'npm run build --if-present', timeoutMs: 900_000 },
	{ name: 'prune', command: 'npm prune --omit=dev', timeoutMs: 300_000 }
];

/** The same behind Composer: a project may build its assets with npm. */
export const PHP_RECIPE: RecipeStep[] = [
	{
		name: 'composer',
		command: 'composer install --no-dev --no-interaction --optimize-autoloader',
		timeoutMs: 900_000
	},
	...DEFAULT_RECIPE
];
/** The steps an app came with follow a change between Node and PHP; steps somebody wrote stay. */
export function recipeFor(php: PhpSettings | null, recipe: RecipeStep[] | undefined): RecipeStep[] {
	const is = (other: RecipeStep[]) => JSON.stringify(recipe) === JSON.stringify(other);
	if (recipe && !is(DEFAULT_RECIPE) && !is(PHP_RECIPE)) return recipe;
	return php ? PHP_RECIPE : DEFAULT_RECIPE;
}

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
	/** Set: the app runs on PHP and the ways of starting above are not used. */
	php: phpSettings.nullable().default(null),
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
/**
 * Ports of the range that `fetch` and every browser refuse to talk to (the "bad ports" of the Fetch
 * standard): an app there runs, and its health check never gets through.
 */
const REFUSED_PORTS: readonly number[] = [4045, 4190];
/** Lowest free port in the range. */
export function allocatePort(
	used: number[],
	range: { min: number; max: number } = PORT_RANGE
): number {
	const taken = new Set([...used, ...REFUSED_PORTS]);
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
/** The same for a list over apps or sites: one damaged row does not close the page for the others. */
export const listedSource = (row: { source: string | null }): AppSource | null =>
	row.source ? storedJson(sourceSchema, row.source, () => null) : null;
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
	row: Pick<AppRow, 'script' | 'startCommand' | 'staticDir' | 'php'>
): boolean => !row.php && !row.script && !row.startCommand && !row.staticDir;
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
			php: input.php && JSON.stringify(input.php),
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
			php: input.php && JSON.stringify(input.php),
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

/** Deletes the row and detaches sites that pointed at it (they keep their domains, disabled). */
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
 * code while the panel shows it gone.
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
