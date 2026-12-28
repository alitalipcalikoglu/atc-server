// What went wrong in a backup, part by part, read from what its record and those of its parts say:
// the labels `backups.ts` and `backup-sources.ts` give to what is missing, and the lines restic wrote.
import { and, asc, eq, ne } from 'drizzle-orm';
import type { RunProblem, RunProblemCode } from '#lib/backups.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { backupRun } from '#lib/server/db/schema.js';
import { listDatabaseNames } from '#lib/server/databases/rows.js';

/** `warning 2026-… → 2026-…  label` of `partsLog`. */
const PART = /^(warning|failed)\s+\S+ → \S+ {2}(.*)$/;
/** What `inconsistent` adds to the label and to the log of the part. */
const LIVE_LABEL = / \(copy of live database files, may be inconsistent\)$/;
const LIVE_LINE = /^copy of live database files/;
const COUNTS = /^new \d+, changed \d+, unchanged \d+, added \d+ bytes$/;

const MARKS: readonly (readonly [RunProblemCode, RegExp])[] = [
	['notStopped', /^db (.+): left running, not stopped again$/],
	['databaseBusy', /^db (.+): busy$/],
	['notStarted', /^start (.+)$/],
	['stopTooLong', /^(stopped apps)$/],
	['settings', /^server settings \((\d+) not read now\)$/],
	['notCovered', /^not in the backup: (.+)$/],
	['docker', /^(docker)$/],
	['volume', /^docker (.+: volume .+)$/],
	['upload', /^upload to the remote disk \((\d+) files/]
];

type Child = Pick<typeof backupRun.$inferSelect, 'kind' | 'status' | 'log' | 'error'>;

export function readProblems(
	log: string,
	children: readonly Child[],
	databases: Readonly<Record<string, string>>
): RunProblem[] {
	const left = [...children];
	/** The record of the part with this label; two of a kind come in their order. */
	const childOf = (label: string, status: string): Child | undefined => {
		const at = left.findIndex(({ kind, status: s }) => {
			if (s !== status) return false;
			if (kind === 'files') return label === 'files';
			const id = kind.slice(kind.indexOf(':') + 1);
			return kind.startsWith('db:')
				? label === `db ${databases[id] ?? id}`
				: label === `docker ${id}` || label.startsWith(`docker ${id}/`);
		});
		return at < 0 ? undefined : left.splice(at, 1)[0];
	};
	return log.split('\n').flatMap((line): RunProblem[] => {
		const [, status, text] = PART.exec(line) ?? [];
		if (!status) return [];
		const failed = status === 'failed';
		for (const [code, known] of MARKS) {
			const name = known.exec(text)?.[1];
			if (name) return [{ code, name, failed, detail: [] }];
		}
		const label = text.replace(LIVE_LABEL, '');
		const child = childOf(label, status);
		const detail = (failed ? [child?.error ?? ''] : (child?.log ?? '').split('\n')).filter(
			(l) => l.trim() && !COUNTS.test(l) && !LIVE_LINE.test(l)
		);
		const code: RunProblemCode = failed
			? 'partFailed'
			: text !== label
				? 'liveCopy'
				: label.startsWith('db ')
					? 'dumpNotes'
					: 'unread';
		return [{ code, name: label.replace(/^(db|docker) /, ''), failed, detail }];
	});
}

export function runProblems(id: number, db: Db = getDb()): RunProblem[] {
	const run = db.select().from(backupRun).where(eq(backupRun.id, id)).get();
	if (!run) return [];
	const children = db
		.select({
			kind: backupRun.kind,
			status: backupRun.status,
			log: backupRun.log,
			error: backupRun.error
		})
		.from(backupRun)
		.where(and(eq(backupRun.parentId, id), ne(backupRun.status, 'ok')))
		.orderBy(asc(backupRun.id))
		.all();
	const names = Object.fromEntries(listDatabaseNames(db).map((d) => [d.id, d.name]));
	return readProblems(run.log, children, names);
}
