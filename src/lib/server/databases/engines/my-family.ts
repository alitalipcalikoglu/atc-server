// What MySQL and MariaDB have in common: the names, the accounts and how a dump gets in. The client
// is called after the engine.
import { MYSQL_MARK } from '#lib/shared/db-data-marks.js';
import { myLoadCommand } from '#lib/server/databases/db-load.js';
import type { DbStep } from '#lib/server/databases/types.js';
import type { DatabaseEngine, Names, Secrets } from './types.js';

export const userOf = (row: Names): string => row.dbUser ?? 'app';
export const dbOf = (row: Names): string => row.dbName ?? 'app';
export const rootPassword = (secrets: Secrets): string => secrets.rootPassword ?? secrets.password;

/**
 * Shell lines at the end of a dump: what the app's own account may do beyond its database. It is made
 * with its container, with the password that one has, so only its rights go along, between two lines
 * the load knows (`MY_AWK`): there the account or the database may have another name by now.
 * `ask`, `$app` and `$user` are set before; `own`: the lines that put the rights, as the server
 * tells them, into `$mine`. What every such account has is left out.
 */
export const ownRights = (own: readonly string[]): string[] => [
	// an account somebody took away has none, and that is no reason to have no dump
	`has=$(echo "select count(*) from mysql.user where user = '$user' and host = '%'" | ask) || exit 1`,
	'[ "$has" = 0 ] && exit 0',
	...own,
	'own=$(printf "%s" "$app" | sed "s/_/.?_/g")',
	'mine=$(printf "%s\\n" "$mine" | living | grep -vE "^GRANT USAGE ON [*][.][*] TO [^ ]+$|^GRANT ALL PRIVILEGES ON .$own.[.][*] TO [^ ]+$|^$")',
	'[ -z "$mine" ] || { echo "-- atc: rights of $user in $app"; printf "%s\\n" "$mine" | sed "s/\\$/;/"; echo "-- atc: end of rights"; }',
	'exit 0'
];
/** `living` takes out rights on tables that are gone: the server keeps those and refuses them in a dump. */
export const LIVING = [
	`dead=$(echo "select concat(char(96), p.Db, char(96), '.', char(96), p.Table_name, char(96)) from mysql.tables_priv p left join information_schema.tables t on t.table_schema = p.Db and t.table_name = p.Table_name where t.table_name is null" | ask) || exit 1`,
	'living() { if [ -n "$dead" ]; then grep -vF "$dead"; else cat; fi; }'
];
export const asRoot = (secrets: Secrets): string[] => [`MYSQL_PWD=${rootPassword(secrets)}`];

export const myFamily = (
	client: 'mysql' | 'mariadb',
	scripts: { dump: string; load: string }
): Omit<DatabaseEngine, 'container'> => ({
	scheme: 'mysql',
	rootAccount: true,
	filesOfMajor: false,
	names: (row) => ({ user: userOf(row), dbName: dbOf(row) }),
	dump: (row, secrets) => ({
		cmd: ['sh', '-c', scripts.dump, 'dump', dbOf(row), userOf(row)],
		env: asRoot(secrets),
		ext: 'sql'
	}),
	load: (row, secrets, foreign = false) => ({
		cmd: myLoadCommand(scripts.load, { database: dbOf(row), user: userOf(row) }, foreign),
		env: asRoot(secrets)
	}),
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
					`n=$(${client} -uroot -N -B -e "SELECT COUNT(*) FROM mysql.user WHERE User='${oldUser}' AND Host='%'") || exit 1; [ "$n" = 0 ] || ${client} -uroot -e "RENAME USER '${oldUser}'@'%' TO '${newUser}'@'%'"`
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
				cmd: [client, '-uroot', '-e', `ALTER USER '${user}'@'%' IDENTIFIED BY '${newPassword}'`],
				env: asRoot(secrets),
				label: `set password of user ${user}`
			}
		];
	},
	signIn: (row, secrets) => ({
		cmd: [client, '-h127.0.0.1', `-u${userOf(row)}`, '-e', 'select 1', dbOf(row)],
		env: [`MYSQL_PWD=${secrets.password}`]
	}),
	dataMark: () => MYSQL_MARK
});
