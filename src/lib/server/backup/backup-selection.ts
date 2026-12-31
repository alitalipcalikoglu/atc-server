// What a backup takes: the plan, the folders, the live releases, Docker's sources and the databases
// that are dumped.
import { COMPOSE_LABEL } from '#lib/docker.js';
import * as m from '#lib/paraglide/messages.js';
import type { OpParams } from '#lib/shared/agent/ops.js';
import { APPS_DIR } from '#lib/shared/paths.js';
import { SENSITIVE_PATHS } from '#lib/shared/sensitive-paths.js';
import { SITES_DIR } from '#lib/server/sites/sites.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import { STACKS_DIR, listStacks } from '#lib/server/docker/stacks.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { config } from '#lib/server/config.js';
import { currentSiteRelease } from '#lib/server/sites/site-deploy.js';
import { dirname } from 'node:path';
import {
	getRepo,
	isDefaultRepo,
	deleteRepo,
	updateRepo,
	type BackupRepo,
	repoExcludes
} from '#lib/server/backup/backup-repos.js';
import { isValidCron } from '#lib/server/platform/cron.js';
import { listApps } from '#lib/server/apps/apps.js';
import { contentHere } from '#lib/server/images/image-releases.js';
import { builtImage } from '#lib/shared/built-image.js';
import { mapLimit } from '#lib/shared/limit.js';
import {
	dockerStatus,
	inspectContainer,
	listContainers,
	listVolumes
} from '#lib/server/docker/docker.js';
import { settingSchemas, getSetting, setSetting } from '#lib/server/settings.js';
import type { BackupPlan, BackupRunRow } from '#lib/server/backup/backup-types.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { secretsOf } from '#lib/server/databases/rows.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import {
	type DataKind,
	type DockerSource,
	dockerSources
} from '#lib/server/backup/backup-docker.js';
import { errMessage } from '#lib/shared/error-message.js';
import { log } from '#lib/server/log.js';

export const DEFAULT_PLAN: BackupPlan = settingSchemas.backup_plan.parse({});
/** Where whole copies of SQLite files in use lie while a backup reads them, at their own paths. */
export const SQLITE_COPIES = () => `${config.DATA_DIR}/backup/sqlite`;
export const PANEL_COPY = () => `${config.DATA_DIR}/backup/panel.db`;
/** Infixes of the folders a restore in place works with (restore-item.ts). */
export const RESTORING = '.restoring-';
export const SET_ASIDE = '.before-';
export const RESTORE_DIR = () => `${config.DATA_DIR}/restores`;
/** Hooks other modules attach to: notifications, and the schedule that follows the plan. */
export const backupHooks: {
	finished: ((run: BackupRunRow) => void)[];
	planned: ((db: Db) => void)[];
} = { finished: [], planned: [] };
/** The plan or the repositories it runs for have changed. */
export const planChanged = (db: Db): void => backupHooks.planned.forEach((fn) => fn(db));

export const agentOf = (deps: { agent?: AgentLike }) => deps.agent ?? agent;

// ---- settings ----------------------------------------------------------------------------------
/** Forgets the connection; what is stored in the repository stays there. */
export function removeRepo(id: string, db: Db = getDb()): void {
	const repo = getRepo(id, db);
	if (repo && isDefaultRepo(repo.spec)) throw new Error(m.backup_error_default_repo());
	deleteRepo(id, db);
	planChanged(db);
}
export function scheduleRepo(id: string, scheduled: boolean, db: Db = getDb()): void {
	updateRepo(id, { scheduled }, db);
	planChanged(db);
}
/** The plan nobody saved yet: at the time answered during the installation, when it is one. */
export const firstPlan = (asked: string | undefined): BackupPlan =>
	asked && isValidCron(asked) ? { ...DEFAULT_PLAN, cron: asked.trim() } : DEFAULT_PLAN;
export function getPlan(db: Db = getDb()): BackupPlan {
	return getSetting('backup_plan', db) ?? firstPlan(config.BACKUP_CRON);
}
export function setPlan(plan: BackupPlan, db: Db = getDb()): void {
	setSetting('backup_plan', plan, db);
	planChanged(db);
}

// ---- what gets backed up -----------------------------------------------------------------------
export function filesSelection(
	plan: BackupPlan,
	repos: readonly BackupRepo[] = [],
	/** Directories of the releases that are live. */
	live: readonly string[] = []
): { paths: string[]; exclude: string[] } {
	const paths = ['/etc/atc-server', '/etc/caddy'];
	// Nothing is restored without the panel's records of it, nor a stack without its files: they come
	// along whatever is switched off (before: such a backup could not be opened at all)
	if (plan.includeData) paths.push(config.DATA_DIR);
	else paths.push(dirname(PANEL_COPY()), ...(plan.includeDocker ? [STACKS_DIR()] : []));
	if (plan.includeApps) paths.push(APPS_DIR);
	if (plan.includeSites) paths.push(SITES_DIR);
	paths.push(...plan.extraPaths);
	const exclude = [
		// the live SQLite file is replaced by the consistent copy under DATA_DIR/backup
		`${config.DATA_DIR}/panel.db`,
		`${config.DATA_DIR}/panel.db-*`,
		`${config.DATA_DIR}/dumps`,
		`${config.DATA_DIR}/restores`,
		`${config.DATA_DIR}/exports`,
		`${config.DATA_DIR}/restore-view`,
		// secrets in the clear the panel keeps encrypted and writes again (registry logins)
		...SENSITIVE_PATHS,
		// a restore in place is running: what it set aside is not part of the server
		...[APPS_DIR, SITES_DIR, `${config.DATA_DIR}/stacks`].flatMap((dir) => [
			`${dir}/*${RESTORING}*`,
			`${dir}/*${SET_ASIDE}*`
		]),
		// of the releases only the live ones; a `!` pattern takes back what an earlier one left out
		`${APPS_DIR}/*/releases/*`,
		`${SITES_DIR}/*/releases/*`,
		...live.map((dir) => `!${dir}`),
		// after the live releases, or their modules would come along: the last match counts
		'**/node_modules',
		'**/.cache',
		'**/.npm',
		...repoExcludes(repos),
		...plan.exclude,
		// the last match counts: a pattern like `*.db` does not take the panel's records out
		`!${PANEL_COPY()}`
	];
	return { paths: [...new Set(paths)], exclude };
}

/**
 * The files of a backup of one part: its folders, with the panel's records and keys (a restore
 * reads them). Of releases only the live ones, as in the backup of everything.
 */
export function scopeSelection(
	folders: readonly string[],
	repos: readonly BackupRepo[],
	live: readonly string[]
): { paths: string[]; exclude: string[] } {
	return {
		paths: ['/etc/atc-server', dirname(PANEL_COPY()), ...folders],
		exclude: [
			...SENSITIVE_PATHS,
			...[APPS_DIR, SITES_DIR].flatMap((dir) => [
				`${dir}/*/releases/*`,
				...live.filter((l) => l.startsWith(`${dir}/`)).map((l) => `!${l}`),
				`${dir}/**/node_modules`
			]),
			...repoExcludes(repos)
		]
	};
}

/** Where the apps, sites and stacks of the file part may keep SQLite files. */
export function sqliteRoots(
	plan: BackupPlan,
	live: readonly string[]
): Pick<OpParams<'sqlite.copies'>, 'roots' | 'exclude' | 'keep'> {
	const roots = [
		...(plan.includeData || plan.includeDocker ? [STACKS_DIR()] : []),
		...(plan.includeApps ? [APPS_DIR] : []),
		...(plan.includeSites ? [SITES_DIR] : []),
		...plan.extraPaths
	];
	// `<root>/<id>/releases/<release>`: of each place only the release that is live
	const releases = [...new Set(live.map((dir) => dirname(dir)))];
	return {
		roots: [...new Set(roots)],
		exclude: [...releases, ...plan.exclude.filter((p) => /^\/[^*?[\]{}]+$/.test(p))],
		keep: [...live]
	};
}

/** The live release of every app and static site. */
export function liveReleases(db: Db = getDb()): string[] {
	return [
		...listApps(db).map((a) => a.currentRelease),
		...listSites(db).map((s) => (s.kind === 'static' ? currentSiteRelease(s.id, db) : null))
	].filter((dir) => dir !== null);
}

const KINDS_AT_ONCE = 2000;
/** Containers inspected at once while the sources are read. */
const INSPECT_PARALLEL = 4;

/**
 * What the files of the folders tell of. An agent that cannot say (one from before this, during
 * an update) leaves the names of the images to go by, as it was. `unread` hears why nothing was told;
 * `unseen` are the folders that were not looked through (no right to read one below, too many): a
 * database among them may be copied as files.
 */
async function dataKinds(
	paths: string[],
	unread: (why: string) => void
): Promise<{ kinds: Map<string, DataKind>; unseen: Set<string> }> {
	const out = new Map<string, DataKind>();
	const unseen = new Set<string>();
	// (the agent takes this many at once; before, the rest was left out without a word)
	for (let i = 0; i < paths.length; i += KINDS_AT_ONCE) {
		const some = paths.slice(i, i + KINDS_AT_ONCE);
		const ask = () => agent.call('docker.dataKinds', { paths: some }, { timeoutMs: 120_000 });
		const answer = await ask()
			.catch(ask)
			.catch((err: unknown) => {
				log.warn({ err }, 'the kinds of data in the volumes could not be read');
				unread(errMessage(err));
				return { kinds: [], unread: [], cut: [] };
			});
		for (const path of [...answer.unread, ...answer.cut]) unseen.add(path);
		for (const k of answer.kinds) out.set(k.path, k.kind);
	}
	return { kinds: out, unseen };
}

/** What the engine says about each container, by name. */
export async function inspectAll(
	containers: readonly { id: string; name: string }[]
): Promise<Map<string, Awaited<ReturnType<typeof inspectContainer>>>> {
	const details: (readonly [string, Awaited<ReturnType<typeof inspectContainer>>])[] = [];
	for (let i = 0; i < containers.length; i += INSPECT_PARALLEL)
		details.push(
			...(await Promise.all(
				containers
					.slice(i, i + INSPECT_PARALLEL)
					.map(async (c) => [c.name, await inspectContainer(c.id)] as const)
			))
		);
	return new Map(details);
}

/**
 * The stacks and containers of the panel that hold data; none without a running Docker. With
 * `only`, just that stack and its containers are inspected (a backup before a store update).
 * `unread` hears why the data of some folders could not be told: the backup is no whole one then.
 */
export async function listDockerSources(
	db: Db = getDb(),
	only?: string,
	unread: (why: string) => void = () => undefined
): Promise<DockerSource[]> {
	const stacks = listStacks(db).filter((s) => only === undefined || s.name === only);
	const every = await listContainers(true).catch(async (err: unknown) => {
		// a server that never had Docker has nothing of it to save, and its backup is whole; one that
		// has stacks and lost Docker, or whose Docker does not answer, is told of
		const here = stacks.length > 0 || (await dockerStatus().catch(() => null))?.installed !== false;
		if (here) throw err;
		return [];
	});
	const containers = every.filter((c) =>
		only === undefined
			? stacks.some((s) => s.name === c.composeProject) || c.labels['atc.kind'] === 'container'
			: c.composeProject === only
	);
	if (stacks.length === 0 && containers.length === 0) return [];
	const details = await inspectAll(containers);
	const volumes = await listVolumes();
	// of one stack only what it uses: the volumes of all the others have nothing to say here
	const used = new Set([...details.values()].flatMap((d) => d.mounts.map((x) => x.source)));
	const folders = [
		...volumes
			.filter((v) => only === undefined || used.has(v.name) || v.labels[COMPOSE_LABEL] === only)
			.map((v) => v.mountpoint),
		...[...details.values()].flatMap((d) =>
			d.mounts.filter((x) => x.type === 'bind').map((x) => x.source)
		)
	].filter((path) => path.startsWith('/'));
	const { kinds, unseen } = await dataKinds([...new Set(folders)], unread);
	const sources = dockerSources(stacks, containers, volumes, details, kinds);
	const placeOf = new Map(volumes.map((v) => [v.name, v.mountpoint]));
	const unseenOf = (s: DockerSource): string[] => [
		...new Set(
			containers
				.filter((c) => (s.kind === 'stack' ? c.composeProject : c.name) === s.name)
				.flatMap((c) => details.get(c.name)?.mounts ?? [])
				.map((x) => (x.type === 'volume' ? (placeOf.get(x.source) ?? x.source) : x.source))
				.filter((path) => unseen.has(path))
		)
	];
	return mapLimit(sources, INSPECT_PARALLEL, async (found) => {
		const dark = unseenOf(found);
		const s = dark.length > 0 ? { ...found, unseen: dark } : found;
		const image = containers.find(
			(c) => c.composeProject === s.name && c.image.startsWith(builtImage(s.name, ''))
		)?.image;
		// an image that went since is no reason for no backup
		const built = image && (await contentHere(image, agent).catch(() => null));
		return built ? { ...s, built } : s;
	});
}

/** Pruning a repository rewrites its packs: once a week is enough, `forget` runs every time. */
export const PRUNE_EVERY_MS = 7 * 86_400_000;
export function pruneDue(db: Db, repoId: string, now: Date): boolean {
	const last = getSetting('restic_pruned_at', db)?.[repoId];
	return !last || now.getTime() - Date.parse(last) >= PRUNE_EVERY_MS;
}
export function markPruned(db: Db, repoId: string, now: Date): void {
	setSetting(
		'restic_pruned_at',
		{ ...getSetting('restic_pruned_at', db), [repoId]: now.toISOString() },
		db
	);
}

/** The restic stdin command for a managed database dump through `docker exec`. */
export function databaseStdin(row: DatabaseRow): {
	command: string[];
	env: Record<string, string>;
	filename: string;
} {
	const d = engineOf(row).dump(row, secretsOf(row));
	const env: Record<string, string> = {};
	for (const kv of d.env) {
		const i = kv.indexOf('=');
		env[kv.slice(0, i)] = kv.slice(i + 1);
	}
	return {
		command: ['docker', 'exec', '--env-file', '{envFile}', row.containerName, ...d.cmd],
		env,
		filename: `db/${row.id}.${d.ext}`
	};
}
export const dbTag = (id: string) => `db:${id}`;
