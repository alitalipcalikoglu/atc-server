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
import { listSnapshots } from '#lib/server/backup-snapshots.js';
import { reconcileSets } from '#lib/server/backup-sets.js';
import { releaseList } from '#lib/server/snapshot-list.js';
import { type Deps, depsOf, inTurn, progressLines } from '#lib/server/backup-runs.js';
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
/**
 * Removes the locks nobody holds any more (a restic that was killed leaves its own). The agent does
 * so before every backup, clean-up, check and restore; this is the same by hand.
 */
export async function unlockRepo(repo: BackupRepo, deps: Deps = {}): Promise<void> {
	const { a } = depsOf(deps);
	await a.call('restic.unlock', { repo: repo.spec }, { timeoutMs: 180_000 });
}

/**
 * What restic keeps on the system disk of the metadata of the repositories; null when the agent
 * could not tell. Nothing on the stand-in server.
 */
export async function resticCacheBytes(deps: Deps = {}): Promise<number | null> {
	const { a } = depsOf(deps);
	return a.call('restic.cache', { clear: false }, { timeoutMs: 150_000 }).then(
		(r) => r.bytes,
		() => null
	);
}

/** Removes it; a repository elsewhere reads its metadata again at its next backup. */
export async function clearResticCache(deps: Deps = {}): Promise<{ freedBytes: number }> {
	const { a } = depsOf(deps);
	const r = await a.call('restic.cache', { clear: true }, { timeoutMs: 300_000 });
	return { freedBytes: r.bytes };
}

export const REPAIRS = ['index', 'prune', 'snapshots'] as const;
export type Repair = (typeof REPAIRS)[number];

/**
 * Mends what a check of the repository found, in the repository's turn: the index built anew, what
 * nothing uses removed, or the snapshots that point at lost data written again without it. The
 * check could only say so in its log, and the administrator had to run restic in a shell with a
 * password the panel does not show (audit 2026-12-23).
 */
export function repairRepo(repo: BackupRepo, what: Repair, deps: Deps = {}): Job {
	const { a, db } = depsOf(deps);
	return startJob(
		'backup.repair',
		async (emit, signal) => {
			await inTurn(repo, emit, signal, async () => {
				const opts = { timeoutMs: UNLIMITED_MS, signal, onEvent: progressLines(emit) };
				if (what === 'prune') {
					emit('restic prune');
					await a.call(
						'restic.forget-snapshots',
						{ repo: repo.spec, snapshots: [], prune: true },
						opts
					);
				} else {
					emit(`restic repair ${what}`);
					await a.call('restic.repair', { repo: repo.spec, what }, opts);
					if (what === 'snapshots') {
						// the ones written again have new ids: the backups they are parts of follow them
						const list = await listSnapshots(repo, [], { db, agent: a }, signal, true);
						try {
							reconcileSets(repo.id, list, db);
						} finally {
							releaseList(list);
						}
					}
				}
			});
			emit('done; check the repository again');
			return { what };
		},
		{ exclusive: true, cancellable: true }
	);
}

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
