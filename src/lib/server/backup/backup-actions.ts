// Form-action bodies of /backups: parse, check the preconditions, run through the backup service,
// audit. Every mutation needs sudo mode; secrets never reach the audit log.
import { acceptGap, closeGap, readGaps } from '#lib/server/backup/backup-gaps.js';
import { adoptServer, ownedBy } from '#lib/server/backup/backup-owner.js';
import { dropPendingRestore, pendingRestore } from '#lib/server/backup/restore-journal.js';
import { releaseList } from '#lib/server/backup/snapshot-list.js';
import { errText } from '#lib/server/platform/error-text.js';
import type { RequestEvent } from '@sveltejs/kit';
import { pauseChoices } from '#lib/server/backup/backup-pause.js';
import { z } from 'zod';
import { invalidateBackupCaches } from '#lib/server/backup/backup-view.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	guarded,
	invalid,
	lacking,
	refusedAs,
	startAudited,
	type Outcome
} from '#lib/server/platform/action-kit.js';
import { bool, parseForm } from '#lib/server/platform/forms.js';
import {
	describeRepo,
	freeName,
	getRepo,
	hasRepo,
	isDefaultRepo,
	keepsItself,
	listRepos,
	updateRepo,
	type BackupRepo
} from '#lib/server/backup/backup-repos.js';
import { clearRuns, getRun } from '#lib/server/backup/backup-runs.js';
import { repoBusy } from '#lib/server/backup/repo-turn.js';
import {
	connectRepo,
	openRepo,
	unlockRepo,
	repairRepo,
	REPAIRS,
	wipeRepo,
	RepoExistsError,
	resticStatus
} from '#lib/server/backup/backup-connect.js';
import {
	deleteRestore,
	restoredSnapshots,
	restoreFiles
} from '#lib/server/backup/restore-folders.js';
import {
	forgetSnapshots,
	findSnapshot,
	listSnapshots,
	pullDatabaseDump,
	pulledDumps
} from '#lib/server/backup/backup-snapshots.js';
import { getPlan, removeRepo, scheduleRepo, setPlan } from '#lib/server/backup/backup-plan.js';
import { installRestic, runBackup } from '#lib/server/backup/backups.js';
import { runCheck } from '#lib/server/backup/backup-check.js';
import { isValidCron } from '#lib/server/platform/cron.js';
import { getDatabase } from '#lib/server/databases/rows.js';
import { resticRepo } from '#lib/shared/agent/ops.js';
import {
	MANIFEST_TAG,
	parseLines,
	POLICY_FIELDS,
	POLICY_MAX,
	SNAPSHOT_FILTERS
} from '#lib/backups.js';
import { readConnectionCode } from '#lib/depot.js';
import type { Job } from '#lib/server/platform/jobs.js';
import * as m from '#lib/paraglide/messages.js';

const AREA = 'backups';

const policyNumber = z.coerce.number().int().min(0).max(POLICY_MAX);
const snapshotId = z.string().regex(/^[0-9a-f]{8,64}$/);

const repoId = z.string().regex(/^[a-z0-9]{1,16}$/);
const repoName = z.string().trim().max(60);

/** A folder on a disk of this server (disks themselves are added elsewhere), or a backup server:
 * by the code another panel gave out, or field by field. */
const repoForm = z.discriminatedUnion('where', [
	z
		.object({
			where: z.literal('folder'),
			name: repoName.default(''),
			path: z.string().max(500),
			password: z.string().max(512),
			confirm: z.string().max(512)
		})
		.strict(),
	z
		.object({
			where: z.literal('code'),
			name: repoName.default(''),
			code: z.string().max(5000)
		})
		.strict(),
	z
		.object({
			where: z.literal('server'),
			name: repoName.default(''),
			url: z.string().trim().max(500),
			user: z.string().trim().max(64),
			secret: z.string().max(512),
			password: z.string().max(512),
			confirm: z.string().max(512)
		})
		.strict()
]);

/** The address alone is enough: a backup server gives each user the folder of that name. */
const ownFolderOf = (url: string, user: string): string => {
	const u = URL.parse(url);
	return u?.pathname === '/' && !u.search && !u.hash ? `${url.replace(/\/+$/, '')}/${user}` : url;
};
type RepoFields = Exclude<z.output<typeof repoForm>, { where: 'code' }>;
const repoOf = (form: RepoFields): unknown =>
	form.where === 'folder'
		? { kind: 'local', path: form.path, password: form.password }
		: {
				kind: 'rest',
				url: ownFolderOf(form.url, form.user),
				user: form.user,
				secret: form.secret,
				password: form.password
			};
/** A connection code says what is typed otherwise; null: it cannot be read. */
function fieldsOf(form: z.output<typeof repoForm>): RepoFields | null {
	if (form.where !== 'code') return form;
	const c = readConnectionCode(form.code);
	return c && { where: 'server', name: form.name, ...c, confirm: c.password };
}
const REPO_FIELD_ERRORS: Record<string, () => string> = {
	path: m.backup_error_folder,
	url: m.backup_error_depot_url,
	user: m.backup_error_depot_user,
	secret: m.backup_error_depot_secret
};

const WRONG_PASSWORD = /wrong password|no key found/i;
const DEPOT_REFUSED = /backup server refused the user or password/;
const notReady = (kind: string): Promise<Outcome | null> =>
	lacking(
		'restic.status',
		resticStatus().then((s) => s.installed),
		refusedAs('conflict', kind, m.backup_error_not_installed())
	);

export function installAction(event: RequestEvent): Outcome {
	requireSudo(event);
	return startAudited(
		event,
		AREA,
		'install',
		'restic',
		() => installRestic(),
		m.backup_error_job_running()
	);
}

export async function connectAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, repoForm);
	if (!parsed.data) return invalid('connect', m.backup_error_invalid(), parsed.fieldErrors);
	const form = fieldsOf(parsed.data);
	if (!form) return invalid('connect', m.backup_error_invalid(), { code: m.backup_code_error() });
	if (form.password !== form.confirm)
		return invalid('connect', m.backup_error_invalid(), {
			confirm: m.account_password_mismatch()
		});
	const candidate = resticRepo.safeParse(repoOf(form));
	if (!candidate.success) {
		const fieldErrors: Record<string, string> = {};
		for (const issue of candidate.error.issues) {
			const key = String(issue.path[0] ?? '_form');
			fieldErrors[key] ??= (
				REPO_FIELD_ERRORS[key] ??
				(form.where === 'server' ? m.backup_error_password_needed : m.backup_error_password_short)
			)();
		}
		return invalid('connect', m.backup_error_invalid(), fieldErrors);
	}
	const repo = candidate.data;
	const blocked = await notReady('connect');
	if (blocked) return blocked;
	const outcome = await guarded(
		event,
		AREA,
		'repo.connect',
		describeRepo(repo).target,
		async () => {
			const r = await connectRepo(repo, form.name).catch((e: unknown) => {
				throw e instanceof RepoExistsError ? new Error(m.backup_error_repo_exists()) : e;
			});
			invalidateBackupCaches();
			return {
				existed: r.existed,
				name: r.repo.name,
				deletable: r.repo.spec.kind === 'rest' && !keepsItself(r.repo)
			};
		}
	);
	if (!outcome.ok && DEPOT_REFUSED.test(outcome.error))
		return invalid('connect', m.backup_error_depot_refused(), {
			secret: m.backup_error_depot_refused()
		});
	if (!outcome.ok && WRONG_PASSWORD.test(outcome.error))
		return invalid('connect', m.backup_error_wrong_password(), {
			password: m.backup_error_wrong_password()
		});
	return outcome;
}

/** Parses a form that names one repository, finds it and hands it to `work`. */
async function withRepo<S extends z.ZodRawShape>(
	event: RequestEvent,
	kind: string,
	shape: S,
	work: (repo: BackupRepo, data: z.output<z.ZodObject<S>>) => Promise<Outcome> | Outcome
): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ ...shape, repo: repoId }).strict());
	if (!parsed.data) return invalid(kind, m.backup_error_invalid(), parsed.fieldErrors);
	const data = parsed.data as z.output<z.ZodObject<S>> & { repo: string };
	const repo = getRepo(data.repo);
	return repo ? work(repo, data) : invalid(kind, m.backup_error_repo_gone());
}

export const testAction = (event: RequestEvent): Promise<Outcome> =>
	withRepo(event, 'test', {}, async (repo) => {
		const outcome = await guarded(
			event,
			AREA,
			'repo.test',
			describeRepo(repo.spec).target,
			async () => {
				await openRepo(repo);
				return { name: repo.name };
			}
		);
		return outcome.ok || !WRONG_PASSWORD.test(outcome.error)
			? outcome
			: invalid('test', m.backup_error_wrong_password());
	});

/** Removes the locks a killed restic left in the repository; those of a running one stay. */
export const unlockAction = (event: RequestEvent): Promise<Outcome> =>
	withRepo(event, 'unlock', {}, (repo) =>
		guarded(event, AREA, 'repo.unlock', describeRepo(repo.spec).target, async () => {
			await unlockRepo(repo);
			return { name: repo.name };
		})
	);

/** Counts the backups another server, or another name, has in the repository as this server's. */
export async function adoptHostAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z
			.object({
				host: z.string().trim().min(1).max(253),
				server: z
					.string()
					.regex(/^([0-9a-f]{16})?$/)
					.default('')
			})
			.strict()
	);
	if (!parsed.data) return invalid('adoptHost', m.backup_error_invalid());
	const { host, server } = parsed.data;
	return guarded(event, AREA, 'host.adopt', host, () => {
		adoptServer(host, server || null);
		invalidateBackupCaches();
		return { host };
	});
}

/** Gives up on taking back a restore that was cut short: the steps that are left are dropped. */
export async function dropRestoreAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({}).strict());
	if (!parsed.data) return invalid('dropRestore', m.backup_error_invalid());
	const pending = pendingRestore();
	return guarded(event, AREA, 'restore.drop', pending?.item ?? '', async () => {
		const dropped = await dropPendingRestore();
		return { steps: dropped.steps.length };
	});
}

/** Mends what a check of the repository found, as a job. */
export const repairAction = (event: RequestEvent): Promise<Outcome> =>
	withRepo(event, 'repair', { what: z.enum(REPAIRS) }, async (repo, { what }) => {
		const blocked = await notReady('check');
		if (blocked) return blocked;
		return startAudited(
			event,
			AREA,
			`repo.repair.${what}`,
			describeRepo(repo.spec).target,
			() => repairRepo(repo, what),
			m.backup_error_job_running()
		);
	});

/** Lets go of a repository; `wipe` deletes its files first, as a job. */
export const removeAction = (event: RequestEvent): Promise<Outcome> =>
	withRepo(event, 'remove', { wipe: z.enum(['', 'files']).default('') }, (repo, { wipe }) => {
		const { target } = describeRepo(repo.spec);
		if (isDefaultRepo(repo.spec)) return invalid('remove', m.backup_error_default_repo());
		// a backup or restore still at work on it would go on against a repository the panel forgot
		if (repoBusy(repo.id)) return invalid('remove', m.backup_error_repo_busy());
		if (wipe)
			return startAudited(
				event,
				AREA,
				'repo.wipe',
				target,
				() => wipeRepo(repo),
				m.backup_error_job_running()
			);
		return guarded(event, AREA, 'repo.remove', target, () => {
			removeRepo(repo.id);
			invalidateBackupCaches();
			return { target };
		});
	});

export const renameRepoAction = (event: RequestEvent): Promise<Outcome> =>
	withRepo(event, 'repoRename', { name: repoName.min(1) }, (repo, { name }) => {
		const taken = listRepos().flatMap((r) => (r.id === repo.id ? [] : [r.name]));
		if (freeName(name, taken) !== name)
			return invalid('repoRename', m.backup_error_invalid(), { name: m.backup_error_repo_name() });
		return guarded(event, AREA, 'repo.rename', name, () => {
			updateRepo(repo.id, { name });
			return { name };
		});
	});

/** Whether the scheduled backups and checks include the repository: applied on change. */
export const scheduleRepoAction = (event: RequestEvent): Promise<Outcome> =>
	withRepo(event, 'repoSchedule', { value: bool }, (repo, { value }) =>
		guarded(
			event,
			AREA,
			'repo.schedule',
			repo.name,
			() => {
				scheduleRepo(repo.id, value);
				return { name: repo.name, value };
			},
			{ value }
		)
	);

// The plan tab saves one section at a time (schedule, scope, retention): every field is optional
// and a missing one keeps its saved value. The preset selects are posted too but not stored.
const planForm = z
	.object({
		cron: z.string().trim().max(60).optional(),
		cronPreset: z.string().max(20).optional(),
		checkCron: z.string().trim().max(60).optional(),
		checkPreset: z.string().max(20).optional(),
		extraPaths: z.string().max(20_000).optional(),
		exclude: z.string().max(40_000).optional(),
		retentionPreset: z.string().max(20).optional(),
		keepLast: policyNumber.optional(),
		keepHourly: policyNumber.optional(),
		keepDaily: policyNumber.optional(),
		keepWeekly: policyNumber.optional(),
		keepMonthly: policyNumber.optional(),
		keepYearly: policyNumber.optional()
	})
	.strict();

export async function planAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, planForm);
	if (!parsed.data) {
		const fe: Record<string, string> = {};
		for (const key of Object.keys(parsed.fieldErrors))
			fe[key] = (POLICY_FIELDS as readonly string[]).includes(key)
				? m.backup_error_policy_number({ max: POLICY_MAX })
				: m.backup_error_invalid();
		return invalid('plan', m.backup_error_invalid(), fe);
	}
	const d = parsed.data;
	const current = getPlan();
	const fe: Record<string, string> = {};
	const cron = d.cron ?? current.cron;
	if (!isValidCron(cron)) fe.cron = m.backup_error_cron();
	const checkCron = d.checkCron ?? current.checkCron;
	if (checkCron !== '' && !isValidCron(checkCron)) fe.checkCron = m.backup_error_cron();
	const extraPaths = d.extraPaths === undefined ? current.extraPaths : parseLines(d.extraPaths);
	if (extraPaths.length > 200 || extraPaths.some((p) => !/^\/[^\0]*$/.test(p)))
		fe.extraPaths = m.backup_error_paths();
	const exclude = d.exclude === undefined ? current.exclude : parseLines(d.exclude);
	if (exclude.length > 100 || exclude.some((p) => p.length > 300))
		fe.exclude = m.backup_error_excludes();
	const policy = Object.fromEntries(
		POLICY_FIELDS.map((f) => [f, d[f] ?? current.policy[f]])
	) as Record<(typeof POLICY_FIELDS)[number], number>;
	if (POLICY_FIELDS.every((f) => policy[f] === 0)) fe.keepLast = m.backup_error_policy_empty();
	if (Object.keys(fe).length > 0) return invalid('plan', m.backup_error_invalid(), fe);
	return guarded(event, AREA, 'plan.save', 'plan', () => {
		setPlan({ ...current, cron, checkCron, extraPaths, exclude, policy });
		return {};
	});
}

const FLAGS = [
	'enabled',
	'includeData',
	'includeApps',
	'includeSites',
	'includeDatabases',
	'includeDocker'
] as const;

/** A single boolean of the plan (the schedule switch, a source switch): applied on change. */
export async function planFlagAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ flag: z.enum(FLAGS), value: bool }).strict()
	);
	if (!parsed.data) return invalid('planFlag', m.backup_error_invalid());
	const { flag, value } = parsed.data;
	if (flag === 'enabled' && value && !hasRepo())
		return invalid('planFlag', m.backup_error_no_repo());
	return guarded(
		event,
		AREA,
		'plan.flag',
		flag,
		() => {
			setPlan({ ...getPlan(), [flag]: value });
			return { flag, value };
		},
		{ value }
	);
}

/** Puts what the report of gaps names into the plan. */
export async function gapAddAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ id: z.string().max(4200) }).strict());
	if (!parsed.data) return invalid('gapAdd', m.backup_error_invalid());
	const { id } = parsed.data;
	// read again: what the page showed may be gone, and the paths come from the server
	const gap = (await readGaps()).find((g) => g.id === id);
	if (!gap) return invalid('gapAdd', m.backup_gap_error_gone());
	// its folder is another one as soon as the container is made again
	if (gap.kind === 'unseen') return invalid('gapAdd', m.backup_gap_error_unseen());
	if (gap.kind === 'nameless') return invalid('gapAdd', m.backup_gap_error_nameless());
	if (gap.paths.length + getPlan().extraPaths.length > 200)
		return invalid('gapAdd', m.backup_error_paths());
	return guarded(event, AREA, 'gap.add', id, () => {
		closeGap(gap);
		return {};
	});
}

/** Leaves it out of the backups on purpose, or no longer. */
export async function gapAcceptAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z
			.object({
				id: z
					.string()
					.max(4200)
					.regex(/^(disk|bind|nameless|unseen|off|container|volume|folder):./),
				value: bool
			})
			.strict()
	);
	if (!parsed.data) return invalid('gapAccept', m.backup_error_invalid());
	const { id, value } = parsed.data;
	return guarded(
		event,
		AREA,
		'gap.accept',
		id,
		() => {
			acceptGap(id, value);
			return {};
		},
		{ value }
	);
}

const jsonOrNull = (text: string): unknown => {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return null;
	}
};

/** Several at once from the add window: added to what stops during a backup, or taken off it. */
export async function planPauseManyAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		// `q`: the window's search box, sent along with the form
		z
			.object({ targets: z.string().max(200_000), value: bool, q: z.string().max(100).optional() })
			.strict()
	);
	const targets = z
		.array(z.string().max(140))
		.min(1)
		.max(1000)
		.safeParse(parsed.data ? jsonOrNull(parsed.data.targets) : null);
	if (!parsed.data || !targets.success)
		return invalid('planPauseMany', m.backup_pause_error_none());
	const value = parsed.data.value;
	const known = new Set(pauseChoices().map((c) => c.target));
	const asked = new Set(targets.data);
	if (value && targets.data.some((t) => !known.has(t)))
		return invalid('planPauseMany', m.backup_error_invalid());
	return guarded(
		event,
		AREA,
		'plan.pause',
		`${asked.size}`,
		() => {
			const plan = getPlan();
			const kept = plan.pause.filter((t) => !asked.has(t));
			setPlan({ ...plan, pause: value ? [...kept, ...asked] : kept });
			return { count: asked.size };
		},
		{ value, targets: [...asked] }
	);
}

/** One app, stack or container that is stopped while it is copied, or no longer. */
export async function planPauseAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ target: z.string().max(140), value: bool }).strict()
	);
	if (!parsed.data) return invalid('planPause', m.backup_error_invalid());
	const { target, value } = parsed.data;
	const known = new Set(pauseChoices().map((c) => c.target));
	if (value && !known.has(target)) return invalid('planPause', m.backup_error_invalid());
	return guarded(
		event,
		AREA,
		'plan.pause',
		target,
		() => {
			const plan = getPlan();
			// what was deleted meanwhile stays, marked, until it is taken off itself
			const pause = plan.pause.filter((t) => t !== target);
			setPlan({ ...plan, pause: value ? [...pause, target] : pause });
			return {};
		},
		{ value }
	);
}

/** A job on the repositories ticked in the dialog. */
async function onRepos(
	event: RequestEvent,
	kind: 'run' | 'check',
	start: (repoIds: string[]) => Job
): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ repos: z.string().max(2000) }).strict());
	if (!parsed.data) return invalid(kind, m.backup_error_invalid());
	const blocked = await notReady(kind);
	if (blocked) return blocked;
	const wanted = parsed.data.repos.split(',');
	const repos = listRepos().filter((r) => wanted.includes(r.id));
	if (repos.length === 0)
		return invalid(kind, hasRepo() ? m.backup_error_repo_none() : m.backup_error_no_repo());
	return startAudited(
		event,
		AREA,
		kind,
		repos.map((r) => r.name).join(', '),
		() => start(repos.map((r) => r.id)),
		m.backup_error_job_running()
	);
}
export const runAction = (event: RequestEvent): Promise<Outcome> =>
	onRepos(event, 'run', (repoIds) => runBackup('manual', { repoIds }));
export const checkAction = (event: RequestEvent): Promise<Outcome> =>
	onRepos(event, 'check', (repoIds) => runCheck('manual', { repoIds }));

/** The same for one snapshot, which must still be in the repository. */
const withSnapshot = <S extends z.ZodRawShape>(
	event: RequestEvent,
	kind: string,
	tags: string[],
	shape: S,
	work: (
		repo: BackupRepo,
		snap: { id: string; shortId: string },
		data: z.output<z.ZodObject<S>>
	) => Promise<Outcome> | Outcome
): Promise<Outcome> =>
	withRepo(event, kind, { ...shape, snapshot: snapshotId }, async (repo, data) => {
		const blocked = await notReady(kind);
		if (blocked) return blocked;
		const { snapshot } = data as { snapshot: string };
		// before: looked up in a list cut to the newest of each path, an old one seemed gone
		let found: Awaited<ReturnType<typeof findSnapshot>>;
		try {
			found = await findSnapshot(repo, snapshot);
		} catch (e) {
			// a repository that did not answer is not one without the snapshot
			return invalid(kind, errText(e));
		}
		const snap = found && tags.every((t) => found.tags.includes(t)) ? found : null;
		return snap
			? work(repo, snap, data as z.output<z.ZodObject<S>>)
			: invalid(kind, m.backup_error_snapshot_gone());
	});

/** Sent by the dialog that says the snapshot is open already: delete that copy, open a new one. */
const replace = z.literal('1').optional();

export const restoreAction = (event: RequestEvent): Promise<Outcome> =>
	withSnapshot(event, 'restore', ['files'], { replace }, (repo, snap, data) => {
		const opened = restoredSnapshots().get(snap.id) ?? [];
		if (opened.length > 0 && !data.replace)
			return invalid('restore', m.backup_error_already_open({ path: opened[0].log }));
		return startAudited(
			event,
			AREA,
			'restore',
			snap.shortId,
			() => restoreFiles(repo, snap.id, [], {}, opened),
			m.backup_error_job_running(),
			{ replaced: opened.length }
		);
	});

/** Forgets one snapshot (by id) and prunes the repository as a job. */
export const deleteSnapshotAction = (event: RequestEvent): Promise<Outcome> =>
	withSnapshot(event, 'deleteSnapshot', [], {}, (repo, snap) =>
		startAudited(
			event,
			AREA,
			'snapshot.delete',
			snap.shortId,
			() => forgetSnapshots(repo, [snap.id]),
			m.backup_error_job_running()
		)
	);

/** Forgets every listed snapshot and prunes; restores and dump files are untouched. */
export const deleteAllSnapshotsAction = (event: RequestEvent): Promise<Outcome> =>
	withRepo(
		event,
		'deleteAllSnapshots',
		{ filter: z.enum(SNAPSHOT_FILTERS).default('all') },
		// the same filter the list was under, so what is shown is what goes
		async (repo, { filter }) => {
			const blocked = await notReady('deleteAllSnapshots');
			if (blocked) return blocked;
			// the lists of parts are not on the page: they stay, and retention keeps them in bounds
			let listed: Awaited<ReturnType<typeof listSnapshots>>;
			try {
				listed = await listSnapshots(repo, filter === 'all' ? [] : [filter], {}, undefined, true);
			} catch (e) {
				// before: a repository that did not answer was called an empty one
				return invalid('deleteAllSnapshots', errText(e));
			}
			// servers may share a repository: what the others wrote is theirs to delete
			const own = ownedBy();
			const shown = listed.filter((s) => !s.tags.includes(MANIFEST_TAG));
			const all = shown.filter(own);
			if (all.length === 0) {
				releaseList(listed);
				return invalid(
					'deleteAllSnapshots',
					shown.length > 0 ? m.backup_error_none_own() : m.backup_error_snapshot_gone()
				);
			}
			const outcome = startAudited(
				event,
				AREA,
				'snapshots.delete',
				`${repo.name}: ${filter}`,
				() =>
					// the ids are the list's: it counts until they are gone
					forgetSnapshots(
						repo,
						all.map((s) => s.id),
						{},
						() => releaseList(listed)
					),
				m.backup_error_job_running(),
				{ count: all.length, filter, left: shown.length - all.length }
			);
			if (!outcome.ok) releaseList(listed);
			return outcome;
		}
	);

/** Empties the run history; running jobs and successful restores keep their records. */
export async function clearRunsAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	return guarded(event, AREA, 'runs.clear', 'runs', () => ({ deleted: clearRuns() }));
}

/** Deletes a restore directory and its record; the snapshot stays in the repository. */
export async function deleteRestoreAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ id: z.coerce.number().int().positive() }).strict()
	);
	if (!parsed.data) return invalid('deleteRestore', m.backup_error_invalid());
	const run = getRun(parsed.data.id);
	if (!run || run.kind !== 'restore' || run.status !== 'ok')
		return invalid('deleteRestore', m.backup_error_restore_gone());
	return guarded(event, AREA, 'restore.delete', String(run.id), async () => ({
		path: await deleteRestore(run)
	}));
}

export const pullDumpAction = (event: RequestEvent): Promise<Outcome> =>
	withSnapshot(
		event,
		'pullDump',
		['db'],
		{ databaseId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/), replace },
		(repo, snap, { databaseId, replace: again }) => {
			const row = getDatabase(databaseId);
			if (!row) return invalid('pullDump', m.backup_error_database_gone());
			const opened = (pulledDumps().get(snap.id.slice(0, 8)) ?? []).filter(
				(d) => d.databaseId === row.id
			);
			if (opened.length > 0 && !again)
				return invalid('pullDump', m.backup_error_already_open({ path: opened[0].path }));
			return startAudited(
				event,
				AREA,
				'dump.pull',
				row.name,
				() => pullDatabaseDump(repo, row, snap.id, {}, opened),
				m.backup_error_job_running(),
				{ databaseId: row.id, replaced: opened.length }
			);
		}
	);
