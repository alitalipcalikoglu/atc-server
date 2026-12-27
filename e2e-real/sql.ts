// A database client inside the container of a managed database. Apart from lib.ts: that one is read
// while the configuration is still being replaced, and this brings the panel's modules with it.
import { secretsOf } from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { docker } from './lib.js';

/** A client over TCP with the app's own login, as an app connects. */
export function sql(
	row: DatabaseRow,
	text: string,
	container = row.containerName,
	db?: string
): string {
	const { password } = secretsOf(row);
	const cmd =
		row.engine === 'postgres'
			? [
					'-e',
					`PGPASSWORD=${password}`,
					container,
					'psql',
					'-h',
					'127.0.0.1',
					'-v',
					'ON_ERROR_STOP=1',
					'-qtA',
					'-U',
					row.dbUser!,
					'-d',
					db ?? row.dbName!,
					'-c',
					text
				]
			: row.engine === 'mariadb' || row.engine === 'mysql'
				? [
						'-e',
						`MYSQL_PWD=${password}`,
						container,
						row.engine,
						'-h127.0.0.1',
						`-u${row.dbUser}`,
						'-NB',
						'-e',
						text,
						row.dbName!
					]
				: [
						'-e',
						`REDISCLI_AUTH=${password}`,
						container,
						`${row.engine}-cli`,
						'--no-auth-warning',
						...text.split(' ')
					];
	return docker('exec', ...cmd).trim();
}

/** Code for the shell of a MongoDB, with `db` as the database of the app. */
export const mongo = (row: DatabaseRow, code: string): string =>
	docker(
		'exec',
		'-e',
		'HOME=/tmp',
		row.containerName,
		'mongosh',
		'--quiet',
		`mongodb://${row.dbUser}:${secretsOf(row).password}@127.0.0.1/${row.dbName}?authSource=admin`,
		'--eval',
		code
	).trim();
