// MariaDB.
import { MARIA_LOAD } from '#lib/server/databases/db-load.js';
import { dbOf, myFamily, rootPassword, userOf } from './my-family.js';
import type { DatabaseEngine } from './types.js';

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

export const mariadb: DatabaseEngine = {
	...myFamily('mariadb', { dump: MARIADB_DUMP, load: MARIA_LOAD }),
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
	})
};
