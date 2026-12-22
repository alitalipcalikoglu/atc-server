// The repositories: restic itself, connecting, emptying and opening them. Part of backups.ts, which
// everything imports.
import * as m from '#lib/paraglide/messages.js';
import { UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { agentOf, removeRepo } from '#lib/server/backup-selection.js';
import { log } from '#lib/server/log.js';
import { registerSchedules } from '#lib/server/backups.js';
import {
	type BackupRepo,
	describeRepo,
	listRepos,
	addRepo,
	isDefaultRepo,
	hasRepo,
	updateRepo,
	getRepo
} from '#lib/server/backup-repos.js';
import { type Deps, depsOf, inTurn } from '#lib/server/backup-runs.js';
import { type Job, startJob } from '#lib/server/jobs.js';
import { type ResticRepo, DEFAULT_REPO_PATH } from '#lib/shared/agent/ops.js';

export const resticStatus = (deps: Deps = {}) => agentOf(deps).call('restic.status', {});

/** Creates the repository (or opens the one that is there with its password) and stores it. */
export async function connectRepo(
	spec: ResticRepo,
	name = '',
	deps: Deps = {}
): Promise<{ existed: boolean; repo: BackupRepo }> {
	const { db, a } = depsOf(deps);
	const r = await a.call('restic.init', { repo: spec, ownFolder: true }, { timeoutMs: 180_000 });
	const placed: ResticRepo =
		spec.kind === 'local'
			? { ...spec, path: r.path ?? spec.path, mount: r.mount ?? undefined }
			: spec;
	const { target } = describeRepo(placed);
	if (listRepos(db).some((x) => describeRepo(x.spec).target === target))
		throw new RepoExistsError();
	const repo = addRepo(placed, name, db);
	registerSchedules(db);
	return { existed: r.existed, repo };
}
export class RepoExistsError extends Error {}

/** Deletes the files of a repository, then lets go of it; when they cannot be deleted it stays. */
export function wipeRepo(repo: BackupRepo, deps: Deps = {}): Job {
	const { db, a } = depsOf(deps);
	return startJob(
		'backup.wipe',
		async (emit, signal) => {
			if (isDefaultRepo(repo.spec)) throw new Error(m.backup_error_default_repo());
			const { path } = await inTurn(repo, emit, signal, () => {
				emit(`delete ${describeRepo(repo.spec).target}`);
				return a.call('restic.wipe', { repo: repo.spec }, { timeoutMs: UNLIMITED_MS });
			});
			removeRepo(repo.id, db);
			emit(`deleted ${path}; repository removed`);
			return { path };
		},
		{ exclusive: true }
	);
}

/**
 * Creates the server's own repository when it is missing; null when it is there or restic is not.
 * It has no password: it lies beside the data it protects, and a lost one would make it useless.
 */
export async function ensureDefaultRepo(deps: Deps = {}): Promise<BackupRepo | null> {
	const { db, a } = depsOf(deps);
	const missing = () => !listRepos(db).some((r) => isDefaultRepo(r.spec));
	if (!missing() || !(await resticStatus(deps)).installed) return null;
	const spec: ResticRepo = { kind: 'local', path: DEFAULT_REPO_PATH, password: '' };
	const r = await a.call('restic.init', { repo: spec, setAside: true }, { timeoutMs: 180_000 });
	if (r.movedTo) log.warn({ movedTo: r.movedTo }, 'backup repository with another password kept');
	if (!missing()) return null;
	// a server that already backs up elsewhere does not start filling its own disk unasked
	const first = !hasRepo(db);
	const repo = addRepo({ ...spec, mount: r.mount ?? undefined }, m.backup_default_name(), db);
	if (!first) updateRepo(repo.id, { scheduled: false }, db);
	registerSchedules(db);
	return getRepo(repo.id, db);
}

/** At start the agent may still be coming up: tries a few times. */
export async function ensureDefaultRepoOnBoot(waitMs = 10_000, tries = 6): Promise<void> {
	for (let n = 1; n <= tries; n++) {
		try {
			await ensureDefaultRepo();
			return;
		} catch (e) {
			if (n === tries) log.error({ err: e }, 'default backup repository not ready');
			else await new Promise((r) => setTimeout(r, waitMs).unref());
		}
	}
}

/** Reaches and opens a repository; creates nothing, so a missing disk never gets an empty one. */
export async function openRepo(
	repo: BackupRepo,
	deps: Deps = {},
	signal?: AbortSignal
): Promise<void> {
	const { db, a } = depsOf(deps);
	const r = await a.call('restic.open', { repo: repo.spec }, { timeoutMs: 180_000, signal });
	// repositories connected before disks were remembered
	if (repo.spec.kind === 'local' && !repo.spec.mount && r.mount)
		updateRepo(repo.id, { spec: { ...repo.spec, mount: r.mount } }, db);
}
