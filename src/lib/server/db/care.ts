// Nightly care of the panel's SQLite file, so it stays small and fast however long the panel
// runs: the write-ahead log is folded back and truncated, free pages left by prunes are handed
// back to the disk a slice at a time, and once a week a quick integrity check runs (a failure is
// a critical alert). The first night turns on incremental vacuum with one full VACUUM, only while
// the file is small enough for that to be quick.
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { Db } from './index.js';
import { fire, resolve } from '#lib/server/notify/events.js';

/** Free pages are given back once they are this share of the file (and at least FREE_MIN). */
const FREE_SHARE = 0.2;
const FREE_MIN = 1_000;
/** Pages per incremental vacuum step; other work runs between steps. */
const VACUUM_STEP = 1_000;
/** A full VACUUM (to turn on incremental vacuum) only below this size: it rewrites the file. */
export const FULL_VACUUM_MAX_BYTES = 256 * 1024 * 1024;

export type DbCare = {
	/** Pages folded back from the write-ahead log. */
	checkpointed: number;
	/** Incremental vacuum was turned on tonight (one full VACUUM). */
	converted: boolean;
	/** Free pages handed back to the disk. */
	freed: number;
	/** The weekly check's answer: 'ok', the problems found, or null when it did not run. */
	check: string | null;
};

const num = (db: Db, pragma: string): number => Number(db.$client.pragma(pragma, { simple: true }));

export async function careForDb(db: Db, now = new Date(), freeMin = FREE_MIN): Promise<DbCare> {
	const wal = db.$client.pragma('wal_checkpoint(TRUNCATE)') as { checkpointed: number }[];
	const out: DbCare = {
		checkpointed: Math.max(0, wal[0]?.checkpointed ?? 0),
		converted: false,
		freed: 0,
		check: null
	};
	const size = num(db, 'page_count') * num(db, 'page_size');
	// 0 none, 1 full, 2 incremental
	if (num(db, 'auto_vacuum') !== 2 && size <= FULL_VACUUM_MAX_BYTES) {
		db.$client.pragma('auto_vacuum = INCREMENTAL');
		db.$client.exec('VACUUM');
		out.converted = true;
	}
	if (num(db, 'auto_vacuum') === 2) {
		const free = num(db, 'freelist_count');
		if (free >= Math.max(freeMin, num(db, 'page_count') * FREE_SHARE))
			for (let left = free; left > 0;) {
				db.$client.pragma(`incremental_vacuum(${VACUUM_STEP})`);
				const after = num(db, 'freelist_count');
				out.freed += left - after;
				if (after >= left) break;
				left = after;
				await nextTurn();
			}
	}
	if (now.getDay() === 0) {
		const rows = db.$client.pragma('quick_check') as { quick_check: string }[];
		const problems = rows.map((r) => r.quick_check).filter((r) => r !== 'ok');
		out.check = problems.length === 0 ? 'ok' : problems.slice(0, 5).join('; ');
		if (problems.length === 0)
			resolve('db.integrity', 'panel', { title: 'Panel database passed its check' }, { db });
		else
			fire(
				'db.integrity',
				'panel',
				{
					severity: 'critical',
					title: 'Panel database failed its integrity check',
					body: `${out.check}. Restore the panel from a backup (Backups › Restore).`,
					data: { problems: problems.slice(0, 20) }
				},
				{ db }
			);
	}
	return out;
}
