#!/usr/bin/env bash
# How the panel holds up as a server fills: 10, 100 and 500 small applications, each with a site,
# all of them deployed through the panel and running. After each step the server rests, and what the
# pages take, what the services hold and what they use while nothing happens is written down.
# Usage: [STEPS="10 100 500"] bash scripts/os-test/scale.sh [ubuntu:24.04]   (needs Docker and root)
set -uo pipefail
. "$(dirname "$(readlink -f "$0")")/system.sh"
name=atc-os-scale; failed=""
start_system "${1:-ubuntu:24.04}" "$name" "$name" || exit 1
if $docker exec "$name" bash -c 'cd /src && ./install.sh --from /src --yes && apt-get install -y -qq busybox-static' >/tmp/atc-os-scale.log 2>&1; then
	$docker exec "$name" $node /src/scripts/os-test/features.mjs before setup || failed=1
	for n in ${STEPS:-10 100 500}; do
		[ -n "$failed" ] || $docker exec -e APPS="$n" "$name" $node /src/scripts/os-test/scale.mjs || failed=1
	done
else
	echo "FAIL install"; tail -15 /tmp/atc-os-scale.log; failed=1
fi
if [ -n "$failed" ] && [ -n "${KEEP:-}" ]; then echo "kept for a look: $name"; else $docker rm -fv "$name" >/dev/null; fi
[ -z "$failed" ]
