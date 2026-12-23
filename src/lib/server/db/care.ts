// Care of the panel's SQLite file, so it stays small and fast however long the panel runs. Nightly:
// the write-ahead log is folded back and truncated, free pages left by prunes are handed back to the
// disk a slice at a time, and once a week a quick integrity check runs (a failure is a critical
// alert). Incremental vacuum is turned on once, with one full VACUUM, when the panel starts: before it
// serves a request, so the rewrite holds nobody up. Every step is timed: the longest time a step held
// the panel's event loop is kept for the Server page; the write-ahead log and the integrity check are
// worked on by a thread of their own with its own connection and hold nothing up.
import { reservePages } from './reserve.js';
import { lacking } from '#lib/shared/disk-room.js';
import { say } from '#lib/server/notify/text.js';
import { createRequire } from 'node:module';
import { setImmediate as nextTurn, setTimeout as pause } from 'node:timers/promises';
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
	/** Nights in a row in which the log could not be emptied, this one included. */
	busyNights: number;
	/** Free pages handed back to the disk. */
	freed: number;
	/** The weekly check's answer: 'ok', the problems found, or null when it did not run. */
	check: string | null;
	/** How long each step took, in ms; only the vacuum steps held the event loop. */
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

/**
 * Runs `body` with a connection of its own to the file, on a thread of its own: the panel goes on.
 * `body` is the text of a function body with `db` in scope; what it returns is the answer.
 */
function onOwnThread<T>(file: string, body: string, readonly: boolean): Promise<T> {
	const sqlite = createRequire(import.meta.url).resolve('better-sqlite3');
	const code = `
		const { parentPort, workerData } = require('node:worker_threads');
		const Database = require(workerData.sqlite);
		const db = new Database(workerData.file, { readonly: ${readonly}, fileMustExist: true });
		try {
			parentPort.postMessage((() => { ${body} })());
		} finally {
			db.close();
		}`;
	return new Promise((done, fail) => {
		const w = new Worker(code, { eval: true, workerData: { sqlite, file } });
		w.once('message', (value: T) => done(value));
		w.once('error', fail);
		w.once('exit', (c) => {
			if (c !== 0) fail(new Error(`database thread ended with ${c}`));
		});
	});
}

/** `PRAGMA quick_check` beside the panel's work. */
export const quickCheckAside = (file: string): Promise<string[]> =>
	onOwnThread(file, "return db.pragma('quick_check').map((r) => r.quick_check);", true);

/**
 * A consistent copy of the file at `target` (which must not exist), without its free pages, made
 * beside the panel's work. The connection is closed with its page cache: a copy through the panel's
 * own one read the whole file into it and the panel kept that memory (26 MB for a file of 13 MB).
 */
export async function copyAside(db: Db, target: string): Promise<void> {
	const file = db.$client.name;
	if (inMemory(file)) db.$client.prepare('vacuum into ?').run(target);
	else
		await onOwnThread(
			file,
			`db.pragma('cache_size = -512');
			db.prepare('vacuum into ?').run(${JSON.stringify(target)});
			return true;`,
			true
		);
}

type Checkpoint = { busy: number; log: number; checkpointed: number };
/**
 * Folds the write-ahead log back and empties it beside the panel's work. The long part (PASSIVE)
 * holds nobody up; emptying needs a moment without readers and writers, and the writers wait for it,
 * so it only gets a short time and comes back `busy` when somebody was in the way. With `keepLog` the
 * file keeps its length and is written from its start again: on a disk with little left, what it gives
 * back would be gone when the panel needs it next (reserve.ts).
 */
export const checkpointAside = async (file: string, keepLog = false): Promise<Checkpoint> =>
	(
		await onOwnThread<Checkpoint[]>(
			file,
			`db.pragma('busy_timeout = 250');
			db.pragma('wal_checkpoint(PASSIVE)');
			return db.pragma('wal_checkpoint(${keepLog ? 'RESTART' : 'TRUNCATE'})');`,
			false
		)
	)[0];

/** Tries for one night, and the pause between them. */
const CHECKPOINT_TRIES = 5;
/** Nights in a row without an emptied log before it is told: it grows until it is. */
export const BUSY_NIGHTS = 3;

async function emptyLog(db: Db, pauseMs: number): Promise<Checkpoint> {
	const file = db.$client.name;
	if (inMemory(file)) return { busy: 0, log: 0, checkpointed: 0 };
	const keepLog = (await lacking([file])) !== null;
	for (let left = CHECKPOINT_TRIES; ; left--) {
		const r = await checkpointAside(file, keepLog);
		if (!r.busy || left <= 1) return r;
		await pause(pauseMs);
	}
}
/** An in-memory database (tests) has no file another connection could open. */
const inMemory = (file: string): boolean => file === ':memory:' || file === '';

export async function careForDb(
	db: Db,
	now = new Date(),
	{
		freeMin = FREE_MIN,
		busyNights = 0,
		pauseMs = 2_000,
		reserve = inMemory(db.$client.name) ? 0 : reservePages(db)
	}: {
		freeMin?: number;
		/** Nights before this one in which the log could not be emptied. */
		busyNights?: number;
		pauseMs?: number;
		/** Free pages that stay (reserve.ts). */
		reserve?: number;
	} = {}
): Promise<DbCare> {
	const started = performance.now();
	const wal = await emptyLog(db, pauseMs);
	const checkpointMs = Math.round((performance.now() - started) * 10) / 10;
	const nights = wal.busy ? busyNights + 1 : 0;
	if (nights >= BUSY_NIGHTS)
		fire(
			'db.integrity',
			'wal',
			{
				severity: 'warning',
				title: say('db_log_busy'),
				body: say('db_log_busy_body', { nights }),
				data: { pages: wal.log, nights }
			},
			{ db }
		);
	else if (!nights) resolve('db.integrity', 'wal', { title: say('db_log_ok') }, { db });
	const out: DbCare = {
		checkpointed: Math.max(0, wal.checkpointed),
		busyNights: nights,
		freed: 0,
		check: null,
		ms: { checkpoint: checkpointMs, vacuumStepMax: 0, check: null }
	};
	if (num(db, 'auto_vacuum') === 2) {
		// what the panel keeps for a full disk stays (reserve.ts)
		const free = num(db, 'freelist_count') - reserve;
		if (free >= Math.max(freeMin, num(db, 'page_count') * FREE_SHARE))
			for (let left = free; left > 0;) {
				const [, stepMs] = timed(() =>
					db.$client.pragma(`incremental_vacuum(${Math.min(VACUUM_STEP, left)})`)
				);
				out.ms.vacuumStepMax = Math.max(out.ms.vacuumStepMax, stepMs);
				const after = num(db, 'freelist_count') - reserve;
				out.freed += left - after;
				if (after >= left) break;
				left = after;
				await nextTurn();
			}
	}
	if (now.getDay() === 0) {
		const t = performance.now();
		const file = db.$client.name;
		const rows = inMemory(file)
			? (db.$client.pragma('quick_check') as { quick_check: string }[]).map((r) => r.quick_check)
			: await quickCheckAside(file);
		out.ms.check = Math.round(performance.now() - t);
		const problems = rows.filter((r) => r !== 'ok');
		out.check = problems.length === 0 ? 'ok' : problems.slice(0, 5).join('; ');
		if (problems.length === 0) resolve('db.integrity', 'panel', { title: say('db_ok') }, { db });
		else
			fire(
				'db.integrity',
				'panel',
				{
					severity: 'critical',
					title: say('db_broken'),
					body: say('db_broken_body', { problems: out.check }),
					data: { problems: problems.slice(0, 20) }
				},
				{ db }
			);
	}
	return out;
}
