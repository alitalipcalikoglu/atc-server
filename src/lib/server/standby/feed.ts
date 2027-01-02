// What this server gives to another one that keeps a copy of its databases: which there are, and the
// copy of the whole and the log of changes that going back to a moment (databases/rewind.ts) writes.
import { z } from 'zod';
import * as m from '#lib/paraglide/messages.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { containerNamed } from '#lib/server/databases/containers.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { updateJobKind } from '#lib/server/databases/holds.js';
import { listBases, runIn } from '#lib/server/databases/rewind.js';
import { logFolder } from '#lib/server/databases/rewind-files.js';
import { listDatabases, secretsOf } from '#lib/server/databases/rows.js';
import type { BaseRow, DatabaseRow } from '#lib/server/databases/types.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { downloadStream } from '#lib/server/host/files.js';
import { runningJob } from '#lib/server/platform/jobs.js';
import { WAL_HISTORY, WAL_PIECE } from '#lib/shared/agent/ops/rewind.js';
import { errMessage } from '#lib/shared/error-message.js';

type Deps = { db?: Db; agent?: AgentLike };

const text = z.string().max(300);
export const offeredOut = z.array(
	z.object({
		id: text,
		name: text,
		engine: text,
		image: text,
		/** A copy can follow it: it writes its log and runs there. */
		ready: z.boolean()
	})
);
export const offered = (db: Db = getDb()): z.infer<typeof offeredOut> =>
	listDatabases(db).map((d) => ({
		id: d.id,
		name: d.name,
		engine: d.engine,
		image: d.image,
		ready: !!engineOf(d).standby && d.rewindDays !== null && d.made && d.movedTo === null
	}));

const piece = z.object({ name: text, size: z.number().int().nonnegative() });
export const feedOut = z.object({
	/** Of the processor: the files of one kind cannot be read by another. */
	arch: text,
	engine: text,
	image: text,
	volume: text,
	dbName: text.nullable(),
	dbUser: text.nullable(),
	memoryMb: z.number().int().positive().max(4_194_304).nullable(),
	movedTo: text.nullable(),
	movedBy: text.nullable(),
	/** Work on it is going on there: it may be about to move. */
	busy: z.boolean(),
	/** Every change is written to the log. */
	logged: z.boolean(),
	running: z.boolean(),
	/** Why the log is not being written although it should be. */
	problem: z.string().max(4000).nullable(),
	/** The newest copy of the whole that the log is whole from. */
	base: z.object({ id: z.number().int(), size: z.number() }).nullable(),
	pieces: z.array(piece),
	histories: z.array(piece),
	more: z.boolean(),
	gap: z.boolean()
});
export type Feed = z.infer<typeof feedOut>;

const newestBase = (row: DatabaseRow, db: Db): BaseRow | undefined =>
	listBases(row.id, db)
		.filter((b) => b.status === 'ok' && b.volume === row.volume && b.closedAt === null)
		.at(-1);

/** How the database stands and what its log has behind `after`; null: from the newest copy on. */
export async function feedOf(
	row: DatabaseRow,
	after: string | null,
	deps: Deps = {}
): Promise<Feed> {
	const a = deps.agent ?? agent;
	const base = newestBase(row, deps.db ?? getDb());
	const logged = row.rewindDays !== null && engineOf(row).standby !== undefined;
	const running = (await containerNamed(a, row.containerName))?.state === 'running';
	const watch = engineOf(row).rewind?.watch;
	const problem =
		logged && running && watch
			? await runIn(a, row.containerName, 'log', watch(row, secretsOf(row)), {}, 30_000).then(
					() => null,
					(e: unknown) => errMessage(e).slice(0, 4000)
				)
			: null;
	const files = logged
		? await a.call(
				'rewind.pieces',
				{
					folder: logFolder(row),
					after,
					// with ten minutes to spare, as the clean-up of the log has them
					since: base ? Math.max(0, Math.floor(Date.parse(base.startedAt) / 1000) - 600) : 0
				},
				{ timeoutMs: 60_000 }
			)
		: { pieces: [], histories: [], more: false, gap: false };
	return {
		arch: process.arch,
		engine: row.engine,
		image: row.image,
		volume: row.volume,
		dbName: row.dbName,
		dbUser: row.dbUser,
		memoryMb: row.memoryMb,
		movedTo: row.movedTo,
		movedBy: row.movedTo === null ? null : row.movedBy,
		busy: runningJob(updateJobKind(row.id)) !== undefined,
		logged,
		running,
		problem,
		base: base ? { id: base.id, size: base.size } : null,
		...files
	};
}

/** One file of it, and how long it is; the server of the database itself writes to that folder. */
export async function feedFile(
	row: DatabaseRow,
	which: { base: number } | { piece: string },
	deps: Deps = {}
): Promise<{ size: number; body: ReadableStream<Uint8Array> }> {
	const a = deps.agent ?? agent;
	let path: string;
	if ('base' in which) {
		const base = listBases(row.id, deps.db ?? getDb()).find(
			(b) => b.id === which.base && b.status === 'ok'
		);
		if (!base) throw new Error(m.rewind_error_no_copy());
		path = base.path;
	} else {
		if (!WAL_PIECE.test(which.piece) && !WAL_HISTORY.test(which.piece))
			throw new Error(m.db_error_invalid());
		path = `${logFolder(row)}/${which.piece}`;
	}
	const { size } = await a.call('fs.stat', { path }, { timeoutMs: 20_000 });
	return { size, body: downloadStream(path, { size, from: a, plain: true }) };
}
