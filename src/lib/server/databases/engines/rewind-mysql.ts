// MySQL goes back to a moment: a dump that says where in the binary log it stands, and the log from
// there on. The image has no mysqlbinlog, so the log is played by the server itself, which takes
// the files for those of a server it copies from (a relay log), up to a place the agent finds.
import { myLoadCommand, MYSQL_LOAD } from '#lib/server/databases/db-load.js';
import { asRoot, dbOf, userOf } from './my-family.js';
import { BASE_DIR, bash, LOG_DIR, utcSecond } from './rewind-parts.js';
import type { Command, DatabaseRewind, RewindWork, Secrets } from './types.js';

/** Files of before the copy go whole: a log is closed first, and by its end the server knows its age. */
export const MARK = 'FLUSH BINARY LOGS';
export const purgeBefore = (before: Date): string =>
	`SET time_zone = '+00:00'; PURGE BINARY LOGS BEFORE '${utcSecond(before)}'`;

/** Where the dump stands in the log: the first lines of it say so. */
const PLACE = `gzip -dc "${BASE_DIR}/$1" 2>/dev/null | head -c 1000000 | sed -nE "s/^-- CHANGE .* TO (MASTER|SOURCE)_LOG_FILE='([^']+)', (MASTER|SOURCE)_LOG_POS=([0-9]+);.*/\\2 \\4/p" | head -n 1 || true`;

/**
 * `$1 $2`: the file and the place to begin; `$3 $4`: where to end. An account that is made twice
 * (1396) was made while the dump was being taken.
 */
const PLAY = [
	'set -e; cd /var/lib/mysql; : > replay.index',
	'n=$((10#${1##*.})); last=$((10#${3##*.}))',
	`while [ $n -le $last ]; do f=$(printf %06d $n); cp "${LOG_DIR}/binlog.$f" replay.$f; echo ./replay.$f >> replay.index; n=$((n + 1)); done`,
	'chown mysql:mysql replay.*',
	`mysql -uroot -e "CHANGE REPLICATION SOURCE TO RELAY_LOG_FILE='replay.\${1##*.}', RELAY_LOG_POS=$2, SOURCE_HOST='none'; START REPLICA SQL_THREAD UNTIL RELAY_LOG_FILE='replay.\${3##*.}', RELAY_LOG_POS=$4"`,
	'while :; do',
	's=$(mysql -uroot -E -e "SHOW REPLICA STATUS"); of() { sed -n "s/^ *$1: //p" <<<"$s" | head -n 1; }',
	'e=$(of Last_SQL_Error); [ -z "$e" ] || { echo "$e" >&2; exit 1; }',
	'file=$(of Relay_Log_File); at=$(of Relay_Log_Pos)',
	'[ "$file" = "replay.${3##*.}" ] && [ "$at" -ge "$4" ] && break',
	'[ "$(of Replica_SQL_Running)" != No ] || { echo "the log stopped at $file $at" >&2; exit 1; }',
	'sleep 1; done',
	'mysql -uroot -e "STOP REPLICA; RESET REPLICA ALL"'
].join('\n');

async function recover(w: RewindWork): Promise<void> {
	const { row, secrets, run } = w;
	const env = asRoot(secrets);
	await w.ready();
	await run(
		'load the copy',
		{ cmd: myLoadCommand(MYSQL_LOAD, { database: dbOf(row), user: userOf(row) }, false), env },
		'base'
	);
	const place = /^(binlog\.\d+) (\d+)$/m.exec(
		(
			await run('look where the copy stands in the log', { cmd: bash(PLACE, w.base), env: [] })
		).join('\n')
	);
	if (!place) throw new Error('the copy does not say where it stands in the log');
	const [, file, position] = place;
	const end = await w.binlogEnd(file);
	if (end.file === file && end.position <= Number(position)) {
		w.emit('-- nothing was changed between the copy and that moment');
		return;
	}
	await run('play the log', {
		cmd: bash(PLAY, file, position, end.file, String(end.position)),
		env
	});
}

const sql = (secrets: Secrets, text: string): Command => ({
	cmd: ['mysql', '-uroot', '-e', text],
	env: asRoot(secrets)
});

/** `script`: the dump of the engine (mysql.ts), which then also says where it stands in the log. */
export const mysqlRewind = (script: string): DatabaseRewind => ({
	// not `grep -q`: it ends at the first match, and the rest of the help then fails the pipe
	able: bash('command -v gzip >/dev/null && mysqldump --help | grep -- --source-data >/dev/null'),
	args: [
		`--log-bin=${LOG_DIR}/binlog`,
		'--server-id=1',
		// the panel removes them, by the copies it keeps
		'--binlog-expire-logs-seconds=0',
		// without it an app could make no trigger and no function
		'--loose-log-bin-trust-function-creators=ON'
	],
	mark: (_, secrets) => sql(secrets, MARK),
	base: (row, secrets) => ({
		cmd: bash(
			`(\n${script.replace('mysqldump -uroot ', 'mysqldump -uroot --source-data=2 ')}\n) | gzip -1`,
			dbOf(row),
			userOf(row)
		),
		env: asRoot(secrets),
		ext: 'sql.gz'
	}),
	purge: (before, secrets) => sql(secrets, purgeBefore(before)),
	helper: [
		...['mysqld', '--disable-log-bin', '--performance-schema=OFF', '--event-scheduler=OFF'],
		...['--server-id=2', '--relay-log=replay', '--skip-replica-start', '--replica-skip-errors=1396']
	],
	recover
});
