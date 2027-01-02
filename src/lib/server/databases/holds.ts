// The jobs of a managed database, and who holds it while one runs.
import type { JobKind } from '#lib/job-kinds.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { AsyncLocalStorage } from 'node:async_hooks';
import * as m from '#lib/paraglide/messages.js';
import { type Job, startJob } from '#lib/server/platform/jobs.js';

export const dumpJobKind = (id: string): JobKind => `db.dump:${id}`;
export const restoreJobKind = (id: string): JobKind => `db.restore:${id}`;
export const provisionJobKind = (id: string): JobKind => `db.provision:${id}`;
export const updateJobKind = (id: string): JobKind => `db.update:${id}`;
export const baseJobKind = (id: string): JobKind => `db.base:${id}`;
export const passwordJobKind = (id: string): JobKind => `db.password:${id}`;

// A restore, a change of settings, a new password, an update and a removal each stop, replace or
// rewrite the container or what it holds; two of them at once cut each other in the middle (a port
// change recreated the container under a running restore). The job kinds differ, so
// "one job of a kind" never saw it. Every such piece of work holds its database alone; a dump only
// reads and holds it shared (two dumps of one database are still refused by their kind). A job
// started from inside one that holds the database (the dump an update takes first) is part of it.
export type DatabaseHold = 'alone' | 'shared';
export class DatabaseBusyError extends Error {
	constructor() {
		super(m.db_error_busy());
	}
}
const holds = new Map<string, { alone: boolean; shared: number }>();
/** What the work this runs in holds; `over` once that work let go, whatever it started lives on. */
type Held = ReadonlyMap<string, { over: boolean }>;
const insideDatabase = new AsyncLocalStorage<Held>();
const holdsAlready = (id: string): boolean => insideDatabase.getStore()?.get(id)?.over === false;
/** Runs `work` as part of the hold on `id`, which ends with it. */
async function within<T>(id: string, work: () => Promise<T>, release: () => void): Promise<T> {
	const hold = { over: false };
	try {
		return await insideDatabase.run(
			new Map([...(insideDatabase.getStore() ?? []), [id, hold]]),
			work
		);
	} finally {
		hold.over = true;
		release();
	}
}

/** Whether any database is held: by a job, or by what is none (an export, a stop). */
export const databasesHeld = (): boolean => holds.size > 0;

/** Holds the database until the returned release is called; throws DatabaseBusyError otherwise. */
export function claimDatabase(id: string, mode: DatabaseHold): () => void {
	const held = holds.get(id);
	if (held && (held.alone || mode === 'alone')) throw new DatabaseBusyError();
	if (mode === 'alone') holds.set(id, { alone: true, shared: 0 });
	else holds.set(id, { alone: false, shared: (held?.shared ?? 0) + 1 });
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const now = holds.get(id);
		if (!now) return;
		if (now.alone || now.shared <= 1) holds.delete(id);
		else now.shared--;
	};
}

/** Runs `work` with the database held alone: what is no job (start, stop, removal). */
export async function withDatabase<T>(id: string, work: () => Promise<T>): Promise<T> {
	return holdsAlready(id) ? work() : within(id, work, claimDatabase(id, 'alone'));
}

/**
 * Reads a database as a dump does, beside others that only read. Work that changes it (a load, a new
 * password) is waited for: a copy of it half way through would look like a good one.
 */
export async function shareDatabase<T>(
	id: string,
	signal: AbortSignal,
	work: () => Promise<T>,
	{ waitMs = 10 * 60_000, stepMs = 1000 } = {}
): Promise<T> {
	if (holdsAlready(id)) return work();
	const until = performance.now() + waitMs;
	let release: (() => void) | null = null;
	while (!release) {
		try {
			release = claimDatabase(id, 'shared');
		} catch (e) {
			if (performance.now() >= until) throw e;
			await sleep(stepMs);
			signal.throwIfAborted();
		}
	}
	try {
		return await work();
	} finally {
		release();
	}
}

let aloneDone: (id: string) => void = () => undefined;
/** Told when work somebody started on a database (a load, a new version, a password) went well. */
export const onAloneDone = (fn: (id: string) => void): void => {
	aloneDone = fn;
};

/** `startJob` for work on one database, which it holds from now until the job ends. */
export function databaseJob(
	id: string,
	mode: DatabaseHold,
	kind: JobKind,
	run: Parameters<typeof startJob>[1],
	opts?: Parameters<typeof startJob>[2]
): Job {
	if (holdsAlready(id)) return startJob(kind, run, opts);
	const release = claimDatabase(id, mode);
	try {
		const work: typeof run = async (emit, signal) => {
			const result = await run(emit, signal);
			if (mode === 'alone') aloneDone(id);
			return result;
		};
		return startJob(kind, (emit, signal) => within(id, () => work(emit, signal), release), opts);
	} catch (e) {
		release();
		throw e;
	}
}

export const copyJobKind = (id: string): JobKind => `db.copy:${id}`;
