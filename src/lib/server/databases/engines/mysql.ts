// MySQL.
import { MYSQL_LOAD } from '#lib/server/databases/db-load.js';
import { dbOf, LIVING, myFamily, ownRights, rootPassword, userOf } from './my-family.js';
import { mysqlRewind } from './rewind-mysql.js';
import type { DatabaseEngine } from './types.js';

/**
 * Every database but the server's own, and the accounts somebody made beside the app's. No program of
 * it writes accounts as SQL, so the server is asked for the statements that make them.
 */
const MYSQL_DUMP = [
	'ask() { mysql -uroot -N -B -r; }',
	`dbs=$(echo "select schema_name from information_schema.schemata where schema_name not in ('mysql', 'information_schema', 'performance_schema', 'sys') and schema_name <> '$1'" | ask) || exit 1`,
	// one name per argument, whatever is in it
	'app=$1; user=$2; set -- "$app"',
	'while IFS= read -r n; do [ -z "$n" ] || set -- "$@" "$n"; done <<EOF\n$dbs\nEOF',
	'mysqldump -uroot --single-transaction --routines --triggers --events --no-tablespaces --set-gtid-purged=OFF --databases "$@" || exit 1',
	`others=$(echo "select concat(quote(user), '@', quote(host)) from mysql.user where user not in ('root', 'mysql.sys', 'mysql.session', 'mysql.infoschema') and not (user = '$user' and host = '%')" | ask) || exit 1`,
	...LIVING,
	'if [ -n "$others" ]; then',
	// the hash of a password may hold any byte
	'each() { { echo "set print_identified_with_as_hex = on;"; printf "%s\\n" "$others" | sed "s/.*/$1 &;/"; } | ask; }',
	'made=$(each "show create user") && rights=$(each "show grants for") || exit 1',
	'made=$(printf "%s\\n" "$made" | sed "s/^CREATE USER /&IF NOT EXISTS /; s/\\$/;/")',
	// one with a role it starts with comes after that role
	'printf "%s\\n" "$made" | grep -v " DEFAULT ROLE "; printf "%s\\n" "$made" | grep " DEFAULT ROLE "',
	'printf "%s\\n" "$rights" | living | sed "s/\\$/;/"',
	'fi',
	...ownRights([
		`mine=$(echo "show grants for '$user'@'%'; select concat('SET DEFAULT ROLE ', group_concat(quote(default_role_user), '@', quote(default_role_host)), ' TO ', quote('$user'), '@', quote('%')) from mysql.default_roles where user = '$user' and host = '%' having count(*) > 0;" | ask) || exit 1`
	])
].join('\n');

const rewind = mysqlRewind(MYSQL_DUMP);

export const mysql: DatabaseEngine = {
	...myFamily('mysql', { dump: MYSQL_DUMP, load: MYSQL_LOAD }),
	rewind,
	container: (row, secrets, opts) => ({
		env: {
			MYSQL_ROOT_PASSWORD: rootPassword(secrets),
			// from inside its container only
			MYSQL_ROOT_HOST: 'localhost',
			MYSQL_DATABASE: dbOf(row),
			MYSQL_USER: userOf(row),
			MYSQL_PASSWORD: secrets.password
		},
		cmd: [
			'mysqld',
			// Written for replicas, of which there are none, and kept for 30 days: only for a
			// database that is to go back to any moment.
			...(opts?.log ? rewind.args : ['--disable-log-bin']),
			// measures the server itself, for about as much memory as everything else takes
			'--performance-schema=OFF'
		],
		healthcheck: {
			// Over TCP: while the image sets the data directory up, it answers on its socket only.
			// Without a password: that it refuses the login says that it answers.
			test: ['mysqladmin', 'ping', '-h127.0.0.1', '--connect-timeout=5'],
			intervalSec: 10,
			retries: 5
		}
	})
};
