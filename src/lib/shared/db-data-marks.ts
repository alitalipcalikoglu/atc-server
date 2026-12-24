// What tells that a folder holds the data of a database engine. The panel asks it of the volume of a
// database it is about to start a container on; the agent asks it of the unnamed volumes a cleanup
// would remove. Kept in one place: the agent looked for PostgreSQL's mark at the root of the volume
// only, and from PostgreSQL 18 on the official image keeps the data one level down, so the cleanup
// removed what may have been the only copy (audit 2026-12-23).

/**
 * PostgreSQL's mark below its volume. Up to 17 the volume is the data folder (`…/data`); from 18 on
 * the image mounts `/var/lib/postgresql` and the data lies in `<major>/docker`.
 */
export const pgMark = (dataPath: string, major: string | null): string =>
	dataPath.endsWith('/data') ? 'PG_VERSION' : `${major}/docker/PG_VERSION`;

/** What every MariaDB and MySQL data folder has: the schema of the system tables. */
export const MYSQL_MARK = 'mysql';

export type DataEngine = 'postgres' | 'mysql' | 'mongodb';

/**
 * The engine whose data a folder holds, from the names at its root and a look below it; null when it
 * is none of the known ones.
 */
export function dataEngineOf(
	names: readonly string[],
	has: (path: string) => boolean
): DataEngine | null {
	if (names.includes('PG_VERSION')) return 'postgres';
	if (names.some((n) => /^\d+$/.test(n) && has(`${n}/docker/PG_VERSION`))) return 'postgres';
	// the system schema beside the files the server itself writes: a folder that is only named
	// `mysql` is not one
	if (
		names.includes(MYSQL_MARK) &&
		['ibdata1', 'mysql.ibd', 'aria_log_control'].some((f) => names.includes(f))
	)
		return 'mysql';
	if (names.includes('WiredTiger') || names.includes('storage.bson')) return 'mongodb';
	return null;
}
