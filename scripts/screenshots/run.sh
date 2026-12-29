#!/usr/bin/env bash
# Takes the pictures of the README and docs/ekran-goruntuleri again: installs this checkout on a
# clean throw-away system, fills it with public sample projects and photographs the pages.
# Usage: npm run screenshots   (needs Docker and root; KEEP=1 leaves the system running)
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/../os-test/system.sh"
name=atc-screenshots
if [ -z "${REUSE:-}" ]; then
	start_system ubuntu:24.04 "$name" demo-sunucu
	$docker exec "$name" bash -c 'cd /src && ./install.sh --from /src --yes' >/dev/null
	$docker exec "$name" $node /src/scripts/screenshots/seed.mjs
fi
shoot() { BASE="$address" node "$repo/scripts/screenshots/shoot.mjs" "$1"; }
address=$($docker exec "$name" sed -n 's/^ORIGIN=//p' /etc/atc-server/panel.env | tr -d "\"'")
shoot before
$docker exec "$name" $node /src/scripts/screenshots/seed-mail.mjs
shoot after
[ -n "${KEEP:-}" ] || $docker rm -fv "$name" >/dev/null
