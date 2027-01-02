// PostgreSQL.
import { pgMark } from '#lib/shared/db-data-marks.js';
import { pgLoadCommand } from '#lib/server/databases/db-load.js';
import type { DbStep } from '#lib/server/databases/types.js';
import { postgresRewind, postgresStandby } from './rewind-postgres.js';
import type { Command, DatabaseEngine, Names } from './types.js';

/**
 * The database of the app in pg_dump's own format; when an app or a person made more in the same
 * server (another database, a role), everything, as SQL: a dump of one would leave the rest out.
 * What is set on the database or on a role (`search_path`, the time zone, a time limit) and who may
 * connect is in no dump of one database either: its tables came back and the app did not find them.
 */
export const PG_DUMP = [
	'u=$1; d=$2',
	'ask() { psql -U "$u" -d "$1" -v ON_ERROR_STOP=1 -v u="$u" -v d="$d" -tA; }',
	'more=$(ask postgres <<"SQL"',
	"select (select count(*) from pg_database where not datistemplate and datname not in (:'d', 'postgres'))",
	" + (select count(*) from pg_roles where rolname !~ '^pg_' and rolname not in (:'u', 'postgres'))",
	' + (select count(*) from pg_db_role_setting)',
	" + (select count(*) from pg_database where datname = :'d' and (datacl is not null or datconnlimit <> -1));",
	'SQL',
	') || exit 1',
	// the maintenance database counts once somebody put a table there
	'if [ "$d" != postgres ]; then own=$(ask postgres <<"SQL"',
	"select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname !~ '^pg_' and n.nspname <> 'information_schema';",
	'SQL',
	') || exit 1; more=$((more + own)); fi',
	'[ "$more" = 0 ] && exec pg_dump -U "$u" -d "$d" -Fc',
	'exec pg_dumpall -U "$u" --clean --if-exists'
].join('\n');

const userOf = (row: Names): string => row.dbUser ?? 'postgres';
const dbOf = (row: Names): string => row.dbName ?? userOf(row);
const psql = (user: string, password: string, ...sql: string[]): Command => ({
	cmd: [
		'psql',
		'-v',
		'ON_ERROR_STOP=1',
		'-U',
		user,
		'-d',
		'postgres',
		...sql.flatMap((q) => ['-c', q])
	],
	env: [`PGPASSWORD=${password}`]
});

export const postgres: DatabaseEngine = {
	scheme: 'postgresql',
	rootAccount: false,
	filesOfMajor: true,
	names: (row) => ({ user: userOf(row), dbName: dbOf(row) }),
	container: (row, secrets, opts) => ({
		env: {
			POSTGRES_PASSWORD: secrets.password,
			POSTGRES_USER: userOf(row),
			POSTGRES_DB: dbOf(row),
			POSTGRES_INITDB_ARGS: '--data-checksums'
		},
		...(opts?.log ? { cmd: ['postgres', ...postgresRewind.args] } : {}),
		healthcheck: {
			// over TCP: while the image sets the data directory up, it answers on its socket only;
			// without -d pg_isready connects to a database named after the user, which logs a FATAL every 10 s
			test: ['pg_isready', '-h', '127.0.0.1', '-U', userOf(row), '-d', dbOf(row)],
			intervalSec: 10,
			retries: 5
		}
	}),
	dump: (row, secrets) => ({
		cmd: ['sh', '-c', PG_DUMP, 'dump', userOf(row), dbOf(row)],
		env: [`PGPASSWORD=${secrets.password}`],
		ext: 'dump'
	}),
	load: (row, secrets, foreign = false) => ({
		cmd: pgLoadCommand(userOf(row), dbOf(row), foreign),
		env: [`PGPASSWORD=${secrets.password}`]
	}),
	rename(row, next, secrets, tempPassword) {
		const out: DbStep[] = [];
		const oldUser = userOf(row);
		const newUser = next.dbUser ?? oldUser;
		if (newUser !== oldUser) {
			// a role cannot rename itself: a throwaway superuser does it and is dropped afterwards
			const temp = [
				'DROP ROLE IF EXISTS atc_rename',
				`CREATE ROLE atc_rename SUPERUSER LOGIN PASSWORD '${tempPassword}'`
			];
			out.push({
				...psql(oldUser, secrets.password, ...temp),
				// run again after the role was renamed: only the new name can sign in
				or: psql(newUser, secrets.password, ...temp),
				label: 'create temporary role'
			});
			out.push({
				...psql(
					'atc_rename',
					tempPassword,
					`DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${oldUser}') THEN ALTER ROLE "${oldUser}" RENAME TO "${newUser}"; END IF; END $$`
				),
				label: `rename role ${oldUser} → ${newUser}`
			});
			out.push({
				...psql(newUser, secrets.password, 'DROP ROLE IF EXISTS atc_rename'),
				label: 'drop temporary role'
			});
		}
		const oldDb = row.dbName ?? oldUser;
		const newDb = next.dbName ?? oldDb;
		if (newDb !== oldDb) {
			out.push({
				...psql(
					newUser,
					secrets.password,
					`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${oldDb}' AND pid <> pg_backend_pid()`
				),
				label: `disconnect sessions of ${oldDb}`
			});
			out.push({
				...psql(
					newUser,
					secrets.password,
					`DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_database WHERE datname = '${oldDb}') THEN ALTER DATABASE "${oldDb}" RENAME TO "${newDb}"; END IF; END $$`
				),
				label: `rename database ${oldDb} → ${newDb}`
			});
		}
		return out;
	},
	setPassword(row, secrets, newPassword) {
		const user = userOf(row);
		return [
			{
				...psql(user, secrets.password, `ALTER ROLE "${user}" PASSWORD '${newPassword}'`),
				label: `set password of role ${user}`
			}
		];
	},
	// under the container's own address: its image lets everybody in on the socket and on 127.0.0.1,
	// whatever the password
	signIn: (row, secrets) => ({
		cmd: [
			'sh',
			'-c',
			'exec psql -h "$(hostname)" -U "$1" -d "$2" -tAc "select 1"',
			'test',
			userOf(row),
			dbOf(row)
		],
		env: [`PGPASSWORD=${secrets.password}`]
	}),
	rewind: postgresRewind,
	standby: postgresStandby,
	dataMark: pgMark
};
