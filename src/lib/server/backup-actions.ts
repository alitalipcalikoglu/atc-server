// Form-action bodies of /backups: parse, check the preconditions, run through the backup service,
// audit. Every mutation needs sudo mode; secrets never reach the audit log.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { invalidateBackupCaches } from '#lib/server/backup-view.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, startAudited, type Outcome } from '#lib/server/action-kit.js';
import { parseForm } from '#lib/server/forms.js';
import {
	clearRepo,
	clearRuns,
	connectRepo,
	dbTag,
	deleteRestore,
	describeRepo,
	forgetSnapshots,
	getPlan,
	getRepo,
	getRun,
	installRestic,
	listSnapshots,
	pullDatabaseDump,
	resticStatus,
	restoreFiles,
	runBackup,
	runCheck,
	setPlan
} from '#lib/server/backups.js';
import { isValidCron } from '#lib/server/cron.js';
import { getDatabase } from '#lib/server/databases.js';
import { resticRepo } from '#lib/shared/agent/ops.js';
import {
	parseLines,
	POLICY_FIELDS,
	POLICY_MAX,
	REPO_KINDS,
	SNAPSHOT_FILTERS
} from '#lib/backups.js';
import * as m from '#lib/paraglide/messages.js';

const AREA = 'backups';

const text = (max: number) => z.string().max(max).default('');
const policyNumber = z.coerce.number().int().min(0).max(POLICY_MAX);
const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const snapshotId = z.string().regex(/^[0-9a-f]{8,64}$/);

const repoForm = z
	.object({
		kind: z.enum(REPO_KINDS),
		path: text(500),
		user: text(64),
		host: text(253),
		port: text(5),
		keyFile: text(500),
		knownHostsFile: text(500),
		endpoint: text(253),
		bucket: text(200),
		prefix: text(200),
		region: text(64),
		accessKey: text(256),
		secretKey: text(512),
		password: text(512)
	})
	.strict();
type RepoForm = z.infer<typeof repoForm>;

const blank = <T>(v: string, value: T): T | undefined => (v.trim() === '' ? undefined : value);

function repoCandidate(f: RepoForm): Record<string, unknown> {
	switch (f.kind) {
		case 'local':
			return { kind: 'local', path: f.path.trim(), password: f.password };
		case 'sftp':
			return {
				kind: 'sftp',
				user: f.user.trim(),
				host: f.host.trim(),
				port: blank(f.port, Number(f.port)),
				path: f.path.trim(),
				keyFile: f.keyFile.trim(),
				knownHostsFile: blank(f.knownHostsFile, f.knownHostsFile.trim()),
				password: f.password
			};
		case 's3':
			return {
				kind: 's3',
				endpoint: f.endpoint.trim(),
				bucket: f.bucket.trim(),
				prefix: blank(f.prefix, f.prefix.trim()),
				region: blank(f.region, f.region.trim()),
				accessKey: f.accessKey.trim(),
				secretKey: f.secretKey,
				password: f.password
			};
	}
}

const WRONG_PASSWORD = /wrong password|no key found/i;
const notReady = async (kind: string): Promise<Outcome | null> =>
	(await resticStatus().catch(() => null))?.installed
		? null
		: invalid(kind, m.backup_error_not_installed());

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
	const candidate = resticRepo.safeParse(repoCandidate(parsed.data));
	if (!candidate.success) {
		const fieldErrors: Record<string, string> = {};
		for (const issue of candidate.error.issues) {
			const key = String(issue.path[0] ?? '_form');
			fieldErrors[key] ??=
				key === 'password'
					? m.backup_error_password_short()
					: key === 'port'
						? m.backup_error_port()
						: m.backup_error_field();
		}
		return invalid('connect', m.backup_error_invalid(), fieldErrors);
	}
	const repo = candidate.data;
	const blocked = await notReady('connect');
	if (blocked) return blocked;
	if (getRepo()) return invalid('connect', m.backup_error_repo_exists());
	const outcome = await guarded(
		event,
		AREA,
		'repo.connect',
		describeRepo(repo).target,
		async () => {
			const r = await connectRepo(repo);
			invalidateBackupCaches();
			return { existed: r.existed };
		},
		{ kind: repo.kind }
	);
	if (!outcome.ok && WRONG_PASSWORD.test(outcome.error))
		return invalid('connect', m.backup_error_wrong_password(), {
			password: m.backup_error_wrong_password()
		});
	return outcome;
}

export async function testAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const repo = getRepo();
	if (!repo) return invalid('test', m.backup_error_no_repo());
	const outcome = await guarded(event, AREA, 'repo.test', describeRepo(repo).target, async () => ({
		existed: (await connectRepo(repo)).existed
	}));
	return outcome.ok || !WRONG_PASSWORD.test(outcome.error)
		? outcome
		: invalid('test', m.backup_error_wrong_password());
}

export async function removeAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({}).strict());
	if (!parsed.data) return invalid('remove', m.backup_error_invalid());
	const repo = getRepo();
	if (!repo) return invalid('remove', m.backup_error_no_repo());
	return guarded(event, AREA, 'repo.remove', describeRepo(repo).target, () => {
		clearRepo();
		invalidateBackupCaches();
		return { target: describeRepo(repo).target };
	});
}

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
	if (extraPaths.length > 50 || extraPaths.some((p) => !/^\/[^\0]*$/.test(p)))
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
	'includeDatabases'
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
	if (flag === 'enabled' && value && !getRepo())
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

async function readyJob(kind: string): Promise<Outcome | null> {
	const blocked = await notReady(kind);
	if (blocked) return blocked;
	return getRepo() ? null : invalid(kind, m.backup_error_no_repo());
}

export async function runAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const blocked = await readyJob('run');
	if (blocked) return blocked;
	return startAudited(
		event,
		AREA,
		'run',
		'manual',
		() => runBackup('manual'),
		m.backup_error_job_running()
	);
}

export async function checkAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const blocked = await readyJob('check');
	if (blocked) return blocked;
	return startAudited(
		event,
		AREA,
		'check',
		'repository',
		() => runCheck('manual'),
		m.backup_error_job_running()
	);
}

export async function restoreAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ snapshot: snapshotId }).strict());
	if (!parsed.data) return invalid('restore', m.backup_error_invalid());
	const blocked = await readyJob('restore');
	if (blocked) return blocked;
	const snap = (await listSnapshots(['files']).catch(() => [])).find(
		(s) => s.id === parsed.data.snapshot || s.shortId === parsed.data.snapshot
	);
	if (!snap) return invalid('restore', m.backup_error_snapshot_gone());
	return startAudited(
		event,
		AREA,
		'restore',
		snap.shortId,
		() => restoreFiles(snap.id, []),
		m.backup_error_job_running()
	);
}

/** Forgets one snapshot (by id) and prunes the repository as a job. */
export async function deleteSnapshotAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ snapshot: snapshotId }).strict());
	if (!parsed.data) return invalid('deleteSnapshot', m.backup_error_invalid());
	const blocked = await readyJob('deleteSnapshot');
	if (blocked) return blocked;
	const snap = (await listSnapshots([]).catch(() => [])).find(
		(s) => s.id === parsed.data.snapshot || s.shortId === parsed.data.snapshot
	);
	if (!snap) return invalid('deleteSnapshot', m.backup_error_snapshot_gone());
	return startAudited(
		event,
		AREA,
		'snapshot.delete',
		snap.shortId,
		() => forgetSnapshots([snap.id]),
		m.backup_error_job_running()
	);
}

/** Forgets every listed snapshot and prunes; restores and dump files are untouched. */
export async function deleteAllSnapshotsAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ filter: z.enum(SNAPSHOT_FILTERS).default('all') }).strict()
	);
	if (!parsed.data) return invalid('deleteAllSnapshots', m.backup_error_invalid());
	const blocked = await readyJob('deleteAllSnapshots');
	if (blocked) return blocked;
	// the same filter the list was under, so what is shown is what goes
	const { filter } = parsed.data;
	const all = await listSnapshots(filter === 'all' ? [] : [filter]).catch(() => []);
	if (all.length === 0) return invalid('deleteAllSnapshots', m.backup_error_snapshot_gone());
	return startAudited(
		event,
		AREA,
		'snapshots.delete',
		filter,
		() => forgetSnapshots(all.map((s) => s.id)),
		m.backup_error_job_running(),
		{ count: all.length, filter }
	);
}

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

export async function pullDumpAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z
			.object({ snapshot: snapshotId, databaseId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/) })
			.strict()
	);
	if (!parsed.data) return invalid('pullDump', m.backup_error_invalid());
	const blocked = await readyJob('pullDump');
	if (blocked) return blocked;
	const row = getDatabase(parsed.data.databaseId);
	if (!row) return invalid('pullDump', m.backup_error_database_gone());
	const snap = (await listSnapshots([dbTag(row.id)]).catch(() => [])).find(
		(s) => s.id === parsed.data.snapshot || s.shortId === parsed.data.snapshot
	);
	if (!snap) return invalid('pullDump', m.backup_error_snapshot_gone());
	return startAudited(
		event,
		AREA,
		'dump.pull',
		row.name,
		() => pullDatabaseDump(row, snap.id),
		m.backup_error_job_running(),
		{ databaseId: row.id }
	);
}
