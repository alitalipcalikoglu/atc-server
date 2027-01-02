// Changes to a managed database that is there: its names, port, memory limit and password.
import { z } from 'zod';
import { storedJson } from '#lib/server/platform/stored-list.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { ENGINES } from '#lib/databases.js';
import * as m from '#lib/paraglide/messages.js';
import { agent } from '#lib/server/agent/client.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { type DbWork, recreateContainer } from '#lib/server/databases/containers.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import {
	databaseJob,
	passwordJobKind,
	updateJobKind,
	withDatabase
} from '#lib/server/databases/holds.js';
import {
	allocateDbPort,
	generatePassword,
	getDatabase,
	listDatabases,
	recordedPorts,
	secretsOf
} from '#lib/server/databases/rows.js';
import type { DatabaseRow, DbStep } from '#lib/server/databases/types.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { database } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { type Job } from '#lib/server/platform/jobs.js';
import { eq } from 'drizzle-orm';

export type DatabasePatch = {
	name: string;
	/** Only for engines with users; undefined keeps the current value. */
	dbName?: string;
	dbUser?: string;
	expose: boolean;
	/** Memory limit in MiB, null for none; undefined keeps the current one. */
	memoryMb?: number | null;
	/** MongoDB: a replica set of one; undefined keeps it as it is. */
	replicaSet?: boolean;
};

/** The row after a patch; `changed` says which parts need a container rebuild or SQL renames. */
export function applyPatch(
	row: DatabaseRow,
	patch: DatabasePatch,
	usedPorts: number[],
	now = new Date()
): { next: DatabaseRow; renames: boolean; rebuild: boolean } {
	const hasUsers = ENGINES[row.engine].hasUsers;
	const dbName = hasUsers ? (patch.dbName ?? row.dbName) : row.dbName;
	const dbUser = hasUsers ? (patch.dbUser ?? row.dbUser) : row.dbUser;
	const port = patch.expose
		? (row.port ?? allocateDbPort(usedPorts.filter((p) => p !== row.port)))
		: null;
	const memoryMb = patch.memoryMb === undefined ? row.memoryMb : patch.memoryMb;
	const replicaSet = patch.replicaSet ?? row.replicaSet;
	const renames = dbName !== row.dbName || dbUser !== row.dbUser;
	const rebuild =
		renames || port !== row.port || memoryMb !== row.memoryMb || replicaSet !== row.replicaSet;
	return {
		next: {
			...row,
			name: patch.name,
			dbName,
			dbUser,
			port,
			memoryMb,
			replicaSet,
			updatedAt: now.toISOString()
		},
		renames,
		rebuild
	};
}

/** Runs the steps inside the container of the database, in order; the first that fails ends them. */
export async function runSteps(
	a: AgentLike,
	row: Pick<DatabaseRow, 'containerName'>,
	steps: readonly DbStep[],
	emit: (line: string) => void
): Promise<void> {
	const run = (c: { cmd: string[]; env: string[] }) =>
		a.call(
			'docker.exec',
			{ id: row.containerName, cmd: c.cmd, env: c.env, timeoutMs: 120_000 },
			{
				timeoutMs: 180_000,
				onEvent: (e, d) => e === 'log' && emit(String((d as { line: string }).line))
			}
		);
	for (const step of steps) {
		emit(`== ${step.label}`);
		let r = await run(step);
		if (r.exitCode !== 0 && step.or) r = await run(step.or);
		if (r.exitCode !== 0) throw new Error(`${step.label}: exited with ${r.exitCode}`);
	}
}

// The names and the password of a database change on the server first and in the panel's record
// after. Between the two the record said the old ones: the connection details, the dumps and the
// health check used names or a password the server no longer took, and for a password nobody knew
// the new one. What a change turns the database into is written to its record
// before the first step (`pending`) and cleared with the last. One that was cut is settled by asking
// the database which of the two it takes.
const pendingChange = z.object({
	passwordEnc: z.string().optional(),
	dbName: z.string().nullable().optional(),
	dbUser: z.string().nullable().optional()
});
export type PendingChange = z.infer<typeof pendingChange>;
export function pendingOf(row: Pick<DatabaseRow, 'pending'>): PendingChange | null {
	return row.pending ? storedJson(pendingChange, row.pending, () => null) : null;
}
function setPending(db: Db, id: string, change: PendingChange | null): void {
	db.update(database)
		.set({ pending: change ? JSON.stringify(change) : null })
		.where(eq(database.id, id))
		.run();
}

/** Whether the database takes a sign-in with these names and this password. */
async function takes(
	a: AgentLike,
	row: Pick<DatabaseRow, 'engine' | 'dbName' | 'dbUser' | 'containerName'>,
	password: string
): Promise<boolean> {
	const { cmd, env } = engineOf(row).signIn(row, { password });
	const r = await a
		.call(
			'docker.exec',
			{ id: row.containerName, cmd, env, timeoutMs: 15_000 },
			{ timeoutMs: 30_000 }
		)
		.catch(() => null);
	return r?.exitCode === 0;
}

/**
 * Settles a change that was cut: the record gets what the database takes (the names and password
 * of before, or those the change was turning it into). With a database that answers to neither (it
 * is down) the question stays open until it is asked again. Returns the record as it is afterwards.
 */
export async function settlePending(
	row: DatabaseRow,
	deps: { db?: Db; agent?: AgentLike } = {}
): Promise<DatabaseRow> {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	const change = pendingOf(row);
	if (!change) return row;
	const before = secretsOf(row).password;
	const after = change.passwordEnc ? decryptSecret(change.passwordEnc) : before;
	const turned = {
		...row,
		...('dbName' in change ? { dbName: change.dbName ?? null } : {}),
		...('dbUser' in change ? { dbUser: change.dbUser ?? null } : {})
	};
	let set: Partial<DatabaseRow> | null = null;
	if (await takes(a, turned, after))
		set = {
			dbName: turned.dbName,
			dbUser: turned.dbUser,
			...(change.passwordEnc ? { passwordEnc: change.passwordEnc } : {})
		};
	else if (await takes(a, row, before)) set = {};
	if (!set) return row;
	db.update(database)
		.set({ ...set, pending: null, updatedAt: new Date().toISOString() })
		.where(eq(database.id, row.id))
		.run();
	log.info({ database: row.id, kept: Object.keys(set).length === 0 }, 'database change settled');
	return getDatabase(row.id, db) ?? row;
}

/** At the panel's start: the changes a stop of the panel cut. */
export async function settlePendingDatabases(
	deps: { db?: Db; agent?: AgentLike } = {}
): Promise<number> {
	let n = 0;
	for (const row of listDatabases(deps.db ?? getDb())) {
		if (!row.pending) continue;
		const now = await withDatabase(row.id, () => settlePending(row, deps)).catch(() => row);
		if (!now.pending) n++;
	}
	return n;
}

/**
 * After a start by hand: a change that was cut while the database was down is asked about once it
 * answers, for a minute at most. It was asked at the panel's start only, so until then every backup
 * and dump signed in with the password of before.
 */
export async function settleOnceUp(
	id: string,
	deps: { db?: Db; agent?: AgentLike; tries?: number; pauseMs?: number } = {}
): Promise<void> {
	for (let left = deps.tries ?? 20; left > 0; left--) {
		const row = getDatabase(id, deps.db ?? getDb());
		if (!row?.pending) return;
		// other work on the database goes first; it is asked again after it
		const now = await withDatabase(id, () => settlePending(row, deps)).catch(() => row);
		if (!now.pending) return;
		await sleep(deps.pauseMs ?? 3000, undefined, { ref: false });
	}
}

/**
 * Applies a settings patch as a job: SQL renames inside the running container, then (when the
 * port or an identifier changed) the container is recreated on the same volume with the new
 * environment and health check, and the row is updated last.
 */
export function updateDatabase(
	row: DatabaseRow,
	patch: DatabasePatch,
	/** `busy`: ports something else on the server listens on (`busyDbPorts`). */
	deps: { db?: Db; agent?: AgentLike; busy?: readonly number[] } = {}
): Job {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	const { next, renames, rebuild } = applyPatch(row, patch, [
		...recordedPorts(db),
		...(deps.busy ?? [])
	]);
	// A port it is about to be given is the record's from now on, not from the end of the job: a
	// database made meanwhile got the same one, and one of the two stopped half way.
	const reserved = next.port !== null && next.port !== row.port;
	const giveBack = (): void => {
		if (reserved) db.update(database).set({ port: row.port }).where(eq(database.id, row.id)).run();
	};
	if (reserved) db.update(database).set({ port: next.port }).where(eq(database.id, row.id)).run();
	return guardedStart(giveBack, () =>
		updateJob({ db, a, row }, { next, renames, rebuild }, giveBack)
	);
}

/** Starts a job; when it cannot even start, what was set aside for it is given back. */
function guardedStart(giveBack: () => void, start: () => Job): Job {
	try {
		return start();
	} catch (e) {
		giveBack();
		throw e;
	}
}

function updateJob(
	{ db, a, row }: Pick<DbWork, 'db' | 'a' | 'row'>,
	{ next, renames, rebuild }: ReturnType<typeof applyPatch>,
	giveBack: () => void
): Job {
	return databaseJob(
		row.id,
		'alone',
		updateJobKind(row.id),
		async (emit) => {
			const secrets = secretsOf(row);
			let named = row;
			if (renames) {
				const temp = generatePassword();
				setPending(db, row.id, { dbName: next.dbName, dbUser: next.dbUser });
				try {
					await runSteps(a, row, engineOf(row).rename(row, next, secrets, temp), emit);
				} catch (e) {
					// back to the names of before, as far as it got; what could not be told is asked
					// of the database itself
					giveBack();
					emit('== back to the names of before');
					await runSteps(a, row, engineOf(row).rename(next, row, secrets, temp), emit).then(
						() => setPending(db, row.id, null),
						() =>
							settlePending(
								{
									...row,
									pending: JSON.stringify({ dbName: next.dbName, dbUser: next.dbUser })
								},
								{ db, agent: a }
							)
					);
					throw e;
				}
				// the server has the new names: the record follows at once, whatever comes after
				named = { ...row, dbName: next.dbName, dbUser: next.dbUser };
				db.update(database)
					.set({ dbName: next.dbName, dbUser: next.dbUser, pending: null })
					.where(eq(database.id, row.id))
					.run();
			}
			if (rebuild)
				await recreateContainer({ db, a, row: named, secrets, emit }, { next }).catch(
					(e: unknown) => {
						// the container of before is back on the port of before
						giveBack();
						throw e;
					}
				);
			db.update(database)
				.set({
					name: next.name,
					dbName: next.dbName,
					dbUser: next.dbUser,
					port: next.port,
					memoryMb: next.memoryMb,
					replicaSet: next.replicaSet,
					updatedAt: next.updatedAt
				})
				.where(eq(database.id, row.id))
				.run();
			emit('== done');
			return { ok: true, port: next.port };
		},
		{ exclusive: true }
	);
}

/**
 * Gives the database a new random password as a job: SQL inside the running container for the
 * engines with users, a container recreation with the new password for redis/valkey. The
 * stored secret is replaced last, so a failed step leaves the old password valid.
 */
export function rotatePassword(row: DatabaseRow, deps: { db?: Db; agent?: AgentLike } = {}): Job {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	return databaseJob(
		row.id,
		'alone',
		passwordJobKind(row.id),
		async (emit) => {
			const secrets = secretsOf(row);
			const password = generatePassword();
			const steps = engineOf(row).setPassword(row, secrets, password);
			// SQL needs a server that answers; without one nothing could say afterwards which password holds
			if (steps.length > 0) {
				const now = await a.call(
					'docker.container.inspect',
					{ id: row.containerName },
					{ timeoutMs: 20_000 }
				);
				if (now.state !== 'running') throw new Error(m.db_error_password_stopped());
			}
			const passwordEnc = encryptSecret(password);
			// kept before the database has it: a panel that stops right after still knows it
			setPending(db, row.id, { passwordEnc });
			try {
				await runSteps(a, row, steps, emit);
				if (steps.length === 0)
					await recreateContainer({ db, a, row, secrets: { ...secrets, password }, emit });
			} catch (e) {
				// a step that ran out of time may have changed it all the same: the database is asked
				await settlePending({ ...row, pending: JSON.stringify({ passwordEnc }) }, { db, agent: a });
				throw e;
			}
			db.update(database)
				.set({
					passwordEnc,
					pending: null,
					updatedAt: new Date().toISOString()
				})
				.where(eq(database.id, row.id))
				.run();
			emit('== done');
			return { ok: true };
		},
		{ exclusive: true }
	);
}
