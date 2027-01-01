// The shell that loads a dump into a PostgreSQL, a MySQL or a MariaDB, run inside its container with the dump on
// standard input (`DatabaseEngine.load`). A dump replaces the database: a table made after it was taken
// stayed, and one that refers to an older table made the whole load fail, in the very case a dump
// before a deploy is taken for. So a file a dump tool wrote is loaded into an
// emptied database; any other SQL (a few statements of one's own) runs on what is there.
//
// Whether a load worked is told by a line the server prints after the last statement: a file that was
// cut off ends like any other, and used to be reported as loaded.

/** What the database client prints once everything before it went through. */
const LOADED = 'atc-loaded';

/**
 * Empties a PostgreSQL database in the transaction of the load: what does not belong to the system
 * goes, with everything that refers to it. `public` is made as the server makes it.
 */
const PG_CLEAR = `SET LOCAL client_min_messages = warning;
DO $clear$ DECLARE r record; BEGIN
FOR r IN SELECT extname n FROM pg_extension WHERE extname <> 'plpgsql' LOOP
EXECUTE format('DROP EXTENSION IF EXISTS %I CASCADE', r.n); END LOOP;
FOR r IN SELECT evtname n FROM pg_event_trigger LOOP
EXECUTE format('DROP EVENT TRIGGER IF EXISTS %I CASCADE', r.n); END LOOP;
FOR r IN SELECT pubname n FROM pg_publication LOOP
EXECUTE format('DROP PUBLICATION IF EXISTS %I', r.n); END LOOP;
FOR r IN SELECT srvname n FROM pg_foreign_server LOOP
EXECUTE format('DROP SERVER IF EXISTS %I CASCADE', r.n); END LOOP;
FOR r IN SELECT nspname n FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' LOOP
EXECUTE format('DROP SCHEMA %I CASCADE', r.n); END LOOP;
PERFORM lo_unlink(oid) FROM pg_largeobject_metadata;
CREATE SCHEMA public;
IF current_setting('server_version_num')::int >= 150000 THEN
ALTER SCHEMA public OWNER TO pg_database_owner; GRANT USAGE ON SCHEMA public TO PUBLIC;
ELSE GRANT ALL ON SCHEMA public TO PUBLIC; END IF;
END $clear$;`;

/**
 * Passes the SQL of a dump on. `own`: a dump of a whole server, which drops and makes databases and
 * roles; else one database, in one transaction. `need`: it has to be a dump that ends with its
 * closing line. No single quote in here: it stands in some.
 */
const PG_AWK = String.raw`
# the commands of psql itself a dump needs outside the restriction: to a database of this
# server by its name (a whole connection string could name another server, which got the password)
function open(line) {
	if (lock != "") print "\\unrestrict " lock
	print line
	if (lock != "") print "\\restrict " lock
}
function known(r) { gsub(/[";]/, "", r); return r == "PUBLIC" || (r in role) }
BEGIN {
	n = split(ENVIRON["roles"], names, "\n")
	for (i = 1; i <= n; i++) role[names[i]] = 1
	if (lock != "") print "\\restrict " lock
	if (own == "") print "BEGIN;"
}
# rows are left as they are
copy { print; if ($0 == "\\.") { copy = 0; rows = 1 }; next }
# nothing but space and comments since the last rows (see END)
rows && !/^(--.*|\\(un)?restrict .*)?$/ { rows = 0 }
/^COPY .* FROM stdin;/ { copy = 1; print; next }
# the dump brings a lock of its own: one inside another is refused
lock != "" && /^\\(un)?restrict [A-Za-z0-9]+$/ { next }
own != "" && /^\\(encoding [A-Za-z0-9_]+|connect [A-Za-z0-9_.-]+|connect -reuse-previous=on "dbname=\047[^"\047\\\x60]*\047")$/ { open($0); next }
/^-- PostgreSQL database cluster dump complete/ { if (own != "") whole = 1 }
/^-- PostgreSQL database dump complete/ { if (own == "") whole = 1 }
own == "" && !dump && /^-- PostgreSQL database dump/ { dump = 1; clean = 1; print; print ENVIRON["clear"]; next }
# the database is empty by now: what the dump would drop first is not there
clean && /^CREATE / && !/^CREATE OR REPLACE VIEW / { clean = 0 }
clean && /^(DROP |ALTER .* (DROP|DETACH) |SELECT pg_catalog\.lo_unlink\()/ { next }
own == "" && /^CREATE SCHEMA public;/ { print "CREATE SCHEMA IF NOT EXISTS public;"; next }
# without the owners of the server it came from, and without rights for roles this one does not have
own == "" && /^ALTER .* OWNER TO .*;$/ { next }
own == "" && /^SET SESSION AUTHORIZATION / { if (!known($4)) next }
own == "" && /^ALTER DEFAULT PRIVILEGES FOR ROLE / { if (!known($6)) next }
own == "" && /^(GRANT |REVOKE |ALTER DEFAULT PRIVILEGES ).*;$/ {
	r = $0
	sub(/;$/, "", r); sub(/ WITH GRANT OPTION$/, "", r); sub(/ GRANTED BY .*$/, "", r)
	sub(/^.* (TO|FROM) /, "", r)
	if (!known(r)) next
}
# the role that loads it is of this server: it keeps its password and cannot drop itself
# (what is set on it is not part of that)
own != "" && /^(DROP|CREATE|ALTER) ROLE / && !/^ALTER ROLE [^ ]+ (SET|IN DATABASE) / { r = $3; if (r == "IF") r = $5; gsub(/[";]/, "", r); if (r == u) next }
# an app connected to it would keep a database from being replaced
own != "" && /^DROP DATABASE .*;$/ { sub(/;$/, " WITH (FORCE);") }
{ print }
END {
	if (copy) { print "\\."; rows = 1 }
	# ends a statement left open. Right after rows psql stops at an empty one, without a word and
	# before the rest: a dump whose last table has no key was never loaded
	if (!rows) print ";"
	if (lock != "") print "\\unrestrict " lock
	if ((dump || need != "") && !whole)
		print "DO $cut$ BEGIN RAISE EXCEPTION $m$this dump is cut off: its closing line is missing$m$; END $cut$;"
	else {
		if (own == "") print "COMMIT;"
		print "\\echo ${LOADED}"
	}
}`;

/**
 * A dump is loaded by what is in it, not by its name: pg_dump's own format starts with "PGDMP",
 * anything else is SQL (the agent has unpacked a compressed file). The first bytes are taken off the
 * stream one by one and put back in front of the rest, so nothing is written to the container.
 * Arguments: the user, the database, `PG_CLEAR`, whether the file is from elsewhere.
 */
export const PG_LOAD = [
	'u=$1; d=$2; export LC_ALL=C clear="$3"',
	"head=$(dd bs=1 count=64 2>/dev/null | od -v -An -to1 | tr -d '\\n' | sed 's/  */\\\\/g')",
	'whole() { printf "$head"; cat; }',
	'roles=$(psql -U "$u" -d postgres -At -c "select rolname from pg_roles" </dev/null) || exit 1; export roles',
	// A dump is SQL, but psql also obeys lines of its own in it, a shell command among them, and a file
	// from another server says what its maker wanted (CVE-2025-8714): these are refused under a lock
	// only this load knows. An older psql has none, and then a file from elsewhere is not loaded.
	"export lock=$(od -An -tx1 -N16 /dev/urandom | tr -d ' \\n')",
	'printf "%s\\n" "\\\\restrict $lock" "\\\\unrestrict $lock" | psql -q -v ON_ERROR_STOP=1 -U "$u" -d postgres >/dev/null 2>&1 || lock=',
	'if [ -z "$lock" ] && [ -n "$4" ]; then',
	'echo "the image of this database is too old to load a file from elsewhere safely: update it first" >&2; exit 1',
	'fi',
	// all or nothing: without one transaction a load that ends half way (the connection, the disk,
	// the panel) leaves some tables dropped and some loaded
	`sql() { awk -v lock="$lock" -v own="$1" -v need="$2" -v u="$u" '${PG_AWK}'; }`,
	'load() { [ "$(psql -q -v ON_ERROR_STOP=1 -o /dev/null -U "$u" -d "$1")" = ' +
		LOADED +
		' ] || { echo "the load did not come to its end" >&2; return 1; }; }',
	// gone after a dump of a whole server that ended half way: that one drops it first
	'there() { [ -n "$(psql -U "$u" -d postgres -Atc "select 1 from pg_database where datname = \'$d\'" </dev/null)" ] || createdb -U "$u" "$d"; }',
	'case "$(printf "$head" | tr -d "\\000")" in',
	'PGDMP*) there && whole | pg_restore --no-owner -f - | sql "" need | load "$d" ;;',
	'*"database cluster dump"*) whole | sql own need | load postgres ;;',
	'*) there && whole | sql "" "" | load "$d" ;;',
	'esac'
].join('\n');
export const pgLoadCommand = (user: string, database: string, foreign = false): string[] => [
	'sh',
	'-c',
	PG_LOAD,
	'load',
	user,
	database,
	PG_CLEAR,
	foreign ? 'yes' : ''
];

/**
 * awk: the statement that gives the database `d` the character set and the collation a dump's
 * `CREATE DATABASE` names, or nothing when this server does not know them (said in the log). The
 * server lists its collations in `$known`, the newer ones of MariaDB without their character set.
 */
export const ALTER_AWK = String.raw`BEGIN { known = "\n" ENVIRON["known"] "\n" }
function alter(line, d,  kind, sort, short) {
	if (!match(line, /DEFAULT CHARACTER SET [a-z0-9_]+( COLLATE [a-z0-9_]+)?/)) return ""
	kind = substr(line, RSTART + 8, RLENGTH - 8)
	sort = short = kind
	if (!sub(/.* COLLATE /, "", sort)) sort = ""
	sub(/.* COLLATE [a-z0-9]+_/, "", short)
	if (sort == "" || index(known, "\n" sort "\n") || index(known, "\n" short "\n")) return "ALTER DATABASE ${'`'}" d "${'`'} " kind ";"
	print "-- this server does not know the collation " sort "; the database " d " keeps the one it gives by itself" > "/dev/stderr"
	return ""
}`;
/** SQL: what goes into `$known`. */
export const COLLATIONS = 'select collation_name from information_schema.collations';
/**
 * The same for MySQL and MariaDB. A dump of another server's database goes into this one: without its name on
 * the command line a plain dump was refused ("No database selected"), and one that names its own
 * made a second database no app looks at. \047 is a single quote, which cannot stand in here.
 */
const MY_AWK = String.raw`
function swap(s, a, b,  i) { i = index(s, a); return i ? substr(s, 1, i - 1) b substr(s, i + length(a)) : s }
${ALTER_AWK}
function named(s) { return match(s, /${'`'}[^${'`'}]+${'`'}/) ? substr(s, RSTART + 1, RLENGTH - 2) : "" }
NR <= 5 && !dump && /^-- (MariaDB dump|MySQL dump|phpMyAdmin SQL Dump)/ {
	dump = 1
	closes = !/phpMyAdmin/
	print ENVIRON["clear"]
}
/^-- Dump completed/ { whole = 1 }
# what the other server had replicated says nothing here, and a server without a binary log refuses it
/^SET @@GLOBAL\.GTID_PURGED=/ { gtid = 1 }
gtid { if (/;$/) gtid = 0; next }
# What the account of the app may do stands at the very end of a dump (my-family.ts), and only there is it
# believed: the same words in the text of a procedure, which the app itself writes, would have given
# it the rights of an account that comes after them.
function rights(mine,  i, line, escaped) {
	for (i = 1; i <= held; i++) {
		line = keep[i]
		# the account and the database may be called something else by now
		if (mine && who != u) {
			line = swap(line, "${'`'}" who "${'`'}@", "${'`'}" u "${'`'}@")
			line = swap(line, "\047" who "\047@", "\047" u "\047@")
		}
		if (mine && was != d) {
			escaped = was; gsub(/_/, "\\_", escaped)
			line = swap(line, " ON ${'`'}" was "${'`'}.", " ON ${'`'}" d "${'`'}.")
			line = swap(line, " ON ${'`'}" escaped "${'`'}.", " ON ${'`'}" d "${'`'}.")
		}
		print line
	}
	held = part = 0
}
/^-- atc: rights of / { rights(0); who = $5; was = $7; part = 1; keep[++held] = $0; next }
part == 1 && /^(GRANT|REVOKE|SET DEFAULT ROLE) / { keep[++held] = $0; next }
part == 1 && /^-- atc: end of rights$/ { part = 2; keep[++held] = $0; next }
part { rights(0) }
/^(\/\*!40000 )?(CREATE|DROP) DATABASE / || /^USE / {
	name = named($0)
	if (first == "") first = name
	# a dump the panel made says what the database gives a new table; made anew by the server it
	# had the default of that one, and a table made later did not go with the older ones
	if (foreign == "" && !altered && name != "" && name == first && /^CREATE /) {
		altered = 1
		after = alter($0, d)
		if (name != d && after != "") { print after; after = "" }
	}
	if (name != "" && name == first && name != d) {
		if (!/^USE /) next
		print "-- the dump is of the database " name "; it is loaded into " d > "/dev/stderr"
		print "USE ${'`'}" d "${'`'};"
		next
	}
}
{ print; if (after != "") { print after; after = "" } }
END {
	rights(part == 2)
	print ";"
	if (closes && !whole)
		print "SIGNAL SQLSTATE \04745000\047 SET MESSAGE_TEXT=\047this dump is cut off: its closing line is missing\047;"
	else print "SELECT \047${LOADED}\047;"
}`;
/**
 * Arguments: the database, whether the file is from elsewhere, the account of the app. `client`: the program of the engine;
 * `safe`: the lines that put into `$safe` what keeps it from obeying the file.
 */
const myLoad = (client: string, safe: readonly string[]): string =>
	[
		'd=$1; export LC_ALL=C',
		// not there after a load that ended between the two statements that make it anew
		`${client} -uroot -e "CREATE DATABASE IF NOT EXISTS \\\`$d\\\`" </dev/null || exit 1`,
		// as it was made: a new one gets what the server gives by default
		`kind=$(${client} -uroot -N -B -e "select concat('CHARACTER SET ', default_character_set_name, ' COLLATE ', default_collation_name) from information_schema.schemata where schema_name = '$d'" </dev/null) || exit 1`,
		`known=$(${client} -uroot -N -B -e "${COLLATIONS}" </dev/null) || exit 1; export known`,
		'export clear="DROP DATABASE IF EXISTS \\`$d\\`; CREATE DATABASE \\`$d\\` $kind; USE \\`$d\\`;"',
		...safe,
		`[ "$(awk -v d="$d" -v u="$3" -v foreign="$2" '${MY_AWK}' | ${client} $safe -uroot -N -B "$d" | tail -n 1)" = ${LOADED} ]`
	].join('\n');
export const MARIA_LOAD = myLoad('mariadb', [
	// the client obeys lines of its own in the file too, a shell command among them; an older one has
	// no way to refuse them, and gets no file from elsewhere
	'safe=$(mariadb --help 2>/dev/null | grep -o -m 1 -e --sandbox)',
	'if [ -z "$safe" ] && [ -n "$2" ]; then',
	'echo "the image of this database is too old to load a file from elsewhere safely: update it first" >&2; exit 1',
	'fi'
]);
/** Every release of it can: of the client's own commands only `DELIMITER` is left. */
export const MYSQL_LOAD = myLoad('mysql', ['safe=--binary-mode']);
export const myLoadCommand = (
	script: string,
	{ database, user }: { database: string; user: string },
	foreign = false
): string[] => ['sh', '-c', script, 'load', database, foreign ? 'yes' : '', user];
