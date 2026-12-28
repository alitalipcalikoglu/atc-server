// Redis and Valkey: one server under two names. No users and no databases with a name; the server
// reads its password from its standard input, out of the environment of its container.
import { ENGINES, kvMaxMemoryMb } from '#lib/databases.js';
import type { Engine } from '#lib/server/databases/types.js';
import type { DatabaseEngine } from './types.js';

export type KeyValueEngine = 'redis' | 'valkey';
export const isKeyValue = (engine: Engine): engine is KeyValueEngine =>
	engine === 'redis' || engine === 'valkey';
/** The client inside the image; the password goes in REDISCLI_AUTH. */
export const cliOf = (engine: KeyValueEngine): string => `${engine}-cli`;

/**
 * Shell that puts an uploaded RDB in place as dump.rdb: a `--rdb` stream from an older panel
 * version ends in a 40-byte hex EOF marker that is cut off; the AOF is removed so the server
 * reads the RDB on its next start without AOF.
 */
export function rdbRestoreScript(dataPath: string): string {
	const f = `${dataPath}/dump.rdb`;
	return [
		`cat > ${f}.restore`,
		`if tail -c 40 ${f}.restore | grep -qxE '[0-9a-f]{40}'; then head -c $(($(wc -c < ${f}.restore) - 40)) ${f}.restore > ${f}.tmp && mv ${f}.tmp ${f}.restore; fi`,
		`rm -rf ${dataPath}/appendonlydir ${dataPath}/appendonly.aof*`,
		`mv ${f}.restore ${f}`,
		// the Alpine images have neither `chown --reference` nor a negative `head -c`
		`chown "$(stat -c %u:%g ${dataPath})" ${f}`
	].join(' && ');
}

/** Whether a container was made by a panel that gave the password as an argument (up to 1.84.2). */
export const showsPassword = (cmd: readonly string[]): boolean => cmd.includes('--requirepass');

/**
 * The start of the server. An argument is read by every account of the server in the list of
 * processes, those of hosted apps too, so the password comes as the one line of a configuration on
 * the standard input. `exec` keeps the server the process that Docker stops, and the image's own
 * entrypoint is asked a second time because it gives up root only for the server itself.
 */
export const kvCommand = (engine: KeyValueEngine, args: readonly string[]): string[] => [
	'sh',
	'-c',
	`exec docker-entrypoint.sh ${engine}-server - ${args.join(' ')} <<EOF\nrequirepass $REDISCLI_AUTH\nEOF`
];

export const keyValue = (engine: KeyValueEngine): DatabaseEngine => ({
	scheme: 'redis',
	rootAccount: false,
	filesOfMajor: false,
	names: () => ({ user: null, dbName: null }),
	container: (row, secrets, opts = {}) => ({
		// for the server and for the health check
		env: { REDISCLI_AUTH: secrets.password },
		cmd: kvCommand(engine, [
			'--appendonly',
			opts.appendonly === false ? 'no' : 'yes',
			// under a limit: it refuses new writes before the system ends it with what it holds
			...(row.memoryMb
				? ['--maxmemory', `${kvMaxMemoryMb(row.memoryMb)}mb`, '--maxmemory-policy', 'noeviction']
				: [])
		]),
		healthcheck: { test: [cliOf(engine), 'ping'], intervalSec: 10, retries: 5 }
	}),
	dump(_row, secrets) {
		// `--rdb` streams the replication payload, which ends in a 40-byte EOF marker the server
		// refuses to load back (CRC error); SAVE writes a clean file and the server reads it later.
		const script = [
			`c="${cliOf(engine)} --no-auth-warning"`,
			'failed() { $c INFO persistence | grep -q "^rdb_last_bgsave_status:err"; }',
			// beside the clients: SAVE stops them all until the file is written. The time of the last
			// save is in whole seconds, so a new one is told from it only a second later.
			'sleep 1; i=0',
			'until last=$($c LASTSAVE); $c BGSAVE SCHEDULE | grep -Eq "started|scheduled"; do failed && break; i=$((i+1)); [ "$i" -ge 120 ] && exit 1; sleep 1; done',
			'i=0; while now=$($c LASTSAVE) || exit 1; [ "$now" = "$last" ]; do',
			// no memory for a second process: as before, with the clients waiting
			'if failed; then until $c SAVE | grep -q OK; do i=$((i+1)); [ "$i" -ge 120 ] && exit 1; sleep 1; done; break; fi',
			'sleep 1; done',
			`cat ${ENGINES[engine].dataPath}/dump.rdb`
		].join('\n');
		return { cmd: ['sh', '-c', script], env: [`REDISCLI_AUTH=${secrets.password}`], ext: 'rdb' };
	},
	load: () => null,
	rename: () => [],
	setPassword: () => [],
	signIn: (_row, secrets) => ({
		cmd: ['sh', '-c', `${cliOf(engine)} --no-auth-warning -h 127.0.0.1 PING | grep -qx PONG`],
		env: [`REDISCLI_AUTH=${secrets.password}`]
	}),
	dataMark: () => null
});
