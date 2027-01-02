// The side of the server that runs a database another one may take over by itself. The database runs
// while the copy's server or the witness says so (lease.ts); a timer of systemd stops it otherwise,
// also when this panel is down. After a restart of the server it waits for the word as well: by then
// it may be running on the other one.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { eq, isNotNull, or } from 'drizzle-orm';
import { z } from 'zod';
import * as m from '#lib/paraglide/messages.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { answers, containerNamed, recreateContainer } from '#lib/server/databases/containers.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import {
	databaseJob,
	DatabaseBusyError,
	updateJobKind,
	withDatabase
} from '#lib/server/databases/holds.js';
import { closeLog } from '#lib/server/databases/rewind.js';
import { secretsOf } from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { database } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { fire, notify, resolve } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import type { Job } from '#lib/server/platform/jobs.js';
import { dataPathOf, pgMajorOf } from '#lib/databases.js';
import { errMessage } from '#lib/shared/error-message.js';
import { LEASE_MS, OtherGuard, OVER_MS } from './lease.js';

export type GuardDeps = { db?: Db; agent?: AgentLike; waitMs?: number; now?: () => number };

const guardJson = z.object({
	tokenHash: z.string(),
	/** The first word has come: from then on it stops without one. */
	armed: z.boolean()
});
type Guard = z.infer<typeof guardJson>;
export const guardOf = (row: Pick<DatabaseRow, 'guard'>): Guard | null =>
	row.guard ? guardJson.parse(JSON.parse(row.guard)) : null;
const sameToken = (guard: Guard, token: string): boolean =>
	timingSafeEqual(Buffer.from(guard.tokenHash), Buffer.from(hashOf(token)));
const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');
const write = (db: Db, id: string, set: Partial<DatabaseRow>): void =>
	void db.update(database).set(set).where(eq(database.id, id)).run();
const rowOf = (db: Db, id: string): DatabaseRow | undefined =>
	db.select().from(database).where(eq(database.id, id)).get();
const act = (
	a: AgentLike,
	id: string,
	action: 'start' | 'stop',
	timeoutSec = 60
): Promise<unknown> =>
	a.call(
		'docker.container.action',
		{ id, action, timeoutSec },
		{ timeoutMs: (timeoutSec + 30) * 1000 }
	);
const fence = (a: AgentLike, row: DatabaseRow, seconds: number | null): Promise<unknown> =>
	a.call('docker.fence', { name: row.containerName, seconds }, { timeoutMs: 120_000 });

/** Stops it unless it stands still: one that Docker starts again and again would come up later. */
async function halt(a: AgentLike, name: string, timeoutSec: number): Promise<void> {
	const c = await containerNamed(a, name);
	if (c && !['exited', 'created', 'dead'].includes(c.state)) await act(a, name, 'stop', timeoutSec);
}

/** When each database may run until, and the last nonces given out: both of this process. */
const until = new Map<string, number>();
const nonces = new Map<string, { nonce: string; at: number }[]>();
const clock = (deps: GuardDeps): number => (deps.now ?? (() => performance.now()))();
/** Not in its last seconds: the timer may have run out a moment earlier. */
const allowed = (id: string, now: number): boolean => (until.get(id) ?? 0) > now + 10_000;

/** Writes the guard down and makes the container again as it needs it; null: none. */
async function putGuard(
	row: DatabaseRow,
	guard: string | null,
	emit: (line: string) => void,
	deps: GuardDeps
): Promise<void> {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	const on = guard !== null;
	until.delete(row.id);
	nonces.delete(row.id);
	const c = await containerNamed(a, row.containerName);
	if (on && c?.state !== 'running') throw new Error(m.standby_error_stopped());
	write(db, row.id, { guard });
	await fence(a, row, null);
	if (c && !row.movedTo && (c.restartPolicy === 'no') !== on) {
		await recreateContainer(
			{ db, a, row, secrets: secretsOf(row), emit },
			{ next: { ...row, guard } }
		);
		// without the guard nobody else brings it back
		if (c.state !== 'running' && !on) await act(a, row.containerName, 'start');
		if (!(await answers(row, a, deps.waitMs)))
			throw new Error(`${row.name} started but does not answer; see the log of its container`);
	}
	resolve(
		'db.standby',
		`guard:${row.id}`,
		{ title: say('guard_back', { name: row.name }) },
		{ db }
	);
}

/**
 * Turns the guard on (answers with the token that gives the word, kept nowhere here) or off. Its
 * container is made again: one that is guarded does not come up by itself with the server. `token`:
 * of the guard it has. One that is in force is changed by nobody else: the server that may take the
 * place would go on counting while this one waits for another word.
 */
export function setGuard(
	row: DatabaseRow,
	on: boolean,
	{ token: own = null, ...deps }: GuardDeps & { token?: string | null } = {}
): { job: Job; token: string | null } {
	const now = rowOf(deps.db ?? getDb(), row.id);
	const had = now && guardOf(now);
	if (had?.armed && !(own && sameToken(had, own))) throw new OtherGuard();
	const token = on ? randomBytes(32).toString('base64url') : null;
	const guard = token ? JSON.stringify({ tokenHash: hashOf(token), armed: false }) : null;
	const job = databaseJob(
		row.id,
		'alone',
		updateJobKind(row.id),
		async (emit) => {
			if (on && row.movedTo) throw new Error(m.standby_error_moved({ server: row.movedTo }));
			if (on && row.rewindDays === null) throw new Error(m.standby_error_no_log());
			await putGuard(row, guard, emit, deps);
			return { ok: true };
		},
		{ exclusive: true }
	);
	return { job, token };
}

export type GuardReply = { status: number; body: Record<string, unknown> };
/** More than are ever open at once: two others ask once a minute. */
const NONCES = 8;

/**
 * One call of whoever gives the word. Without a nonce it gets one; with it, the database may run
 * for LEASE_MS from when that nonce was given out.
 */
export async function answerGuard(
	id: string,
	token: string,
	nonce: string | undefined,
	deps: GuardDeps = {}
): Promise<GuardReply> {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	const row = rowOf(db, id);
	const guard = row && guardOf(row);
	if (!row || !guard || !sameToken(guard, token))
		return { status: 401, body: { error: 'unknown' } };
	if (row.movedTo) return { status: 409, body: { error: 'moved' } };
	const now = clock(deps);
	const open = (nonces.get(id) ?? []).filter((n) => n.at + LEASE_MS > now);
	if (nonce === undefined) {
		const made = { nonce: randomBytes(18).toString('base64url'), at: now };
		nonces.set(id, [...open, made].slice(-NONCES));
		return { status: 200, body: { nonce: made.nonce } };
	}
	const from = open.find((n) => n.nonce === nonce);
	if (!from) return { status: 400, body: { error: 'nonce' } };
	nonces.set(
		id,
		open.filter((n) => n !== from)
	);
	const end = from.at + LEASE_MS;
	if (end > (until.get(id) ?? 0)) {
		// the timer first: a word that is not followed by one could not be taken back
		await fence(a, row, (end - clock(deps)) / 1000);
		const left = rowOf(db, id);
		if (!left || guardOf(left)?.tokenHash !== guard.tokenHash) {
			// turned off meanwhile: a timer left behind would stop a database nobody guards
			if (left && !left.guard) await fence(a, row, null);
			return { status: 401, body: { error: 'unknown' } };
		}
		until.set(id, end);
		if (!guard.armed) write(db, id, { guard: JSON.stringify({ ...guard, armed: true }) });
	}
	return { status: 200, body: { ok: true } };
}

async function tend(row: DatabaseRow, deps: GuardDeps): Promise<void> {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	// another server runs it: whatever brought it up here, it does not stay
	if (row.movedTo)
		return withDatabase(row.id, async () => {
			if (rowOf(db, row.id)?.movedTo) await halt(a, row.containerName, 120);
		});
	if (row.movedBy) {
		// its handing over was cut: it is still this server's
		await withDatabase(row.id, async () => {
			const left = rowOf(db, row.id);
			if (!left?.movedBy || left.movedTo) return;
			if (!left.guard) await act(a, row.containerName, 'start');
			write(db, row.id, { movedBy: null });
		});
		return;
	}
	const c = await containerNamed(a, row.containerName);
	if (!c) return;
	if (!guardOf(row)?.armed) {
		// nobody has given a word yet, so nobody can have taken its place; Docker does not start it
		if (c.state === 'exited')
			await withDatabase(row.id, async () => {
				const left = rowOf(db, row.id);
				if (left?.guard && !left.movedTo) await act(a, row.containerName, 'start');
			});
		return;
	}
	const now = clock(deps);
	const may = allowed(row.id, now);
	const key = `guard:${row.id}`;
	if (may && c.state !== 'running') {
		// not under work that has it stopped for a while
		await withDatabase(row.id, async () => {
			const left = rowOf(db, row.id);
			if (left?.guard && !left.movedTo) await act(a, row.containerName, 'start');
		});
		resolve('db.standby', key, { title: say('guard_back', { name: row.name }) }, { db });
	}
	// (the word may have come before this process began: its timer still runs)
	if (may || now < OVER_MS) return;
	if (c.state === 'running') await act(a, row.containerName, 'stop', 15);
	fire(
		'db.standby',
		key,
		{
			severity: 'critical',
			title: say('guard_stopped', { name: row.name }),
			body: say('guard_stopped_body')
		},
		{ db }
	);
}

/** Every minute: what may run runs, and what may not does not. */
export async function tendGuards(deps: GuardDeps = {}): Promise<void> {
	const rows = (deps.db ?? getDb())
		.select()
		.from(database)
		.where(or(isNotNull(database.guard), isNotNull(database.movedTo), isNotNull(database.movedBy)))
		.all();
	for (const row of rows)
		await tend(row, deps).catch((err: unknown) => {
			if (!(err instanceof DatabaseBusyError))
				log.warn({ database: row.id, err: errMessage(err) }, 'guard: not looked after');
		});
}

/** Pieces of the log PostgreSQL has closed and not packed away: changes the other one never gets. */
async function leftInside(a: AgentLike, row: DatabaseRow): Promise<string[]> {
	const c = await containerNamed(a, row.containerName);
	const env = c?.imageEnv ?? [];
	const mark = engineOf(row).dataMark(dataPathOf(row.engine, env), pgMajorOf(env));
	const { volumes } = await a.call('docker.volumes', {}, { timeoutMs: 60_000 });
	const at = volumes.find((v) => v.name === row.volume)?.mountpoint;
	if (!at || mark === null) throw new Error(m.standby_error_end());
	const data = `${at}/${mark}`.replace(/\/[^/]+$/, '');
	const { entries } = await a.call(
		'fs.list',
		{ path: `${data}/pg_wal/archive_status`, hidden: true },
		{ timeoutMs: 60_000 }
	);
	return entries.map((e) => e.name).filter((n) => n.endsWith('.ready'));
}

/** Ends it with everything that was written in its log; whatever fails, it runs here again. */
async function endWhole(
	db: Db,
	a: AgentLike,
	row: DatabaseRow,
	{ emit, waitMs }: { emit: (line: string) => void; waitMs?: number }
): Promise<void> {
	const name = row.containerName;
	try {
		emit('== everything until now is written to the log');
		await closeLog(a, row, waitMs);
		emit('== stopping');
		await act(a, name, 'stop', 300);
		// killed or crashed, it has not written its last changes to the log, and nothing says so there
		if ((await containerNamed(a, name))?.exitCode !== 0 || (await leftInside(a, row)).length)
			throw new Error(m.standby_error_end());
	} catch (e) {
		await act(a, name, 'start').catch((again: unknown) => {
			throw new Error(m.standby_error_stays({ reason: errMessage(again) }), { cause: e });
		});
		write(db, row.id, { movedBy: null });
		throw e;
	}
}

export type Taker = {
	to: string;
	/** Its identity. */
	by: string;
	/** It runs there already: whatever was changed here since stays in this data, and is told. */
	late: boolean;
	/** Of the guard, when it has it. */
	token?: string | null;
};

/**
 * Ends the database here, because another server runs it from now on. Its last changes are in the
 * log when this is done. Asked again it makes sure that it stands still. `before`: another server
 * had it already, and now both run it.
 */
export function handOver(
	row: DatabaseRow,
	{ to, by, late, token = null }: Taker,
	deps: GuardDeps = {}
): { job: Job; before: string | null } {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	const now = rowOf(db, row.id) ?? row;
	const had = now.movedTo !== null;
	const before = had && now.movedBy !== by ? now.movedTo : null;
	if (!late) {
		// another copy was faster, or may be at any moment: two of them would run it at once
		if (before) throw new Error(m.standby_error_moved({ server: before }));
		const guard = guardOf(now);
		if (guard?.armed && !(token && sameToken(guard, token))) throw new OtherGuard();
	}
	const job = databaseJob(
		row.id,
		'alone',
		updateJobKind(row.id),
		async (emit) => {
			const name = row.containerName;
			const moved = { movedTo: to, movedBy: by, guard: null };
			if (!had && late) {
				// written down first: nothing starts it again from here on
				write(db, row.id, moved);
				notify(
					'db.standby',
					{
						severity: 'critical',
						title: say('standby_moved', { name: row.name, server: to }),
						body: say('standby_moved_body')
					},
					{ db }
				);
			} else if (!had) {
				if ((await containerNamed(a, name))?.state !== 'running')
					throw new Error(m.standby_error_stopped());
				// a panel that ends before this is done starts it again (`tendGuards`)
				write(db, row.id, { movedBy: by });
				await endWhole(db, a, row, { emit, waitMs: deps.waitMs });
				write(db, row.id, moved);
			}
			until.delete(row.id);
			await halt(a, name, 120);
			await fence(a, row, null);
			return { ok: true };
		},
		{ exclusive: true }
	);
	return { job, before };
}

/** The administrator's word that it runs here (again), and that nobody else has it. */
export function runHere(row: DatabaseRow, deps: GuardDeps = {}): Job {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	return databaseJob(
		row.id,
		'alone',
		updateJobKind(row.id),
		async (emit) => {
			write(db, row.id, { movedTo: null, movedBy: null });
			await putGuard({ ...row, movedTo: null, movedBy: null }, null, emit, deps);
			const c = await containerNamed(a, row.containerName);
			// somebody removed it: its page offers to make it again
			if (!c) return { ok: true };
			if (c.state !== 'running') await act(a, row.containerName, 'start');
			if (!(await answers(row, a, deps.waitMs)))
				throw new Error(`${row.name} started but does not answer; see the log of its container`);
			return { ok: true };
		},
		{ exclusive: true }
	);
}
