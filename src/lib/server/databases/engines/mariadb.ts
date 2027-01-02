// MariaDB.
import { MARIA_LOAD } from '#lib/server/databases/db-load.js';
import { dbOf, LIVING, myFamily, ownRights, rootPassword, userOf } from './my-family.js';
import { mariadbRewind } from './rewind-mariadb.js';
import type { DatabaseEngine } from './types.js';

/** Every database but the server's own, and the accounts somebody made beside the app's. */
const MARIADB_DUMP = [
	'ask() { mariadb -uroot -N -B -r; }',
	`dbs=$(echo "select schema_name from information_schema.schemata where schema_name not in ('mysql', 'information_schema', 'performance_schema', 'sys') and schema_name <> '$1'" | ask) || exit 1`,
	// one name per argument, whatever is in it
	'app=$1; user=$2; set -- "$app"',
	'while IFS= read -r n; do [ -z "$n" ] || set -- "$@" "$n"; done <<EOF\n$dbs\nEOF',
	'mariadb-dump -uroot --single-transaction --routines --triggers --events --databases "$@" || exit 1',
	`others=$(echo "select count(*) from mysql.global_priv where user not in ('root', 'mariadb.sys', 'healthcheck', '', 'PUBLIC') and not (user = '$user' and host = '%')" | ask) || exit 1`,
	...LIVING,
	'if [ "$others" != 0 ]; then',
	// the server's own accounts and the app's keep the password of the server it is loaded into
	// (`.` stands for the quotes around a name)
	'accounts=$(mariadb-dump -uroot --system=users --insert-ignore) || exit 1',
	'printf "%s\\n" "$accounts" | grep -vE "(USER|EXISTS|TO) .((root|mariadb[.]sys|healthcheck).@|$user.@.%.)" | living',
	'fi',
	...ownRights([
		`mine=$(echo "show grants for '$user'@'%'" | ask) || exit 1`,
		// (the hash of its password stands in the same line)
		`mine=$(printf "%s\\n" "$mine" | sed -E "s/ IDENTIFIED (BY PASSWORD '[^']*'|VIA [a-z0-9_]+( USING '[^']*')?( OR [a-z0-9_]+( USING '[^']*')?)*)//")`
	])
].join('\n');

export const mariadb: DatabaseEngine = {
	...myFamily('mariadb', { dump: MARIADB_DUMP, load: MARIA_LOAD }),
	rewind: mariadbRewind,
	container: (row, secrets, opts) => ({
		env: {
			MARIADB_ROOT_PASSWORD: rootPassword(secrets),
			MARIADB_DATABASE: dbOf(row),
			MARIADB_USER: userOf(row),
			MARIADB_PASSWORD: secrets.password,
			MARIADB_AUTO_UPGRADE: '1'
		},
		...(opts?.log ? { cmd: ['mariadbd', ...mariadbRewind.args] } : {}),
		healthcheck: {
			test: ['healthcheck.sh', '--connect', '--innodb_initialized'],
			intervalSec: 10,
			retries: 5
		}
	})
};
