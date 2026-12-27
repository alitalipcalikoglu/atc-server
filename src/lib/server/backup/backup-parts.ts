// Which snapshots of a repository belong to one backup: as the panel wrote it down, as the backup's
// own list in the repository says, or by their time.
import { randomUUID } from 'node:crypto';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { BackupRepo } from '#lib/server/backup/backup-repos.js';
import { partsOf } from '#lib/server/backup/backup-runs.js';
import { RESTORE_DIR } from '#lib/server/backup/backup-selection.js';
import { recordSet } from '#lib/server/backup/backup-sets.js';
import type { Db } from '#lib/server/db/index.js';
import { LISTED_TAG, serverOf } from '#lib/backups.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';
import * as m from '#lib/paraglide/messages.js';
import {
	MANIFEST_FILE,
	MANIFEST_READ_MAX,
	MANIFEST_TAG,
	manifestFor,
	manifestParts,
	manifestStatus
} from '#lib/backup-manifest.js';

/**
 * Whether two snapshots are of one server. The name alone does not tell where two servers carry the
 * same one; a snapshot without an identity goes by its name.
 */
const sameServer = (a: ResticSnapshot, b: ResticSnapshot): boolean => {
	const [x, y] = [serverOf(a.tags), serverOf(b.tags)];
	return a.hostname === b.hostname && (x === null || y === null || x === y);
};

/**
 * What was saved together with a file snapshot. `parts`: the snapshots the panel recorded for that
 * backup (`partsOf`); without that record a backup starts with the files, then the databases and
 * Docker follow until the next one starts. Repositories may be shared by several servers.
 */
export function sameBackup(
	all: readonly ResticSnapshot[],
	filesId: string,
	parts: ReadonlySet<string> | null = null
): ResticSnapshot[] {
	const at = (s: ResticSnapshot) => Date.parse(s.time);
	const files = all.find((s) => s.id === filesId);
	if (!files) return [];
	// a part saved late (a slow dump, a clock change) or a backup started on another server in
	// between does not move it to the wrong backup
	if (parts) return all.filter((s) => parts.has(s.id));
	const ours = all.filter((s) => sameServer(s, files));
	const next = Math.min(
		...ours.filter((s) => s.tags.includes('files') && at(s) > at(files)).map(at)
	);
	return ours.filter((s) => !s.tags.includes('files') && at(s) >= at(files) && at(s) < next);
}

/** The backup names a list of its parts that is not in the repository: its parts are not known. */
export class PartsLost extends Error {
	constructor() {
		super(m.restore_error_parts_lost());
	}
}

/** Lists read out of the repository at once, at most (before: a page of many asked all at once). */
const MANIFEST_READS_AT_ONCE = 2;
/** Reads waiting for their turn, at most; one more is refused (as a list not readable now). */
export const MANIFEST_READS_WAITING = 16;
let reading = 0;
const readQueue: (() => void)[] = [];
async function readTurn<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
	if (reading >= MANIFEST_READS_AT_ONCE) {
		if (readQueue.length >= MANIFEST_READS_WAITING)
			throw new Error('too many lists of parts are waiting to be read');
		signal?.throwIfAborted();
		await new Promise<void>((go, no) => {
			const turn = () => {
				signal?.removeEventListener('abort', leave);
				go();
			};
			// whoever asked gave up (the page answered without it): it leaves the queue
			const leave = () => {
				const i = readQueue.indexOf(turn);
				if (i >= 0) readQueue.splice(i, 1);
				no(signal?.reason instanceof Error ? signal.reason : new Error('given up'));
			};
			readQueue.push(turn);
			signal?.addEventListener('abort', leave, { once: true });
		});
	} else reading++;
	try {
		return await work();
	} finally {
		const next = readQueue.shift();
		if (next) next();
		else reading--;
	}
}

/** Lists read lately: a few, for a while; a list that could not be read is asked for again. */
const MANIFEST_CACHE_MAX = 64;
const MANIFEST_CACHE_MS = 10 * 60_000;
const manifests = new Map<
	string,
	{ at: number; parts: Promise<Set<string> | null>; settled: boolean }
>();
/** Tests: the panel started again. */
export const forgetManifests = (): void => manifests.clear();

/**
 * The snapshots of the backup a file snapshot belongs to: as the panel recorded them, otherwise as
 * the list the backup wrote into the repository says (another server's backup, a lost panel);
 * null when neither is there, and the parts are matched by their time.
 */
export function partsOfBackup(
	all: readonly ResticSnapshot[],
	filesId: string,
	{
		db,
		restic,
		a,
		repo,
		signal,
		complete = false
	}: {
		db: Db;
		restic: AgentLike;
		a: AgentLike;
		repo: Pick<BackupRepo, 'id' | 'spec'> | null;
		/** Whoever asks gave up: a read still waiting for its turn leaves the queue. */
		signal?: AbortSignal;
		/** `all` is every snapshot of the repository: a part it lacks is gone, not past its end. */
		complete?: boolean;
	}
): Promise<Set<string> | null> {
	const known = repo ? partsOf(repo.id, filesId, db) : null;
	const files = all.find((s) => s.id === filesId);
	if (known || !files || !repo) return Promise.resolve(known);
	const key = `${repo.id}:${filesId}:${complete ? 'all' : 'some'}`;
	const now = Date.now();
	for (const [k, v] of manifests)
		if (v.settled && now - v.at > MANIFEST_CACHE_MS) manifests.delete(k);
	const cached = manifests.get(key);
	if (cached) return cached.parts;
	const at = (s: ResticSnapshot) => Date.parse(s.time);
	// since 1.45.0 the list is named after its file snapshot; one written before is found by its
	// time: the first ones after the file snapshot, of the same server
	const named = manifestFor(all, files);
	// a server that names its lists wrote one for this backup too: without it the parts are
	// not guessed by their time, they could be another backup's
	// the file snapshot says so itself (since 1.47.0), whatever happened to older lists
	const naming =
		!named &&
		(files.tags.includes(LISTED_TAG) ||
			all.some(
				(s) =>
					s.tags.includes(MANIFEST_TAG) &&
					sameServer(s, files) &&
					at(s) <= at(files) &&
					s.paths.some((p) => p !== `/${MANIFEST_FILE}` && p.startsWith('/atc-backup-manifest-'))
			));
	if (naming) return Promise.reject(new PartsLost());
	const candidates = named
		? [{ s: named.list, path: named.path }]
		: all
				.filter(
					(s) =>
						s.tags.includes(MANIFEST_TAG) &&
						s.paths.includes(`/${MANIFEST_FILE}`) &&
						sameServer(s, files) &&
						at(s) >= at(files)
				)
				.sort((x, y) => at(x) - at(y))
				.slice(0, 3)
				.map((s) => ({ s, path: `/${MANIFEST_FILE}` }));
	let unreadable = false;
	const read = async (): Promise<Set<string> | null> => {
		for (const { s, path } of candidates) {
			// a file of its own; two reads of one list (the page and retention, or one
			// repository and its copy) would remove each other's
			const file = `${RESTORE_DIR()}/manifest-${s.id.slice(0, 16)}-${randomUUID()}.json`;
			try {
				await restic.call(
					'restic.dump',
					{ repo: repo.spec, snapshot: s.id, path, outFile: file },
					{ timeoutMs: 120_000 }
				);
				const { content } = await a.call(
					'fs.read',
					{ path: file, maxBytes: MANIFEST_READ_MAX },
					{ timeoutMs: 20_000 }
				);
				const listed = manifestParts(content, filesId, all);
				if (listed) {
					// read once: kept with the backups this panel made. Before: a part the list names
					// that is gone makes the backup partial, whatever the list says of it; one that may
					// only be past the end of a cut list leaves it unknown, and it is read again with
					// the whole list (retention), not written down short of it
					if (listed.missing === 0 || complete)
						recordSet(
							repo.id,
							filesId,
							[...listed.found],
							// a repaired part lacks what could not be read
							listed.missing ||
								all.some((x) => x.original && (x.id === filesId || listed.found.has(x.id)))
								? 'partial'
								: manifestStatus(content),
							db
						);
					return listed.found;
				}
			} catch {
				// unreadable (the repository away for a moment): the next one, or the older way, and
				// asked for again next time
				unreadable = true;
			} finally {
				await a.call('fs.delete', { paths: [file], recursive: false }).catch(() => undefined);
			}
		}
		return null;
	};
	const found = readTurn(read, signal).then((parts) => {
		if (!parts && unreadable) manifests.delete(key);
		// a named list that could not be read is not replaced by a guess either
		if (!parts && named)
			throw unreadable ? new Error(m.restore_error_parts_lost()) : new PartsLost();
		return parts;
	});
	const entry = { at: now, parts: found, settled: false };
	found.then(
		() => void (entry.settled = true),
		() => manifests.delete(key)
	);
	manifests.set(key, entry);
	// only a read that ended makes room; one still running is shared, never asked twice
	for (const [k, v] of manifests) {
		if (manifests.size <= MANIFEST_CACHE_MAX) break;
		if (v.settled) manifests.delete(k);
	}
	return found;
}
