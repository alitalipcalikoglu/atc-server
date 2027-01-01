// What a backup takes: the plan, the folders, the live releases, Docker's sources and the databases
// that are dumped.
import { listApps } from '#lib/server/apps/apps.js';
import { type BackupRepo, repoExcludes } from '#lib/server/backup/backup-repos.js';
import type { BackupPlan } from '#lib/server/backup/backup-types.js';
import { config } from '#lib/server/config.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { secretsOf } from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { STACKS_DIR } from '#lib/server/docker/stacks.js';
import { currentSiteRelease } from '#lib/server/sites/site-deploy.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import { SITES_DIR } from '#lib/server/sites/sites.js';
import type { OpParams } from '#lib/shared/agent/ops.js';
import { APPS_DIR } from '#lib/shared/paths.js';
import { SENSITIVE_PATHS } from '#lib/shared/sensitive-paths.js';
import { dirname } from 'node:path';

/** Where whole copies of SQLite files in use lie while a backup reads them, at their own paths. */
export const SQLITE_COPIES = () => `${config.DATA_DIR}/backup/sqlite`;

export const PANEL_COPY = () => `${config.DATA_DIR}/backup/panel.db`;

/** Infixes of the folders a restore in place works with (restore-item.ts). */
export const RESTORING = '.restoring-';

export const SET_ASIDE = '.before-';

export const RESTORE_DIR = () => `${config.DATA_DIR}/restores`;

/**
 * What an app makes again when it is installed: out of its releases, and the caches beside them.
 * Nowhere else: in the output of a site, an added folder or the files of a stack a folder of that
 * name is part of the data, and nothing would bring it back. Of an app that came built, the modules
 * in its output are what it runs on.
 */
const MADE_AGAIN = [
	`${APPS_DIR}/*/releases/**/node_modules`,
	...['.cache', '.npm'].flatMap((name) => [
		`${APPS_DIR}/*/${name}`,
		`${APPS_DIR}/*/releases/**/${name}`,
		`${SITES_DIR}/*/${name}`
	]),
	`!${APPS_DIR}/*/releases/**/.output/server/node_modules`,
	`!${APPS_DIR}/*/releases/**/.next/standalone/node_modules`
];

// ---- what gets backed up -----------------------------------------------------------------------
export function filesSelection(
	plan: BackupPlan,
	repos: readonly BackupRepo[] = [],
	/** Directories of the releases that are live. */
	live: readonly string[] = [],
	/** Patterns of what is no part of this server: the backups it keeps for others (`depotExcludes`). */
	others: readonly string[] = []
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
		...MADE_AGAIN,
		...repoExcludes(repos),
		...others,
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
				...live.filter((l) => l.startsWith(`${dir}/`)).map((l) => `!${l}`)
			]),
			...MADE_AGAIN,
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
