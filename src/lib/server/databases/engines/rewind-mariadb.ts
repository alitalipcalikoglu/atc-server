// MariaDB goes back to a moment: a copy of its files (mariadb-backup) and its binary log from there
// on, turned into SQL by mariadb-binlog.
import { asRoot } from './my-family.js';
import { bash, LOG_DIR, utcSecond, WAITING } from './rewind-parts.js';
import { MARK, purgeBefore } from './rewind-mysql.js';
import type { Command, DatabaseRewind, RewindWork, Secrets } from './types.js';

const sql = (secrets: Secrets, text: string): Command => ({
	cmd: ['mariadb', '-uroot', '-e', text],
	env: asRoot(secrets)
});

/**
 * With a full disk it turns its log off and goes on; nothing is named then until it starts again.
 * The last thing it wrote there says since when (`gapSince` of rewind.ts).
 */
const LOGS = [
	's=$(mariadb -uroot -N -e "SHOW MASTER STATUS") || exit 1; [ -z "$s" ] || exit 0',
	'echo "the log of changes is off since it could not be written" >&2',
	`f=$(ls -t ${LOG_DIR}/binlog.[0-9]* 2>/dev/null | head -n 1); [ -z "$f" ] || echo "last written: $(stat -c %Y "$f")" >&2`,
	'exit 9'
].join('\n');

/** It says hundreds of lines; of a copy that failed the last ones are told. */
const BASE =
	'd=$(mktemp -d); mariadb-backup --backup --user=root --stream=mbstream --target-dir="$d" 2>"$d.log" | gzip -1; r=$?; [ $r = 0 ] || tail -n 8 "$d.log" >&2; rm -rf "$d" "$d.log"; exit $r';

const UNPACK = [
	'set -e; cd /var/lib/mysql; mbstream -x',
	'mariadb-backup --prepare --target-dir=. >/tmp/atc-prepare.log 2>&1 || { tail -n 8 /tmp/atc-prepare.log >&2; exit 1; }',
	'chown -R mysql:mysql .'
].join('\n');

/** `$1`: the first second that is not to be there. The server takes nobody but this command. */
const PLAY = [
	'set -e; cd /var/lib/mysql; s=/tmp/atc-rewind.sock; export TZ=UTC',
	'info=mariadb_backup_binlog_info; [ -e $info ] || info=xtrabackup_binlog_info',
	'read -r file at _ < $info',
	`[ -e "${LOG_DIR}/$file" ] || { echo "$file is not among the logs" >&2; exit 1; }`,
	'files=(); n=$((10#${file##*.}))',
	`while f="${LOG_DIR}/binlog.$(printf %06d $n)"; [ -e "$f" ]; do files+=("$f"); n=$((n + 1)); done`,
	'gosu mysql mariadbd --skip-networking --skip-log-bin --event-scheduler=OFF --socket=$s >/tmp/atc-rewind.log 2>&1 & p=$!',
	'i=0; until mariadb-admin -S $s -uroot ping >/dev/null 2>&1; do',
	'i=$((i + 1)); { kill -0 $p 2>/dev/null && [ $i -lt 1800 ]; } || { tail -n 15 /tmp/atc-rewind.log >&2; exit 1; }; sleep 0.5; done',
	'mariadb-binlog --stop-datetime="$1" --start-position="$at" "${files[@]}" | mariadb -S $s -uroot --binary-mode || r=$?',
	'mariadb-admin -S $s -uroot shutdown; wait $p || true',
	'exit ${r:-0}'
].join('\n');

async function recover({ run, secrets, until }: RewindWork): Promise<void> {
	const env = asRoot(secrets);
	await run('unpack the copy', { cmd: bash(UNPACK), env }, 'base');
	const next = new Date(until.getTime() + 1000);
	await run('play the log', { cmd: bash(PLAY, utcSecond(next)), env });
}

export const mariadbRewind: DatabaseRewind = {
	able: bash('command -v gzip mariadb-backup mbstream mariadb-binlog >/dev/null'),
	args: [
		`--log-bin=${LOG_DIR}/binlog`,
		'--server-id=1',
		// the panel removes them, by the copies it keeps
		'--expire-logs-days=0',
		// a power cut would leave the log behind the data otherwise
		'--sync-binlog=1',
		// without it an app could make no trigger and no function
		'--log-bin-trust-function-creators=1'
	],
	mark: (_, secrets) => ({
		cmd: bash(`mariadb -uroot -e "${MARK}" || exit 1\n${LOGS}`),
		env: asRoot(secrets)
	}),
	watch: (_, secrets) => ({ cmd: bash(LOGS), env: asRoot(secrets) }),
	logGap: 9,
	base: (_, secrets) => ({ cmd: bash(BASE), env: asRoot(secrets), ext: 'mbstream.gz' }),
	purge: (before, secrets) => sql(secrets, purgeBefore(before)),
	helper: WAITING,
	recover
};
