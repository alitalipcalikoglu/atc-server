// Care of the panel's SQLite file, so it stays small and fast however long the panel runs. Nightly:
// the write-ahead log is folded back and truncated, free pages left by prunes are handed back to the
// disk a slice at a time, and once a week a quick integrity check runs (a failure is a critical
// alert). Incremental vacuum is turned on once, with one full VACUUM, when the panel starts: before it
// serves a request, so the rewrite holds nobody up. Every step is timed: the longest time a step held
// the panel's event loop is kept for the Server page; the integrity check runs on its own thread with
// its own read-only connection and holds nothing up at all.
import { createRequire } from 'node:module';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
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
	/** Free pages handed back to the disk. */
	freed: number;
	/** The weekly check's answer: 'ok', the problems found, or null when it did not run. */
	check: string | null;
	/** How long each step took, in ms; the first two held the event loop, the check did not. */
	ms: { checkpoint: number; vacuumStepMax: number; check: number | null };
};

const num = (db: Db, pragma: string): number => Number(db.$client.pragma(pragma, { simple: true }));

const timed = <T>(fn: () => T): [T, number] => {
	const t = performance.now();
	const value = fn();
	return [value, Math.round((performance.now() - t) * 10) / 10];
};

/**
 * Turns on incremental vacuum (one full VACUUM) on a file still without it, small enough to rewrite
 * quickly. Called when the panel starts, before it serves requests; the time it took, or null.
 */
export function turnOnIncrementalVacuum(db: Db): number | null {
	if (num(db, 'auto_vacuum') === 2) return null;
	if (num(db, 'page_count') * num(db, 'page_size') > FULL_VACUUM_MAX_BYTES) return null;
	const [, ms] = timed(() => {
		db.$client.pragma('auto_vacuum = INCREMENTAL');
		db.$client.exec('VACUUM');
	});
	return ms;
}

/** `PRAGMA quick_check` on a thread of its own with a read-only connection: the panel goes on. */
export function quickCheckAside(file: string): Promise<string[]> {
	const sqlite = createRequire(import.meta.url).resolve('better-sqlite3');
	const code = `
		const { parentPort, workerData } = require('node:worker_threads');
		const Database = require(workerData.sqlite);
		const db = new Database(workerData.file, { readonly: true, fileMustExist: true });
		try {
			parentPort.postMessage(db.pragma('quick_check').map((r) => r.quick_check));
		} finally {
			db.close();
		}`;
	return new Promise((done, fail) => {
		const w = new Worker(code, { eval: true, workerData: { sqlite, file } });
		w.once('message', (rows: string[]) => done(rows));
		w.once('error', fail);
		w.once('exit', (c) => {
			if (c !== 0) fail(new Error(`quick_check thread ended with ${c}`));
		});
	});
}

export async function careForDb(db: Db, now = new Date(), freeMin = FREE_MIN): Promise<DbCare> {
	const [wal, checkpointMs] = timed(
		() => db.$client.pragma('wal_checkpoint(TRUNCATE)') as { checkpointed: number }[]
	);
	const out: DbCare = {
		checkpointed: Math.max(0, wal[0]?.checkpointed ?? 0),
		freed: 0,
		check: null,
		ms: { checkpoint: checkpointMs, vacuumStepMax: 0, check: null }
	};
	if (num(db, 'auto_vacuum') === 2) {
		const free = num(db, 'freelist_count');
		if (free >= Math.max(freeMin, num(db, 'page_count') * FREE_SHARE))
			for (let left = free; left > 0;) {
				const [, stepMs] = timed(() => db.$client.pragma(`incremental_vacuum(${VACUUM_STEP})`));
				out.ms.vacuumStepMax = Math.max(out.ms.vacuumStepMax, stepMs);
				const after = num(db, 'freelist_count');
				out.freed += left - after;
				if (after >= left) break;
				left = after;
				await nextTurn();
			}
	}
	if (now.getDay() === 0) {
		const t = performance.now();
		const file = db.$client.name;
		// an in-memory database (tests) has no file another connection could open
		const rows =
			file === ':memory:' || file === ''
				? (db.$client.pragma('quick_check') as { quick_check: string }[]).map((r) => r.quick_check)
				: await quickCheckAside(file);
		out.ms.check = Math.round(performance.now() - t);
		const problems = rows.filter((r) => r !== 'ok');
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
