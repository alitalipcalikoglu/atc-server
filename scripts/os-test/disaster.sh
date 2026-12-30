#!/usr/bin/env bash
# The server is lost, its backups are not: one system with sites, apps, databases and stacks, its
# backup repository carried to a second, empty one with another name and another key, and everything
# brought back there through the panel. Says how long each part took. Then parts of the new one are
# killed and cut off in the middle of their work (faults.mjs).
# Usage: bash scripts/os-test/disaster.sh [ubuntu:24.04]   (needs Docker and root; KEEP=1 leaves the
# second system for a look)
set -uo pipefail
. "$(dirname "$(readlink -f "$0")")/system.sh"
base=${1:-ubuntu:24.04}; old=atc-os-lost; new=atc-os-found; failed=""
logs=${ATC_OS_TEST_LOGS:-$(mktemp -d)}; mkdir -p "$logs"
installed() {
	local from=$SECONDS
	$docker exec "$1" bash -c 'cd /src && ./install.sh --from /src --yes' >"$logs/$1.log" 2>&1 ||
		{ echo "FAIL install (log: $logs/$1.log)"; tail -15 "$logs/$1.log"; return 1; }
	echo "OK   install $1  ($((SECONDS - from)) s)"
}
inside() { $docker exec "$1" $node "/src/scripts/os-test/$2.mjs" "${@:3}" || failed=1; }

start_system "$base" "$old" "$old" && installed "$old" || exit 1
inside "$old" features before setup
inside "$old" disaster docker
inside "$old" features before 'static site (zip)' 'a site with a password' 'static site (GitHub)' \
	'app (zip)' git-express git-sveltekit postgres mariadb redis valkey 'docker stack' 'site on a container' backup
inside "$old" disaster old
depot=$(mktemp -d)
$docker cp "$old:/mnt/depot" - >"$depot/depot.tar" || failed=1
$docker rm -fv "$old" >/dev/null
[ -z "$failed" ] || { echo "nothing to bring back"; rm -r "$depot"; exit 1; }

from=$SECONDS
start_system "$base" "$new" "$new" && installed "$new" || exit 1
$docker cp - "$new:/mnt" <"$depot/depot.tar"; rm -r "$depot"
inside "$new" features before setup
inside "$new" disaster docker
inside "$new" disaster new
echo "from an empty server to everything answering: $((SECONDS - from)) s"
$docker exec "$new" atc doctor | grep -v '^OK'
$docker restart "$new" >/dev/null; booted "$new"
inside "$new" features after 'sites after a restart' 'databases after a restart' 'stack after a restart'
inside "$new" faults
if [ -n "${KEEP:-}" ]; then echo "kept for a look: $new"; else $docker rm -fv "$new" >/dev/null; fi
[ -z "$failed" ]
