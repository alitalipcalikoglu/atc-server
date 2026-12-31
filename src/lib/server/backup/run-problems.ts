// What went wrong in a backup, part by part, read from what its record and those of its parts say:
// the labels of what is missing (`part-labels.ts`), and the lines restic wrote.
import { and, asc, eq, ne } from 'drizzle-orm';
import type { RunProblem, RunProblemCode } from '#lib/backups.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { backupRun } from '#lib/server/db/schema.js';
import { partLabel, readMark } from '#lib/server/backup/part-labels.js';
import { listDatabaseNames } from '#lib/server/databases/rows.js';

/** `warning 2026-… → 2026-…  label` of `partsLog`. */
const PART = /^(warning|failed)\s+\S+ → \S+ {2}(.*)$/;
/** What `inconsistent` adds to the label and to the log of the part. */
const LIVE_LABEL = / \(copy of live database files, may be inconsistent\)$/;
const LIVE_LINE = /^copy of live database files/;
const COUNTS = /^new \d+, changed \d+, unchanged \d+, added \d+ bytes$/;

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
				: label === `docker ${id}` ||
						label.startsWith(`docker ${id}/`) ||
						label === partLabel.image(id);
		});
		return at < 0 ? undefined : left.splice(at, 1)[0];
	};
	return log.split('\n').flatMap((line): RunProblem[] => {
		const [, status, text] = PART.exec(line) ?? [];
		if (!status) return [];
		const failed = status === 'failed';
		const label = text.replace(LIVE_LABEL, '');
		const mark = readMark(text);
		// an image is a part with a record of its own: why it was not saved stands there
		const child = mark && mark.code !== 'image' ? undefined : childOf(label, status);
		const detail = (failed ? [child?.error ?? ''] : (child?.log ?? '').split('\n')).filter(
			(l) => l.trim() && !COUNTS.test(l) && !LIVE_LINE.test(l)
		);
		if (mark) return [{ ...mark, failed, detail }];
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
