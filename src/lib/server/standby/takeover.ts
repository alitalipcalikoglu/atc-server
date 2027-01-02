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
import { notify, resolve } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { follow, type Job, runningJob, startJob } from '#lib/server/platform/jobs.js';
import { ownFigures } from '#lib/server/servers/figures.js';
import { callText } from '#lib/server/servers/parts.js';
import { Declined } from '#lib/server/servers/ask.js';
import { getServer } from '#lib/server/servers/servers.js';
import { errMessage } from '#lib/shared/error-message.js';
import { forgetHeard, giveLease, type Lease, OVER_MS, unheardMs } from './lease.js';
import { type WitnessLink, witnessOf } from './link.js';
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
	here?: () => Promise<string>;
};

const key = (id: string): string => `copy:${id}`;
const witnessLink = (s: StandbyRow, db: Db, deps: TakeDeps): WitnessLink | null => {
	if (deps.witness) return deps.witness(s);
	const server = s.witnessId ? getServer(s.witnessId, db) : undefined;
	return server ? witnessOf(server, s.id) : null;
};
const hereName = (): Promise<string> => ownFigures().then((f) => f.hostname);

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
			emit(m.standby_step_guard());
			const token = await k.link.guard(true);
			if (!token) throw new Error(m.standby_error_answer());
			const next = { ...s, witnessId, tokenEnc: encryptSecret(token) };
			try {
				await witnessLink(next, k.db, deps)?.begin({ url, remoteId: s.remoteId, token });
				const lease: Lease = { id: key(s.id), url, remoteId: s.remoteId, token };
				if ((await (deps.give ?? giveLease)(lease, () => true)) !== 'given')
					throw new Error(m.standby_error_answer());
			} catch (e) {
				// nobody gives the word: it goes on without being guarded
				await k.link.guard(false);
				await witnessLink(next, k.db, deps)
					?.end()
					.catch(() => undefined);
				throw new Error(callText(e) ?? errMessage(e), { cause: e });
			}
			setStandby(k.db, s.id, { witnessId, tokenEnc: next.tokenEnc });
			return { ok: true };
		},
		{ exclusive: true }
	);
}

/** From the first line on this copy takes no place by itself; then the others are told. */
export async function autoOff(s: StandbyRow, deps: TakeDeps = {}): Promise<void> {
	const k = keptOf(s, deps);
	if (!s.tokenEnc) return;
	const witness = witnessLink(s, k.db, deps);
	// without a witness it never does: from here on only the word is still given
	setStandby(k.db, s.id, { witnessId: null });
	await k.link.guard(false).catch((e: unknown) => {
		// it is not there any more
		if (!(e instanceof Declined && e.status === 404)) throw e;
	});
	setStandby(k.db, s.id, { tokenEnc: null });
	await witness
		?.end()
		.catch((err: unknown) =>
			log.warn({ err: errMessage(err) }, 'standby: the witness was not told of the end')
		);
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
		await k.link.handOver(await (deps.here ?? hereName)(), false);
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
	if (!s.databaseId) {
		if ((await standingOf(k, s)).following) {
			await lastChanges(k, s, way, deps, emit, signal);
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
	await witnessLink(s, k.db, deps)
		?.end()
		.catch((err: unknown) =>
			log.warn({ err: errMessage(err) }, 'standby: the witness was not told of the end')
		);
	// the volume is the database's now: only the folder of the log goes
	await removeParts(k, s, { volume: false });
	resolve('db.standby', key(id), { title: say('standby_ok', { name: s.name }) }, { db: k.db });
	if (way.how === 'asked') k.db.delete(dbStandby).where(eq(dbStandby.id, id)).run();
	else setStandby(k.db, id, { state: 'telling', error: null, tokenEnc: null, witnessId: null });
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
						(f) => f.movedTo === null,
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

async function lease(s: StandbyRow, deps: TakeDeps, now: Date): Promise<void> {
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
	const token = decryptSecret(s.tokenEnc!);
	const end = cut
		? null
		: await (deps.give ?? giveLease)({ id, url, remoteId: s.remoteId, token }, gives).catch(
				() => null
			);
	if (end === 'gone') {
		// its guard was turned off there: this copy may not take the place by itself any more
		setStandby(db, s.id, { witnessId: null, tokenEnc: null, error: m.standby_error_guard_gone() });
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
	// how it ends is in its record and told from there
	await follow(takeOver(s, { name: s.name, how: 'alone' }, deps), () => undefined).catch(
		() => undefined
	);
}

/** Every minute, apart from the copying: the word for each guarded database, or the taking of it. */
export async function tendLeases(deps: TakeDeps & { now?: Date } = {}): Promise<void> {
	await Promise.all(
		listStandbys(deps.db ?? getDb())
			.filter((s) => s.tokenEnc)
			.map((s) => lease(s, deps, deps.now ?? new Date()))
	);
}

/** Every minute: a server that was down learns that its database runs here. */
export async function tellTaken(deps: TakeDeps = {}): Promise<void> {
	const db = deps.db ?? getDb();
	const here = deps.here ?? hereName;
	for (const s of listStandbys(db).filter((r) => r.state === 'telling')) {
		const gone = await keptOf(s, deps)
			.link.handOver(await here(), true)
			.then(
				() => true,
				(e: unknown) => e instanceof Declined && e.status === 404
			);
		if (gone) db.delete(dbStandby).where(eq(dbStandby.id, s.id)).run();
	}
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
	if (s.state !== 'telling') {
		await autoOff(s, deps).catch((e: unknown) => {
			if (!forget) throw new Error(callText(e) ?? errMessage(e), { cause: e });
		});
		await removeParts(k, s);
	}
	k.db.delete(dbStandby).where(eq(dbStandby.id, s.id)).run();
	forgetHeard(key(s.id));
	resolve(
		'db.standby',
		key(s.id),
		{ title: say('standby_removed', { name: s.name }) },
		{ db: k.db }
	);
}
