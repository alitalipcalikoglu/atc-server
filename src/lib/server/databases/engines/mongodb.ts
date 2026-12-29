// MongoDB. The account of the app is the one the image makes: it may do everything in this server,
// as the one of a PostgreSQL may.
import { MONGO_MARK } from '#lib/shared/db-data-marks.js';
import { MONGO_DUMP, MONGO_LOAD, mongoCommand } from '#lib/server/databases/mongo-load.js';
import type { DatabaseEngine, Names } from './types.js';
import { MONGO_READY, MONGO_REPLICA } from '#lib/server/databases/mongo-replica.js';

const userOf = (row: Names): string => row.dbUser ?? 'app';
const dbOf = (row: Names): string => row.dbName ?? 'app';

export const mongodb: DatabaseEngine = {
	scheme: 'mongodb',
	// A client told nothing else asks the server for the members of its replica set and connects to
	// their addresses, which mean the inside of the container; a server that is none takes it as well.
	urlOptions: 'authSource=admin&directConnection=true',
	// Since version 5 it needs AVX on Intel and AMD and ARMv8.2 on Arm: on an older processor, or a
	// virtual one that hides them, the server ends at its first instruction of that kind.
	runsOn(cpuinfo) {
		const flags = /^(?:flags|Features)\s*:(.*)$/m.exec(cpuinfo)?.[1].trim().split(/\s+/);
		return !flags || flags.includes('avx') || flags.includes('atomics');
	},
	rootAccount: false,
	filesOfMajor: false,
	names: (row) => ({ user: userOf(row), dbName: dbOf(row) }),
	container: (row, secrets) => ({
		env: {
			MONGO_INITDB_ROOT_USERNAME: userOf(row),
			MONGO_INITDB_ROOT_PASSWORD: secrets.password
		},
		...(row.replicaSet ? { cmd: ['sh', '-c', MONGO_REPLICA] } : {}),
		// for the parts of a cluster; of a replica set of one, its key and the sign that it takes writes
		scratch: ['/data/configdb'],
		healthcheck: {
			// Whether it takes a connection: its own shell needs a second and 150 MB for each check.
			// On the address of the container: while the image makes the account, it listens on
			// 127.0.0.1 only.
			test: [
				'bash',
				'-c',
				`${row.replicaSet ? `[ -e ${MONGO_READY} ] && ` : ''}exec 3<>"/dev/tcp/$(hostname)/27017"`
			],
			intervalSec: 10,
			retries: 5
		}
	}),
	dump: (row, secrets) => ({
		cmd: ['sh', '-c', MONGO_DUMP, 'dump', userOf(row)],
		env: [`PASSWORD=${secrets.password}`],
		ext: 'archive'
	}),
	load: (row, secrets, foreign = false) => ({
		cmd: ['sh', '-c', MONGO_LOAD, 'load', userOf(row), dbOf(row), foreign ? 'yes' : ''],
		env: [`PASSWORD=${secrets.password}`]
	}),
	// The user only: it has no way to rename a database. An account has none either: the new one is
	// made with the rights and the password of the old one, which goes after that.
	rename(row, next, secrets) {
		const oldUser = userOf(row);
		const newUser = next.dbUser ?? oldUser;
		if (newUser === oldUser) return [];
		const names = [`OLD=${oldUser}`, `NEW=${newUser}`];
		const make =
			'const { OLD, NEW, PASSWORD } = process.env; if (!admin.getUser(NEW)) admin.createUser({ user: NEW, pwd: PASSWORD, roles: admin.getUser(OLD).roles })';
		return [
			{
				...mongoCommand(oldUser, secrets.password, make, names),
				// run again after the old one went: only the new name can sign in
				or: mongoCommand(newUser, secrets.password, make, names),
				label: `create user ${newUser}`
			},
			{
				...mongoCommand(
					newUser,
					secrets.password,
					'const { OLD } = process.env; if (admin.getUser(OLD)) admin.dropUser(OLD)',
					names
				),
				label: `drop user ${oldUser}`
			}
		];
	},
	setPassword(row, secrets, newPassword) {
		const user = userOf(row);
		return [
			{
				...mongoCommand(
					user,
					secrets.password,
					'admin.changeUserPassword(process.env.N, process.env.NEXT)',
					[`N=${user}`, `NEXT=${newPassword}`]
				),
				label: `set password of user ${user}`
			}
		];
	},
	signIn: (row, secrets) =>
		mongoCommand(userOf(row), secrets.password, 'admin.runCommand({ ping: 1 })'),
	dataMark: () => MONGO_MARK
};
