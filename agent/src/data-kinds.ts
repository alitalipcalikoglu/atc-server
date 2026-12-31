// What kind of database keeps its files in a folder, told by the files themselves. A backup knew a
// database by the name of its image and by the standard path of its data: one with another name
// (`bitnami/postgresql`, an image of one's own) or with its data elsewhere (`/config`) was copied
// file by file while it wrote, and the backup said "ok". The files do not
// depend on either.
import { constants, type Dirent } from 'node:fs';
import { open, opendir, readdir } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { mapLimit } from '../../src/lib/shared/limit.ts';
import { throwIfCancelled } from './cancel.ts';

/** 'other': a store with no dump of its own here; its files are only sound while it is stopped. */
export type DataKind = 'postgres' | 'mysql' | 'other';

/** How deep below the folder the data may lie (`/bitnami/postgresql/data`, `/config/databases`). */
export const KIND_DEPTH = 3;
/** Folders looked into at most, for one path: a volume of an application may hold very many. */
export const KIND_FOLDERS = 2000;

/** The kind the entries of one folder tell of. */
export function kindOfEntries(names: ReadonlySet<string>): DataKind | null {
	if (names.has('PG_VERSION') && (names.has('base') || names.has('global'))) return 'postgres';
	// InnoDB's own files beside the system schema
	if (
		(names.has('ibdata1') || names.has('mysql.ibd') || names.has('aria_log_control')) &&
		(names.has('mysql') || names.has('performance_schema') || names.has('mysql.ibd'))
	)
		return 'mysql';
	// MongoDB
	if (['WiredTiger', 'WiredTiger.wt', 'storage.bson'].some((f) => names.has(f))) return 'other';
	// LevelDB and RocksDB: the name of the current list of files, and one such list
	if (names.has('CURRENT') && [...names].some((n) => n.startsWith('MANIFEST-'))) return 'other';
	// LMDB
	if (names.has('data.mdb') && names.has('lock.mdb')) return 'other';
	return null;
}

/** 'unread': a folder could not be read; 'cut': there are more folders than are looked into. */
export type Told = DataKind | 'unread' | 'cut' | null;
/** Nothing there to read: a folder that went meanwhile, or a single file that is bound. */
const NOT_A_FOLDER = new Set(['ENOENT', 'ENOTDIR']);

/**
 * The kind of database below `path`; null: every folder was read and none is one. Breadth first, so
 * the data of the folder itself wins over something deeper.
 */
export async function dataKind(path: string, most = KIND_FOLDERS): Promise<Told> {
	let level = [path];
	let looked = 0;
	let unread = false;
	for (let depth = 0; depth <= KIND_DEPTH && level.length > 0; depth++) {
		const next: string[] = [];
		for (const dir of level) {
			if (++looked > most) return unread ? 'unread' : 'cut';
			const entries = await readdir(dir, { withFileTypes: true }).catch(
				(e: NodeJS.ErrnoException) => {
					if (!NOT_A_FOLDER.has(e.code ?? '')) unread = true;
					return [];
				}
			);
			const kind = kindOfEntries(new Set(entries.map((e) => e.name)));
			if (kind) return kind;
			for (const e of entries)
				if (e.isDirectory() && !e.isSymbolicLink()) next.push(`${dir}/${e.name}`);
		}
		level = next;
	}
	return unread ? 'unread' : null;
}

// ---- before a volume is deleted --------------------------------------------------------------------

/** Deeper and wider than for a backup: here a miss costs the data. */
export const HOLDS_DEPTH = 8;
export const HOLDS_FOLDERS = 5000;
/** Files that name a store by themselves: SQLite, Redis, Access, Firebird, InfluxDB, DuckDB, H2. */
const STORE_FILE = /\.(db|db3|sqlite\d?|s3db|rdb|aof|mdb|fdb|tsm|duckdb|ibd|frm|myd)$/i;
const holdsStore = (entries: readonly Dirent[]): boolean =>
	kindOfEntries(new Set(entries.map((e) => e.name))) !== null ||
	entries.some((e) =>
		e.isDirectory()
			? e.name === 'appendonlydir'
			: // the last is the index of Lucene (Elasticsearch, OpenSearch, Solr)
				STORE_FILE.test(e.name) || /^segments_\w+$/.test(e.name)
	);

/** Files whose first bytes are read at most; a volume with more of them is not looked through. */
export const HOLDS_FILES = 20_000;
/** What a store writes at the start of its file, whatever the file is called: SQLite, Redis, DuckDB. */
function startsAsStore(head: Buffer): boolean {
	const text = head.toString('latin1');
	return (
		text.startsWith('SQLite format 3\0') || /^REDIS\d{4}/.test(text) || text.slice(8, 12) === 'DUCK'
	);
}
/** Whether a file is a store by its first bytes; null when it could not be read. */
async function storeInside(path: string): Promise<boolean | null> {
	try {
		// a link put in the file's place meanwhile leads nowhere, and a pipe does not hold the reader
		const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const { buffer, bytesRead } = await file.read(Buffer.alloc(16), 0, 16, 0);
			return startsAsStore(buffer.subarray(0, bytesRead));
		} finally {
			await file.close();
		}
	} catch {
		return null;
	}
}

export type Holds = 'database' | 'unknown' | null;
/** How long the volumes of one question are looked into, all of them together. */
export const HOLDS_MS = 45_000;
/** Files opened at once: a header is a wait for the disk, not work. */
const HOLDS_AT_ONCE = 8;

/** The entries of a folder, `most` of them; null when it could not be read. */
async function entriesOf(
	dir: string,
	most: number
): Promise<{ list: Dirent[]; whole: boolean } | null> {
	const list: Dirent[] = [];
	try {
		// piece by piece: a folder of a million files is never in memory as a whole
		for await (const e of await opendir(dir, { bufferSize: 256 })) {
			if (list.length >= most) return { list, whole: false };
			list.push(e);
		}
	} catch {
		return null;
	}
	return { list, whole: true };
}

type Limits = { depth: number; folders: number; files: number; until: number };
async function lookInto(path: string, limits: Limits): Promise<Holds> {
	const { depth, folders, files, until } = limits;
	let level = [path];
	let looked = 0;
	let opened = 0;
	let whole = true;
	for (let at = 0; level.length > 0; at++) {
		if (at > depth) return 'unknown';
		const next: string[] = [];
		for (const dir of level) {
			throwIfCancelled();
			if (++looked > folders || Date.now() > until) return 'unknown';
			const entries = await entriesOf(dir, files + folders);
			if (entries === null) {
				whole = false;
				continue;
			}
			const { list } = entries;
			if (holdsStore(list)) return 'database';
			if (!entries.whole) return 'unknown';
			for (const e of list) if (e.isDirectory()) next.push(`${dir}/${e.name}`);
			const plain = list.filter((e) => e.isFile());
			opened += plain.length;
			if (opened > files) return 'unknown';
			let store = false;
			await mapLimit(plain, HOLDS_AT_ONCE, async (e) => {
				if (store || !whole) return;
				throwIfCancelled();
				const inside = Date.now() > until ? null : await storeInside(`${dir}/${e.name}`);
				if (inside) store = true;
				else if (inside === null) whole = false;
			});
			if (store) return 'database';
		}
		level = next;
	}
	return whole ? null : 'unknown';
}

/**
 * What deleting a volume would take. 'unknown' is not "nothing": a folder that could not be read,
 * more of them than are looked into, or no time left (`until`). Null only after every folder and the
 * start of every file was read and none held a store.
 */
export async function volumeHolds(
	path: string,
	{
		depth = HOLDS_DEPTH,
		folders = HOLDS_FOLDERS,
		files = HOLDS_FILES,
		until = Date.now() + HOLDS_MS
	}: Partial<Limits> = {}
): Promise<Holds> {
	if (path === '') return 'unknown';
	const late = new AbortController();
	try {
		return await Promise.race([
			lookInto(path, { depth, folders, files, until }),
			// a disk that does not answer at all (a network share that is gone) holds nobody up
			sleep(Math.max(0, until - Date.now()) + 1000, 'unknown' as const, { signal: late.signal })
		]);
	} finally {
		late.abort();
	}
}
/** One nobody gave a name says nothing of itself: any store in it stays. Of the others, the unread. */
export const staysBehind = (name: string, holds: Holds): boolean =>
	holds === 'unknown' || (holds === 'database' && /^[0-9a-f]{64}$/.test(name));
