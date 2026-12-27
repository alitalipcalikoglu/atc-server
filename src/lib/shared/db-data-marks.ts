// What tells that the volume of a database holds its data: the panel looks for it before it starts a
// container there. What kind of data any other folder holds: agent/src/data-kinds.ts.

/**
 * PostgreSQL's mark below its volume. Up to 17 the volume is the data folder (`…/data`); from 18 on
 * the image mounts `/var/lib/postgresql` and the data lies in `<major>/docker`.
 */
export const pgMark = (dataPath: string, major: string | null): string =>
	dataPath.endsWith('/data') ? 'PG_VERSION' : `${major}/docker/PG_VERSION`;

/** What every MariaDB and MySQL data folder has: the schema of the system tables. */
export const MYSQL_MARK = 'mysql';

/** What every MongoDB data folder has: the file its storage engine starts from. */
export const MONGO_MARK = 'WiredTiger';
