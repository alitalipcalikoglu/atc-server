// Hosted Node apps: one row per app, one unix user, one directory under /srv/apps/<id> with
// releases/, shared/ and logs/. Secrets (env, deploy key) are encrypted at rest. Pure helpers are
// exported for tests; everything that touches the server goes through the agent.
import { installEnded } from '#lib/server/apps/wordpress-note.js';
import {
	type AppInput,
	envSchema,
	outerPaths,
	type RecipeStep,
	recipeStep
} from '#lib/server/apps/app-input.js';
import { dropDeploys } from '#lib/server/apps/deploy-records.js';
import { type AppSource, sourceSchema } from '#lib/server/apps/source.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { app, deploy, site } from '#lib/server/db/schema.js';
import { removeUsage } from '#lib/server/host/usage.js';
import { slugify } from '#lib/server/platform/slug.js';
import { storedJson } from '#lib/server/platform/stored-list.js';
import { removeRule } from '#lib/server/vpn/store.js';
import { APPS_DIR } from '#lib/shared/paths.js';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

export type AppRow = typeof app.$inferSelect;

export const PORT_RANGE = { min: 4000, max: 4999 } as const;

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

/** What is asked of an application, as its record keeps it: a new setting is added here alone. */
const columnsOf = (input: Omit<AppInput, 'source'>) => ({
	name: input.name,
	nodeVersion: input.nodeVersion,
	nodeEnv: input.nodeEnv,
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
	diskLimitMb: input.diskLimitMb
});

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
			...columnsOf(input),
			id,
			user: appUser(id),
			dir: appDir(id),
			source: JSON.stringify(input.source),
			port: allocatePort([...rows.map((r) => r.port), ...busy]),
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
			...columnsOf(input),
			...(input.source ? { source: JSON.stringify(input.source) } : {}),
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
		// left behind, the note of its installation would hold for the next app of this name
		installEnded(id, db);
		db.delete(app).where(eq(app.id, id)).run();
	});
}
