// Paths of an app that are kept across deploys: they live under <app>/shared/ and every release
// gets a link to them. The scripts here never remove what an app wrote: of two copies the one that
// gives way goes to shared/.replaced/<release>/, and a release that is deleted hands over what it
// still held of its own.
import type { JobStep } from '#lib/server/apps/deploy-steps.js';
import { shellQuote as shq } from '#lib/shared/shell-quote.js';

/** Under shared/ these names are the panel's: the deploy key, copies made before a deploy, copies set aside. */
export const SHARED_RESERVED: readonly string[] = ['.ssh', '.before-deploy', '.replaced'];

/**
 * Whose copy of a kept path counts when both the release and shared/ have one:
 * - `fresh`: the release was just fetched, its copy is the repository's. shared/ wins; a path nobody
 *   has yet is seeded from the release, or becomes an empty directory (a database file is left for
 *   the app to create through the link).
 * - `back`: an earlier release is started again. It may hold what the app wrote before the path was
 *   kept: that becomes the kept copy when shared/ has none, and is set aside when shared/ has one.
 * - `live`: the running release's copy is what the app uses now ("make persistent"): it becomes the
 *   kept copy, and one that was under shared/ is set aside.
 */
export type SharedMode = 'fresh' | 'back' | 'live';

/** What the `shared` step says about a path the running release still holds files of its own for. */
const UNMOVED = 'the running release holds files of its own here, not the kept copy';
/** The paths a refused `shared` step named, from the lines of its log. */
export function unmovedIn(line: string): string | null {
	const at = line.indexOf('!! ');
	if (at < 0 || !line.endsWith(`: ${UNMOVED}`)) return null;
	return line.slice(at + 3, -UNMOVED.length - 2);
}

/** Shell functions the scripts here start with; `dir` (the app's folder) is set before them. */
const LIB = [
	// a pattern for find: links that point at what is under shared/ already
	String.raw`own="$(printf '%s' "$dir/shared/" | sed 's/[][\\*?]/\\&/g')"`,
	// nothing of its own in it: folders, what a repository leaves in an empty folder, links into shared/
	'bare() { [ -d "$1" ] && [ ! -L "$1" ] && [ -z "$(find "$1" -mindepth 1 ! -type d ! -name .gitkeep ! -name .gitignore ! -name .keep ! -lname "$own*" -print -quit)" ]; }',
	// a real file, or a real folder with something in it
	'holds() { [ ! -L "$1" ] && [ -e "$1" ] && ! bare "$1"; }',
	// where a folder really is; the nearest one that exists stands in for one not made yet
	'where() { a="$1"; while [ ! -e "$a" ] && [ ! -L "$a" ]; do a="$(dirname "$a")"; done; (cd "$a" 2>/dev/null && pwd -P) || true; }',
	// is path $2 the tree's ($1) own, not reached through a link that leaves it?
	'within() { case "$(where "$(dirname "$1/$2")")/" in "$(cd "$1" && pwd -P)"/*) return 0;; esac; return 1; }',
	// a database goes with the files SQLite keeps beside it
	'carry() { mv -T "$1" "$2"; if [ -f "$2" ]; then for x in -wal -shm -journal; do if [ -e "$1$x" ] && [ ! -L "$1$x" ]; then mv -T "$1$x" "$2$x"; fi; done; fi; }'
];

/** The same names as a pattern of the shell. */
const RESERVED = SHARED_RESERVED.map((name) => `${name}/*`).join('|');

/**
 * Links every kept path of the app into the release, so uploads and database files survive
 * deploys and the pruning of old releases.
 *
 * A fresh release is refused (exit 3, nothing changed) while the running one (`live`) holds files
 * of its own at a kept path: the path was named after that release was made, or the app put a
 * file in the link's place. Linking the new release would leave those files behind; "make
 * persistent" moves them first. Going back to an earlier release is never refused: it says so and
 * the files stay in the release that is left (see `rescueScript`).
 */
export function sharedSteps(
	dir: string,
	releaseDir: string,
	paths: readonly string[],
	o: { mode: SharedMode; release: string; live?: string | null }
): JobStep[] {
	if (paths.length === 0) return [];
	// the paths are arguments of the script: written into it, many of them made it longer than one may be
	const each = 'for p in "$@"; do';
	const skip = `  case "$p/" in ${RESERVED}) continue;; esac`;
	const script = [
		'set -e',
		`dir=${shq(dir)}; rel=${shq(releaseDir)}; mode=${o.mode}; live=${shq(o.mode === 'live' ? '' : (o.live ?? ''))}`,
		`keep="$dir/shared/.replaced/"${shq(o.release)}`,
		...LIB,
		'mkdir -p "$dir/shared"',
		'relp="$(cd "$rel" && pwd -P)"; sharedp="$(cd "$dir/shared" && pwd -P)"',
		'aside() {',
		'  to="$keep/$2"; n=0',
		'  while [ -e "$to" ] || [ -L "$to" ]; do n=$((n+1)); to="$keep/$2.$n"; done',
		'  mkdir -p "$(dirname "$to")"; carry "$1" "$to"',
		'  echo "!! $2: two copies; the one that gave way is kept as ${to#"$dir"/}"',
		'}',
		'empty() { case "$1" in *.db|*.sqlite|*.sqlite3) ;; *) mkdir -p "$2";; esac; }',
		// links in the tree at $1 that point at their own place under $2, where the tree is about to
		// go (paths kept before the folder they are in): what they point at takes their place, so
		// that nothing ends up pointing at itself
		'nested() {',
		'  find "$1" -type l -print0 | while IFS= read -r -d "" l; do',
		'    sub="${l#"$1"/}"',
		'    [ "$(readlink "$l")" = "$2/$sub" ] || continue',
		'    rm -f "$l"',
		'    if [ -e "$2/$sub" ] || [ -L "$2/$sub" ]; then mv -T "$2/$sub" "$l"; fi',
		'  done',
		'}',
		// first, and before anything is changed: what the running release would be left with
		'left=""',
		'if [ -n "$live" ] && [ -d "$live" ] && [ "$(cd "$live" && pwd -P)" != "$relp" ]; then',
		`  ${each}`,
		`  ${skip}`,
		'    if within "$live" "$p" && holds "$live/$p"; then',
		'      left=1',
		`      if [ "$mode" = fresh ]; then echo "!! $p: ${UNMOVED}" >&2`,
		'      else echo "!! $p: the release that is left holds files of its own here; they stay in it"; fi',
		'    fi',
		'  done',
		'fi',
		'if [ -n "$left" ] && [ "$mode" = fresh ]; then',
		'  echo "!! make these paths persistent on the overview of the app first; nothing was changed" >&2',
		'  exit 3',
		'fi',
		each,
		`  case "$p/" in ${RESERVED}) echo "!! $p: a name the panel keeps for itself under shared/; left as it is"; continue;; esac`,
		'  s="$dir/shared/$p"; r="$rel/$p"',
		'  case "$(where "$(dirname "$r")")/" in',
		'  "$relp"/*) ;;',
		'  "$sharedp"/*) echo "$p: kept with the folder it is in"; continue;;',
		'  *) echo "!! $p: the folder it is in leads out of the release; left as it is"; continue;;',
		'  esac',
		'  mkdir -p "$(dirname "$s")" "$(dirname "$r")"',
		'  real=""; if [ ! -L "$r" ] && [ -e "$r" ]; then real=1; fi',
		'  case "$mode" in',
		'  fresh)',
		'    if [ ! -e "$s" ] && [ ! -L "$s" ]; then',
		'      if [ -n "$real" ]; then carry "$r" "$s"; else empty "$p" "$s"; fi',
		'    fi;;',
		'  back)',
		'    if [ -n "$real" ] && ! bare "$r"; then',
		'      if { [ ! -e "$s" ] && [ ! -L "$s" ]; } || bare "$s"; then',
		'        if [ -d "$r" ]; then nested "$r" "$s"; fi',
		'        rm -rf "$s"; carry "$r" "$s"; echo "$p: what this release held is the kept copy now"',
		'      else aside "$r" "$p"; fi',
		'    fi',
		'    if [ ! -e "$s" ] && [ ! -L "$s" ]; then empty "$p" "$s"; fi;;',
		'  live)',
		'    if [ -n "$real" ]; then',
		'      if [ -d "$r" ]; then nested "$r" "$s"; fi',
		'      if [ -e "$s" ] || [ -L "$s" ]; then',
		'        if bare "$s"; then rm -rf "$s"; else aside "$s" "$p"; fi',
		'      fi',
		'      carry "$r" "$s"',
		'    fi',
		'    if [ ! -e "$s" ] && [ ! -L "$s" ]; then empty "$p" "$s"; fi;;',
		'  esac',
		'  rm -rf "$r"; ln -sfn "$s" "$r"',
		'  echo "$p -> shared/$p"',
		'done'
	].join('\n');
	return [
		{
			name: 'shared',
			cmd: 'bash',
			args: ['-c', script, 'shared', ...paths],
			timeoutMs: 120_000,
			okCodes: [0]
		}
	];
}

/**
 * The kept paths among the arguments that the release (the working directory) holds files of
 * its own for; one `kept:<path>` line each.
 */
export function unmovedStep(dir: string, paths: readonly string[]): JobStep {
	const script = [
		`dir=${shq(dir)}`,
		...LIB,
		'for p in "$@"; do',
		`  case "$p/" in ${RESERVED}) continue;; esac`,
		'  if within . "$p" && holds "./$p"; then printf "kept:%s\\n" "$p"; fi',
		'done'
	].join('\n');
	return {
		name: 'unmoved',
		cmd: 'bash',
		args: ['-c', script, 'unmoved', ...paths],
		timeoutMs: 20_000,
		okCodes: [0]
	};
}

/**
 * Shell (working directory: the app's folder): `save releases/<name>` moves what that release
 * still holds of its own at a kept path to shared/.replaced/<name>/, before the release is
 * deleted. Such files were written before the path was kept, or the release was left by a
 * rollback while it held them. `roots`: every folder inside a release the app has lived in.
 */
export function rescueScript(paths: readonly string[], roots: readonly string[]): string {
	return [
		'dir="$(pwd -P)"',
		...LIB,
		'save() {',
		'  name="$(basename "$1")"',
		`  for root in ${[...new Set(roots)].map(shq).join(' ')}; do`,
		'    base="$1${root:+/$root}"',
		'    [ -d "$base" ] || continue',
		`    for p in ${paths.map(shq).join(' ')}; do`,
		`      case "$p/" in ${RESERVED}) continue;; esac`,
		'      { within "$base" "$p" && holds "$base/$p"; } || continue',
		'      to="shared/.replaced/$name/$p"; n=0',
		'      while [ -e "$to" ] || [ -L "$to" ]; do n=$((n+1)); to="shared/.replaced/$name/$p.$n"; done',
		'      { mkdir -p "$(dirname "$to")" && carry "$base/$p" "$to"; } || return 1',
		'      echo "!! $p: $name held files of its own; they are kept as $to"',
		'    done',
		'  done',
		'}'
	].join('\n');
}
