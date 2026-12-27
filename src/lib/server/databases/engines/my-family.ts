// What MySQL and MariaDB have in common: the names, the accounts and how a dump gets in. The client
// is called after the engine.
import { MYSQL_MARK } from '#lib/shared/db-data-marks.js';
import { myLoadCommand } from '#lib/server/databases/db-load.js';
import type { DbStep } from '#lib/server/databases/types.js';
import type { DatabaseEngine, Names, Secrets } from './types.js';

export const userOf = (row: Names): string => row.dbUser ?? 'app';
export const dbOf = (row: Names): string => row.dbName ?? 'app';
export const rootPassword = (secrets: Secrets): string => secrets.rootPassword ?? secrets.password;
const asRoot = (secrets: Secrets): string[] => [`MYSQL_PWD=${rootPassword(secrets)}`];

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
		cmd: myLoadCommand(scripts.load, dbOf(row), foreign),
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
