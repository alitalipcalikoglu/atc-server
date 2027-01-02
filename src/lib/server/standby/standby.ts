// A copy of a PostgreSQL database of another server, kept here and always a minute or two behind it:
// its files once, and from then on every piece of its log as soon as the other server has packed it
// away. This side asks and the other one only answers. A piece that is missing in between ends the
// following: then the copy is made anew.
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import * as m from '#lib/paraglide/messages.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { encryptSecret } from '#lib/server/crypto.js';
import {
	containerNamed,
	createContainerOf,
	dataPathIn,
	pullWithProgress
} from '#lib/server/databases/containers.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { LOG_DIR } from '#lib/server/databases/engines/rewind-parts.js';
import type { DatabaseStandby } from '#lib/server/databases/engines/types.js';
import { runIn } from '#lib/server/databases/rewind.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { dbStandby } from '#lib/server/db/schema.js';
import { stopAndRemove } from '#lib/server/docker/container-ops.js';
import { uploadFromBody } from '#lib/server/host/files.js';
import { type Job, runningJob, startJob } from '#lib/server/platform/jobs.js';
import { ownIdentity } from '#lib/server/platform/own-identity.js';
import { publishScopes } from '#lib/server/platform/live.js';
import { removeGone } from '#lib/server/platform/remove-files.js';
import { noSpaceText } from '#lib/server/platform/room.js';
import { fire, resolve } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { callText } from '#lib/server/servers/parts.js';
import { getServer } from '#lib/server/servers/servers.js';
import { engineRepo, IMAGE_TAG, NAME_FORM } from '#lib/databases.js';
import type { JobKind } from '#lib/job-kinds.js';
import { WAL_HISTORY, WAL_PIECE } from '#lib/shared/agent/ops/rewind.js';
import { notThere } from '#lib/shared/agent/protocol.js';
import { lacking } from '#lib/shared/disk-room.js';
import { errMessage } from '#lib/shared/error-message.js';
import { REWIND_DIR } from '#lib/shared/paths.js';
import type { Feed } from './feed.js';
import { type Here, type Link, linkOf, type Piece } from './link.js';

export type StandbyRow = typeof dbStandby.$inferSelect;
export type StandbyDeps = {
	db?: Db;
	agent?: AgentLike;
	link?: (s: StandbyRow) => Link;
	waitMs?: number;
	room?: typeof lacking;
	here?: () => Here;
};
export type Kept = { db: Db; a: AgentLike; link: Link; waitMs: number; here: () => Here };
const thisServer = (): Here => ({ name: hostname(), id: ownIdentity().id });

export const standbyJobKind = (id: string): JobKind => `db.standby:${id}`;
const alertKey = (id: string): string => `copy:${id}`;

export const listStandbys = (db: Db = getDb()): StandbyRow[] =>
	db.select().from(dbStandby).orderBy(dbStandby.name).all();
export const getStandby = (id: string, db: Db = getDb()): StandbyRow | undefined =>
	db.select().from(dbStandby).where(eq(dbStandby.id, id)).get();
export const setStandby = (db: Db, id: string, set: Partial<StandbyRow>): void => {
	db.update(dbStandby).set(set).where(eq(dbStandby.id, id)).run();
	publishScopes(['databases']);
};

const serverLink = (s: StandbyRow, db: Db): Link => {
	const server = getServer(s.serverId, db);
	if (!server) throw new Error(m.servers_error_gone());
	return linkOf(server, s.remoteId);
};
export function keptOf(s: StandbyRow, deps: StandbyDeps): Kept {
	const db = deps.db ?? getDb();
	return {
		db,
		a: deps.agent ?? agent,
		link: deps.link ? deps.link(s) : serverLink(s, db),
		waitMs: deps.waitMs ?? 3000,
		here: deps.here ?? thisServer
	};
}
export const serverNameOf = (s: StandbyRow, db: Db): string =>
	getServer(s.serverId, db)?.name ?? '';

/** Beside the folders of this server's own databases, whose names begin with a letter or a digit. */
const folderOf = (id: string): string => `${REWIND_DIR}/.standby/${id}`;
export const standbyVolume = (id: string): string => `atc-standby-${id}-data`;
/** The copy as the parts that work on a container of a database take it. */
export const asDatabase = (s: StandbyRow): DatabaseRow => ({
	id: s.id,
	name: s.name,
	engine: 'postgres',
	image: s.image,
	containerName: `atc-standby-${s.id}`,
	volume: standbyVolume(s.id),
	port: null,
	dbName: s.dbName,
	dbUser: s.dbUser,
	// its data brings its own; the image only wants to see one
	passwordEnc: encryptSecret(randomBytes(18).toString('base64url')),
	rootPasswordEnc: null,
	pending: null,
	memoryMb: s.memoryMb,
	replicaSet: false,
	made: true,
	rewindDays: null,
	guard: null,
	movedTo: null,
	movedBy: null,
	createdAt: s.createdAt,
	updatedAt: s.createdAt
});
const parts = (): DatabaseStandby => engineOf({ engine: 'postgres' }).standby!;

export type Standing = { following: boolean; at: string; oldest: string };
/** How far the copy is; throws while it does not take questions. */
export async function standingOf(k: Pick<Kept, 'a' | 'db'>, s: StandbyRow): Promise<Standing> {
	const now = getStandby(s.id, k.db) ?? s;
	if (!now.renamed) return standingAs(k.a, now);
	// the new names are its own once it has read that far in the log
	const names = renamedTo.parse(JSON.parse(now.renamed));
	const as = await standingAs(k.a, { ...now, ...names }, names.dbName).catch(() => null);
	if (!as) return standingAs(k.a, now);
	setStandby(k.db, s.id, { ...names, renamed: null });
	return as;
}
const renamedTo = z.object({ dbName: z.string(), dbUser: z.string() });
/** Keeps the names the database has there, when they are others than the copy's. */
function noteNames(k: Kept, s: StandbyRow, feed: Feed): void {
	const { dbName, dbUser } = feed;
	const same = dbName === s.dbName && dbUser === s.dbUser;
	const renamed = same || !ownKind(feed) ? null : JSON.stringify({ dbName, dbUser });
	if (renamed !== s.renamed) setStandby(k.db, s.id, { renamed });
}
async function standingAs(a: AgentLike, s: StandbyRow, db?: string): Promise<Standing> {
	const row = asDatabase(s);
	const { lines } = await runIn(
		a,
		row.containerName,
		'status',
		parts().status(row, db),
		{},
		30_000
	);
	const [following, at, oldest] = (lines.at(-1) ?? '').split('|');
	if (!/^[0-9A-F]+\/[0-9A-F]+$/.test(at ?? '')) throw new Error(lines.join('\n') || 'status');
	return { following: following === 't', at, oldest: oldest ?? '' };
}

const PIECE_BYTES = 16n * 1024n * 1024n;
/** Where a piece of the log begins, by its name. */
const beginOf = (piece: string): bigint =>
	(BigInt(`0x${piece.slice(8, 16)}`) << 32n) + BigInt(`0x${piece.slice(16, 24)}`) * PIECE_BYTES;
const placeOf = (at: string): bigint => {
	const [high, low] = at.split('/');
	return (BigInt(`0x${high}`) << 32n) + BigInt(`0x${low}`);
};
/**
 * Whether the copy has read this piece. `before`: how far it was a moment ago. The last change of a
 * full piece may end in the next one, so standing still inside the piece counts as well; standing at
 * its very beginning does not: that piece cannot be read.
 */
export function hasRead(piece: string, at: string, before?: string): boolean {
	const begin = beginOf(piece);
	const now = placeOf(at);
	return now >= begin + PIECE_BYTES || (now > begin && at === before);
}

/** How many pieces one look fetches at most: 3 GB a minute before they were packed. */
const AT_ONCE = 200;

async function keep(k: Kept, file: Piece, path: string): Promise<void> {
	try {
		const size = await uploadFromBody(file.body, { path, size: file.size, overwrite: true }, k.a);
		if (size !== file.size) throw new Error(`${path}: ${size} / ${file.size}`);
	} finally {
		await file.close?.();
	}
}

/**
 * Fetches what the other server has written since; true when everything it had is here. `signal`
 * ends it between two pieces.
 */
export async function fetchLog(
	k: Kept,
	s: StandbyRow,
	feed: Feed,
	signal?: AbortSignal
): Promise<boolean> {
	noteNames(k, s, feed);
	const folder = `${folderOf(s.id)}/log`;
	for (const h of feed.histories) {
		if (!WAL_HISTORY.test(h.name)) continue;
		const path = `${folder}/${h.name}`;
		const here = await k.a.call('fs.stat', { path }, { timeoutMs: 20_000 }).then(
			() => true,
			(e: unknown) => {
				if (notThere(e)) return false;
				throw e;
			}
		);
		if (!here) await keep(k, await k.link.piece(h.name, signal), path);
	}
	const next = feed.pieces.slice(0, AT_ONCE);
	for (const p of next) {
		signal?.throwIfAborted();
		if (!WAL_PIECE.test(p.name)) throw new Error(m.standby_error_answer());
		await keep(k, await k.link.piece(p.name, signal), `${folder}/${p.name}`);
		setStandby(k.db, s.id, { lastPiece: p.name });
	}
	return !feed.more && next.length === feed.pieces.length;
}

/** Why the copy cannot follow the database as it is there now; null: it can. */
export function unfit(s: Pick<StandbyRow, 'remoteVolume'>, feed: Feed): string | null {
	if (feed.movedTo) return m.standby_error_moved({ server: feed.movedTo });
	if (!feed.logged) return m.standby_error_no_log();
	if (s.remoteVolume !== null && feed.volume !== s.remoteVolume) return m.standby_error_volume();
	if (feed.gap) return m.standby_error_gap();
	return null;
}

const create = (k: Kept, s: StandbyRow, path: string, cmd: string[]) =>
	createContainerOf(k.a, asDatabase(s), { password: 'none', rootPassword: null }, path, {
		labels: { 'atc.standby': s.id },
		cmd,
		binds: [{ source: `${folderOf(s.id)}/log`, target: LOG_DIR, readOnly: true }]
	});

/** Everything of the copy but its record; `volume: false`: its data stays, a database has it now. */
export async function removeParts(
	{ a }: Pick<Kept, 'a'>,
	s: StandbyRow,
	{ volume = true } = {}
): Promise<void> {
	const name = asDatabase(s).containerName;
	if (await containerNamed(a, name)) await stopAndRemove(a, name);
	if (volume)
		await a
			.call('docker.volume.remove', { name: standbyVolume(s.id) }, { timeoutMs: 60_000 })
			.catch((e: unknown) => {
				if (!notThere(e)) throw e;
			});
	await removeGone(a, folderOf(s.id), { recursive: true });
}

/**
 * What the other server names is run and given to commands here: only PostgreSQL's own image, and
 * names of the form this panel makes itself.
 */
export function ownKind({ image, dbName, dbUser }: Pick<Feed, 'image' | 'dbName' | 'dbUser'>) {
	const cut = image.indexOf(':');
	return (
		image.slice(0, cut) === engineRepo('postgres') &&
		IMAGE_TAG.test(image.slice(cut + 1)) &&
		[dbName, dbUser].every((n) => n !== null && NAME_FORM.test(n))
	);
}

/** Makes the copy, or makes it anew. */
async function copy(
	k: Kept,
	id: string,
	emit: (line: string) => void,
	signal: AbortSignal,
	room: typeof lacking
): Promise<void> {
	const before = getStandby(id, k.db)!;
	setStandby(k.db, id, { ...{ state: 'copying', error: null, syncedAt: null }, renamed: null });
	const feed = await k.link.feed(null);
	const no = unfit({ remoteVolume: null }, feed);
	if (no) throw new Error(no);
	if (!feed.running) throw new Error(m.standby_error_stopped());
	if (!engineOf({ engine: feed.engine as DatabaseRow['engine'] })?.standby)
		throw new Error(m.standby_error_engine());
	if (feed.arch !== process.arch)
		throw new Error(m.standby_error_arch({ there: feed.arch, here: process.arch }));
	if (!feed.base) throw new Error(m.standby_error_no_base());
	if (!ownKind(feed)) throw new Error(m.standby_error_answer());
	emit(m.standby_step_clean());
	await removeParts(k, before);
	const short = await room([REWIND_DIR]);
	if (short) throw new Error(noSpaceText(short));
	const s: StandbyRow = {
		...before,
		...{ image: feed.image, dbName: feed.dbName, dbUser: feed.dbUser, memoryMb: feed.memoryMb },
		...{ remoteVolume: feed.volume, lastPiece: null }
	};
	setStandby(k.db, id, s);
	const folder = folderOf(id);
	for (const [path, mode] of [
		[REWIND_DIR, 0o700],
		[`${REWIND_DIR}/.standby`, 0o700],
		[folder, 0o700],
		[`${folder}/log`, 0o755]
	] as const)
		await k.a.call('fs.mkdir', { path, mode }, { timeoutMs: 20_000 });
	await pullWithProgress(k.a, s.image, emit);
	emit(m.standby_step_base({ bytes: feed.base.size }));
	const file = `${folder}/base.tar.gz`;
	await keep(k, await k.link.base(feed.base.id, signal), file);
	const row = asDatabase(s);
	const path = await dataPathIn(k.a, row);
	const helper = parts();
	await create(k, s, path, helper.helper);
	await runIn(k.a, row.containerName, 'unpack the copy', helper.unpack, { stdinFile: file });
	await stopAndRemove(k.a, row.containerName);
	await removeGone(k.a, file, { recursive: false });
	emit(m.standby_step_log());
	let next: Feed = feed;
	let all = await fetchLog(k, s, next, signal);
	await create(k, s, path, helper.server);
	// it takes questions once it has read as far as the copy was going on
	for (;;) {
		signal.throwIfAborted();
		const open = await standingOf(k, s).catch(() => null);
		if (open && all) break;
		if ((await containerNamed(k.a, row.containerName))?.state !== 'running')
			throw new Error(m.standby_error_start());
		await sleep(all ? k.waitMs : 0, undefined, { signal });
		next = await k.link.feed(getStandby(id, k.db)?.lastPiece ?? null);
		const ended = unfit(s, next);
		if (ended) throw new Error(ended);
		all = await fetchLog(k, s, next, signal);
	}
	setStandby(k.db, id, { state: 'following', syncedAt: new Date().toISOString(), error: null });
	resolve('db.standby', alertKey(id), { title: say('standby_ok', { name: s.name }) }, { db: k.db });
	emit(m.standby_step_done());
}

/** Begins the copy, as a job; what fails is kept with the reason and can be tried again. */
export function copyStandby(s: StandbyRow, deps: StandbyDeps = {}): Job {
	const k = keptOf(s, deps);
	return startJob(
		standbyJobKind(s.id),
		async (emit, signal) => {
			try {
				await copy(k, s.id, emit, signal, deps.room ?? lacking);
				return { ok: true };
			} catch (e) {
				const why = callText(e) ?? errMessage(e);
				setStandby(k.db, s.id, { state: 'broken', error: why.slice(0, 2000) });
				throw new Error(why, { cause: e });
			}
		},
		{ exclusive: true, cancellable: true }
	);
}

export function addStandby(
	input: { serverId: string; remoteId: string; name: string },
	db: Db = getDb()
): StandbyRow {
	return db
		.insert(dbStandby)
		.values({
			id: randomBytes(5).toString('hex'),
			...input,
			state: 'copying',
			createdAt: new Date().toISOString()
		})
		.returning()
		.get();
}

/** Behind for longer than this, somebody is told. */
const LATE_MS = 15 * 60_000;
/** How far each copy was at the look before. */
const stood = new Map<string, string>();

/** One look at a copy: the log behind the last piece is fetched, and what it has read goes. */
export async function follow(k: Kept, s: StandbyRow, now = new Date()): Promise<void> {
	const feed = await k.link.feed(s.lastPiece);
	if (s.wanted !== null && feed.movedBy === k.here().id) {
		// it was asked to come here, and ended there after the answer was given up: on with it
		setStandby(k.db, s.id, { state: 'taking', error: null });
		return;
	}
	const no = unfit(s, feed);
	if (no) {
		setStandby(k.db, s.id, { state: 'broken', error: no });
		return;
	}
	const all = await fetchLog(k, s, feed);
	const name = asDatabase(s).containerName;
	if ((await containerNamed(k.a, name))?.state !== 'running')
		await k.a.call(
			'docker.container.action',
			{ id: name, action: 'start', timeoutSec: 60 },
			{ timeoutMs: 90_000 }
		);
	const at = await standingOf(k, s);
	const last = getStandby(s.id, k.db)?.lastPiece ?? null;
	const read = last === null || hasRead(last, at.at, stood.get(s.id));
	stood.set(s.id, at.at);
	// a server that is stopped writes nothing: what is here is all there is
	const said = feed.problem ?? null;
	const synced = all && read && said === null;
	setStandby(k.db, s.id, { error: said, ...(synced ? { syncedAt: now.toISOString() } : {}) });
	const folder = `${folderOf(s.id)}/log`;
	if (!/^[0-9A-F]{24}$/.test(at.oldest)) return;
	const { entries } = await k.a.call(
		'fs.list',
		{ path: folder, hidden: true },
		{ timeoutMs: 60_000 }
	);
	for (const e of entries)
		if (WAL_PIECE.test(e.name) && e.name < `${at.oldest}.gz`)
			await removeGone(k.a, `${folder}/${e.name}`, { recursive: false });
}

/** Tells of a copy that no longer follows or is far behind, and when it is well again. */
export function tellStanding(db: Db, id: string, now = new Date()): void {
	const s = getStandby(id, db);
	if (!s || s.state === 'copying' || s.state === 'telling') return;
	const names = { name: s.name, server: serverNameOf(s, db) };
	const late = now.getTime() - Date.parse(s.syncedAt ?? s.createdAt) > LATE_MS;
	const following = s.state === 'following';
	if (!following || late)
		fire(
			'db.standby',
			alertKey(id),
			{
				severity: 'warning',
				title: say(following ? 'standby_late' : 'standby_broken', names),
				body: s.error ?? ''
			},
			{ db }
		);
	else resolve('db.standby', alertKey(id), { title: say('standby_ok', { name: s.name }) }, { db });
}

/** Every minute: each copy gets what was written since. */
export async function tendStandbys(deps: StandbyDeps & { now?: Date } = {}): Promise<void> {
	const db = deps.db ?? getDb();
	await Promise.all(
		listStandbys(db).map(async (s) => {
			if (runningJob(standbyJobKind(s.id))) return;
			// the panel ended in the middle of the copy
			if (s.state === 'copying')
				setStandby(db, s.id, { state: 'broken', error: m.standby_error_cut() });
			// it was asked to take the place, and the other server kept it: it follows again
			if (s.state === 'taking' && !s.databaseId) {
				const k = keptOf(s, deps);
				const kept = await k.link.feed(s.lastPiece).catch(() => null);
				const stays = kept?.movedTo === null && !kept.busy;
				const at = stays ? await standingOf(k, s).catch(() => null) : null;
				if (at?.following) setStandby(db, s.id, { state: 'following', error: null, wanted: null });
			}
			if (s.state === 'following')
				await follow(keptOf(s, deps), s, deps.now).catch((e: unknown) =>
					setStandby(db, s.id, { error: (callText(e) ?? errMessage(e)).slice(0, 2000) })
				);
			tellStanding(db, s.id, deps.now);
		})
	);
}
