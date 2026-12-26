// What kind of database keeps its files in a folder, told by the files themselves. A backup knew a
// database by the name of its image and by the standard path of its data: one with another name
// (`bitnami/postgresql`, an image of one's own) or with its data elsewhere (`/config`) was copied
// file by file while it wrote, and the backup said "ok" (audit 2026-12-23). The files do not
// depend on either.
import { readdir } from 'node:fs/promises';

/** 'other': a store with no dump of its own here; its files are only sound while it is stopped. */
export type DataKind = 'postgres' | 'mysql' | 'other';

/** How deep below the folder the data may lie (`/bitnami/postgresql/data`, `/config/databases`). */
export const KIND_DEPTH = 3;
/** Folders looked into at most, for one path: a volume of an application may hold very many. */
export const KIND_FOLDERS = 200;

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

/**
 * The kind of database below `path`, or null. Breadth first, so the data of the folder itself wins
 * over something deeper; a folder that cannot be read tells nothing.
 */
export async function dataKind(path: string): Promise<DataKind | null> {
	let level = [path];
	let looked = 0;
	for (let depth = 0; depth <= KIND_DEPTH && level.length > 0; depth++) {
		const next: string[] = [];
		for (const dir of level) {
			if (++looked > KIND_FOLDERS) return null;
			const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
			const kind = kindOfEntries(new Set(entries.map((e) => e.name)));
			if (kind) return kind;
			for (const e of entries)
				if (e.isDirectory() && !e.isSymbolicLink()) next.push(`${dir}/${e.name}`);
		}
		level = next;
	}
	return null;
}
