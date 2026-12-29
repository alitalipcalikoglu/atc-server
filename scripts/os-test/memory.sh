#!/usr/bin/env bash
# The smallest server the documentation names: a whole system (systemd, Docker, the panel, a hosted
# application, a database) that has 1 GB of memory and no swap, everything counted, with the heavy
# work of the panel running at once (memory.mjs). The first installation is of an empty server, so
# the limit comes after it, with a restart as on a small server. An update is not: a release is its
# source, every update builds it on the server beside everything that runs, and that is the last
# two steps here, inside the limit: without swap (the build does not fit and must harm nothing) and
# with the swap the installer adds for the build.
# Usage: [MINUTES=10] bash scripts/os-test/memory.sh [ubuntu:24.04]   (needs Docker and root; without
# MINUTES one round, with it the same work again and again: what is held in between must not climb)
set -uo pipefail
. "$(dirname "$(readlink -f "$0")")/system.sh"
name=atc-os-memory; limit=${MEMORY:-1g}; failed=""
start_system "${1:-ubuntu:24.04}" "$name" "$name" || exit 1
step() { $docker exec -e MINUTES="${MINUTES:-0}" "$name" $node /src/scripts/os-test/memory.mjs "$1" || failed=1; }
if $docker exec "$name" bash -c 'cd /src && ./install.sh --from /src --yes' >/tmp/atc-os-memory.log 2>&1; then
	step before
	$docker stop "$name" >/dev/null
	$docker update --memory "$limit" --memory-swap "$limit" "$name" >/dev/null || failed=1
	$docker start "$name" >/dev/null; booted "$name"
	[ -n "$failed" ] || step load
	[ -n "$failed" ] || step tight
	# the swap file the installer makes for the build on a server short of memory; a container cannot
	# make its own, and the installer begins there only with 1792 MB free (UPDATE_MIN_MB), which is
	# more than it makes a server up to: 1 GB of swap beside what runs is not enough for it
	$docker update --memory "$limit" --memory-swap 2560m "$name" >/dev/null || failed=1
	[ -n "$failed" ] || step update
else
	echo "FAIL install"; tail -15 /tmp/atc-os-memory.log; failed=1
fi
if [ -n "$failed" ] && [ -n "${KEEP:-}" ]; then echo "kept for a look: $name"; else $docker rm -fv "$name" >/dev/null; fi
[ -z "$failed" ]
