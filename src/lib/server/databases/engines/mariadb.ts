// MariaDB.
import { MYSQL_MARK } from '#lib/shared/db-data-marks.js';
import { mariaLoadCommand } from '#lib/server/databases/db-load.js';
import type { DbStep } from '#lib/server/databases/types.js';
import type { DatabaseEngine, Names, Secrets } from './types.js';

/** Every database but the server's own, and the accounts somebody made beside the app's. */
const MARIADB_DUMP = [
	'ask() { mariadb -uroot -N -B -e "$1"; }',
	`dbs=$(ask "select schema_name from information_schema.schemata where schema_name not in ('mysql', 'information_schema', 'performance_schema', 'sys') and schema_name <> '$1'") || exit 1`,
	// one name per argument, whatever is in it
	'app=$1; user=$2; set -- "$app"',
	'while IFS= read -r n; do [ -z "$n" ] || set -- "$@" "$n"; done <<EOF\n$dbs\nEOF',
	'mariadb-dump -uroot --single-transaction --routines --triggers --events --databases "$@" || exit 1',
	`others=$(ask "select count(*) from mysql.global_priv where user not in ('root', 'mariadb.sys', 'healthcheck', '', 'PUBLIC', '$user')") || exit 1`,
	'[ "$others" = 0 ] && exit 0',
	// the server's own accounts and the app's keep the password of the server it is loaded into
	// (`.` stands for the quotes around a name)
	'accounts=$(mariadb-dump -uroot --system=users --insert-ignore) || exit 1',
	'printf "%s\\n" "$accounts" | grep -vE "(USER|EXISTS|TO) .(root|mariadb[.]sys|healthcheck|$user).@"'
].join('\n');

const userOf = (row: Names): string => row.dbUser ?? 'app';
const dbOf = (row: Names): string => row.dbName ?? 'app';
const rootPassword = (secrets: Secrets): string => secrets.rootPassword ?? secrets.password;
const asRoot = (secrets: Secrets): string[] => [`MYSQL_PWD=${rootPassword(secrets)}`];

export const mariadb: DatabaseEngine = {
	scheme: 'mysql',
	rootAccount: true,
	filesOfMajor: false,
	names: (row) => ({ user: userOf(row), dbName: dbOf(row) }),
	container: (row, secrets) => ({
		env: {
			MARIADB_ROOT_PASSWORD: rootPassword(secrets),
			MARIADB_DATABASE: dbOf(row),
			MARIADB_USER: userOf(row),
			MARIADB_PASSWORD: secrets.password,
			MARIADB_AUTO_UPGRADE: '1'
		},
		healthcheck: {
			test: ['healthcheck.sh', '--connect', '--innodb_initialized'],
			intervalSec: 10,
			retries: 5
		}
	}),
	dump: (row, secrets) => ({
		cmd: ['sh', '-c', MARIADB_DUMP, 'dump', dbOf(row), userOf(row)],
		env: asRoot(secrets),
		ext: 'sql'
	}),
	load: (row, secrets, foreign = false) => ({
		cmd: mariaLoadCommand(dbOf(row), foreign),
		env: asRoot(secrets)
	}),
	// it ends a transaction at every table it makes
	loadsWhole: () => Promise.resolve(false),
	// The user only: it has no way to rename a database.
	rename(row, next, secrets) {
		const out: DbStep[] = [];
		const oldUser = userOf(row);
		const newUser = next.dbUser ?? oldUser;
		if (newUser !== oldUser)
			out.push({
				// only while the old name is there: run again, it has nothing left to rename
				cmd: [
					'sh',
					'-c',
					`n=$(mariadb -uroot -N -B -e "SELECT COUNT(*) FROM mysql.user WHERE User='${oldUser}' AND Host='%'") || exit 1; [ "$n" = 0 ] || mariadb -uroot -e "RENAME USER '${oldUser}'@'%' TO '${newUser}'@'%'"`
				],
				env: asRoot(secrets),
				label: `rename user ${oldUser} → ${newUser}`
			});
		return out;
	},
	setPassword(row, secrets, newPassword) {
		const user = userOf(row);
		return [
			{
				cmd: ['mariadb', '-uroot', '-e', `ALTER USER '${user}'@'%' IDENTIFIED BY '${newPassword}'`],
				env: asRoot(secrets),
				label: `set password of user ${user}`
			}
		];
	},
	signIn: (row, secrets) => ({
		cmd: ['mariadb', '-h127.0.0.1', `-u${userOf(row)}`, '-e', 'select 1', dbOf(row)],
		env: [`MYSQL_PWD=${secrets.password}`]
	}),
	dataMark: () => MYSQL_MARK
};
