// Going back to any moment: a database that is to keep every change writes a log of them, and the
// panel takes a copy of the whole now and then. What is kept reaches back as many days as were asked
// for; older copies, and the log before the oldest one, go after every new copy.
import { basename } from 'node:path';
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm';
import * as m from '#lib/paraglide/messages.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { containerNamed, answers, recreateContainer } from '#lib/server/databases/containers.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { LOG_DIR } from '#lib/server/databases/engines/rewind-parts.js';
import type { Command, DatabaseRewind } from '#lib/server/databases/engines/types.js';
import {
	baseJobKind,
	databaseJob,
	DatabaseBusyError,
	updateJobKind,
	claimDatabase,
	type DatabaseHold
} from '#lib/server/databases/holds.js';
import { baseFolder, logFolder, rewindFolder } from '#lib/server/databases/rewind-files.js';
import { getDatabase, listDatabases, secretsOf } from '#lib/server/databases/rows.js';
import { DUMP_STALL_MS } from '#lib/server/databases/standstill.js';
import type { BaseRow, DatabaseRow } from '#lib/server/databases/types.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { database, dbBase } from '#lib/server/db/schema.js';
import { follow, type Job } from '#lib/server/platform/jobs.js';
import { removeGone } from '#lib/server/platform/remove-files.js';
import { noSpaceText } from '#lib/server/platform/room.js';
import { schedule } from '#lib/server/platform/scheduler.js';
import { notThere, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { lacking } from '#lib/shared/disk-room.js';
import { errMessage } from '#lib/shared/error-message.js';
import { REWIND_DIR } from '#lib/shared/paths.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** Between two looks at the databases (`registerRewinds`). */
const LOOK_MS = 10 * 60_000;

export type RewindDeps = {
	db?: Db;
	agent?: AgentLike;
	waitMs?: number;
	now?: () => Date;
	room?: typeof lacking;
};
type Work = { db: Db; a: AgentLike; row: DatabaseRow; emit: (line: string) => void; now: Date };

/** How its engine goes back to a moment; throws for one that cannot. */
export function rewindOf(row: Pick<DatabaseRow, 'engine'>): DatabaseRewind {
	const { rewind } = engineOf(row);
	if (!rewind) throw new Error(m.rewind_error_engine());
	return rewind;
}

/** How many read the copies and the log of a database right now, to put it back: these stay. */
const readers = new Map<string, number>();
/** Runs `work` while nothing removes a copy or a log of this database. */
export async function whileRead<T>(id: string, work: () => Promise<T>): Promise<T> {
	readers.set(id, (readers.get(id) ?? 0) + 1);
	try {
		return await work();
	} finally {
		const left = (readers.get(id) ?? 1) - 1;
		if (left > 0) readers.set(id, left);
		else readers.delete(id);
	}
}

/** Runs a command in a container and gives the lines it wrote; what it says of an error is the error. */
export async function runIn(
	a: AgentLike,
	container: string,
	label: string,
	{ cmd, env }: Command,
	files: { stdoutFile?: string; stdinFile?: string; grows?: boolean } = {},
	timeoutMs = UNLIMITED_MS
): Promise<{ lines: string[]; bytes: number }> {
	const lines: string[] = [];
	const said: string[] = [];
	const r = await a.call(
		'docker.exec',
		{
			...{ id: container, cmd, env, timeoutMs, ...files },
			...(files.stdinFile ? { gunzip: true } : {}),
			...(files.stdinFile || files.stdoutFile ? { stallMs: DUMP_STALL_MS } : {})
		},
		{
			timeoutMs: timeoutMs === UNLIMITED_MS ? timeoutMs : timeoutMs + 20_000,
			onEvent: (e, d) => {
				if (e !== 'log') return;
				const { line, stream } = d as { line: string; stream: string };
				(stream === 'err' ? said : lines).push(line);
			}
		}
	);
	if (r.exitCode !== 0)
		throw new Error(`${label}: ${[...said.slice(-15), `exited with ${r.exitCode}`].join('\n')}`);
	return { lines, bytes: r.bytes };
}

export const listBases = (id: string, db: Db = getDb()): BaseRow[] =>
	db.select().from(dbBase).where(eq(dbBase.databaseId, id)).orderBy(asc(dbBase.id)).all();
const whole = (b: BaseRow): b is BaseRow & { finishedAt: string } =>
	b.status === 'ok' && b.finishedAt !== null;

/** The copy the log is played on to get to this moment: the newest one that ended before it. */
export const baseFor = (bases: readonly BaseRow[], at: Date): BaseRow | null =>
	bases
		.filter(whole)
		.filter((b) => Date.parse(b.finishedAt) <= at.getTime())
		.filter((b) => b.closedAt === null || Date.parse(b.closedAt) >= at.getTime())
		.at(-1) ?? null;

/** A copy every day, or four of them in the time it has to reach back: playing a log takes long. */
const everyMs = (days: number): number => Math.max(1, days / 4) * DAY;

/**
 * Whether a copy has to be taken now: there is none of this volume, of these names or of this image,
 * or the newest is old enough; that one waits for the night, for a day at most.
 */
export function baseDue(
	row: Pick<DatabaseRow, 'volume' | 'dbName' | 'dbUser' | 'rewindDays'>,
	bases: readonly BaseRow[],
	imageId: string | undefined,
	now: Date
): boolean {
	const last = bases.at(-1);
	// one that failed is tried again an hour later
	if (last?.status === 'failed' && now.getTime() - Date.parse(last.startedAt) < HOUR) return false;
	const own = bases
		.filter((b) => whole(b) && b.volume === row.volume && b.closedAt === null)
		.at(-1);
	if (!own || own.dbName !== row.dbName || own.dbUser !== row.dbUser) return true;
	if (imageId && own.imageId && own.imageId !== imageId) return true;
	const late = now.getTime() - Date.parse(own.startedAt) - everyMs(row.rewindDays ?? 1);
	return late >= DAY || (late >= 0 && now.getHours() < 6);
}

/** What is not needed any more: see the head of this file. `tight`: only the newest copy stays. */
export function basesToDrop(
	bases: readonly BaseRow[],
	days: number,
	now: Date,
	tight = false
): BaseRow[] {
	const good = bases.filter(whole);
	const from = now.getTime() - (tight ? 0 : days * DAY);
	const first = good.findLastIndex((b) => Date.parse(b.finishedAt) <= from);
	return good.slice(0, Math.max(first, 0));
}

const forget = (db: Db, bases: readonly BaseRow[]): void =>
	void db
		.delete(dbBase)
		.where(
			inArray(
				dbBase.id,
				bases.map((b) => b.id)
			)
		)
		.run();

/** The files of the copies. A panel whose records came back from a backup names some that are not there: they go. */
async function filesOf({ db, a, row }: Pick<Work, 'db' | 'a' | 'row'>): Promise<Set<string>> {
	const files = await a
		.call('fs.list', { path: baseFolder(row.id), hidden: true }, { timeoutMs: 60_000 })
		.then((l) => new Set(l.entries.map((e) => e.name)))
		.catch((e: unknown) => {
			if (notThere(e)) return new Set<string>();
			throw e;
		});
	const gone = listBases(row.id, db).filter((b) => whole(b) && !files.has(basename(b.path)));
	if (gone.length) forget(db, gone);
	return files;
}

async function prune(w: Work, tight = false): Promise<void> {
	const { db, a, row, now, emit } = w;
	if (readers.has(row.id)) return;
	const folder = baseFolder(row.id);
	const files = await filesOf(w);
	const all = listBases(row.id, db);
	const drop = basesToDrop(all, row.rewindDays ?? 1, now, tight);
	for (const b of drop) await removeGone(a, b.path, { recursive: false });
	if (drop.length) {
		forget(db, drop);
		emit(`== ${drop.length} older copies removed`);
	}
	const kept = all.filter((b) => !drop.includes(b));
	const names = new Set(kept.map((b) => basename(b.path)));
	// what a panel that ended in the middle of a copy left
	for (const name of files)
		if (!names.has(name)) await removeGone(a, `${folder}/${name}`, { recursive: false });
	const logs = await a.call(
		'fs.list',
		{ path: `${rewindFolder(row.id)}/log`, hidden: true },
		{ timeoutMs: 60_000 }
	);
	for (const { name } of logs.entries)
		if (name !== row.volume && !kept.some((b) => b.volume === name))
			await removeGone(a, logFolder({ id: row.id, volume: name }), { recursive: true });
	const oldest = kept.find((b) => whole(b) && b.volume === row.volume);
	if (oldest)
		await runIn(
			a,
			row.containerName,
			'remove the old log',
			rewindOf(row).purge(new Date(oldest.startedAt), secretsOf(row), now)
		);
}

/** Since when nothing was logged: the last write it told of, or the look before this one. */
const gapSince = (said: string, now: Date): string => {
	const last = Number(/\blast written: (\d+)$/m.exec(said)?.[1] ?? NaN) * 1000;
	return new Date(last <= now.getTime() ? last : now.getTime() - LOOK_MS).toISOString();
};

const hasLog = (mounts: readonly { source: string; destination: string }[], row: DatabaseRow) =>
	mounts.some((x) => x.destination === LOG_DIR && x.source === logFolder(row));

/**
 * Everything until now is in closed files of the log. One that was started a moment ago (its
 * settings were changed) takes no questions yet: it is waited for.
 */
export async function closeLog(a: AgentLike, row: DatabaseRow, waitMs?: number): Promise<void> {
	await answers(row, a, waitMs);
	await runIn(a, row.containerName, 'close the log', rewindOf(row).mark(row, secretsOf(row)));
}

/** Takes a copy of the whole, written down from its start; the file of one that fails is removed. */
export async function takeBase(w: Omit<Work, 'now'>, deps: RewindDeps = {}): Promise<void> {
	const { db, a, row, emit } = w;
	const clock = deps.now ?? (() => new Date());
	const rewind = rewindOf(row);
	const secrets = secretsOf(row);
	const c = await a.call(
		'docker.container.inspect',
		{ id: row.containerName },
		{ timeoutMs: 20_000 }
	);
	if (!hasLog(c.mounts, row)) throw new Error(m.rewind_error_no_log());
	// nobody takes a copy of this database beside this one: those that did not end never will
	db.delete(dbBase)
		.where(and(eq(dbBase.databaseId, row.id), ne(dbBase.status, 'ok')))
		.run();
	const short = () => (deps.room ?? lacking)([REWIND_DIR]);
	if (await short()) {
		await prune({ ...w, now: clock() }, true);
		const still = await short();
		if (still) throw new Error(noSpaceText(still));
	}
	const { ext, ...base } = rewind.base(row, secrets);
	const at = clock().toISOString();
	// never the file of another copy, two of one second included
	const number = (listBases(row.id, db).at(-1)?.id ?? 0) + 1;
	const path = `${baseFolder(row.id)}/${at.replace(/[-:]|\.\d+/g, '')}-${number}.${ext}`;
	const { id } = db
		.insert(dbBase)
		.values({
			databaseId: row.id,
			volume: row.volume,
			image: row.image,
			imageId: c.imageId ?? null,
			dbName: row.dbName,
			dbUser: row.dbUser,
			path,
			status: 'running',
			startedAt: at
		})
		.returning({ id: dbBase.id })
		.get();
	const end = (set: Partial<BaseRow>): void =>
		void db
			.update(dbBase)
			.set({ ...set, finishedAt: clock().toISOString() })
			.where(eq(dbBase.id, id))
			.run();
	try {
		emit('== a copy of the whole database');
		await closeLog(a, row, deps.waitMs);
		const r = await runIn(a, row.containerName, 'copy', base, { stdoutFile: path });
		end({ status: 'ok', size: r.bytes });
		emit(`== done (${r.bytes} bytes)`);
	} catch (e) {
		end({ status: 'failed', error: errMessage(e) });
		await removeGone(a, path, { recursive: false }).catch(() => undefined);
		throw e;
	}
	await prune({ ...w, now: clock() });
}

/** A copy by itself, as a job. */
export function baseJob(row: DatabaseRow, deps: RewindDeps = {}): Job {
	const work = { db: deps.db ?? getDb(), a: deps.agent ?? agent, row };
	return databaseJob(
		row.id,
		'shared',
		baseJobKind(row.id),
		async (emit) => {
			await takeBase({ ...work, emit }, deps);
			return { ok: true };
		},
		{ exclusive: true }
	);
}

/** One that is turned off keeps nothing. The records go last: they name what is still to remove. */
async function clearOff(db: Db, a: AgentLike, id: string): Promise<void> {
	await removeGone(a, rewindFolder(id), { recursive: true });
	db.delete(dbBase).where(eq(dbBase.databaseId, id)).run();
}

const setDays = (db: Db, id: string, rewindDays: number | null): void =>
	void db
		.update(database)
		.set({ rewindDays, updatedAt: new Date().toISOString() })
		.where(eq(database.id, id))
		.run();

/**
 * Turns it on or off: the container is made again with its log, or without, and the first copy is
 * taken. Only another number of days needs neither.
 */
export function setRewind(row: DatabaseRow, days: number | null, deps: RewindDeps = {}): Job {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	return databaseJob(
		row.id,
		'alone',
		updateJobKind(row.id),
		async (emit) => {
			const next = { ...row, rewindDays: days };
			const work = { db, a, row: next, emit };
			// asked for twice: nothing is to be made again, and no app is cut off
			if (days === null && (getDatabase(row.id, db) ?? row).rewindDays === null)
				return { ok: true };
			if (days !== null && row.rewindDays !== null) {
				setDays(db, row.id, days);
				await prune({ ...work, now: (deps.now ?? (() => new Date()))() });
				return { ok: true };
			}
			const c = await containerNamed(a, row.containerName);
			if (c?.state !== 'running') throw new Error(m.rewind_error_stopped());
			if (days !== null)
				await runIn(a, row.containerName, 'able', { cmd: rewindOf(row).able, env: [] }).catch(
					(e: unknown) => {
						throw new Error(m.rewind_error_image({ image: row.image }), { cause: e });
					}
				);
			// what a cut "off" left knows nothing of the time without a log
			if (days !== null) await clearOff(db, a, row.id);
			// turned on, the record comes first: a log that grows while the panel says "off" has nobody
			if (days !== null) setDays(db, row.id, days);
			try {
				await recreateContainer({ db, a, row, secrets: secretsOf(row), emit }, { next });
			} catch (e) {
				setDays(db, row.id, row.rewindDays);
				throw e;
			}
			// from here on the container is the new one: the record says so, whatever comes next
			if (days === null) {
				setDays(db, row.id, null);
				await clearOff(db, a, row.id);
			}
			emit('== waiting until it answers');
			if (!(await answers(row, a, deps.waitMs)))
				throw new Error(`${row.name} started but does not answer; see the log of its container`);
			if (days !== null) await takeBase(work, deps);
			emit('== done');
			return { ok: true };
		},
		{ exclusive: true }
	);
}

/** Runs `work` while the database is held; throws `DatabaseBusyError` when somebody else has it. */
async function holding(id: string, how: DatabaseHold, work: () => Promise<void>): Promise<void> {
	const release = claimDatabase(id, how);
	try {
		await work();
	} finally {
		release();
	}
}

/** One look at a database: its log is being written, and a copy is taken when one is due. */
async function tend(row: DatabaseRow, deps: RewindDeps): Promise<void> {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	const now = (deps.now ?? (() => new Date()))();
	// it got another volume without the panel's own move (a restore, a record put right)
	db.update(dbBase)
		.set({ closedAt: now.toISOString() })
		.where(
			and(eq(dbBase.databaseId, row.id), ne(dbBase.volume, row.volume), isNull(dbBase.closedAt))
		)
		.run();
	const c = await containerNamed(a, row.containerName);
	if (c?.state !== 'running') return;
	if (!hasLog(c.mounts, row)) throw new Error(m.rewind_error_no_log());
	const { watch, logGap } = rewindOf(row);
	if (watch)
		await runIn(a, row.containerName, 'log', watch(row, secretsOf(row)), {}, 60_000).catch(
			(e: unknown) => {
				// what was changed since is in no log: a later moment needs a copy from after that
				if (logGap && errMessage(e).endsWith(`exited with ${logGap}`))
					db.update(dbBase)
						.set({ closedAt: gapSince(errMessage(e), now) })
						.where(and(eq(dbBase.databaseId, row.id), isNull(dbBase.closedAt)))
						.run();
				throw e;
			}
		);
	await filesOf({ db, a, row });
	// the log grows between two copies as well: older days make room before the disk is full
	if (await (deps.room ?? lacking)([REWIND_DIR]))
		await holding(row.id, 'shared', () => prune({ db, a, row, now, emit: () => undefined }, true));
	const bases = listBases(row.id, db);
	if (baseDue(row, bases, c.imageId, now)) await follow(baseJob(row, deps), () => undefined);
	// every look until the next try says it again: a look without trouble would end the count that
	// leads to a notification
	else if (bases.at(-1)?.status === 'failed') throw new Error(bases.at(-1)?.error ?? 'copy');
}

/** Every database that keeps its changes, one after the other; names those with a problem. */
export async function tendRewinds(deps: RewindDeps = {}): Promise<void> {
	const failed: string[] = [];
	const db = deps.db ?? getDb();
	for (const { id, name } of listDatabases(db)) {
		// read again: a copy of the one before may have taken hours
		const row = getDatabase(id, db);
		if (!row) continue;
		const off = row.rewindDays === null;
		// turned off by a panel that ended in the middle of it
		if (off && (readers.has(id) || !listBases(id, db).length)) continue;
		const clear = () => holding(id, 'alone', () => clearOff(db, deps.agent ?? agent, id));
		await (off ? clear() : tend(row, deps)).catch((e: unknown) => {
			if (!(e instanceof DatabaseBusyError)) failed.push(`${name}: ${errMessage(e)}`);
		});
	}
	if (failed.length) throw new Error(failed.join('; '));
}

export const registerRewinds = (): void =>
	schedule('databases.rewind', '*/10 * * * *', () => tendRewinds(), { light: true });

export type RewindView = {
	/** Null: turned off. */
	days: number | null;
	/** The earliest moment it can go back to; null before the first copy. */
	from: string | null;
	bytes: number | null;
	last: { at: string; status: BaseRow['status']; error: string | null } | null;
};

/** What its page shows; null for an engine that cannot do it. */
export async function rewindView(
	row: DatabaseRow,
	{ db = getDb(), agent: a = agent }: RewindDeps = {}
): Promise<RewindView | null> {
	if (!engineOf(row).rewind) return null;
	if (row.rewindDays === null) return { days: null, from: null, bytes: null, last: null };
	const bases = listBases(row.id, db);
	const last = bases.at(-1);
	const du = await a
		.call('fs.du', { path: rewindFolder(row.id), files: false }, { timeoutMs: 15_000 })
		.catch((e: unknown) => (notThere(e) ? { bytes: 0 } : null));
	return {
		days: row.rewindDays,
		from: bases.find(whole)?.finishedAt ?? null,
		bytes: du?.bytes ?? null,
		last: last
			? { at: last.finishedAt ?? last.startedAt, status: last.status, error: last.error }
			: null
	};
}
