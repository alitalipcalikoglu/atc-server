#!/usr/bin/env bash
# The updater of this commit, run as a server runs it (CI and by hand on a test machine, never on a
# server in use): until now it ran for the first time on real servers, at the update after its
# release. Over a working installation of this source:
#   1. an archive of the next version, served from this machine, installed through the agent
#      (`panel.update.start`, the transient unit, download, checksum, build, health);
#   2. back to the release before through the agent (`--switch`);
#   3. an archive whose panel fails once live: switched back, the old version answers.
#   4. an archive of another version than the one asked for: refused;
#   5. an archive whose migration drops a column the release before reads: the way back is refused,
#      and the command the refusal names goes back with the copy of the database.
# After each the configuration is as it was and no update record is left.
#   sudo bash scripts/update-run-check.sh [source dir]
set -euo pipefail
shopt -s inherit_errexit
SRC="$(cd "${1:-$(dirname "$0")/..}" && pwd)"
APP_DIR=/opt/atc-server
port="$(sed -n 's/^PORT=//p' /etc/atc-server/panel.env | head -1)"
port="${port:-3900}"
health() { curl -fsS -m 3 "http://127.0.0.1:$port/api/health" 2>/dev/null || true; }
before="$(readlink -f "$APP_DIR/current")"
version="$(node -p "require('$before/package.json').version")"
health | grep -q "\"version\":\"$version\"" || { echo "the panel in use does not answer as $version" >&2; exit 1; }
work="$(mktemp -d)"
served=""
trap '[ -z "$served" ] || kill "$served" 2>/dev/null; rm -rf "$work"' EXIT
conf_sum() { find /etc/atc-server -type f -print0 | sort -z | xargs -0 sha256sum; }
conf="$(conf_sum)"

# archive <name> <version> [condition under which /api/health fails] [change <dir>]: a release of this source
mkdir -p "$work/www"
archive() {
	local dir="$work/atc-server-$2"
	rsync -a --exclude node_modules --exclude .runtime --exclude .svelte-kit --exclude build --exclude build-agent \
		--exclude test-results --exclude playwright-report --exclude .git "$SRC/" "$dir/"
	node -e 'const f=process.argv[1];const p=JSON.parse(require("fs").readFileSync(f));p.version=process.argv[2];require("fs").writeFileSync(f,JSON.stringify(p,null,"\t")+"\n")' "$dir/package.json" "$2"
	[ -z "${3:-}" ] || node "$SRC/scripts/lib/break-health.mjs" "$dir/src/routes/api/health/+server.ts" "$3"
	[ -z "${4:-}" ] || "$4" "$dir"
	tar -czf "$work/www/$1.tar.gz" -C "$work" "atc-server-$2"
	rm -rf "$dir"
}
web=38917
python3 -m http.server "$web" --bind 127.0.0.1 --directory "$work/www" >/dev/null 2>&1 &
served=$!

# ask <source as JSON>: starts the update through the agent, waits for its end, prints its status
ask() {
	local id status
	id="$(node --input-type=module -e '
		import { call } from "'"$SRC"'/scripts/os-test/agent.mjs";
		const r = await call("panel.update.start", { source: JSON.parse(process.argv[1]) });
		console.log(r.id);' "$1")"
	for _ in $(seq 1 600); do
		status="$(node -p 'try { JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).status } catch { "running" }' "/run/atc-server/update-$id.json")"
		[ "$status" = running ] || break
		sleep 3
	done
	echo "$id" > "$work/last"
	printf '%s\n' "$status"
}
log_of() { tail -n 30 "/var/log/atc-server/update-$(cat "$work/last").log" >&2 || true; }
from_here() { # from_here <name> <version>: the source of an update to that archive
	printf '{"kind":"url","url":"http://127.0.0.1:%s/%s.tar.gz","sha256":"%s","version":"%s"}' \
		"$web" "$1" "$(sha256sum "$work/www/$1.tar.gz" | cut -d' ' -f1)" "$2"
}
expect() { # expect <step> <status it ended as> <status wanted> <version that must answer>
	[ "$2" = "$3" ] || { echo "$1: ended as $2, not $3" >&2; log_of; exit 1; }
	[ "$(conf_sum)" = "$conf" ] || { echo "$1: the configuration changed" >&2; exit 1; }
	[ ! -e /var/lib/atc-server/.update ] || { echo "$1: the update record was left behind" >&2; exit 1; }
	for _ in $(seq 1 60); do health | grep -q "\"version\":\"$4\"" && return 0; sleep 2; done
	echo "$1: the panel does not answer as $4" >&2; log_of; exit 1
}

echo "== 1. an archive of the next version, through the agent"
archive next 99.1.0
expect 1 "$(ask "$(from_here next 99.1.0)")" done 99.1.0
[ "$(readlink -f "$APP_DIR/current")" != "$before" ] || { echo "1: the release in use did not change" >&2; exit 1; }

echo "== 2. back to the release before"
expect 2 "$(ask "{\"kind\":\"release\",\"path\":\"$before\"}")" done "$version"
[ "$(readlink -f "$APP_DIR/current")" = "$before" ] || { echo "2: not on the release before" >&2; exit 1; }

echo "== 3. an archive that fails once live"
archive broken 99.2.0 "process.env.ATC_PREFLIGHT !== '1'"
expect 3 "$(ask "$(from_here broken 99.2.0)")" rolled_back "$version"
[ "$(readlink -f "$APP_DIR/current")" = "$before" ] || { echo "3: the release in use changed" >&2; exit 1; }

# an archive that is not the version that was asked for is refused before anything of it runs
echo "== 4. an archive of another version than the one asked for"
expect 4 "$(ask "$(from_here next 99.3.0)")" failed "$version"
grep -q "istenen sürüm (99.3.0) değil" "/var/log/atc-server/update-$(cat "$work/last").log" || { echo "4: not refused for its version" >&2; log_of; exit 1; }
# a migration that drops a column: nothing of this source reads the (empty) table before it is asked to
drop_column() { # drop_column <release dir>
	node -e '
		const fs = require("fs"), meta = process.argv[1] + "/drizzle/meta/";
		const journal = JSON.parse(fs.readFileSync(meta + "_journal.json"));
		const last = journal.entries.at(-1), idx = last.idx + 1, n = (i) => String(i).padStart(4, "0");
		journal.entries.push({ ...last, idx, when: last.when + 1, tag: n(idx) + "_drop" });
		const snap = JSON.parse(fs.readFileSync(meta + n(last.idx) + "_snapshot.json"));
		delete snap.tables.user_invite.columns.role;
		fs.writeFileSync(meta + "_journal.json", JSON.stringify(journal));
		fs.writeFileSync(meta + n(idx) + "_snapshot.json", JSON.stringify(snap));
		fs.writeFileSync(process.argv[1] + "/drizzle/" + n(idx) + "_drop.sql", "ALTER TABLE `user_invite` DROP COLUMN `role`;\n");' "$1"
}
echo "== 5. back from a release whose migration dropped something"
archive drop 99.4.0 "" drop_column
expect 5 "$(ask "$(from_here drop 99.4.0)")" done 99.4.0
expect 5 "$(ask "{\"kind\":\"release\",\"path\":\"$before\"}")" failed 99.4.0
command="$(grep -oE 'bash /opt/\S+ --id \S+ --switch \S+ --database \S+' "/var/log/atc-server/update-$(cat "$work/last").log" | head -1)"
[ -n "$command" ] || { echo "5: the refusal names no command" >&2; log_of; exit 1; }
# shellcheck disable=SC2086
$command || { echo "5: $command failed" >&2; log_of; exit 1; }
expect 5 done done "$version"
[ "$(readlink -f "$APP_DIR/current")" = "$before" ] || { echo "5: not on the release before" >&2; exit 1; }
echo "update run: ok"
