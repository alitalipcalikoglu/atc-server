// A copy takes the place of its database. Asked for while the other server answers, that one stops
// first and nothing is lost. By itself, or when the other one is down, only after nobody can have
// told it any more that it may go on (lease.ts). Every step can be run again: a panel that ended in
// between goes on where it was.
import { setTimeout as sleep } from 'node:timers/promises';
import { eq } from 'drizzle-orm';
import * as m from '#lib/paraglide/messages.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { runSteps } from '#lib/server/databases/changes.js';
import { containerNamed, provisionDatabase } from '#lib/server/databases/containers.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { runIn } from '#lib/server/databases/rewind.js';
import {
	busyDbPorts,
	createDatabase,
	databaseInput,
	getDatabase,
	recordedPorts,
	secretsOf
} from '#lib/server/databases/rows.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { database, dbStandby } from '#lib/server/db/schema.js';
import { stopAndRemove } from '#lib/server/docker/container-ops.js';
import { log } from '#lib/server/log.js';
import { fire, notify, resolve } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { follow, type Job, runningJob, startJob } from '#lib/server/platform/jobs.js';
import { callText } from '#lib/server/servers/parts.js';
import { Declined } from '#lib/server/servers/ask.js';
import { getServer } from '#lib/server/servers/servers.js';
import { errMessage } from '#lib/shared/error-message.js';
import { forgetHeard, giveLease, type Lease, OtherGuard, OVER_MS, unheardMs } from './lease.js';
import { isGone, type WitnessLink, witnessOf } from './link.js';
import {
	asDatabase,
	fetchLog,
	getStandby,
	hasRead,
	type Kept,
	keptOf,
	listStandbys,
	removeParts,
	serverNameOf,
	setStandby,
	type StandbyDeps,
	standbyJobKind,
	standbyVolume,
	type StandbyRow,
	standingOf
} from './standby.js';

export type TakeDeps = StandbyDeps & {
	witness?: (s: StandbyRow) => WitnessLink;
	give?: typeof giveLease;
};

const key = (id: string): string => `copy:${id}`;
const witnessLink = (s: StandbyRow, db: Db, deps: TakeDeps): WitnessLink | null => {
	if (deps.witness) return deps.witness(s);
	const server = s.witnessId ? getServer(s.witnessId, db) : undefined;
	return server ? witnessOf(server, s.id) : null;
};
const tokenOf = (s: StandbyRow): string | null => (s.tokenEnc ? decryptSecret(s.tokenEnc) : null);
const endOf = (witness: WitnessLink | null): Promise<void> =>
	(witness?.end() ?? Promise.resolve()).catch((err: unknown) =>
		log.warn({ err: errMessage(err) }, 'standby: the witness was not told of the end')
	);

/**
 * Turned on, the database there runs only while this server or the witness says so. In this order:
 * whoever may take the place begins last, and ends first (`autoOff`).
 */
export function autoOn(s: StandbyRow, witnessId: string, deps: TakeDeps = {}): Job {
	const k = keptOf(s, deps);
	return startJob(
		standbyJobKind(s.id),
		async (emit) => {
			const url = getServer(s.serverId, k.db)?.url ?? '';
			if (getStandby(s.id, k.db)?.tokenEnc !== null) throw new Error(m.standby_error_state());
			emit(m.standby_step_guard());
			const witness = witnessLink({ ...s, witnessId }, k.db, deps);
			let token: string | null = null;
			try {
				token = await k.link.guard(true, null);
				if (!token) throw new Error(m.standby_error_answer());
				await witness?.begin({ url, remoteId: s.remoteId, token });
				const lease: Lease = { id: key(s.id), url, remoteId: s.remoteId, token };
				if ((await (deps.give ?? giveLease)(lease, () => true)) !== 'given')
					throw new Error(m.standby_error_answer());
			} catch (e) {
				// nobody gives the word: it goes on without being guarded
				if (!(e instanceof OtherGuard)) {
					await k.link
						.guard(false, token)
						.catch((err: unknown) =>
							log.warn({ err: errMessage(err) }, 'standby: the guard was not taken back')
						);
					await endOf(witness);
				}
				throw new Error(callText(e) ?? errMessage(e), { cause: e });
			}
			setStandby(k.db, s.id, { witnessId, tokenEnc: encryptSecret(token), ending: false });
			return { ok: true };
		},
		{ exclusive: true }
	);
}

const UNGUARDED = { witnessId: null, tokenEnc: null, ending: false };

/** From the first line on this copy takes no place by itself; then the others are told. */
export async function autoOff(s: StandbyRow, deps: TakeDeps = {}): Promise<void> {
	const k = keptOf(s, deps);
	if (!s.tokenEnc) return;
	// from here on only the word is still given
	setStandby(k.db, s.id, { ending: true });
	await k.link.guard(false, tokenOf(s)).catch((e: unknown) => {
		// it is not there any more, or another server has it by now
		if (!isGone(e) && !(e instanceof OtherGuard)) throw e;
	});
	setStandby(k.db, s.id, UNGUARDED);
	await endOf(witnessLink(s, k.db, deps));
	forgetHeard(key(s.id));
}

/**
 * Nobody can have told the other server since that it may go on: it has stopped by now. When
 * somebody says it is down, only a server that still reaches it knows better.
 */
async function nobodyLets(
	k: Kept,
	s: StandbyRow,
	how: Way['how'],
	deps: TakeDeps
): Promise<boolean> {
	if (unheardMs(key(s.id)) < OVER_MS) return false;
	const witness = witnessLink(s, k.db, deps);
	if (how === 'down') return (await witness?.close().catch(() => true)) !== false;
	if (getStandby(s.id, k.db)?.ending !== false) return false;
	return (await witness?.close()) === true;
}

/** Waits until the copy has read the last piece that is here. */
async function readAll(k: Kept, s: StandbyRow): Promise<void> {
	const last = getStandby(s.id, k.db)?.lastPiece;
	let before: string | undefined;
	let moved = Date.now();
	for (;;) {
		const { at } = await standingOf(k, s);
		if (!last || hasRead(last, at, before)) return;
		if (at !== before) moved = Date.now();
		if (Date.now() - moved > 10 * 60_000) throw new Error(m.standby_error_stuck());
		before = at;
		await sleep(k.waitMs);
	}
}

/** When a cut taking was last gone on with, by copy. */
const resumed = new Map<string, number>();

type Way = {
	name: string;
	/** `asked`: the other one stops first. `down`: somebody says it is. `alone`: after the leases. */
	how: 'asked' | 'down' | 'alone';
};

async function lastChanges(
	k: Kept,
	s: StandbyRow,
	way: Way,
	deps: TakeDeps,
	emit: (line: string) => void,
	signal: AbortSignal
): Promise<void> {
	if (way.how === 'asked') {
		emit(m.standby_step_hand_over({ server: serverNameOf(s, k.db) }));
		await k.link.handOver(k.here(), { late: false, token: tokenOf(s) });
		emit(m.standby_step_last());
		for (;;) {
			const now = getStandby(s.id, k.db)!;
			const feed = await k.link.feed(now.lastPiece);
			if (feed.gap || feed.volume !== s.remoteVolume) throw new Error(m.standby_error_gap());
			if (await fetchLog(k, now, feed, signal)) break;
		}
	} else if (s.tokenEnc && !(await nobodyLets(k, s, way.how, deps)))
		throw new Error(m.standby_error_lease());
	await readAll(k, s);
}

async function take(
	k: Kept,
	id: string,
	way: Way,
	deps: TakeDeps,
	emit: (line: string) => void,
	signal: AbortSignal
): Promise<{ id: string }> {
	const s = getStandby(id, k.db)!;
	const copy = asDatabase(s);
	const engine = engineOf(copy);
	/** The other server has ended it in this very run. */
	let ended = false;
	if (!s.databaseId) {
		if ((await standingOf(k, s)).following) {
			await lastChanges(k, s, way, deps, emit, signal);
			ended = way.how === 'asked';
			signal.throwIfAborted();
			emit(m.standby_step_promote());
			await runIn(k.a, copy.containerName, 'promote', engine.standby!.promote(copy));
		}
		const input = databaseInput.parse({ name: way.name, engine: 'postgres', expose: true });
		const busy = await busyDbPorts(recordedPorts(k.db));
		k.db.transaction((tx) => {
			const made = createDatabase(input, tx, busy);
			tx.update(database)
				.set({
					...{ image: s.image, volume: standbyVolume(s.id), made: true },
					...{ dbName: s.dbName, dbUser: s.dbUser, memoryMb: s.memoryMb }
				})
				.where(eq(database.id, made.id))
				.run();
			tx.update(dbStandby).set({ databaseId: made.id }).where(eq(dbStandby.id, id)).run();
		});
	}
	const row = getDatabase(getStandby(id, k.db)!.databaseId!, k.db);
	if (!row) throw new Error(m.standby_error_gone());
	if (await containerNamed(k.a, copy.containerName)) {
		const secrets = secretsOf(row);
		await runSteps(k.a, copy, engine.setPassword(row, secrets, secrets.password), emit);
		await stopAndRemove(k.a, copy.containerName);
	}
	if (!(await containerNamed(k.a, row.containerName)))
		await follow(provisionDatabase(row, { db: k.db, agent: k.a, waitMs: deps.waitMs }), emit);
	await endOf(witnessLink(s, k.db, deps));
	// the volume is the database's now: only the folder of the log goes
	await removeParts(k, s, { volume: false });
	resolve('db.standby', key(id), { title: say('standby_ok', { name: s.name }) }, { db: k.db });
	if (ended) k.db.delete(dbStandby).where(eq(dbStandby.id, id)).run();
	else setStandby(k.db, id, { ...UNGUARDED, state: 'telling', error: null });
	resumed.delete(id);
	return { id: row.id };
}

/** Takes the place, as a job; the page of the new database is its result. */
export function takeOver(s: StandbyRow, way: Way, deps: TakeDeps = {}): Job {
	const k = keptOf(s, deps);
	return startJob(
		standbyJobKind(s.id),
		async (emit, signal) => {
			const server = serverNameOf(s, k.db);
			// from here on this server gives no word any more
			setStandby(k.db, s.id, { state: 'taking', error: null });
			try {
				const made = await take(k, s.id, way, deps, emit, signal);
				if (way.how === 'alone')
					notify(
						'db.standby',
						{
							severity: 'critical',
							title: say('standby_taken', { name: s.name, server }),
							body: say('standby_taken_body')
						},
						{ db: k.db }
					);
				return { ok: true, id: made.id };
			} catch (e) {
				const why = callText(e) ?? errMessage(e);
				const now = getStandby(s.id, k.db);
				// nothing was given up yet: it follows as before
				const back =
					!!now &&
					!now.databaseId &&
					(await k.link.feed(now.lastPiece).then(
						(f) => f.movedTo === null && !f.busy,
						() => way.how !== 'asked'
					)) &&
					(await standingOf(k, s).then(
						(at) => at.following,
						() => false
					));
				if (now)
					setStandby(k.db, s.id, {
						error: why.slice(0, 2000),
						...(back && { state: 'following' })
					});
				throw new Error(why, { cause: e });
			}
		},
		{ exclusive: true }
	);
}

/** A copy whose last look was longer ago than this before the other server went is not taken by itself. */
const FRESH_MS = 15 * 60_000;

const RESUME_MS = 15 * 60_000;
/**
 * Goes on with a taking that was cut after the point of no return: the copy is a database here
 * already, or the other server has ended its own for this one.
 */
async function resume(s: StandbyRow, deps: TakeDeps): Promise<boolean> {
	if (s.state !== 'taking' || runningJob(standbyJobKind(s.id))) return false;
	const k = keptOf(s, deps);
	let how: Way['how'];
	if (s.databaseId) how = s.tokenEnc ? 'alone' : 'down';
	else {
		const feed = await k.link.feed(s.lastPiece).catch(() => null);
		if (feed?.movedBy !== k.here().id) return false;
		how = 'asked';
	}
	const now = performance.now();
	// what fails each time is in its record; it is not tried every minute
	if (now - (resumed.get(s.id) ?? -Infinity) < RESUME_MS) return true;
	resumed.set(s.id, now);
	begin(s, how, deps);
	return true;
}

/** Not waited for: the word for the other databases has to go out meanwhile. */
function begin(s: StandbyRow, how: Way['how'], deps: TakeDeps): void {
	if (runningJob(standbyJobKind(s.id))) return;
	// how it ends is in its record and told from there
	void follow(takeOver(s, { name: s.name, how }, deps), () => undefined).catch(() => undefined);
}

async function lease(s: StandbyRow, deps: TakeDeps, now: Date): Promise<void> {
	if (await resume(s, deps)) return;
	if (!s.tokenEnc) return;
	const db = deps.db ?? getDb();
	const id = key(s.id);
	const url = getServer(s.serverId, db)?.url ?? '';
	const gives = () => {
		const at = getStandby(s.id, db);
		return !!at?.tokenEnc && ['copying', 'following', 'broken'].includes(at.state);
	};
	// it was taking the place when the panel ended: no word any more, and on with it below
	const cut = s.state === 'taking' && !runningJob(standbyJobKind(s.id));
	if (!gives() && !cut) return;
	const token = decryptSecret(s.tokenEnc);
	const end = cut
		? null
		: await (deps.give ?? giveLease)({ id, url, remoteId: s.remoteId, token }, gives).catch(
				() => null
			);
	if (end === 'gone') {
		// its guard was turned off there: this copy may not take the place by itself any more
		setStandby(db, s.id, { ...UNGUARDED, error: m.standby_error_guard_gone() });
		return;
	}
	if (end !== null || (s.state !== 'following' && !cut)) return;
	if (runningJob(standbyJobKind(s.id))) return;
	const silent = unheardMs(id);
	if (silent < OVER_MS) return;
	const fresh = s.syncedAt !== null && now.getTime() - silent - Date.parse(s.syncedAt) < FRESH_MS;
	if (!fresh && !cut) return;
	const k = keptOf(s, deps);
	// asked before the job begins: a witness that still reaches the other one is no failure
	if (!(await nobodyLets(k, s, 'alone', deps).catch(() => false))) return;
	begin(s, 'alone', deps);
}

/** Every minute, apart from the copying: the word for each guarded database, or the taking of it. */
export async function tendLeases(deps: TakeDeps & { now?: Date } = {}): Promise<void> {
	await Promise.all(
		listStandbys(deps.db ?? getDb())
			.filter((s) => s.tokenEnc || s.state === 'taking')
			.map((s) => lease(s, deps, deps.now ?? new Date()))
	);
}

/** How often in a row a server answered, and did not end its database: a proxy may do so once. */
const refused = new Map<string, number>();
const REFUSED = 3;

async function tell(s: StandbyRow, deps: TakeDeps): Promise<void> {
	const k = keptOf(s, deps);
	const names = { name: s.name, server: serverNameOf(s, k.db) };
	let before: string | null = null;
	try {
		before = await k.link.handOver(k.here(), { late: true, token: null });
	} catch (e) {
		if (!isGone(e)) {
			const why = (callText(e) ?? errMessage(e)).slice(0, 2000);
			setStandby(k.db, s.id, { error: why });
			// one that is down is waited for; one that answers and refuses runs it beside this one
			const times = e instanceof Declined ? (refused.get(s.id) ?? 0) + 1 : 0;
			refused.set(s.id, times);
			if (times >= REFUSED)
				fire(
					'db.standby',
					key(s.id),
					{ severity: 'critical', title: say('standby_untold', names), body: why },
					{ db: k.db }
				);
			return;
		}
	}
	if (before)
		notify(
			'db.standby',
			{
				severity: 'critical',
				title: say('standby_double', { name: s.name, server: before }),
				body: say('standby_double_body')
			},
			{ db: k.db }
		);
	refused.delete(s.id);
	resolve('db.standby', key(s.id), { title: say('standby_told', names) }, { db: k.db });
	k.db.delete(dbStandby).where(eq(dbStandby.id, s.id)).run();
}

/** Every minute: a server that was down learns that its database runs here. */
export async function tellTaken(deps: TakeDeps = {}): Promise<void> {
	await Promise.all(
		listStandbys(deps.db ?? getDb())
			.filter((s) => s.state === 'telling')
			.map((s) => tell(s, deps))
	);
}

/**
 * Ends the copy: nothing stays of it here, and the database there goes on as it is. `forget`: also
 * when its server does not answer; guarded, the database there then waits for its administrator.
 */
export async function removeStandby(
	s: StandbyRow,
	{ forget = false, ...deps }: TakeDeps & { forget?: boolean } = {}
): Promise<void> {
	const k = keptOf(s, deps);
	if (runningJob(standbyJobKind(s.id))) throw new Error(m.db_error_busy());
	// its data is that of the new database, which is not complete yet
	if (s.state === 'taking' && s.databaseId && getDatabase(s.databaseId, k.db))
		throw new Error(m.standby_error_finish());
	if (s.state !== 'telling') {
		await autoOff(s, deps).catch(async (e: unknown) => {
			if (!forget) throw new Error(callText(e) ?? errMessage(e), { cause: e });
			// or it went on giving the word for a copy that is gone
			await endOf(witnessLink(s, k.db, deps));
		});
		await removeParts(k, s, { volume: s.databaseId === null });
	}
	k.db.delete(dbStandby).where(eq(dbStandby.id, s.id)).run();
	forgetHeard(key(s.id));
	refused.delete(s.id);
	resumed.delete(s.id);
	resolve(
		'db.standby',
		key(s.id),
		{ title: say('standby_removed', { name: s.name }) },
		{ db: k.db }
	);
}
