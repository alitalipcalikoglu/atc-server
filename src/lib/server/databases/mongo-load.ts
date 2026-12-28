// The shell that dumps a MongoDB and loads such a dump, run inside its container (`DatabaseEngine`).
// A dump holds every database of the server with its accounts and is one stream; it takes the place
// of the databases it names. MongoDB has no transaction over that: what is there is saved first
// (`loadsWhole`).
import { MONGO_LOADER } from '#lib/databases.js';

/**
 * `as <user> <password> <code>`: runs the code with `admin` signed in. Passwords go through the
 * environment, never through the arguments, which every account of the server can read.
 */
const AS =
	"as() { U=$1 P=$2 mongosh --nodb --quiet --norc --eval \"const admin = new Mongo('mongodb://' + encodeURIComponent(process.env.U) + ':' + encodeURIComponent(process.env.P) + '@127.0.0.1/?authSource=admin').getDB('admin'); $3\"; }";

/** One piece of code run as `user` in the container; whatever else it needs comes in `env`. */
export const mongoCommand = (
	user: string,
	password: string,
	code: string,
	env: readonly string[] = []
): { cmd: string[]; env: string[] } => ({
	// its shell writes a log below the home folder at every start
	cmd: ['sh', '-c', `${AS}\nexport HOME=/tmp\nas "$1" "$PASSWORD" "$2"`, 'mongo', user, code],
	env: [`PASSWORD=${password}`, ...env]
});

/**
 * Argument: the user. The database tools take a password from a file only. mongodump tells every
 * collection it writes on the error output, where a backup looks for warnings: only what is not
 * routine is passed on. `--quiet` would hide the reason of a failure as well.
 */
export const MONGO_DUMP = [
	'said=$(mktemp) || exit 1; trap \'rm -f "$said"\' EXIT',
	'mongodump --archive --username="$1" --authenticationDatabase=admin --config=/dev/fd/3 3<<EOF 2>"$said"',
	'password: "$PASSWORD"',
	'EOF',
	'ended=$?',
	'grep -vE \'^[^[:space:]]+[[:space:]]+(writing |done dumping |[[][#.]*[]] )\' "$said" >&2',
	'exit $ended'
].join('\n');

/**
 * The databases an archive names, read from its beginning: a list of its collections as BSON, up to
 * four bytes of ones. The server's own are left out.
 */
const NAMES = String.raw`my ($list) = /^(.*?)\xff\xff\xff\xff/s; my %n; $n{$1} = 1 while $list =~ /\x02db\0.{4}([^\0]+)\0\x02collection\0/sg; delete @n{qw(admin config local)}; print join "\n", sort keys %n`;

/**
 * Arguments: the user, the database, whether the file is from elsewhere. Works as an account of its
 * own: a dump brings the accounts of its server with it, the app's among them, and that one gets
 * the password of this server again.
 */
export const MONGO_LOAD = [
	AS,
	'w=$(mktemp -d) || exit 1; export HOME="$w" D="$2" N="$1"',
	"export T=$(od -An -tx1 -N16 /dev/urandom | tr -d ' \\n')",
	`trap 'as ${MONGO_LOADER} "$T" "admin.dropUser(\\"${MONGO_LOADER}\\")" >/dev/null 2>&1; rm -rf "$w"' EXIT`,
	'dd bs=1M count=4 iflag=fullblock of="$w/head" 2>/dev/null',
	'[ "$(od -An -tx1 -N4 "$w/head" | tr -d \' \\n\')" = 6de29981 ] ||',
	'{ echo "this file is not an archive of mongodump" >&2; exit 1; }',
	`names=$(perl -0777 -ne '${NAMES}' "$w/head") || exit 1`,
	'set -- "$3" --nsExclude=\'config.*\'',
	// the accounts of a file from elsewhere are not let in
	`[ -z "$1" ] || set -- "$@" --nsExclude='admin.*'`,
	// the one database of another server goes into this one: an app looks at no other name
	'if [ -n "$names" ] && [ "$(printf "%s\\n" "$names" | wc -l)" = 1 ] && [ "$names" != "$D" ]; then',
	'echo "-- the dump is of the database $names; it is loaded into $D" >&2',
	'set -- "$@" --nsFrom="$names.*" --nsTo="$D.*"; names=; fi',
	'export NAMES="$names"; foreign=$1; shift',
	`as "$N" "$PASSWORD" 'if (admin.getUser("${MONGO_LOADER}")) admin.dropUser("${MONGO_LOADER}"); admin.createUser({ user: "${MONGO_LOADER}", pwd: process.env.T, roles: ["root"] }); for (const n of new Set([process.env.D, ...process.env.NAMES.split("\\n")])) if (n) admin.getSiblingDB(n).dropDatabase()' >/dev/null || exit 1`,
	`cat "$w/head" - | mongorestore --archive --stopOnError --username=${MONGO_LOADER} --authenticationDatabase=admin --config=/dev/fd/3 "$@" 3<<EOF`,
	'password: "$T"',
	'EOF',
	'code=$?',
	// whatever came of it: the account of the app is the one the panel knows
	`[ -n "$foreign" ] || as ${MONGO_LOADER} "$T" 'admin.updateUser(process.env.N, { pwd: process.env.PASSWORD, roles: ["root"] })' >/dev/null || code=1`,
	'exit $code'
].join('\n');
