// What a release runs with: its Node version and what starts it. They are settings of the app, and a
// release that is gone back to was started with those of the newer one: the wrong Node, or a file it
// does not have.
import { appEnv, type AppRow } from '#lib/server/apps/apps.js';
import { type DeployDeps, nodeBinFor } from '#lib/server/apps/deploy-context.js';
import { phpOf } from '#lib/server/apps/php-settings.js';
import type { Db } from '#lib/server/db/index.js';
import { app, deploy } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { errMessage } from '#lib/shared/error-message.js';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { z } from 'zod';

const schema = z.object({
	nodeVersion: z.string().nullable(),
	script: z.string(),
	startCommand: z.string(),
	staticDir: z.string(),
	/** JSON, as in the row of the app. */
	args: z.string(),
	/** JSON too; releases of before apps could run on PHP have none. */
	php: z.string().nullable().default(null),
	/** The variables, encrypted as in the row of the app; releases of before 1.88.2 have none. */
	envEnc: z.string().optional()
});
export type ReleaseSettings = z.infer<typeof schema>;

const settingsOf = (row: AppRow): ReleaseSettings => ({
	nodeVersion: row.nodeVersion,
	script: row.script,
	startCommand: row.startCommand,
	staticDir: row.staticDir,
	args: row.args,
	php: row.php,
	envEnc: row.envEnc
});

const made = (appId: string, releaseDir: string) =>
	and(eq(deploy.targetKind, 'app'), eq(deploy.targetId, appId), eq(deploy.releaseDir, releaseDir));

/** Writes down what a release was started with; the last start counts. */
export function rememberSettings(row: AppRow, releaseDir: string, db: Db): void {
	db.update(deploy)
		.set({ startedWith: JSON.stringify(settingsOf(row)) })
		.where(made(row.id, releaseDir))
		.run();
}

/** What the release was last started with; null for one of before this was written down. */
export function settingsOfRelease(
	appId: string,
	releaseDir: string,
	db: Db
): ReleaseSettings | null {
	const text = db
		.select({ was: deploy.startedWith })
		.from(deploy)
		.where(and(made(appId, releaseDir), isNotNull(deploy.startedWith)))
		.orderBy(desc(deploy.id))
		.limit(1)
		.get()?.was;
	if (!text) return null;
	try {
		return schema.parse(JSON.parse(text));
	} catch (err) {
		log.warn({ err, app: appId, releaseDir }, 'the settings of a release do not read');
		return null;
	}
}

/**
 * The settings of a release become those of the app: its next restart starts it with them too. Not
 * its variables: those saved since stay as they were typed, for the next deploy (a new one the code
 * needs would be gone after a deploy that failed for another reason).
 */
export function saveSettings(appId: string, settings: ReleaseSettings, db: Db): void {
	const rest = { ...settings };
	delete rest.envEnc;
	db.update(app)
		.set({ ...rest, updatedAt: new Date().toISOString() })
		.where(eq(app.id, appId))
		.run();
}

/**
 * An app nobody chose a Node version for ran with the panel's own Node file, which a panel update
 * replaces: the next start or deploy moved the app to another major version unannounced, and
 * modules built for the old one no longer loaded. Such an app is given the
 * panel's version of this moment as its own, from the copies under runtimes/, and keeps it until
 * someone picks another. Where the copy cannot be had (no way out to the download host) nothing
 * is written and the deploy goes on as it always did.
 */
export async function pinnedNode(
	row: AppRow,
	d: DeployDeps,
	emit: (line: string) => void,
	signal?: AbortSignal
): Promise<AppRow> {
	const version = d.pinNode;
	// a PHP app has Node for its build steps only
	if (row.php || row.nodeVersion || !version || !/^v\d+\.\d+\.\d+$/.test(version)) return row;
	const pinned = { ...row, nodeVersion: version };
	try {
		const bin = nodeBinFor(pinned, d.arch, d.nodeExec);
		if (!(await d.agent.call('fs.stat', { path: bin }).catch(() => null))) {
			emit(`-- no Node version is chosen: installing ${version}, the one this app keeps`);
			await d.agent.call('runtime.install', { version }, { timeoutMs: 15 * 60_000, signal });
		}
		d.db.update(app).set({ nodeVersion: version }).where(eq(app.id, row.id)).run();
		emit(`-- Node ${version} is this app's version from now on; panel updates do not change it`);
		return pinned;
	} catch (e) {
		emit(
			`-- Node ${version} could not be installed (${errMessage(e)}): the panel's own Node is used`
		);
		return row;
	}
}

/** Downloads the Node version of the app when this server does not have it. */
export async function haveNode(
	version: string | null,
	d: DeployDeps,
	emit: (line: string) => void,
	signal?: AbortSignal
): Promise<void> {
	const path = nodeBinFor({ nodeVersion: version }, d.arch, d.nodeExec);
	if (!version || (await d.agent.call('fs.stat', { path }).catch(() => null))) return;
	emit(`-- Node ${version} is not installed: downloading it`);
	await d.agent.call('runtime.install', { version }, { timeoutMs: 15 * 60_000, signal });
	emit(`-- Node ${version} installed`);
}

/** The Node and PHP versions stay those a build began with; the limits of PHP follow what is saved. */
export const builtWith = (row: AppRow, now: AppRow): Pick<AppRow, 'nodeVersion' | 'php'> => ({
	nodeVersion: row.nodeVersion,
	php: phpOf(now)?.version === phpOf(row)?.version ? now.php : row.php
});

/** Installs the PHP version of the app when this server does not have it. */
export async function havePhp(
	row: { php: string | null },
	d: Pick<DeployDeps, 'agent'>,
	emit: (line: string) => void,
	signal?: AbortSignal
): Promise<void> {
	const php = phpOf(row);
	if (!php) return;
	const { version } = php;
	const { versions } = await d.agent.call('php.list', {}, { timeoutMs: 30_000 });
	if (versions.some((v) => v.version === version)) return;
	emit(`-- PHP ${version} is not installed: installing it`);
	const { release } = await d.agent.call(
		'php.install',
		{ version },
		{ timeoutMs: 30 * 60_000, signal }
	);
	emit(`-- PHP ${release} installed`);
}

/** The names whose values are not the same in both. Null: one of them does not read. */
function otherVars(was: string, now: string): string[] | null {
	try {
		const [a, b] = [appEnv({ envEnc: was }), appEnv({ envEnc: now })];
		return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();
	} catch {
		return null;
	}
}

/**
 * What to start a release that is gone back to with, where that is not what the app has now. Its
 * Node version may be gone and not to be had: it is started with the one there is. `variables`: with
 * those it ran with too, for the release that ran a moment ago. One of long ago gets those of now:
 * its own may name a password that was renewed since.
 */
export async function settingsToGoBackTo(
	row: AppRow,
	releaseDir: string,
	d: DeployDeps,
	emit: (line: string) => void,
	{ variables = false }: { variables?: boolean } = {}
): Promise<ReleaseSettings | null> {
	const was = settingsOfRelease(row.id, releaseDir, d.db);
	const now = settingsOf(row);
	if (!was) return null;
	if (was.nodeVersion !== now.nodeVersion)
		await haveNode(was.nodeVersion, d, emit).catch((e: unknown) => {
			emit(`-- Node ${was.nodeVersion} could not be installed (${errMessage(e)})`);
			was.nodeVersion = now.nodeVersion;
		});
	if (was.php !== now.php)
		await havePhp(was, d, emit).catch((e: unknown) => {
			emit(`-- the PHP version of this release could not be installed (${errMessage(e)})`);
			if (now.php) was.php = now.php;
			else throw e;
		});
	const vars = variables && was.envEnc ? otherVars(was.envEnc, row.envEnc) : null;
	if (vars?.length)
		emit(
			`-- it starts with the variables it ran with before; other values are saved for: ${vars.join(', ')}. They count from the next deploy or restart on`
		);
	else delete was.envEnc;
	const keys = (Object.keys(now) as (keyof ReleaseSettings)[]).filter((k) => k !== 'envEnc');
	const changed = keys.filter((k) => was[k] !== now[k]);
	if (!changed.length) return vars?.length ? was : null;
	const said = (v: string | null) => v || 'none';
	emit(
		`-- the settings this release ran with come back: ${changed.map((k) => `${k} ${said(was[k])} (was ${said(now[k])})`).join(', ')}`
	);
	return was;
}
