#!/usr/bin/env bash
# Installs this checkout on clean systems, runs everything that differs between them and then the
# features of the panel for real, and looks at them again after a restart of the system.
# Usage: npm run test:os [-- debian:13 ubuntu:24.04]   (default: every supported version; needs Docker and root)
#        CASES='a site with a password|HTTPS without a domain' npm run test:os -- debian:13
#        only the named cases of features.mjs (and the setup they stand on), on one system: minutes
#        instead of the half hour a system takes. A case that needs what another one made needs
#        that one named too.
set -uo pipefail
. "$(dirname "$(readlink -f "$0")")/system.sh"
logs=${ATC_OS_TEST_LOGS:-$(mktemp -d)}; mkdir -p "$logs"; bad=0
cases=(); [ -z "${CASES:-}" ] || IFS='|' read -ra cases <<<"$CASES"
[ $# -gt 0 ] || set -- ubuntu:22.04 ubuntu:24.04 ubuntu:26.04 debian:12 debian:13

for base in "$@"; do
	name="atc-os-test-$(tr ':.' '--' <<<"$base")"; failed=""
	echo "== $base"
	start_system "$base" "$name" "$name" || { bad=1; continue; }
	if $docker exec "$name" bash -c 'cd /src && ./install.sh --from /src --yes' >"$logs/$name.log" 2>&1; then
		echo "OK   install"
		[ ${#cases[@]} -gt 0 ] || $docker exec "$name" $node /src/scripts/os-test/exercise.mjs || failed=1
		$docker exec "$name" $node /src/scripts/os-test/features.mjs before "${cases[@]}" || failed=1
		$docker restart "$name" >/dev/null; booted "$name"
		$docker exec "$name" $node /src/scripts/os-test/features.mjs after "${cases[@]}" || failed=1
		$docker exec "$name" $node /opt/atc-server/current/build-agent/agent.mjs --check-os | grep -v '^OK' && failed=1
		# the administrator's first check finds nothing on a system that was just installed
		$docker exec "$name" atc doctor >"$logs/$name.doctor.log" 2>&1 || { grep -v '^OK' "$logs/$name.doctor.log"; failed=1; }
	else
		echo "FAIL install (log: $logs/$name.log)"; tail -15 "$logs/$name.log"; failed=1
	fi
	if [ -n "$failed" ]; then bad=1; $docker stop "$name" >/dev/null; echo "kept for a look: $name"
	else $docker rm -fv "$name" >/dev/null; fi
done
exit $bad
