// PostgreSQL goes back to a moment: a copy of its files (pg_basebackup) and every piece of its
// write-ahead log since, which it reads by itself (`recovery_target_time`).
import * as m from '#lib/paraglide/messages.js';
import type { Command, DatabaseRewind, DatabaseStandby, Names, RewindWork } from './types.js';
import { LOG_DIR, utcSecond, WAITING } from './rewind-parts.js';

const userOf = (row: Names): string => row.dbUser ?? 'postgres';
const shell = (script: string, ...args: string[]): string[] => [
	'sh',
	'-c',
	script,
	'rewind',
	...args
];

/** Kept whole or not at all: a piece cut by a full disk under its own name would end the log there. */
const ARCHIVE = `gzip -1 < %p > ${LOG_DIR}/%f.part && sync ${LOG_DIR}/%f.part && mv ${LOG_DIR}/%f.part ${LOG_DIR}/%f.gz`;

/**
 * A moment after the last change cannot be looked for ("recovery ended before configured recovery
 * target was reached"), so one small transaction is made; then the piece of the log in use is
 * closed, and waited for.
 */
const MARK = [
	'ask() { psql -U "$1" -d postgres -v ON_ERROR_STOP=1 -tAc "$2"; }',
	'ask "$1" "select txid_current()" >/dev/null || exit 1',
	'w=$(ask "$1" "select pg_walfile_name(pg_switch_wal())") || exit 1',
	'i=0; while [ $i -lt 120 ]; do',
	`[ -e "${LOG_DIR}/$w.gz" ] && exit 0; i=$((i + 1)); sleep 1`,
	'done; echo "the log $w was not written" >&2; exit 1'
].join('\n');

const WATCH =
	'bad=$(psql -U "$1" -d postgres -tAc "select last_failed_wal from pg_stat_archiver where last_failed_time > coalesce(last_archived_time, \'-infinity\')") || exit 1; [ -z "$bad" ] || { echo "the log $bad cannot be written" >&2; exit 1; }';

/** PostgreSQL 18 has its files one folder deeper; those above have to be open to its account. */
const unpackWith = (signal: 'recovery' | 'standby'): string =>
	[
		'set -e',
		'umask 022; mkdir -p "$PGDATA"; tar -xf - -C "$PGDATA"',
		`touch "$PGDATA/${signal}.signal"`,
		'chown -R postgres:postgres "$PGDATA"; chmod 700 "$PGDATA"',
		'mkdir -p /var/run/postgresql; chown postgres:postgres /var/run/postgresql'
	].join('\n');

/**
 * Nobody signs in until it is done; `$1`: the moment, empty for the end of the log. A piece that is
 * not there is the end of the log; one that is damaged (200) stops the server.
 */
const PLAY = [
	'as=$(command -v gosu || command -v su-exec) || exit 1',
	'log=/tmp/atc-rewind.log; rm -f $log',
	`set -- "$1" "-c listen_addresses='' -c hot_standby=off -c archive_mode=off -c restore_command='test -f ${LOG_DIR}/%f.gz || exit 1; gzip -dc ${LOG_DIR}/%f.gz > %p || exit 200' -c recovery_target_action=promote"`,
	`[ -z "$1" ] || set -- "$1" "$2 -c recovery_target_time='$1'"`,
	// it counts as started while it still plays the log: stopped there it would not come up again
	'$as postgres pg_ctl -D "$PGDATA" -w -t 604800 -l $log -o "$2" start >/dev/null',
	'while $as postgres pg_ctl -D "$PGDATA" status >/dev/null; do',
	'LC_ALL=C pg_controldata "$PGDATA" | grep -q "state: *in production" || { sleep 1; continue; }',
	'sed -n "s/.*last completed transaction was at log time /-- last change: /p" $log',
	'$as postgres pg_ctl -D "$PGDATA" -m fast -w -t 3600 stop >/dev/null; exit $?',
	'done',
	'grep -q "recovery ended before configured recovery target" $log && exit 3',
	'tail -n 15 $log >&2; exit 1'
].join('\n');

const plain = (cmd: string[]): Command => ({ cmd, env: [] });

async function recover({ run, until, emit, complete }: RewindWork): Promise<void> {
	await run('unpack the copy', plain(shell(unpackWith('recovery'))), 'base');
	const play = (moment: string) => run('play the log', plain(shell(PLAY, moment)));
	try {
		await play(`${utcSecond(until)}.999999+00`);
	} catch (e) {
		if (!(e instanceof Error && /exited with 3$/.test(e.message))) throw e;
		// of a server that is down the newest changes may be in its own files only
		if (!complete) throw new Error(m.rewind_error_log_open(), { cause: e });
		// nothing was changed after that moment, so the end of the log is that moment
		emit('-- the log ends before that moment; all of it is played');
		await play('');
	}
}

export const postgresRewind: DatabaseRewind = {
	// the list of files it would put at the end breaks the archive for the tar of Alpine; 13 and newer
	able: shell('command -v gzip >/dev/null && pg_basebackup --help | grep -q -- --no-manifest'),
	args: [
		...['-c', 'wal_level=replica', '-c', 'archive_mode=on', '-c', 'archive_timeout=60'],
		...['-c', `archive_command=${ARCHIVE}`]
	],
	mark: (row) => plain(shell(MARK, userOf(row))),
	watch: (row) => plain(shell(WATCH, userOf(row))),
	base: (row) => ({
		...plain(
			shell('exec pg_basebackup -U "$1" -D - -Ft -X none -c fast --no-manifest -Z 1', userOf(row))
		),
		ext: 'tar.gz'
	}),
	purge: (before, _, now = new Date()) =>
		// with ten minutes to spare; the history of its timelines is a few bytes and stays
		plain(
			shell(
				`find ${LOG_DIR} -maxdepth 1 -type f ! -name "*.history.gz" -mmin "+$1" -exec rm -f {} +`,
				String(Math.ceil((now.getTime() - before.getTime()) / 60_000) + 10)
			)
		),
	helper: WAITING,
	recover
};

/** A server that only follows: it asks for the next piece of the log again and again. */
export const postgresStandby: DatabaseStandby = {
	unpack: plain(shell(unpackWith('standby'))),
	helper: WAITING,
	server: [
		...['postgres', '-c', 'hot_standby=on', '-c', 'archive_mode=off'],
		...[
			'-c',
			`restore_command=test -f ${LOG_DIR}/%f.gz || exit 1; gzip -dc ${LOG_DIR}/%f.gz > %p || exit 1`
		]
	],
	status: (row, db = 'postgres') =>
		plain(
			shell(
				'exec psql -U "$1" -d "$2" -v ON_ERROR_STOP=1 -tAc "select pg_is_in_recovery(), pg_last_wal_replay_lsn(), redo_wal_file from pg_control_checkpoint()"',
				userOf(row),
				db
			)
		),
	promote: (row) =>
		plain(
			shell(
				'[ "$(psql -U "$1" -d postgres -v ON_ERROR_STOP=1 -tAc "select pg_promote(true, 3600)")" = t ]',
				userOf(row)
			)
		)
};
