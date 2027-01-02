// The other servers this panel watches: asked once a minute, told when one stops answering. Each has
// its own panel and its own agent. This file only reads; what changes something there is in parts.ts
// and rollout.ts, and only as far as the key that server gave allows.
import { youngerThan } from '#lib/shared/age.js';
import { randomUUID } from 'node:crypto';
import { asc, eq, or } from 'drizzle-orm';
import { z } from 'zod';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { dbStandby, remoteServer } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { fire, resolve } from '#lib/server/notify/events.js';
import { readReason, say, storeReason } from '#lib/server/notify/text.js';
import { publishScopes } from '#lib/server/platform/live.js';
import { ownIdentity } from '#lib/server/platform/own-identity.js';
import * as m from '#lib/paraglide/messages.js';
import { SERVER_DOWN_AFTER, SERVERS_MAX, type ServerState, type ServerView } from '#lib/servers.js';
import { errMessage } from '#lib/shared/error-message.js';
import { askServer, ServerProblem, type Answer } from './ask.js';
import { alertsOut, figuresOut, ownAlerts, ownFigures } from './figures.js';

export type ServerRow = typeof remoteServer.$inferSelect;
type Ask = (url: string, key: string) => Promise<Answer>;

export const listServers = (db: Db = getDb()): ServerRow[] =>
	db.select().from(remoteServer).orderBy(asc(remoteServer.name)).all();
export const getServer = (id: string, db: Db = getDb()): ServerRow | undefined =>
	db.select().from(remoteServer).where(eq(remoteServer.id, id)).get();

const answerJson = z.object({ figures: figuresOut, alerts: alertsOut });
/** Null: it never answered, or what is stored is from a version that kept something else. */
function lastAnswer(row: ServerRow): Answer | null {
	try {
		return answerJson.parse(JSON.parse(row.answer));
	} catch {
		return null;
	}
}

/**
 * The key of the first account is for the machine it came from. Only `up` says that this machine
 * answers: another one may refuse the key or go quiet after it was found out.
 */
const setupOpen = (row: ServerRow): boolean => row.setupSecret !== null && row.state === 'up';

/** Asked every minute: an answer older than this is no word on how the server stands now. */
const FRESH_MS = 5 * 60_000;
const viewOf = (row: ServerRow, full: boolean, now = Date.now()): ServerView => {
	const answer = lastAnswer(row);
	return {
		id: row.id,
		name: row.name,
		group: row.group,
		url: row.url,
		state: row.state,
		unsure:
			row.state === 'up' &&
			(row.lastError !== null || !youngerThan(Date.parse(row.lastAt ?? ''), FRESH_MS + 1, now)),
		since: row.since,
		lastAt: row.lastAt,
		lastError: readReason(row.lastError),
		figures: answer?.figures ?? null,
		// words of another panel: nobody here can tell which of them may be shown to everybody
		alerts: (answer?.alerts ?? []).map((a) => (full ? a : { ...a, title: m.reader_hidden() })),
		firstAccount: setupOpen(row)
	};
};

/** This server first, then the others by name. `full`: for an administrator. */
export async function serverViews(full = true): Promise<ServerView[]> {
	const figures = await ownFigures();
	const own: ServerView = {
		id: null,
		name: figures.hostname,
		group: '',
		url: null,
		state: 'up',
		unsure: false,
		since: null,
		lastAt: null,
		lastError: null,
		figures,
		alerts: ownAlerts(full),
		firstAccount: false
	};
	return [own, ...listServers().map((row) => viewOf(row, full))];
}

/** Why a server is not taken into the list, and the field of the form that is to blame. */
export class NotListed extends Error {
	constructor(
		message: string,
		readonly field: 'name' | 'url' | null = null
	) {
		super(message);
	}
}

/**
 * Refuses a server the list has no place for. Looked at before the question to it goes out, and
 * again with its answer in the transaction that writes it: meanwhile another form may have been
 * faster.
 */
export function mustFit(
	{ name, machine }: { name: string; machine?: string },
	except?: string,
	db: Db = getDb()
): void {
	const others = listServers(db).filter((r) => r.id !== except);
	if (except === undefined && others.length >= SERVERS_MAX)
		throw new NotListed(m.servers_error_max({ max: SERVERS_MAX }));
	if (others.some((r) => r.name === name))
		throw new NotListed(m.servers_error_name_taken(), 'name');
	if (machine === undefined) return;
	if (machine === ownIdentity(db).id) throw new NotListed(m.servers_error_self(), 'url');
	const same = others.find((r) => r.machine === machine);
	if (same) throw new NotListed(m.servers_error_known({ name: same.name }), 'url');
}

const answered = (answer: Answer, at: string) => ({
	answer: JSON.stringify(answer),
	state: 'up' as const,
	failures: 0,
	lastAt: at,
	lastError: null,
	// its first account is open: the key that opens it is of no use any more
	...(answer.figures.needsSetup ? {} : { setupSecret: null })
});

export function addServer(
	input: { name: string; group?: string; url: string; key: string; setupToken?: string | null },
	answer: Answer,
	db: Db = getDb()
): ServerRow {
	const at = new Date().toISOString();
	const machine = answer.figures.id;
	return db.transaction(() => {
		mustFit({ name: input.name, machine }, undefined, db);
		return db
			.insert(remoteServer)
			.values({
				id: randomUUID(),
				name: input.name,
				group: input.group ?? '',
				url: input.url,
				keySecret: encryptSecret(input.key),
				setupSecret: input.setupToken ? encryptSecret(input.setupToken) : null,
				machine,
				createdAt: at,
				since: at,
				...answered(answer, at)
			})
			.returning()
			.get();
	});
}

/**
 * `answer`: what the server said to its new address and key. When it is another machine, what was
 * kept for the former one goes.
 */
export function changeServer(
	row: ServerRow,
	input: { name: string; group?: string; url: string; key: string },
	answer: Answer,
	db: Db = getDb()
): void {
	const machine = answer.figures.id;
	db.transaction(() => {
		const now = getServer(row.id, db);
		if (!now) throw new NotListed(m.servers_error_gone());
		mustFit({ name: input.name, machine }, row.id, db);
		db.update(remoteServer)
			.set({
				name: input.name,
				group: input.group ?? now.group,
				url: input.url,
				keySecret: encryptSecret(input.key),
				...(now.machine === machine ? {} : { machine, setupSecret: null })
			})
			.where(eq(remoteServer.id, row.id))
			.run();
	});
	record(row.id, answer, new Date(), db);
}

/** A key made anew for a server of the list: the pairing that made it ended the one of before. */
export function renewKey(row: ServerRow, key: string, db: Db = getDb()): void {
	db.update(remoteServer)
		.set({ keySecret: encryptSecret(key) })
		.where(eq(remoteServer.id, row.id))
		.run();
}

export function removeServer(row: ServerRow, db: Db = getDb()): void {
	const used = db
		.select({ name: dbStandby.name })
		.from(dbStandby)
		.where(or(eq(dbStandby.serverId, row.id), eq(dbStandby.witnessId, row.id)))
		.get();
	if (used) throw new Error(m.servers_error_standby({ name: used.name }));
	db.delete(remoteServer).where(eq(remoteServer.id, row.id)).run();
	resolve('server.down', row.id, { title: say('server_removed', { name: row.name }) }, { db });
}

/**
 * The key that opens the first account there; null: it has one, or was not installed from here, or
 * the last question to it was not answered by the machine the key is of.
 */
export const setupTokenOf = (row: ServerRow): string | null =>
	row.setupSecret && setupOpen(row) && row.lastError === null
		? decryptSecret(row.setupSecret)
		: null;
export const keyOf = (row: Pick<ServerRow, 'keySecret'>): string => decryptSecret(row.keySecret);

/** What holds from the first time on: waiting does not mend it. The rest is `server_down`. */
const titles: Partial<Record<ServerState, 'server_refused' | 'server_changed'>> = {
	refused: 'server_refused',
	changed: 'server_changed'
};

/**
 * Writes down an answer or a problem and tells when the state changes. Both or neither: a state that
 * was stored and an alert that was not would never be told, since the next look finds no change.
 */
const record = (id: string, said: Answer | ServerProblem, now: Date, db: Db): void =>
	db.transaction(() => write(id, said, now, db));
function write(id: string, said: Answer | ServerProblem, now: Date, db: Db): void {
	const row = getServer(id, db);
	if (!row) return;
	// a rebuilt server, or an address that leads elsewhere now: its figures are not this server's
	const result =
		!(said instanceof ServerProblem) && row.machine && said.figures.id !== row.machine
			? new ServerProblem('changed', say('server_other_machine', { host: said.figures.hostname }))
			: said;
	const at = now.toISOString();
	if (!(result instanceof ServerProblem)) {
		db.update(remoteServer)
			.set({ ...answered(result, at), ...(row.state === 'up' ? {} : { since: at }) })
			.where(eq(remoteServer.id, id))
			.run();
		if (row.state !== 'up' && row.state !== 'unknown')
			resolve('server.down', id, { title: say('server_up', { name: row.name }) }, { db });
		return;
	}
	const lastError = storeReason(result.reason);
	if (result.kind === 'unmeasured') {
		db.update(remoteServer).set({ lastError }).where(eq(remoteServer.id, id)).run();
		return;
	}
	const failures = row.failures + 1;
	const state: ServerState =
		result.kind !== 'down' ? result.kind : failures >= SERVER_DOWN_AFTER ? 'down' : row.state;
	const changed = state !== row.state;
	db.update(remoteServer)
		.set({ state, failures, lastError, ...(changed ? { since: at } : {}) })
		.where(eq(remoteServer.id, id))
		.run();
	if (!changed) return;
	const { name } = row;
	fire(
		'server.down',
		id,
		{
			severity: 'critical',
			title: say(titles[state] ?? 'server_down', { name }),
			body: say('reason_of', { subject: row.url, reason: result.reason }),
			data: { url: row.url }
		},
		{ db }
	);
}

/** Asks one server now. An answer to an address or a key it no longer has is not written down. */
export async function checkServer(
	row: ServerRow,
	{ db = getDb(), ask = askServer, now = new Date() }: { db?: Db; ask?: Ask; now?: Date } = {}
): Promise<void> {
	let result: Answer | ServerProblem;
	try {
		result = await ask(row.url, keyOf(row));
	} catch (e) {
		if (!(e instanceof ServerProblem)) throw e;
		result = e;
	}
	const current = getServer(row.id, db);
	if (current?.url === row.url && current.keySecret === row.keySecret)
		record(row.id, result, now, db);
}

/** Asked side by side: servers that do not answer hold a place for their whole timeout. */
const AT_ONCE = 16;

/** The minute task. One server that cannot be asked does not keep the others from being asked. */
export async function watchServers(deps: { db?: Db; ask?: Ask; now?: Date } = {}): Promise<number> {
	const rows = listServers(deps.db);
	const left = [...rows];
	const worker = async (): Promise<void> => {
		for (let row = left.shift(); row; row = left.shift())
			await checkServer(row, deps).catch((err: unknown) =>
				log.warn({ server: row?.id, err: errMessage(err) }, 'a server was not asked')
			);
	};
	await Promise.all(Array.from({ length: Math.min(AT_ONCE, rows.length) }, worker));
	if (rows.length) publishScopes(['servers']);
	return rows.length;
}
