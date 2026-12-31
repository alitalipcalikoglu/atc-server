// The parts of one backup as they are written to a repository: each part with its record, the note
// of which snapshots belong together, and the list of parts the repository itself keeps.
import { type MarkLabel, partLabel } from '#lib/server/backup/part-labels.js';
import type { BackupRunRow } from '#lib/server/backup/backup-types.js';
import type { OpParams } from '#lib/shared/agent/ops.js';
import { UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { formatBytes } from '#lib/format.js';
import { MANIFEST_TAG, serverOf, SET_TAG_PREFIX } from '#lib/backups.js';
import { INCOMPLETE_TAG, manifestFile, manifestText } from '#lib/backup-manifest.js';
import { backupRun } from '#lib/server/db/schema.js';
import { openRepo } from '#lib/server/backup/backup-connect.js';
import { ownerTag } from '#lib/server/backup/backup-owner.js';
import { getRepo, type BackupRepo } from '#lib/server/backup/backup-repos.js';
import {
	backupOutcome,
	message,
	progressLines,
	recorded,
	type BackupPart,
	type Run
} from '#lib/server/backup/backup-runs.js';
import { recordSet } from '#lib/server/backup/backup-sets.js';
import { eq } from 'drizzle-orm';

/** A file that was listed and is gone, and the line restic closes such a run with. */
const GONE = /no such file or directory|at least one source file could not be read/i;

/** The repository went away: nothing else can be written to it. `failed`: the parts that failed. */
export class Unreachable extends Error {
	constructor(readonly failed: string[]) {
		super(failed.join(', '));
	}
}
const reachable = (repo: BackupRepo, { db, a, signal }: Run): Promise<boolean> =>
	openRepo(repo, { db, agent: a }, signal).then(
		() => true,
		() => false
	);

export type BackupWriter = ReturnType<typeof backupWriter>;

/** Writes the parts of the backup recorded as `summary` to `repo`. */
export function backupWriter(repo: BackupRepo, run: Run, summary: BackupRunRow) {
	const { db, a, emit, signal, trigger } = run;
	const unlimited = { timeoutMs: UNLIMITED_MS, signal };
	const owner = ownerTag(db);
	// unlike any other of this server and of another one that shares the repository
	const set = `${serverOf([owner])}-${Date.parse(summary.startedAt)}`;
	const origin = [owner, `${SET_TAG_PREFIX}${set}`];
	const parts: BackupPart[] = [];
	/** Warnings about something else than what was saved. */
	const besides = new Set<BackupPart>();
	let setFiles: string | null = null;
	const failedLabels = () => parts.filter((p) => p.status === 'failed').map((p) => p.label);
	/** What is not saved as it is on the server: what a restore that replaces it must not begin with. */
	const unsoundLabels = () =>
		parts.flatMap((p) =>
			p.status === 'failed'
				? [p.label]
				: p.status === 'warning' && !besides.has(p)
					? [`${p.label}: incomplete`]
					: []
		);
	/** A part of the outcome that is no snapshot: something missing, or not as it should be. */
	const mark = (label: MarkLabel, status: BackupPart['status'], beside = false): void => {
		const at = run.now().toISOString();
		const part: BackupPart = { label, status, startedAt: at, finishedAt: at };
		parts.push(part);
		if (beside) besides.add(part);
	};
	/**
	 * Written down as the backup goes, as one that did not end: when it is stopped, or the panel
	 * ends, its parts are known for what they are, and retention lets them go once a later backup
	 * is there. Audit 2026-12-23: they were written down at the very end only; a backup cut before
	 * that looked like one whose list was lost, which is kept for ever, with every snapshot near it.
	 */
	const noteSet = () => {
		const rows = db
			.select({ kind: backupRun.kind, snapshotId: backupRun.snapshotId })
			.from(backupRun)
			.where(eq(backupRun.parentId, summary.id))
			.all();
		const files = rows.find((r) => r.kind === 'files' && r.snapshotId)?.snapshotId;
		if (!files) return;
		setFiles = files;
		recordSet(
			repo.id,
			files,
			rows.flatMap((r) => (r.kind !== 'files' && r.snapshotId ? [r.snapshotId] : [])),
			'failed',
			db
		);
	};
	/**
	 * Which snapshots make this backup, as a snapshot in the repository: a server without this
	 * panel's records (a move, a lost panel) still puts the right parts together. Tried twice; a
	 * backup without it is not whole (its parts could be put together wrongly elsewhere), so the
	 * retention that would push older backups out does not run.
	 */
	const writeManifest = async () => {
		const rows = db
			.select({ kind: backupRun.kind, snapshotId: backupRun.snapshotId })
			.from(backupRun)
			.where(eq(backupRun.parentId, summary.id))
			.all();
		const files = rows.find((r) => r.kind === 'files' && r.snapshotId)?.snapshotId;
		const startedAt = run.now().toISOString();
		const failed = () =>
			parts.push({
				label: partLabel.partsList(),
				status: 'failed',
				startedAt,
				finishedAt: run.now().toISOString()
			});
		// without a file snapshot nothing names the backup: it is not whole
		if (!files) {
			emit('list of parts not written: no file snapshot');
			return void failed();
		}
		// kept apart from the run history: clearing it does not break the backup into pieces
		setFiles = files;
		recordSet(
			repo.id,
			files,
			rows.flatMap((r) => (r.kind !== 'files' && r.snapshotId ? [r.snapshotId] : [])),
			null,
			db
		);
		const outcome = backupOutcome(parts);
		const whole = outcome === 'ok' || outcome === 'warning';
		// what a restore can read back: one it could not is not written
		let text: string;
		try {
			text = manifestText(
				files,
				rows.flatMap((r) => (r.kind !== 'files' && r.snapshotId ? [r.snapshotId] : [])),
				outcome
			);
		} catch (e) {
			emit(`list of parts not written: ${message(e)}`);
			return void failed();
		}
		for (let i = 0; i < 2; i++) {
			signal.throwIfAborted();
			try {
				const r = await a.call(
					'restic.backup',
					{
						repo: getRepo(repo.id, db)?.spec ?? repo.spec,
						paths: [],
						exclude: [],
						tags: [MANIFEST_TAG, ...(whole ? [] : [INCOMPLETE_TAG]), ...origin],
						stdinText: text,
						stdinFilename: manifestFile(files)
					},
					unlimited
				);
				// no snapshot, or one restic warned about: not a list a restore can count on
				if (!r.snapshotId) throw new Error('restic made no snapshot');
				if (r.warnings.length) throw new Error(r.warnings.join('; '));
				return void emit(`list of parts: snapshot ${r.snapshotId.slice(0, 8)}`);
			} catch (e) {
				emit(`list of parts not written: ${message(e)}`);
			}
		}
		signal.throwIfAborted();
		failed();
	};
	const attempt = async (
		kind: string,
		label: string,
		params: Pick<OpParams<'restic.backup'>, 'paths' | 'exclude' | 'tags'> &
			Partial<OpParams<'restic.backup'>>,
		{
			files = false,
			inconsistent = false,
			notes = [],
			sound = false,
			parent = null,
			ready
		}: {
			files?: boolean;
			inconsistent?: boolean;
			notes?: readonly string[];
			/** A warning of this part is no reason against what the backup is made for. */
			sound?: boolean;
			/** What was read just before, while the apps ran. */
			parent?: string | null;
			/** Asked first; what it throws is why this part failed. */
			ready?: () => Promise<void>;
		} = {}
	): Promise<boolean> => {
		const startedAt = run.now().toISOString();
		/** restic had nothing to say but that files went while it read. */
		let onlyGone = false;
		try {
			const of = { ...run, parentId: summary.id };
			const { status } = await recorded(of, repo.id, kind, trigger, async () => {
				// also finds out at once that the disk or server is away, before anything is read
				if (files) await openRepo(repo, { db, agent: a }, signal);
				await ready?.();
				emit(`${label}: ${params.paths.join(' ') || 'dump'}`);
				const r = await a.call(
					'restic.backup',
					{
						repo: getRepo(repo.id, db)?.spec ?? repo.spec,
						stdinCommand: undefined,
						stdinEnv: undefined,
						stdinFilename: undefined,
						host: undefined,
						...params,
						...(parent ? { parent } : {}),
						tags: [...params.tags, ...origin]
					},
					{ ...unlimited, onEvent: progressLines(emit) }
				);
				// restic answered without a snapshot; such a part saved nothing a restore can take
				if (!r.snapshotId) throw new Error('restic made no snapshot');
				// (the list of the agent ends at 200: what came after is not known)
				onlyGone = r.warnings.length < 200 && r.warnings.every((w) => GONE.test(w));
				const warnings = [...notes, ...r.warnings];
				for (const w of warnings.slice(0, 20)) emit(`  warning: ${w}`);
				emit(
					`${label}: snapshot ${r.snapshotId?.slice(0, 8) ?? '-'} (${r.totalFilesProcessed} files, ${formatBytes(r.totalBytesProcessed)}, ${formatBytes(r.dataAdded)} new)`
				);
				if (inconsistent) emit(`${label}: copy of live database files; it may not be consistent`);
				return {
					result: r,
					record: {
						status: warnings.length || inconsistent ? 'warning' : 'ok',
						snapshotId: r.snapshotId,
						bytes: r.totalBytesProcessed,
						files: params.stdinCommand ? 1 : r.totalFilesProcessed,
						log: [
							...(inconsistent
								? ['copy of live database files (no dump): it may not be consistent']
								: []),
							`new ${r.filesNew}, changed ${r.filesChanged}, unchanged ${r.filesUnmodified}, added ${r.dataAdded} bytes`,
							...warnings.slice(0, 5)
						].join('\n')
					}
				};
			});
			const part: BackupPart = {
				label,
				status: status === 'warning' ? 'warning' : 'ok',
				startedAt,
				finishedAt: run.now().toISOString(),
				...(inconsistent ? { inconsistent } : {})
			};
			parts.push(part);
			// what an app deletes while it is read is in no backup of the moment after either. Only for
			// the update of an app: a restore replaces what is there now, whatever this holds
			if (run.policy.forgivesOthers && onlyGone && (sound || (notes.length === 0 && !inconsistent)))
				besides.add(part);
			noteSet();
			return true;
		} catch (e) {
			emit(`${label} failed: ${message(e)}`);
			parts.push({ label, status: 'failed', startedAt, finishedAt: run.now().toISOString() });
			signal.throwIfAborted();
			// nothing else can be written to a repository that does not open
			if (files && !(await reachable(repo, run))) throw new Unreachable(failedLabels());
			return false;
		}
	};

	return {
		parts,
		mark,
		attempt,
		writeManifest,
		failedLabels,
		unsoundLabels,
		/** The file snapshot the backup is known by, once there is one. */
		filesId: (): string | null => setFiles
	};
}
